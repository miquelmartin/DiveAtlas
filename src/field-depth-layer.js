import { MercatorCoordinate } from "../vendor/maplibre-gl.mjs";
import { bathymetryGrids, depthColours, paintWaterMask, seaLevelLimits, terrainStops, tileAt } from "./field-bathymetry.js";
import { contourLabels, indexContourWidth, mayHaveContours, ordinaryContourWidth } from "./field-contours.js";

const size = 256, block = 16;
// At most two export cells, each enlarged by at most two XYZ levels.
const coastPad = 8;
const adjacent = [[0,0],[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]];
const emptyContours = { segments: [], labels: [] };
const bothSurfaces = ["sea","land"];

// Keep exact extrema for whole blocks. Only the clipped border blocks need a
// cell scan when the camera moves. The first pair is depth; the optional
// second pair is elevation. Zero in the encoded grid is always missing.
function scan(samples, x0, y0, x1, y1, range) {
  for (let y = y0; y < y1; y++) {
    for (let i = (y * size + x0) * 2, end = (y * size + x1) * 2; i < end; i += 2) {
      if (!samples[i+1]) continue;
      const value = samples[i];
      if (value > 0) {
        range[0] = Math.min(range[0], value);
        range[1] = Math.max(range[1], value);
      } else if (range.length === 4 && value < 0) {
        range[2] = Math.min(range[2], -1-value);
        range[3] = Math.max(range[3], -1-value);
      }
    }
  }
}

function indexTile({ samples, sources, shore, inland, drySources, elevations, elevationSources }) {
  const blocks = [];
  const depthRange = [Infinity, -Infinity], landRange = [Infinity, -Infinity];
  for (let y = 0; y < size; y += block) {
    for (let x = 0; x < size; x += block) {
      const range = [Infinity, -Infinity, Infinity, -Infinity];
      scan(samples, x, y, x + block, y + block, range);
      blocks.push(range);
      depthRange[0] = Math.min(depthRange[0], range[0]);
      depthRange[1] = Math.max(depthRange[1], range[1]);
      landRange[0] = Math.min(landRange[0], range[2]);
      landRange[1] = Math.max(landRange[1], range[3]);
    }
  }
  const gridIds = new Set();
  for (let i = 0; i < sources.length; i++) {
    if (!sources[i] || !samples[2*i+1]) continue;
    gridIds.add(samples[2*i] < 0 ? -sources[i] : sources[i]);
  }
  return { samples, sources, shore, inland, drySources, elevations, elevationSources, gridIds, blocks, depthRange, landRange };
}

// Only already-loaded neighbours supply the gutter. An absent tile, invalid
// mask bit or different grid must never provide an estimated colour.
function coastalCells(neighbours, z) {
  const width = size + 2 * coastPad, cells = new Float32Array(width * width * 2);
  // Positive tags identify measured grids; negative tags carry the dry
  // grid's ID and export-cell width (1, 2 or 4 chart cells). Zero is missing.
  const dryTags = bathymetryGrids.map((g,i) => -((i+1)*8 + 2**(z-g.nativeZoom)));
  neighbours.forEach((data,k) => {
    if (!data) return;
    const [dx,dy] = adjacent[k], ox = dx*size+coastPad, oy = dy*size+coastPad;
    for (let y=Math.max(0,-oy); y<Math.min(size,width-oy); y++)
      for (let x=Math.max(0,-ox); x<Math.min(size,width-ox); x++) {
        const i=y*size+x, j=((y+oy)*width+x+ox)*2;
        cells[j] = data.samples[i*2];
        const dry = data.drySources?.[i];
        cells[j+1] = dry ? dryTags[dry-1] : cells[j] > 0 ? data.sources[i] : 0;
      }
  });
  return cells;
}

function includeVisible(tile, x0, y0, x1, y1, range, level = 0) {
  // The present-day block index cannot tell which cells have crossed the
  // new waterline. Scan only the visible grid when simulation fit is on.
  if (level) {
    for (let y = y0; y < y1; y++) {
      for (let i = y * size + x0; i < y * size + x1; i++) {
        const height = tile.elevations[i] - level;
        if (!Number.isFinite(height)) continue;
        if (height < 0 || level === seaLevelLimits.max) {
          const depth = Math.max(0, -height);
          range[0] = Math.min(range[0], depth);
          range[1] = Math.max(range[1], depth);
        } else {
          range[2] = Math.min(range[2], height);
          range[3] = Math.max(range[3], height);
        }
      }
    }
    return;
  }
  for (let y = y0 - y0 % block; y < y1; y += block) {
    for (let x = x0 - x0 % block; x < x1; x += block) {
      if (x >= x0 && x + block <= x1 && y >= y0 && y + block <= y1) {
        const [lo, hi, bottom, top] = tile.blocks[(y / block) * (size / block) + x / block];
        range[0] = Math.min(range[0], lo);
        range[1] = Math.max(range[1], hi);
        if (range.length === 4) {
          range[2] = Math.min(range[2], bottom);
          range[3] = Math.max(range[3], top);
        }
      } else {
        scan(tile.samples, Math.max(x, x0), Math.max(y, y0),
          Math.min(x + block, x1), Math.min(y + block, y1), range);
      }
    }
  }
}

