import { MercatorCoordinate } from "../vendor/maplibre-gl.mjs";
import { depthColours } from "./field-bathymetry.js";
import { contourImage } from "./field-contours.js";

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

function indexTile({ samples, sources }) {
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
  return { samples, sources, gridIds, blocks };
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
      out vec2 uv;
      void main() {
        uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
        gl_Position = vec4(mix(rect.xy, rect.zw, uv), 0., 1.);
      }`],
    [gl.FRAGMENT_SHADER, `precision highp float;
      uniform highp sampler2D samples;
      uniform sampler2D ink;
      uniform bool showInk;
      uniform vec2 depths;
      uniform vec3 colours[${depthColours.length}];
      in vec2 uv;
      out vec4 colour;
      void main() {
        vec2 cell = texture(samples, uv).rg;
        if (cell.y == 0.) discard;
        float t = depths.y > depths.x ? (cell.x - depths.x) / (depths.y - depths.x) : float(cell.x > depths.y);
        float pos = clamp(t, 0., 1.) * float(${depthColours.length - 1});
        int i = int(pos);
        vec3 rgb = mix(colours[i], colours[min(i+1, ${depthColours.length - 1})], fract(pos));
        if (showInk) {
          vec4 line = texture(ink, uv);
          rgb = mix(rgb, line.rgb, line.a);
        }
        colour = vec4(rgb * cell.y, cell.y);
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
  let program, rect, depths, colours, ink, showInk, generation = 0;
  let coverage = { keys: new Set(), loaded: false }, lastFit, following, fitTimer, nextFit = 0;
  function release(gl, tile) {
    tile.request.abort();
    if (tile.texture) gl.deleteTexture(tile.texture);
    if (tile.ink) gl.deleteTexture(tile.ink);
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
      rect = gl.getUniformLocation(program, "rect");
      depths = gl.getUniformLocation(program, "depths");
      colours = gl.getUniformLocation(program, "colours");
      ink = gl.getUniformLocation(program, "ink");
      showInk = gl.getUniformLocation(program, "showInk");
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
      for (const [key, tile] of tiles) if (!visible.has(key) && (tile.pending || tile.failed || tiles.size > visible.size + 12)) {
        release(gl, tile);
        tiles.delete(key);
      }
      coverage = { keys: visible, loaded: !pending && !failed };
      statusChanged(pending, failed);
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
      gl.uniform2fv(depths, band.range);
      gl.uniform3fv(colours, ramp);
      gl.activeTexture(gl.TEXTURE0);
      gl.disable(gl.CULL_FACE);
      let prepared = false;
      for (const { tile, x, y } of draw) {
        if (band.contours && settled && !prepared) {
          const neighbours = [];
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const k = keyFor(x+dx,y+dy);
            neighbours.push(visible.has(k) ? tiles.get(k)?.data : undefined);
          }
          const signature = neighbours.map(t => t?.generation ?? 0).join("/");
          if (signature !== tile.inkKey) {
            tile.inkKey = signature;
            const image = contourImage(neighbours, z);
            if (tile.ink) gl.deleteTexture(tile.ink);
            tile.ink = null;
            if (image) {
              tile.ink = texture(gl, gl.TEXTURE1, gl.LINEAR);
              gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            }
            prepared = true;
            map.triggerRepaint();
          }
        }
        const hasInk = band.contours && !!tile.ink;
        gl.uniform1i(showInk, hasInk);
        gl.uniform1i(ink, hasInk ? 1 : 0);
        if (hasInk) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, tile.ink);
        }
        gl.activeTexture(gl.TEXTURE0);
        if (!tile.texture) {
          tile.texture = texture(gl, gl.TEXTURE0, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, size, size, 0, gl.RG, gl.FLOAT, tile.data.samples);
        } else gl.bindTexture(gl.TEXTURE_2D, tile.texture);
        gl.uniform4f(rect, (x-left)*side*2/w-1, 1-(y-top)*side*2/h,
          (x+1-left)*side*2/w-1, 1-(y+1-top)*side*2/h);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    },
    onRemove(_, gl) {
      for (const tile of tiles.values()) release(gl, tile);
      tiles.clear();
      lastFit = undefined;
      coverage = { keys: new Set(), loaded: false };
      clearTimeout(fitTimer);
      fitTimer = undefined;
      band.observe(Infinity, -Infinity, false);
      gl.deleteProgram(program);
      statusChanged(false, false);
    },
  };
}
