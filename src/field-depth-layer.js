import { MercatorCoordinate } from "../vendor/maplibre-gl.mjs";
import { depthColours } from "./field-bathymetry.js";

const size = 256, block = 16;

// Keep exact extrema for whole blocks. Only the clipped border blocks need a
// cell scan when the camera moves. Zero is transparent, never a depth.
function scan(samples, x0, y0, x1, y1, range) {
  for (let y = y0; y < y1; y++) {
    for (let i = (y * size + x0) * 2, end = (y * size + x1) * 2; i < end; i += 2) {
      const d = samples[i];
      if (d > 0) {
        range[0] = Math.min(range[0], d);
        range[1] = Math.max(range[1], d);
      }
    }
  }
}

function indexTile(samples) {
  const blocks = [];
  for (let y = 0; y < size; y += block) {
    for (let x = 0; x < size; x += block) {
      const range = [Infinity, -Infinity];
      scan(samples, x, y, x + block, y + block, range);
      blocks.push(range);
    }
  }
  return { samples, blocks };
}

function include(tile, x0, y0, x1, y1, range) {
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
      uniform vec2 depths;
      uniform vec3 colours[${depthColours.length}];
      in vec2 uv;
      out vec4 colour;
      void main() {
        vec2 cell = texture(samples, uv).rg;
        if (cell.y == 0.) discard;
        float t = depths.y > depths.x ? (cell.x - depths.x) / (depths.y - depths.x) : 0.;
        float pos = clamp(t, 0., 1.) * float(${depthColours.length - 1});
        int i = int(pos);
        vec3 rgb = mix(colours[i], colours[min(i+1, ${depthColours.length - 1})], fract(pos));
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

// A north-up, unpitched Mercator chart. Draw only the current XYZ level:
// parent/child placeholders would contribute extrema outside the displayed grid.
export function viewportDepthLayer(map, provider, statusChanged) {
  const tiles = new Map(), cap = provider.layers[0].maxzoom;
  const ramp = new Float32Array(depthColours.flat().map(c => c / 255));
  let program, rect, depths, colours;
  function release(gl, tile) {
    tile.request.abort();
    if (tile.texture) gl.deleteTexture(tile.texture);
  }
  function request(z, x, y) {
    const tile = { request: new AbortController(), pending: true };
    const { signal } = tile.request;
    provider.depthTile({ z, x, y }, signal).then(samples => {
      if (samples && !signal.aborted) tile.data = indexTile(samples);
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
    id: "field-viewport-depths",
    type: "custom",
    onAdd(_, gl) {
      program = programFor(gl);
      rect = gl.getUniformLocation(program, "rect");
      depths = gl.getUniformLocation(program, "depths");
      colours = gl.getUniformLocation(program, "colours");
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
      const range = [Infinity, -Infinity], visible = new Set(), draw = [];
      let pending = false, failed = false;
      if (w && h && zoom < cap) {
        for (let y = Math.floor(north / size); y < Math.ceil(south / size); y++) {
          for (let x = Math.floor(west / size); x < Math.ceil(east / size); x++) {
            const canonicalX = ((x % n) + n) % n, key = `${z}/${canonicalX}/${y}`;
            visible.add(key);
            if (!tiles.has(key)) tiles.set(key, request(z, canonicalX, y));
            const tile = tiles.get(key);
            pending ||= tile.pending;
            failed ||= !!tile.failed;
            if (!tile.data) continue;
            include(tile.data, Math.max(0, west - x * size), Math.max(0, north - y * size),
              Math.min(size, east - x * size), Math.min(size, south - y * size), range);
            draw.push({ tile, x, y });
          }
        }
      }
      for (const [key, tile] of tiles) if (!visible.has(key)) {
        release(gl, tile);
        tiles.delete(key);
      }
      statusChanged(pending, failed);
      if (!Number.isFinite(range[0])) return;

      gl.useProgram(program);
      gl.uniform2fv(depths, range);
      gl.uniform3fv(colours, ramp);
      gl.activeTexture(gl.TEXTURE0);
      gl.disable(gl.CULL_FACE);
      for (const { tile, x, y } of draw) {
        if (!tile.texture) {
          tile.texture = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tile.texture);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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
      gl.deleteProgram(program);
      statusChanged(false, false);
    },
  };
}
