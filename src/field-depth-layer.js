import { MercatorCoordinate } from "../vendor/maplibre-gl.mjs";
import { depthColours } from "./field-bathymetry.js";
import { contourLabels } from "./field-contours.js";

const size = 256, block = 16;

// Keep exact extrema for whole blocks. Only the clipped border blocks need a
// cell scan when the camera moves. Zero is transparent, never a depth.
function scan(samples, x0, y0, x1, y1, range) {
  for (let y = y0; y < y1; y++) {
    for (let i = (y * size + x0) * 2, end = (y * size + x1) * 2; i < end; i += 2) {
      const depth = samples[i];
      if (depth > 0 && samples[i+1] > 0) {
        range[0] = Math.min(range[0], depth);
        range[1] = Math.max(range[1], depth);
      }
    }
  }
}

function indexTile({ samples, sources, shore }) {
  const blocks = [];
  for (let y = 0; y < size; y += block) {
    for (let x = 0; x < size; x += block) {
      const range = [Infinity, -Infinity];
      scan(samples, x, y, x + block, y + block, range);
      blocks.push(range);
    }
  }
  const gridIds = new Set(sources);
  gridIds.delete(0);
  return { samples, sources, shore, gridIds, blocks };
}

function includeVisible(tile, x0, y0, x1, y1, range) {
  for (let y = y0 - y0 % block; y < y1; y += block) {
    for (let x = x0 - x0 % block; x < x1; x += block) {
      if (x >= x0 && x + block <= x1 && y >= y0 && y + block <= y1) {
        const [lo, hi] = tile.blocks[(y / block) * (size / block) + x / block];
        range[0] = Math.min(range[0], lo);
        range[1] = Math.max(range[1], hi);
      } else {
        scan(tile.samples, Math.max(x, x0), Math.max(y, y0),
          Math.min(x + block, x1), Math.min(y + block, y1), range);
      }
    }
  }
}

