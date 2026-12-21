import { contourGrids } from "./field-bathymetry.js";

const size = 256, gutter = 2;
const weights = [.23, .27, .20, .14, .10, .06];
// Two extra XYZ levels at most. Keep a filter gutter on the output too,
// so bilinear samples on either side of a tile edge use the same slopes.
const pad = gutter + 4 * weights.length, width = size + 2 * pad;

export function hillshadeTile(neighbours, z, tileY, simulated = false) {
  const heights = new Float32Array(width * width), ids = new Int16Array(width * width);
  for (let k = 0; k < neighbours.length; k++) {
    const tile = neighbours[k];
    if (!tile) continue;
    const { samples, sources, elevations, elevationSources = sources } = tile;
    const left = (k % 3 - 1) * size + pad, top = (Math.floor(k / 3) - 1) * size + pad;
    for (let y = Math.max(0, -top); y < Math.min(size, width - top); y++) {
      for (let x = Math.max(0, -left); x < Math.min(size, width - left); x++) {
        const i = y * size + x, j = (y + top) * width + x + left;
        // A simulated shoreline is a colour boundary, not a break in the
        // underlying grid. Never differentiate lake-relative soundings here.
        if (simulated) {
          if (!Number.isFinite(elevations[i])) continue;
          heights[j] = elevations[i];
          ids[j] = elevationSources[i];
          continue;
        }
        const v = samples[2*i];
        if (!v || !samples[2*i+1] || !Number.isFinite(v)) continue;
        // Undo the zero-height offset. Keep different grids and opposite
        // sides of the measured shoreline out of each other's derivatives.
        heights[j] = v < 0 ? -1-v : -v;
        ids[j] = v < 0 ? sources[i] : -sources[i];
      }
    }
  }

  const strides = contourGrids.map(g => 2 ** Math.max(0, z - g.nativeZoom));
  const n = 2 ** z, result = new Uint8Array((size + 2 * gutter) ** 2).fill(128);
  let out = 0;
  for (let y = -gutter; y < size + gutter; y++) {
    const mercatorY = (tileY + (y + .5) / size) / n;
    const metres = 2 * Math.PI * 6378137 / (n * size * Math.cosh(Math.PI * (1 - 2 * mercatorY)));
    const scale = Math.SQRT1_2 * (z <= 5 ? 2.4 : 1) / (4 * metres);
    for (let x = -gutter; x < size + gutter; x++, out++) {
      const i = (y + pad) * width + x + pad, id = ids[i];
      if (!id) continue;
      const step = strides[Math.abs(id) - 1];
      let slope = 0;
      // Project the Sobel gradient towards the northwest at six native
      // radii. Stop at gaps even between duplicated overzoom samples.
      for (let r = 1; r <= weights.length * step; r++) {
        const d = r * width;
        if (ids[i-r] !== id || ids[i+r] !== id || ids[i-d] !== id || ids[i+d] !== id ||
            ids[i-d-r] !== id || ids[i+d+r] !== id || ids[i-d+r] !== id || ids[i+d-r] !== id) break;
        if (r % step) continue;
        slope += weights[r/step-1] / r * (heights[i+d+r] - heights[i-d-r] +
          heights[i+r] - heights[i-r] + heights[i+d] - heights[i-d]);
      }
      result[out] = 128 + Math.round(126 * Math.tanh(slope * scale * (heights[i] >= 0 ? 4.1 : 5.5)));
    }
  }
  return result;
}