// Unlike the colour fit, the point itself (the cell centre) must be on screen.
// Retain the unwrapped tile x so the pointer lands in the visible world copy.
function visibleExtrema(draw, left, top, side, width, height) {
  const west = Math.ceil(left*size-.5), east = Math.ceil((left+width/side)*size-.5);
  const north = Math.ceil(top*size-.5), south = Math.ceil((top+height/side)*size-.5);
  let high = -Infinity, low = Infinity, highest, lowest;
  for (const { tile, x, y } of draw) {
    const { samples, sources, blocks } = tile.data;
    const x0 = Math.max(0,west-x*size), y0 = Math.max(0,north-y*size);
    const x1 = Math.min(size,east-x*size), y1 = Math.min(size,south-y*size);
    for (let by = y0-y0%block; by < y1; by += block) {
      for (let bx = x0-x0%block; bx < x1; bx += block) {
        const [shallow,deep,bottom,peak] = blocks[by/block*(size/block)+bx/block];
        if (Math.max(peak,-shallow) <= high && Math.min(bottom,-deep) >= low) continue;
        for (let row = Math.max(y0,by); row < Math.min(y1,by+block); row++) {
          for (let col = Math.max(x0,bx); col < Math.min(x1,bx+block); col++) {
            const k = row*size+col, encoded = samples[2*k];
            if (!sources[k] || !encoded || !samples[2*k+1]) continue;
            const value = encoded < 0 ? -1-encoded : -encoded;
            if (value <= high && value >= low) continue;
            const point = { value, x:(x+(col+.5)/size-left)*side, y:(y+(row+.5)/size-top)*side };
            if (value > high) { high = value; highest = point; }
            if (value < low) { low = value; lowest = point; }
          }
        }
      }
    }
  }
  return !highest ? [] : high === low ? [highest] : [highest,lowest];
}