function programFor(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, `uniform vec4 rect;
      uniform highp int pass;
      uniform float cssScale, pixel;
      uniform highp sampler2D segments;
      out vec2 offset;
      flat out vec2 delta;
      flat out vec4 stroke;
      out vec2 uv;
      void main() {
        if (pass == 1) {
          int i = (gl_VertexID / 6) * 2, w = textureSize(segments,0).x;
          ivec2 texel = ivec2(i%w,i/w);
          vec4 ends = texelFetch(segments,texel,0), style = texelFetch(segments,texel+ivec2(1,0),0);
          int v = gl_VertexID % 6;
          uv = vec2(v==1 || v>=4, v==2 || v==3 || v==5);
          float pad = (style.y * .5 + pixel) / cssScale;
          vec2 pos = clamp(mix(min(ends.xy,ends.zw)-pad,max(ends.xy,ends.zw)+pad,uv),0.,256.);
          uv = pos / 256.;
          offset = (pos - ends.xy) * cssScale;
          delta = (ends.zw - ends.xy) * cssScale;
          stroke = style;
        } else uv = vec2(gl_VertexID & 1,gl_VertexID >> 1);
        gl_Position = vec4(mix(rect.xy, rect.zw, uv), 0., 1.);
      }`],
    [gl.FRAGMENT_SHADER, `precision highp float;
      uniform highp sampler2D samples;
      uniform highp sampler2D shoreline;
      uniform sampler2D ink;
      uniform sampler2D sources;
      uniform highp int pass;
      uniform float pixel, cssScale;
      uniform vec4 labelLoops;
      uniform vec2 depths;
      uniform vec3 colours[${depthColours.length}];
      in vec2 uv;
      in vec2 offset;
      flat in vec2 delta;
      flat in vec4 stroke;
      out vec4 colour;
      float ringOpacity(float diameter, float width) {
        return diameter == 0. ? 1. : smoothstep(2.,6.,diameter*cssScale-width);
      }
      vec3 water(float depth) {
        float t = depths.y > depths.x ? (depth - depths.x) / (depths.y - depths.x) : float(depth > depths.y);
        float pos = clamp(t, 0., 1.) * float(${depthColours.length - 1});
        int i = int(pos);
        return mix(colours[i], colours[min(i+1, ${depthColours.length - 1})], fract(pos));
      }
      void main() {
        float depth = texture(samples, uv).r;
        if (depth <= 0.) discard;
        float wet = texture(shoreline, uv).r;
        if (wet == 0.) discard;
        if (pass == 1) {
          if (round(texture(sources,uv).r*255.) != stroke.z) discard;
          float u = clamp(dot(offset,delta)/max(dot(delta,delta),1e-14),0.,1.);
          float distance = length(offset-u*delta);
          float alpha = clamp(.5+(stroke.y*.5-distance)/pixel,0.,1.) * wet * ringOpacity(stroke.w,stroke.y);
          vec3 fill = water(depth), line = mix(water(stroke.x),vec3(1.),.2);
          // A white tint almost disappears on pale water, especially at subpixel widths.
          const vec3 luma = vec3(.2126,.7152,.0722);
          if (dot(fill,luma) > .55 && abs(dot(line-fill,luma)) < .09) line = fill*.62;
          colour = vec4(line*alpha,alpha);
        } else if (pass == 2) {
          // Each label is confined to its own half of the two-anchor texture.
          vec2 ring = uv.x+uv.y < 1. ? labelLoops.xy : labelLoops.zw;
          colour = texture(ink,uv) * (wet*ringOpacity(ring.x,ring.y));
        } else {
          colour = vec4(water(depth)*wet,wet);
        }
      }`],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, `#version 300 es\n${source}`);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Viewport depth colours: ${error}`);
  }
  return program;
}

function texture(gl, unit, filter) {
  const image = gl.createTexture();
  gl.activeTexture(unit);
  gl.bindTexture(gl.TEXTURE_2D, image);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return image;
}

// A north-up, unpitched Mercator chart. Draw only the current XYZ level:
// parent/child placeholders would contribute extrema outside the displayed grid.
export function viewportDepthLayer(map, provider, band, statusChanged) {
  const tiles = new Map(), cap = provider.layers[0].maxzoom;
  const ramp = new Float32Array(depthColours.flat().map(c => c / 255));
  let openWater, shoreCanvas, maxTextureSize;
  let program, quad, rect, depths, colours, pass, cssScale, pixel, labelLoops, generation = 0;
  let worker, job, workerFailed = false;
  const sent = new Set();
  let coverage = { keys: new Set(), loaded: false }, lastFit, following, fitTimer, nextFit = 0;
  function bindShore(gl, tile, resolution, settled) {
    gl.activeTexture(gl.TEXTURE3);
    if (tile.data.shore === true) {
      gl.bindTexture(gl.TEXTURE_2D, openWater);
      return;
    }
    if (!tile.shoreTexture) tile.shoreTexture = texture(gl, gl.TEXTURE3, gl.LINEAR);
    else gl.bindTexture(gl.TEXTURE_2D, tile.shoreTexture);
    // Reuse during a gesture; rasterize at the final drawing-buffer scale
    // once it settles. A pan at constant scale needs no redraw or upload.
    if (tile.shoreSize && (!settled || tile.shoreSize === resolution)) return;
    shoreCanvas ??= document.createElement("canvas");
    if (shoreCanvas.width !== resolution || shoreCanvas.height !== resolution)
      shoreCanvas.width = shoreCanvas.height = resolution;
    const ctx = shoreCanvas.getContext("2d", { alpha: false });
    ctx.setTransform(resolution/size,0,0,resolution/size,0,0);
    ctx.fillStyle = "black";
    ctx.fillRect(0,0,size,size);
    ctx.fillStyle = "white";
    ctx.fill(tile.data.shore);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,gl.RED,gl.UNSIGNED_BYTE,shoreCanvas);
    tile.shoreSize = resolution;
  }
  function release(gl, tile) {
    tile.request.abort();
    if (tile.texture) gl.deleteTexture(tile.texture);
    if (tile.shoreTexture) gl.deleteTexture(tile.shoreTexture);
    if (tile.ink) gl.deleteTexture(tile.ink);
    if (tile.source) gl.deleteTexture(tile.source);
    for (const batch of tile.batches ?? []) gl.deleteTexture(batch.mesh);
    if (tile.data && sent.delete(tile.data.generation)) worker?.postMessage({drop:tile.data.generation});
  }
  function prepare(tile, neighbours, z, key) {
    if (!worker) {
      worker = new Worker(new URL("./field-contour-worker.js",import.meta.url),{type:"module"});
      worker.onmessage = ({data}) => {
        if (!job.tile.request.signal.aborted) {
          job.tile.result = data;
          job.tile.resultKey = job.key;
        }
        job = null;
        map.triggerRepaint();
      };
      worker.onerror = event => {
        console.warn("Bathymetry contours:",event.message);
        workerFailed = true;
        job = null;
        map.triggerRepaint();
      };
    }
    const inputs=[];
    for (const data of neighbours) if (data && !sent.has(data.generation)) {
      const {generation,samples,sources,gridIds}=data;
      inputs.push({generation,samples,sources,gridIds}); sent.add(generation);
    }
    job = {tile,key};
    worker.postMessage({inputs,keys:neighbours.map(n=>n?.generation),z});
  }
  function install(gl, tile) {
    const {segments,labels}=tile.result;
    tile.count=segments.length/8;
    for (const batch of tile.batches ?? []) gl.deleteTexture(batch.mesh);
    tile.batches=[];
    if (tile.count) {
      if (!tile.source) {
        tile.source=texture(gl,gl.TEXTURE2,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,size,size,0,gl.RED,gl.UNSIGNED_BYTE,tile.data.sources);
      }
      // Draw a contiguous triangle list rather than one GPU instance for each
      // tiny span. Keep just two float texels per span, not six vertex copies.
      const width=Math.min(1024,maxTextureSize,2*tile.count);
      for (let first=0;first<tile.count;) {
        const count=Math.min(tile.count-first,width*maxTextureSize/2);
        const mesh=texture(gl,gl.TEXTURE4,gl.NEAREST), rows=Math.floor(count*2/width), tail=count*2%width;
        gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,width,rows+Number(!!tail));
        if (rows) gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,rows,gl.RGBA,gl.FLOAT,segments,first*8);
        if (tail) gl.texSubImage2D(gl.TEXTURE_2D,0,0,rows,tail,1,gl.RGBA,gl.FLOAT,segments,first*8+rows*width*4);
        tile.batches.push({mesh,count});
        first+=count;
      }
    }
    if (tile.ink) gl.deleteTexture(tile.ink);
    tile.ink=null;
    const image=contourLabels(labels);
    if (image) {
      tile.labelLoops=new Float32Array(4);
      for (const {x,y,diameter,width} of labels)
        tile.labelLoops.set([diameter,width],x+y<size?0:2);
      tile.ink=texture(gl,gl.TEXTURE1,gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    }
    tile.inkKey=tile.resultKey; tile.result=null;
  }
  function request(z, x, y) {
    const tile = { request: new AbortController(), pending: true };
    const { signal } = tile.request;
    provider.depthTile({ z, x, y }, signal).then(samples => {
      if (samples && !signal.aborted) {
        tile.data = indexTile(samples);
        tile.data.generation = ++generation;
      }
    }).catch(error => {
      if (!signal.aborted) {
        tile.failed = true;
        console.warn("Viewport bathymetry tile:", error.message);
      }
    }).finally(() => {
      tile.pending = false;
      if (!signal.aborted) map.triggerRepaint();
    });
    return tile;
  }
  return {
    id: "field-bathymetry",
    type: "custom",
    getCoverage: () => coverage,
    onAdd(_, gl) {
      program = programFor(gl);
      maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      openWater = texture(gl, gl.TEXTURE3, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,1,1,0,gl.RED,gl.UNSIGNED_BYTE,Uint8Array.of(255));
      quad=gl.createVertexArray();
      rect = gl.getUniformLocation(program, "rect");
      depths = gl.getUniformLocation(program, "depths");
      colours = gl.getUniformLocation(program, "colours");
      pass = gl.getUniformLocation(program, "pass");
      cssScale = gl.getUniformLocation(program, "cssScale");
      pixel = gl.getUniformLocation(program, "pixel");
      labelLoops = gl.getUniformLocation(program, "labelLoops");
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program,"samples"),0);
      gl.uniform1i(gl.getUniformLocation(program,"shoreline"),3);
      gl.uniform1i(gl.getUniformLocation(program,"ink"),1);
      gl.uniform1i(gl.getUniformLocation(program,"sources"),2);
      gl.uniform1i(gl.getUniformLocation(program,"segments"),4);
    },
    render(gl) {
      const zoom = map.getZoom(), z = Math.round(zoom), n = 2 ** z;
      const { clientWidth: w, clientHeight: h } = map.getCanvas();
      const center = MercatorCoordinate.fromLngLat(map.unproject([w / 2, h / 2]));
      const side = 512 * 2 ** (zoom - z);
      const left = center.x * n - w / (2 * side), top = center.y * n - h / (2 * side);
      // Include cells sampled by the first through last framebuffer pixel centres.
      const halfX = w / (2 * gl.drawingBufferWidth), halfY = h / (2 * gl.drawingBufferHeight);
      const west = Math.floor((left + halfX / side) * size);
      const east = Math.floor((left + (w - halfX) / side) * size) + 1;
      const north = Math.max(0, Math.floor((top + halfY / side) * size));
      const south = Math.min(n * size, Math.floor((top + (h - halfY) / side) * size) + 1);
      const visible = new Set(), draw = [];
      const settled = !map.isMoving();
      const keyFor = (x,y) => `${z}/${((x % n) + n) % n}/${y}`;
      let pending = false, failed = false;
      if (w && h && zoom < cap) {
        for (let y = Math.floor(north / size); y < Math.ceil(south / size); y++) {
          for (let x = Math.floor(west / size); x < Math.ceil(east / size); x++) {
            const canonicalX = ((x % n) + n) % n, key = keyFor(x,y);
            visible.add(key);
            if (!tiles.has(key)) tiles.set(key, request(z, canonicalX, y));
            const tile = tiles.get(key);
            pending ||= tile.pending;
            failed ||= !!tile.failed;
            if (!tile.data) continue;
            draw.push({ tile, x, y });
          }
        }
      }
      // Retain a small set of finished tiles so a short pan/zoom revisit can
      // reuse its grid and textures. Obsolete downloads are cancelled at once.
      for (const [key, tile] of tiles) if (!visible.has(key)) {
        if (tile.pending || tile.failed || tiles.size > visible.size + 12) {
          release(gl, tile);
          tiles.delete(key);
        } else if (tile.shoreTexture) {
          // Don't retain screen-sized masks for offscreen tiles.
          gl.deleteTexture(tile.shoreTexture);
          tile.shoreTexture = null;
          tile.shoreSize = 0;
        }
      }
      coverage = { keys: visible, loaded: !pending && !failed };
      statusChanged(pending, failed || (band.contours && workerFailed));
      const boundsKey = `${z}:${west}:${east}:${north}:${south}:${generation}:${pending}`;
      if (lastFit !== boundsKey) {
        const now = performance.now();
        if (now >= nextFit || (settled && !pending) || (band.following && !following)) {
          clearTimeout(fitTimer);
          fitTimer = undefined;
          const range = [Infinity, -Infinity];
          for (const { tile, x, y } of draw) includeVisible(tile.data,
            Math.max(0, west - x * size), Math.max(0, north - y * size),
            Math.min(size, east - x * size), Math.min(size, south - y * size), range);
          band.observe(...range, pending);
          lastFit = boundsKey;
          nextFit = now + 100;
        } else if (fitTimer === undefined) {
          // A held drag or a slow last tile may not produce another frame.
          fitTimer = setTimeout(() => { fitTimer = undefined; map.triggerRepaint(); }, nextFit - now);
        }
      }
      following = band.following;
      if (!draw.length) return;

      gl.useProgram(program);
      gl.bindVertexArray(quad);
      gl.uniform2fv(depths, band.range);
      gl.uniform3fv(colours, ramp);
      gl.activeTexture(gl.TEXTURE0);
      gl.disable(gl.CULL_FACE);
      gl.uniform1f(cssScale,side/size);
      gl.uniform1f(pixel,w/gl.drawingBufferWidth);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      const resolution = Math.min(maxTextureSize, Math.max(1, Math.round(side * gl.drawingBufferWidth/w)));
      for (const { tile, x, y } of draw) {
        let showContours = band.contours;
        if (showContours && settled) {
          const neighbours = [];
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const k = keyFor(x+dx,y+dy);
            neighbours.push(visible.has(k) ? tiles.get(k)?.data : undefined);
          }
          const signature = neighbours.map(t => t?.generation ?? 0).join("/");
          if (tile.result) {
            if (signature===tile.resultKey) install(gl,tile);
            else tile.result=null;
          }
          if (signature !== tile.inkKey) {
            if (!job && !workerFailed) prepare(tile,neighbours,z,signature);
            showContours=false;
          }
        }
        gl.activeTexture(gl.TEXTURE0);
        if (!tile.texture) {
          tile.texture = texture(gl, gl.TEXTURE0, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, size, size, 0, gl.RG, gl.FLOAT, tile.data.samples);
        } else gl.bindTexture(gl.TEXTURE_2D, tile.texture);
        bindShore(gl, tile, resolution, settled);
        gl.uniform4f(rect, (x-left)*side*2/w-1, 1-(y-top)*side*2/h,
          (x+1-left)*side*2/w-1, 1-(y+1-top)*side*2/h);
        gl.uniform1i(pass,0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (showContours && tile.count) {
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D,tile.source);
          gl.uniform1i(pass,1);
          gl.activeTexture(gl.TEXTURE4);
          for (const batch of tile.batches) {
            gl.bindTexture(gl.TEXTURE_2D,batch.mesh);
            gl.drawArrays(gl.TRIANGLES,0,batch.count*6);
          }
        }
        if (showContours && tile.ink) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D,tile.ink);
          gl.uniform1i(pass,2);
          gl.uniform4fv(labelLoops,tile.labelLoops);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        }
      }
      gl.bindVertexArray(null);
    },
    onRemove(_, gl) {
      worker?.terminate();
      worker=null; job=null; workerFailed=false; sent.clear();
      for (const tile of tiles.values()) release(gl, tile);
      tiles.clear();
      lastFit = undefined;
      coverage = { keys: new Set(), loaded: false };
      clearTimeout(fitTimer);
      fitTimer = undefined;
      band.observe(Infinity, -Infinity, false);
      gl.deleteProgram(program);
      gl.deleteVertexArray(quad);
      gl.deleteTexture(openWater);
      shoreCanvas = null;
      statusChanged(false, false);
    },
  };
}
