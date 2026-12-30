import { SST_EDITION } from "./config.js";
import { sharedCache } from "./field-bathymetry.js";

const root = new URL(`../chart/sst/${SST_EDITION}/`, import.meta.url);
const width = 1440, cells = width * 720;
export const daysInMonth = month => new Date(Date.UTC(2000, month, 0)).getUTCDate();

async function asset(name, signal) {
  const response = await fetch(new URL(name, root), {
    credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw Error(`SST asset unavailable (${response.status})`);
  return response;
}

export async function colourKey(signal) {
  const rows = await (await asset("colours.json", signal)).json();
  if (rows.length !== 215 || rows[1][0] !== 0 || rows.at(-1)[0] !== 32) throw Error("Invalid SST palette");
  const values = new Map(), stops = [], colours = [];
  for (const [i, [lo, r, g, b]] of rows.entries()) {
    const hi = rows[i + 1]?.[0];
    const label = i === 0 ? `<${hi}` : !hi ? `≥${lo}` : `≈${((lo + hi) / 2).toFixed(1)}`;
    values.set(`${r},${g},${b}`, `${label} °C`);
    if (i) stops.push(`rgb(${r},${g},${b}) ${lo * 100 / 32}%`);
    for (let t = Math.ceil((lo ?? -5) * 10); t < (hi ?? 45) * 10; t++) colours[t] = [r,g,b,255];
  }
  return { values, colours, gradient: `linear-gradient(to right,${stops.join(",")})` };
}

async function grid(name, signal, length) {
  const response = await asset(name, signal);
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  if (bytes.byteLength !== length) throw Error("Invalid SST grid size");
  return { bytes, until: Infinity };
}

export function historicalSST() {
  const means = sharedCache(2), daily = sharedCache(1);
  return async (month, day, signal) => {
    const count = daysInMonth(month);
    const [mean, changes] = await Promise.all([
      means.get(month, signal, s => grid(`${month}.gz`, s, cells * 2)),
      day && daily.get(month, signal, s => grid(`${month}-days.gz`, s, cells * count)),
    ]);
    const values = new Int16Array(mean.bytes);
    if (!day) return values;
    // The first change is from the published monthly mean to day 1.
    const delta = new Int8Array(changes.bytes), result = values.slice();
    for (let i = 0; i < cells; i++) {
      let t = values[i];
      for (let d = 0; d < day; d++) t += delta[i * count + d];
      result[i] = t;
    }
    return result;
  };
}

// NOAA stores cells south to north, starting at Greenwich, not the date line.
const column = u => Math.floor((u + .5) % 1 * width);
const row = v => Math.floor(360 + Math.atan(Math.sinh(Math.PI * (1 - 2*v))) * 720 / Math.PI);

export function normalReading(grid, {z,x,y,u,v}) {
  const n = 2 ** z;
  const t = grid[row((y+v)/n) * width + column((x+u)/n)];
  return t === -9999 ? "No data" : `≈${(t/10).toFixed(1)} °C`;
}

export function paintNormals(ctx, grid, colours, {z,x,y}) {
  const size = ctx.canvas.width, pixels = ctx.createImageData(size, size);
  const scale = size * 2 ** z;
  const cols = Array.from({length:size}, (_, i) => column((x * size + i + .5) / scale));
  for (let j = 0; j < size; j++) {
    const start = row((y * size + j + .5) / scale) * width;
    for (let i = 0; i < size; i++) {
      const colour = colours[grid[start + cols[i]]];
      if (colour) pixels.data.set(colour, (j * size + i) * 4);
    }
  }
  ctx.putImageData(pixels, 0, 0);
}