function programFor(gl, shaders) {
  const program = gl.createProgram();
  for (const [type, source] of shaders) {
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

function depthProgram(gl) {
  return programFor(gl, [
    [gl.VERTEX_SHADER, `uniform vec4 rect;
      uniform highp int pass;
      uniform float cssScale, pixel, maxStrokeWidth;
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
          style.y = min(style.y, maxStrokeWidth);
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
      precision highp int;
      uniform highp sampler2D samples;
      uniform highp sampler2D shoreline;
      uniform highp sampler2D estimates;
      uniform highp sampler2D relief;
      uniform bool shaded;
      uniform sampler2D ink;
      uniform sampler2D sources;
      uniform highp int pass;
      uniform float pixel, cssScale, maxStrokeWidth;
      uniform vec2 shoreMap;
      uniform int estimateSize;
      uniform vec4 labelLoops;
      uniform vec2 depths;
      uniform vec3 colours[${depthColours.length}];
      uniform vec2 heights;
      uniform float seaLevel;
      uniform highp sampler2D elevations;
      uniform vec4 ramp[${terrainStops.length}];
      in vec2 uv;
      in vec2 offset;
      flat in vec2 delta;
      flat in vec4 stroke;
      out vec4 colour;
      const vec3 luma = vec3(.2126,.7152,.0722);
      vec4 lighting() {
        if (!shaded) return vec4(0.);
        float width = float(textureSize(relief,0).x);
        vec2 at = (uv*256. + .5*(width-256.))/width;
        float light = (texture(relief,at).r*255.-128.)/126.;
        return light < 0. ? vec4(.045,.105,.145,-.285*light)
                          : vec4(1.,.985,.91,.245*light);
      }
      float ringOpacity(float diameter, float width) {
        return diameter == 0. ? 1. : smoothstep(2.,6.,diameter*cssScale-width);
      }
      vec3 water(float depth) {
        float t = depths.y > depths.x ? (depth - depths.x) / (depths.y - depths.x) : float(depth > depths.y);
        t = clamp(t, 0., 1.);
        float pos = t * float(${depthColours.length - 1});
        int i = int(pos);
        return mix(colours[i], colours[min(i+1, ${depthColours.length - 1})], fract(pos));
      }
      vec3 ground(float height) {
        float ratio = heights.y > heights.x ? clamp((height-heights.x)/(heights.y-heights.x),0.,1.) : float(height > heights.y);
        height = ratio * ramp[${terrainStops.length-1}].x;
        vec4 a = ramp[0];
        for (int i=1; i<${terrainStops.length}; i++) {
          vec4 b = ramp[i];
          if (height <= b.x) return mix(a.yzw,b.yzw,(height-a.x)/(b.x-a.x));
          a = b;
        }
        return a.yzw;
      }
      // Walk one mask texel at a time: a land edge ends the ray before a
      // second bay or island can donate colour. Positive distance hits a
      // measured cell; negative hits shore; zero means unknown/out of reach.
      vec3 coastalHit(vec2 dir, vec2 cell, vec2 maskUV, float wet, float tag, float steps) {
        float width = float(textureSize(shoreline,0).x);
        float stepSize = 256./(width*shoreMap.x);
        for (int i=1;i<=32;i++) {
          float d = float(i)*stepSize;
          if (float(i) > steps) break;
          float nextWet = texture(shoreline,maskUV + dir*(float(i)/width)).r;
          if (nextWet == 0. || nextWet < wet-0.002) return vec3(-float(i),0.,0.);
          wet = nextWet;
          vec2 target = floor(cell+dir*d);
          vec2 next = texelFetch(samples,ivec2(target)+ivec2(${coastPad}),0).rg;
          if (next.y == floor(-tag/8.)) return vec3(float(i),target-floor(cell));
          if (next.y != tag) break;
        }
        return vec3(0.);
      }
      vec2 coastEstimate(vec2 cell, vec2 maskUV, float wet, float tag) {
        const vec2 rays[8] = vec2[8](vec2(1,0),vec2(-1,0),vec2(0,1),vec2(0,-1),
          vec2(.707107),vec2(-.707107),vec2(.707107,-.707107),vec2(-.707107,.707107));
        float steps = floor(2.*mod(-tag,8.)*float(textureSize(shoreline,0).x)*shoreMap.x/256.+.0001);
        float shore = 1e4;
        vec3 donor = vec3(1e4,0.,0.);
        for (int k=0;k<8;k++) {
          vec3 hit = coastalHit(rays[k],cell,maskUV,wet,tag,min(steps,max(shore,donor.x)));
          if (hit.x < 0.) shore=min(shore,-hit.x);
          else if (hit.x > 0. && hit.x < donor.x) donor=hit;
        }
        if (shore+donor.x >= steps) return vec2(0.);
        // Nine bits hold the donor offset in a 17x17 neighbourhood. The
        // remaining seven fade the outer limit into the ordinary sea colour.
        int alpha = int(round(127.*(1.-smoothstep(.75*steps,steps,shore+donor.x))));
        ivec2 offset = ivec2(donor.yz)+ivec2(8);
        int code = (alpha<<9) + 17*offset.y+offset.x;
        return vec2(code & 255,code>>8)/255.;
      }
      void main() {
        int pad = (textureSize(samples,0).x-256)/2;
        vec2 cell = pass == 3 ? gl_FragCoord.xy*256./float(estimateSize) : uv*256.;
        vec2 sampleData = texelFetch(samples,clamp(ivec2(cell),ivec2(0),ivec2(255))+pad,0).rg;
        vec2 maskUV = uv*shoreMap.x+shoreMap.y;
        vec2 mask = texture(shoreline,maskUV).rg;
        float wet = mask.r, depth = sampleData.x;
        if (pass == 3) {
          vec2 packedOffset = vec2(0.);
          if (wet > 0. && sampleData.y < 0.) packedOffset = coastEstimate(cell,maskUV,wet,sampleData.y);
          colour = vec4(packedOffset,0.,1.);
          return;
        }
        // Only the simulated fill bypasses today's water masks. Contours and
        // their labels still belong to the original surface and datum.
        bool land = wet == 0.;
        if (seaLevel != 0. && (pass == 0 || pass == 4)) wet = 1.;
        else if (land) {
          if (depth >= 0. || mask.g > 0.) discard;
          wet = 1.;
        } else if (depth <= 0.) {
          if (pass != 0 || pad == 0 || sampleData.y >= 0.) discard;
          int factor = textureSize(estimates,0).x/256;
          ivec2 base = clamp(ivec2(cell),ivec2(0),ivec2(255));
          ivec2 at = base*factor+min(ivec2(fract(cell)*float(factor)),ivec2(factor-1));
          ivec2 bytes = ivec2(round(texelFetch(estimates,at,0).rg*255.));
          int code = bytes.x+(bytes.y<<8), alpha = code>>9;
          if (alpha == 0) discard;
          int index = code & 511;
          vec2 donor = texelFetch(samples,base+ivec2(index%17,index/17),0).rg;
          if (donor.y != floor(-sampleData.y/8.)) discard;
          depth = donor.x;
          wet *= float(alpha)/127.;
        }
        if (pass == 2) {
          // Each label is confined to its own half of the two-anchor texture.
          vec2 ring = uv.x+uv.y < 1. ? labelLoops.xy : labelLoops.zw;
          if ((ring.y < 0.) != land) discard;
          colour = texture(ink,uv) * (wet*ringOpacity(ring.x,min(abs(ring.y),maxStrokeWidth)));
          return;
        }
        float height = land ? -1.-depth : -depth;
        bool exposed = land;
        if (seaLevel != 0.) {
          height = texelFetch(elevations,clamp(ivec2(cell),ivec2(0),ivec2(255)),0).r - seaLevel;
          if (isnan(height)) discard;
          exposed = height >= 0. && seaLevel != ${seaLevelLimits.max}.;
        }
        if (pass == 4) {
          vec4 light = lighting();
          colour = vec4(light.rgb,1.) * (wet*light.a);
          return;
        }
        vec3 fill = exposed ? ground(height) : water(-height);
        if (pass == 1) {
          if (round(texture(sources,uv).r*255.) != (land ? -stroke.z : stroke.z)) discard;
          float u = clamp(dot(offset,delta)/max(dot(delta,delta),1e-14),0.,1.);
          float distance = length(offset-u*delta);
          float alpha = clamp(.5+(stroke.y*.5-distance)/pixel,0.,1.) * wet * ringOpacity(stroke.w,stroke.y);
          if (exposed) {
            vec3 line = mix(fill,vec3(.32,.20,.12),.42);
            colour = vec4(line*alpha,alpha);
            return;
          }
          // Choose the lighter or darker contour ink by post-blend contrast
          // against this fragment's current depth fill. In near ties, anchor to
          // the contour sample's own fill luma so neighbouring middle tones
          // keep a stable polarity instead of flickering between both inks.
          const vec3 darkInk = vec3(33.,84.,97.) / 255.;
          const vec3 lightInk = vec3(201.,230.,214.) / 255.;
          const float baseOpacity = .30;
          float darkContrast = abs(dot(mix(fill,darkInk,baseOpacity)-fill,luma));
          float lightContrast = abs(dot(mix(fill,lightInk,baseOpacity)-fill,luma));
          float fillLuma = dot(fill,luma), sampleLuma = seaLevel == 0. ? dot(water(stroke.x),luma) : fillLuma;
          float chooseLight = fillLuma <= .44 ? 1. : fillLuma >= .56 ? 0. : float(sampleLuma < .5);
          float preferredContrast = mix(darkContrast, lightContrast, chooseLight);
          float alternateContrast = mix(lightContrast, darkContrast, chooseLight);
          // Keep the intended dark-on-pale / light-on-dark polarity unless the
          // opposite blend has substantially better contrast at this fragment.
          if (alternateContrast > preferredContrast + .05) chooseLight = 1. - chooseLight;
          vec3 ink = mix(darkInk, lightInk, chooseLight);
          float chosenContrast = mix(darkContrast, lightContrast, chooseLight);
          float opacity = baseOpacity + clamp((.11 - chosenContrast) * 2.2, 0., .2);
          vec3 line = mix(fill, ink, opacity);
          colour = vec4(line*alpha,alpha);
        } else {
          // A display-only coastal estimate isn't a measured slope.
          if (shaded && (seaLevel != 0. || land || sampleData.x > 0.)) {
            vec4 light = lighting();
            fill = mix(fill,light.rgb,light.a);
          }
          colour = vec4(fill*wet,wet);
        }
      }`],
  ]);
}

function imageProgram(gl) {
  return programFor(gl, [
    [gl.VERTEX_SHADER, `uniform vec4 rect;
      out vec2 uv;
      void main() {
        uv = vec2(gl_VertexID & 1,gl_VertexID >> 1);
        gl_Position = vec4(mix(rect.xy,rect.zw,uv),0.,1.);
      }`],
    [gl.FRAGMENT_SHADER, `precision highp float;
      uniform sampler2D image;
      in vec2 uv;
      out vec4 colour;
      void main() { colour = texture(image,uv); }`],
  ]);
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
export function viewportDepthLayer(map, provider, band, markers, statusChanged, initialView) {
  const tiles = new Map(), cap = provider.layers[0].maxzoom;
  let lastExtrema;
  const ramp = new Float32Array(depthColours.flat().map(c => c / 255));
  let openWater, dryLand, shoreCanvas, maxTextureSize, shoreMap, estimateFrame, estimateSize;
  let shaded;
  let panFrame, panProgram, panRect, panCacheFailed = false;
  const transparent = new Float32Array(4);
  let program, quad, rect, depths, heights, seaLevel, landRamp, colours, pass, cssScale, pixel, maxStrokeWidth, labelLoops, generation = 0;
  let worker, job, reliefJob, workerFailed = false;
  const sent = new Set();
  let coverage = { keys: new Set(), loaded: false }, lastFit, following, fittingLand, fitTimer, nextFit = 0;
  function bindShore(gl, tile, resolution, settled, neighbours) {
    gl.activeTexture(gl.TEXTURE3);
    const { shore, inland } = tile.data;
    if (!neighbours && (shore === true || (!shore && !inland))) {
      gl.bindTexture(gl.TEXTURE_2D, shore ? openWater : dryLand);
      gl.uniform2f(shoreMap,1,0);
      return;
    }
    if (!tile.shoreTexture) tile.shoreTexture = texture(gl, gl.TEXTURE3, gl.LINEAR);
    else gl.bindTexture(gl.TEXTURE_2D, tile.shoreTexture);
    // Reuse during a gesture; rasterize at the final drawing-buffer scale
    // once it settles. A pan at constant scale needs no redraw or upload.
    if (tile.shoreSize && (!settled || tile.shoreSize === resolution)) {
      gl.uniform2f(shoreMap,tile.shoreScale,tile.shoreOffset);
      return;
    }
    const pad = neighbours ? Math.ceil(resolution*coastPad/size) : 0, width = resolution+2*pad;
    shoreCanvas ??= document.createElement("canvas");
    if (shoreCanvas.width !== width || shoreCanvas.height !== width)
      shoreCanvas.width = shoreCanvas.height = width;
    const ctx = shoreCanvas.getContext("2d", { alpha: false });
    ctx.resetTransform();
    // Unknown neighbours aren't a coastline. Their numeric gutter is empty.
    ctx.fillStyle = "white";
    ctx.fillRect(0,0,width,width);
    (neighbours ?? [tile.data]).forEach((data,k) => {
      if (!data || data.shore === true) return;
      const [dx,dy] = adjacent[k];
      ctx.save();
      ctx.setTransform(resolution/size,0,0,resolution/size,pad+dx*resolution,pad+dy*resolution);
      ctx.beginPath();
      ctx.rect(0,0,size,size);
      ctx.clip();
      paintWaterMask(ctx, data.shore, data.inland);
      ctx.restore();
    });
    gl.texImage2D(gl.TEXTURE_2D,0,inland ? gl.RG8 : gl.R8,inland ? gl.RG : gl.RED,gl.UNSIGNED_BYTE,shoreCanvas);
    tile.shoreSize = resolution;
    tile.shoreScale = resolution/width;
    tile.shoreOffset = pad/width;
    gl.uniform2f(shoreMap,tile.shoreScale,tile.shoreOffset);
    // Keep cached texels inside a single data cell even at fractional zoom.
    if (neighbours) bakeEstimates(gl,tile,size*Math.min(Math.ceil(resolution/size),Math.floor(maxTextureSize/size)));
  }
  // Cache donor offsets, not colours: pans and changes of depth band need
  // just one lookup. The coast/validity search runs only on a changed tile.
  function bakeEstimates(gl,tile,resolution) {
    gl.activeTexture(gl.TEXTURE5);
    if (!tile.estimates) tile.estimates = texture(gl,gl.TEXTURE5,gl.NEAREST);
    else gl.bindTexture(gl.TEXTURE_2D,tile.estimates);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RG8,resolution,resolution,0,gl.RG,gl.UNSIGNED_BYTE,null);
    gl.bindTexture(gl.TEXTURE_2D,openWater); // never sample the attached target
    const previous = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), viewport = gl.getParameter(gl.VIEWPORT);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    const dither = gl.isEnabled(gl.DITHER);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,estimateFrame);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tile.estimates,0);
    gl.disable(gl.BLEND);
    if (dither) gl.disable(gl.DITHER);
    if (scissor) gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0,0,resolution,resolution);
    gl.uniform4f(rect,-1,-1,1,1);
    gl.uniform1i(estimateSize,resolution);
    gl.uniform1i(pass,3);
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,null,0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,previous);
    gl.viewport(...viewport);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    if (dither) gl.enable(gl.DITHER);
    gl.enable(gl.BLEND);
  }
  function release(gl, tile) {
    tile.request.abort();
    if (tile.panImage) gl.deleteTexture(tile.panImage);
    if (tile.texture) gl.deleteTexture(tile.texture);
    if (tile.elevations) gl.deleteTexture(tile.elevations);
    if (tile.shoreTexture) gl.deleteTexture(tile.shoreTexture);
    if (tile.estimates) gl.deleteTexture(tile.estimates);
    if (tile.relief) gl.deleteTexture(tile.relief);
    if (tile.ink) gl.deleteTexture(tile.ink);
    if (tile.source) gl.deleteTexture(tile.source);
    for (const surface of bothSurfaces)
      for (const batch of tile[surface]?.batches ?? []) gl.deleteTexture(batch.mesh);
    if (tile.data && sent.delete(tile.data.generation)) worker?.postMessage({drop:tile.data.generation});
  }
  function drawTile(gl, tile, showContours) {
    gl.uniform1i(pass,0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (showContours) drawContours(gl,tile);
  }
  function drawContours(gl, tile) {
    if (tile.source) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D,tile.source);
      gl.uniform1i(pass,1);
      gl.activeTexture(gl.TEXTURE4);
      for (const surface of bothSurfaces)
        for (const batch of tile[surface]?.batches ?? []) {
          gl.bindTexture(gl.TEXTURE_2D,batch.mesh);
          gl.drawArrays(gl.TRIANGLES,0,batch.count*6);
        }
    }
    if (tile.ink) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D,tile.ink);
      gl.uniform1i(pass,2);
      gl.uniform4fv(labelLoops,tile.labelLoops);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    }
  }
  function paintPanImage(gl, tile, resolution, showContours, key) {
    if (tile.panKey === key) return true;
    panFrame ??= gl.createFramebuffer();
    if (!panFrame) {
      console.warn("Bathymetry pan framebuffer unavailable; drawing tiles directly");
      panCacheFailed = true;
      return false;
    }
    gl.activeTexture(gl.TEXTURE1);
    if (!tile.panImage) tile.panImage = texture(gl,gl.TEXTURE1,gl.LINEAR);
    else gl.bindTexture(gl.TEXTURE_2D,tile.panImage);
    if (tile.panSize !== resolution) {
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,resolution,resolution,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      tile.panSize = resolution;
    }
    gl.bindTexture(gl.TEXTURE_2D,openWater);
    const previous = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), viewport = gl.getParameter(gl.VIEWPORT);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,panFrame);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tile.panImage,0);
    const complete = gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (complete) {
      if (scissor) gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0,0,resolution,resolution);
      gl.clearBufferfv(gl.COLOR,0,transparent);
      // Texture row zero is the north edge, just as on the tile's source textures.
      gl.uniform4f(rect,-1,-1,1,1);
      drawTile(gl,tile,showContours);
      tile.panKey = key;
      gl.viewport(...viewport);
      if (scissor) gl.enable(gl.SCISSOR_TEST);
    } else {
      console.warn("Bathymetry pan image unavailable; drawing tiles directly");
      panCacheFailed = true;
    }
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,null,0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,previous);
    return complete;
  }
  function submit(task, neighbours) {
    if (!worker) {
      worker = new Worker(new URL("./field-contour-worker.js",import.meta.url),{type:"module"});
      worker.onmessage = ({data}) => {
        if (data.relief) {
          reliefJob.forEach(({tile,key},i) => {
            if (!tile.request.signal.aborted) tile.pendingRelief = {key,image:data.relief[i]};
          });
          reliefJob = null;
        } else {
          if (!job.tile.request.signal.aborted) {
            job.tile.result = data;
            job.tile.resultKeys = job.keys;
          }
          job = null;
        }
        map.triggerRepaint();
      };
      worker.onerror = event => {
        console.warn("Bathymetry contours and hillshading:",event.message);
        worker.terminate();
        worker = null;
        sent.clear();
        workerFailed = true;
        job = reliefJob = null;
        map.triggerRepaint();
      };
    }
    const inputs = [];
    for (const data of neighbours) if (data && !sent.has(data.generation)) {
      const {generation,samples,sources,gridIds,elevations,elevationSources}=data;
      inputs.push({generation,samples,sources,gridIds,elevations,elevationSources}); sent.add(generation);
    }
    worker.postMessage({...task,inputs});
  }
  function installRelief(gl, tile, key, simulated) {
    const result = tile.pendingRelief;
    tile.pendingRelief = null;
    if (tile.reliefKey === key) return true;
    if (result?.key !== key) return false;
    const width = Math.sqrt(result.image.length);
    if (!tile.relief) tile.relief = texture(gl,gl.TEXTURE7,gl.LINEAR);
    else {
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D,tile.relief);
    }
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,width,width,0,gl.RED,gl.UNSIGNED_BYTE,result.image);
    tile.reliefKey = key;
    tile.simulatedRelief = simulated;
    return true;
  }
  function install(gl, tile, surface, key, {segments,labels}) {
    const total=segments.length/8, batches=[];
    for (const batch of tile[surface]?.batches ?? []) gl.deleteTexture(batch.mesh);
    tile[surface]={key,batches,labels};
    if (total) {
      if (!tile.source) {
        tile.source=texture(gl,gl.TEXTURE2,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,size,size,0,gl.RED,gl.UNSIGNED_BYTE,tile.data.sources);
      }
      // Draw a contiguous triangle list rather than one GPU instance for each
      // tiny span. Keep just two float texels per span, not six vertex copies.
      const width=Math.min(1024,maxTextureSize,2*total);
      for (let first=0;first<total;) {
        const count=Math.min(total-first,width*maxTextureSize/2);
        const mesh=texture(gl,gl.TEXTURE4,gl.NEAREST), rows=Math.floor(count*2/width), tail=count*2%width;
        gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,width,rows+Number(!!tail));
        if (rows) gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,rows,gl.RGBA,gl.FLOAT,segments,first*8);
        if (tail) gl.texSubImage2D(gl.TEXTURE_2D,0,0,rows,tail,1,gl.RGBA,gl.FLOAT,segments,first*8+rows*width*4);
        batches.push({mesh,count});
        first+=count;
      }
    }
    tile.panKey = undefined;
  }
  function updateLabels(gl,tile,labelScale) {
    // Share the two anchors and one ink texture. Preserve marine labels when
    // a terrain contour would otherwise replace one at the same anchor.
    const labels = [...(tile.sea?.labels ?? [])];
    for (const label of tile.land?.labels ?? [])
      if (!labels.some(l => (l.x+l.y<size) === (label.x+label.y<size))) labels.push(label);
    if (tile.ink) gl.deleteTexture(tile.ink);
    tile.ink=null;
    const image=contourLabels(labels,labelScale);
    tile.labelScale = labelScale;
    if (image) {
      tile.labelLoops=new Float32Array(4);
      for (const {x,y,diameter,width,land} of labels)
        tile.labelLoops.set([diameter,land ? -width : width],x+y<size?0:2);
      tile.ink=texture(gl,gl.TEXTURE1,gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    }
  }
  function request(z, x, y) {
    const tile = { request: new AbortController(), pending: true };
    const { signal } = tile.request;
    provider.depthTile({ z, x, y }, signal, () => {
      tile.inland = true;
      return true;
    }).then(samples => {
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
  function reportOpening(state) {
    if (state && initialView(state)) initialView = null;
  }
  // The optional raster sits between the chart colours and this frame's ink.
  // Reuse the same grid, textures and screen rectangles; never resample a tile.
  const overlays = [];
  const inkLayer = {
    id: "field-chart-ink",
    type: "custom",
    render(gl) {
      if (!overlays.length) return;
      gl.useProgram(program);
      gl.bindVertexArray(quad);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      for (const { tile, bounds, relief } of overlays) {
        gl.uniform4fv(rect,bounds);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D,tile.texture);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D,tile.shoreTexture ?? (tile.data.shore ? openWater : dryLand));
        gl.uniform2f(shoreMap,tile.shoreScale ?? 1,tile.shoreOffset ?? 0);
        gl.activeTexture(gl.TEXTURE6);
        gl.bindTexture(gl.TEXTURE_2D,tile.elevations ?? dryLand);
        if (relief) {
          gl.activeTexture(gl.TEXTURE7);
          gl.bindTexture(gl.TEXTURE_2D,tile.relief);
          gl.uniform1i(shaded,true);
          gl.uniform1i(pass,4);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        }
        if (band.contours) drawContours(gl,tile);
      }
      gl.bindVertexArray(null);
      overlays.length = 0;
    },
  };
  return {
    id: "field-bathymetry",
    type: "custom",
    inkLayer,
    getCoverage: () => coverage,
    depthAt(lng, lat) {
      const {z,x,y,u,v} = tileAt(lng, lat, Math.round(map.getZoom()));
      const key = `${z}/${x}/${y}`;
      if (!coverage.keys.has(key)) return;
      const samples = tiles.get(key)?.data?.samples;
      const i = 2 * (Math.floor(v*size)*size + Math.floor(u*size));
      if (samples?.[i] > 0 && samples[i+1]) return samples[i];
    },
    onAdd(_, gl) {
      program = depthProgram(gl);
      gl.useProgram(program);
      rect = gl.getUniformLocation(program, "rect");
      depths = gl.getUniformLocation(program, "depths");
      heights = gl.getUniformLocation(program, "heights");
      seaLevel = gl.getUniformLocation(program, "seaLevel");
      landRamp = gl.getUniformLocation(program, "ramp");
      colours = gl.getUniformLocation(program, "colours");
      pass = gl.getUniformLocation(program, "pass");
      cssScale = gl.getUniformLocation(program, "cssScale");
      pixel = gl.getUniformLocation(program, "pixel");
      maxStrokeWidth = gl.getUniformLocation(program, "maxStrokeWidth");
      labelLoops = gl.getUniformLocation(program, "labelLoops");
      shoreMap = gl.getUniformLocation(program, "shoreMap");
      estimateSize = gl.getUniformLocation(program, "estimateSize");
      gl.uniform1i(gl.getUniformLocation(program,"samples"),0);
      gl.uniform1i(gl.getUniformLocation(program,"shoreline"),3);
      gl.uniform1i(gl.getUniformLocation(program,"estimates"),5);
      gl.uniform1i(gl.getUniformLocation(program,"elevations"),6);
      gl.uniform1i(gl.getUniformLocation(program,"relief"),7);
      shaded = gl.getUniformLocation(program,"shaded");
      gl.uniform1i(gl.getUniformLocation(program,"ink"),1);
      gl.uniform1i(gl.getUniformLocation(program,"sources"),2);
      gl.uniform1i(gl.getUniformLocation(program,"segments"),4);

      panProgram = imageProgram(gl);
      panRect = gl.getUniformLocation(panProgram,"rect");
      gl.useProgram(panProgram);
      gl.uniform1i(gl.getUniformLocation(panProgram,"image"),1);
      maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      estimateFrame = gl.createFramebuffer();
      openWater = texture(gl, gl.TEXTURE3, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,1,1,0,gl.RED,gl.UNSIGNED_BYTE,Uint8Array.of(255));
      dryLand = texture(gl, gl.TEXTURE3, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,1,1,0,gl.RED,gl.UNSIGNED_BYTE,Uint8Array.of(0));
      quad=gl.createVertexArray();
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
      let pending = false, failed = false, inlandFailed = false;
      if (w && h && zoom < cap) {
        for (let y = Math.floor(north / size); y < Math.ceil(south / size); y++) {
          for (let x = Math.floor(west / size); x < Math.ceil(east / size); x++) {
            const canonicalX = ((x % n) + n) % n, key = keyFor(x,y);
            visible.add(key);
            let tile = tiles.get(key);
            if (!tile) {
              tile = request(z, canonicalX, y);
              tiles.set(key, tile);
            }
            pending ||= tile.pending;
            if (tile.inland) inlandFailed ||= !!tile.failed;
            else failed ||= !!tile.failed;
            if (!tile.data) continue;
            draw.push({ tile, x, y });
          }
        }
      }
      // Retain a small set of finished tiles so a short pan/zoom revisit can
      // reuse its grid and textures. Obsolete downloads are cancelled at once.
      for (const [key, tile] of tiles) if (!visible.has(key)) {
        if (tile.panImage) {
          gl.deleteTexture(tile.panImage);
          tile.panImage = null;
          tile.panKey = tile.panSize = undefined;
        }
        if (tile.pending || tile.failed || tiles.size > visible.size + 12) {
          release(gl, tile);
          tiles.delete(key);
        } else if (tile.shoreTexture) {
          // Don't retain screen-sized masks for offscreen tiles.
          gl.deleteTexture(tile.shoreTexture);
          tile.shoreTexture = null;
          tile.shoreSize = 0;
          if (tile.estimates) gl.deleteTexture(tile.estimates);
          tile.estimates = null;
        }
      }
      coverage = { keys: visible, loaded: !pending && !failed && !inlandFailed };
      const view = markers.enabled && settled && w && h ? `${zoom}:${left}:${top}:${w}:${h}` : null;
      const markerKey = view && `${view}:${generation}`;
      if (lastExtrema !== markerKey) {
        markers.show(view ? visibleExtrema(draw,left,top,side,w,h) : [], view);
        lastExtrema = markerKey;
      }
      let openingState;
      if (initialView && w && h) {
        // A sliver along the viewport edge isn't an opening view. Prefer visible
        // water in the middle half, or the full extent once all tiles settle.
        const range = [Infinity, -Infinity];
        const dx = pending ? Math.floor((east-west)/4) : 0, dy = pending ? Math.floor((south-north)/4) : 0;
        for (const { tile, x, y } of draw) {
          const x0 = Math.max(0, west+dx-x*size), x1 = Math.min(size, east-dx-x*size);
          const y0 = Math.max(0, north+dy-y*size), y1 = Math.min(size, south-dy-y*size);
          if (x1 > x0 && y1 > y0) includeVisible(tile.data, x0, y0, x1, y1, range);
          if (Number.isFinite(range[0])) break;
        }
        openingState = Number.isFinite(range[0]) ? "depth" : pending ? "loading" : failed ? "failed" : "no-depth";
      }
      const showContours = band.contours, showRelief = band.hillshading;
      const separateInk = (showContours || showRelief) && map.getLayer(inkLayer.id);
      overlays.length = 0;
      statusChanged(pending, failed || inlandFailed || ((showContours || showRelief) && workerFailed));
      const level = band.level;
      const boundsKey = `${z}:${west}:${east}:${north}:${south}:${generation}:${pending}:${band.fittingLand}:${band.revision}`;
      if (lastFit !== boundsKey && (!level || band.following || band.fittingLand)) {
        const now = performance.now();
        if (now >= nextFit || (settled && !pending) || (band.following && !following) || (band.fittingLand && !fittingLand)) {
          clearTimeout(fitTimer);
          fitTimer = undefined;
          const range = level || band.fittingLand ? [Infinity, -Infinity, Infinity, -Infinity] : [Infinity, -Infinity];
          for (const { tile, x, y } of draw) includeVisible(tile.data,
            Math.max(0, west - x * size), Math.max(0, north - y * size),
            Math.min(size, east - x * size), Math.min(size, south - y * size), range, level);
          band.observe(range, pending);
          lastFit = boundsKey;
          nextFit = now + 100;
        } else if (fitTimer === undefined) {
          // A held drag or a slow last tile may not produce another frame.
          fitTimer = setTimeout(() => { fitTimer = undefined; map.triggerRepaint(); }, nextFit - now);
        }
      }
      following = band.following;
      fittingLand = band.fittingLand;
      if (!draw.length) {
        reportOpening(openingState);
        return;
      }

      gl.useProgram(program);
      gl.bindVertexArray(quad);
      gl.uniform2fv(depths, band.range);
      const landRange = band.landRange;
      gl.uniform2fv(heights, landRange);
      gl.uniform1f(seaLevel, level);
      gl.uniform4fv(landRamp, band.landRamp.values);
      gl.uniform3fv(colours, ramp);
      gl.activeTexture(gl.TEXTURE0);
      gl.disable(gl.CULL_FACE);
      gl.uniform1f(cssScale,side/size);
      gl.uniform1f(pixel,w/gl.drawingBufferWidth);
      // Ease in the fifth-line emphasis from camera zoom 9 to 11, even on an enlarged native grid.
      const t = Math.max(0, Math.min(1, (zoom - 9) / 2));
      gl.uniform1f(maxStrokeWidth, ordinaryContourWidth + (indexContourWidth - ordinaryContourWidth) * t*t*(3-2*t));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      const target = Math.max(1, Math.round(side * gl.drawingBufferWidth/w));
      const resolution = Math.min(maxTextureSize, target);
      const contourLabelScale = Math.max(2, Math.min(4, Math.ceil(2 * (gl.drawingBufferWidth / w) * Math.max(1, side / 512))));
      // Only cache translation at world-overview levels. Never reduce resolution
      // to fit: at most 32 MiB of RGBA across the visible canonical tiles.
      const pan = !separateInk && !settled && !map.isZooming() && z <= 1 &&
        resolution === target && (resolution*n)**2*4 <= 32*1024**2;
      // Batch the small lighting textures into a single repaint, rather
      // than revealing one tile per frame. Wrapped copies share a texture.
      const lighting = showRelief && settled && !reliefJob && !workerFailed ? new Map() : null;
      // All nonzero waterlines share the same slopes, without today's mask.
      const simulated = level !== 0;
      gl.uniform1i(shaded,false);
      for (const { tile, x, y } of draw) {
        let apron;
        if ((showContours || lighting) && settled) {
          apron = [];
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const k = keyFor(x+dx,y+dy);
            apron.push(visible.has(k) ? tiles.get(k)?.data : undefined);
          }
        }
        if (lighting) {
          const ids = apron.map(t => t?.generation), key = `${simulated}:${ids.join("/")}`;
          if (!installRelief(gl,tile,key,simulated)) lighting.set(tile,{tile,key,y,ids,apron});
        }
        if (showContours && settled) {
          const neighbours = apron;
          // Submit missing surfaces together. A newly loaded inland neighbour
          // cannot alter marine crossings, and toggles reuse both meshes.
          const keys = {}, missing = [];
          let changed = false;
          for (const surface of bothSurfaces) {
            const land = surface === "land";
            const key = keys[surface] = neighbours.map(t =>
              t && Number.isFinite((land ? t.landRange : t.depthRange)[0]) ? t.generation : 0).join("/");
            if (tile[surface]?.key === key) continue;
            const result = tile.result?.[surface];
            if (result && tile.resultKeys[surface] === key) {
              install(gl,tile,surface,key,result);
              changed = true;
            } else {
              const needed = mayHaveContours(neighbours,z,land);
              if (needed) missing.push(surface);
              if (!needed || tile[surface]?.key) {
                install(gl,tile,surface,needed ? null : key,emptyContours);
                changed = true;
              }
            }
          }
          tile.result = null;
          if (changed || tile.labelScale !== contourLabelScale) updateLabels(gl,tile,contourLabelScale);
          if (missing.length && !job && !workerFailed) {
            job = {tile,keys};
            submit({keys:neighbours.map(n=>n?.generation),z,surfaces:missing},neighbours);
          }
        }
        let neighbours;
        if (!level && tile.data.drySources) {
          const nearby = adjacent.map(([dx,dy])=>{
            const data = tiles.get(keyFor(x+dx,y+dy))?.data;
            return data?.shore ? data : undefined;
          });
          if (nearby.some(data=>data && data.shore !== true)) neighbours = nearby;
        }
        const cellsKey = neighbours?.map(data=>data?.generation ?? 0).join("/");
        gl.activeTexture(gl.TEXTURE0);
        if (!tile.texture || tile.cellsKey !== cellsKey) {
          if (!tile.texture) tile.texture = texture(gl, gl.TEXTURE0, gl.NEAREST);
          else gl.bindTexture(gl.TEXTURE_2D, tile.texture);
          const width = neighbours ? size+2*coastPad : size;
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, width, width, 0, gl.RG, gl.FLOAT,
            neighbours ? coastalCells(neighbours,z) : tile.data.samples);
          tile.cellsKey = cellsKey;
          tile.shoreSize = 0;
        } else gl.bindTexture(gl.TEXTURE_2D, tile.texture);
        gl.activeTexture(gl.TEXTURE6);
        if (level && !tile.elevations) {
          tile.elevations = texture(gl, gl.TEXTURE6, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,size,size,0,gl.RED,gl.FLOAT,tile.data.elevations);
        } else gl.bindTexture(gl.TEXTURE_2D,level ? tile.elevations : dryLand);
        if (level && !showContours) {
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D,dryLand);
        } else bindShore(gl, tile, neighbours ? Math.min(resolution,Math.floor((maxTextureSize-2)*size/(size+2*coastPad))) : resolution,
          settled, neighbours);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D,neighbours ? tile.estimates : openWater);
        if (showRelief && !separateInk) {
          gl.uniform1i(shaded,tile.simulatedRelief === simulated);
          gl.activeTexture(gl.TEXTURE7);
          gl.bindTexture(gl.TEXTURE_2D,tile.relief ?? openWater);
        }
        const cached = pan && !panCacheFailed && paintPanImage(gl,tile,resolution,showContours,
          `${zoom}:${w/gl.drawingBufferWidth}:${h/gl.drawingBufferHeight}:${tile.shoreSize}:${cellsKey}:${band.range}:${landRange}:${band.landRamp.weight}:${level}:${showContours}:${showRelief && tile.reliefKey}`);
        if (cached) gl.useProgram(panProgram);
        const x0 = (x-left)*side*2/w-1, y0 = 1-(y-top)*side*2/h;
        const x1 = (x+1-left)*side*2/w-1, y1 = 1-(y+1-top)*side*2/h;
        gl.uniform4f(cached ? panRect : rect,x0,y0,x1,y1);
        if (separateInk) overlays.push({tile,bounds:[x0,y0,x1,y1],relief:showRelief && tile.simulatedRelief === simulated});
        if (cached) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D,tile.panImage);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
          gl.useProgram(program);
        } else drawTile(gl,tile,showContours && !separateInk);
      }
      if (lighting?.size) {
        reliefJob = [...lighting.values()];
        submit({z,simulated,relief:reliefJob.map(({ids,y}) => ({keys:ids,y}))},reliefJob.flatMap(t=>t.apron));
      }
      gl.bindVertexArray(null);
      reportOpening(openingState);
    },
    onRemove(_, gl) {
      overlays.length = 0;
      worker?.terminate();
      worker=null; job=null; reliefJob=null; workerFailed=false; sent.clear();
      for (const tile of tiles.values()) release(gl, tile);
      tiles.clear();
      markers.show([]);
      lastExtrema = undefined;
      lastFit = undefined;
      coverage = { keys: new Set(), loaded: false };
      clearTimeout(fitTimer);
      fitTimer = undefined;
      band.observe([Infinity, -Infinity, Infinity, -Infinity], false);
      gl.deleteProgram(program);
      program = null;
      gl.deleteProgram(panProgram);
      gl.deleteVertexArray(quad);
      gl.deleteTexture(openWater);
      gl.deleteTexture(dryLand);
      gl.deleteFramebuffer(estimateFrame);
      if (panFrame) gl.deleteFramebuffer(panFrame);
      panFrame = null; panCacheFailed = false;
      shoreCanvas = null;
      statusChanged(false, false);
    },
  };
}
