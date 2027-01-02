import { SST_EDITION } from "./config.js";
import { sharedCache } from "./field-bathymetry.js";
import { publicChartCache } from "./public-chart-cache.js";
import { isoDate } from "./field-sst-calendar.js";

const width = 180, height = 90, native = 3, missing = -9999;
// One stop every 8 °C, clamped at 0 and 32.
const stops = [[25,58,189], [24,140,232], [117,216,212], [255,176,53], [213,30,41]];
const colours = Array.from({length:321}, (_, t) => {
  const i = Math.min(3, Math.floor(t / 80));
  return [...stops[i].map((c,j) => Math.round(c + (stops[i+1][j] - c) * (t / 80 - i))), 255];
});

async function decode(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const raw = await new Response(stream).arrayBuffer();
  if (raw.byteLength !== width * height * 2) throw Error("Invalid SST tile");
  return new Int16Array(raw);
}

async function load(path, signal) {
  const key = `sst:${SST_EDITION}:${path}`;
  const cached = await publicChartCache.read(key, bytes => bytes);
  signal.throwIfAborted();
  if (cached.value) {
    const header = new DataView(cached.value);
    const until = Math.min(cached.until, header.getFloat64(0));
    if (until > Date.now()) return {
      grid: await decode(cached.value.slice(9)), until, preliminary: !!header.getUint8(8),
    };
  }
  const response = await fetch(new URL(`../api/sst/${path}`, import.meta.url), {
    referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
  });
  const status = response.headers.get("X-SST-Status"), until = Number(response.headers.get("X-SST-Expires"));
  if (!response.ok || !["typical","final","preliminary"].includes(status) || !(until > Date.now()))
    throw Error(`SST unavailable (${response.status})`);
  const bytes = await response.arrayBuffer(), grid = await decode(bytes);
  signal.throwIfAborted();
  // Store expiry and provenance with the compressed payload, under one checksum.
  const entry = new Uint8Array(9 + bytes.byteLength);
  new DataView(entry.buffer).setFloat64(0, until);
  entry[8] = Number(status === "preliminary");
  entry.set(new Uint8Array(bytes), 9);
  await publicChartCache.write(key, entry.buffer, cached.epoch, Date.now());
  return { grid, until, preliminary: status === "preliminary" };
}

// NOAA rows run south to north and columns start at Greenwich.
const column = (u,n) => Math.floor((u + .5) % 1 * width * n);
const row = (v,n) => Math.floor((.5 + Math.atan(Math.sinh(Math.PI * (1 - 2*v))) / Math.PI) * height * n);

export function surfaceCell({z,x,y,u,v}) {
  return { col: column((x+u)/2**z, 2**native), r: row((y+v)/2**z, 2**native) };
}

export function surfaceTiles() {
  const cache = sharedCache(48);
  return (start, typical) => {
    const base = `v2/${typical ? "typical" : "year"}/${isoDate(start)}`;
    function get(z,x,y,signal) {
      const path = `${base}/${z}/${x}/${y}`;
      return cache.get(path, signal, s => load(path, s));
    }
    async function centre(tile, signal) {
      const {col,r} = surfaceCell(tile);
      const {grid, preliminary, until} = await get(native, Math.floor(col/width), Math.floor(r/height), signal);
      const t = grid[r%height * width + col%width];
      return { reading: t === missing ? "" : `≈${(t/10).toFixed(1)} °C`, preliminary, until };
    }
    async function paint(ctx,{z,x,y},signal) {
      const level = Math.min(native,z), n = 2**level, size = ctx.canvas.width;
      const scale = size * 2**z;
      const cols = Array.from({length:size}, (_, i) => column((x * size + i + .5) / scale, n));
      const rows = Array.from({length:size}, (_, i) => row((y * size + i + .5) / scale, n));
      // Longitude edges align at every level. A Mercator tile can span multiple latitude bands.
      const tx = Math.floor(cols[0]/width), first = Math.floor(rows.at(-1)/height);
      const bands = await Promise.all(Array.from({length:Math.floor(rows[0]/height)-first+1},
        (_,i) => get(level,tx,first+i,signal)));
      signal.throwIfAborted();
      const pixels = ctx.createImageData(size,size);
      for (let j = 0; j < size; j++) {
        const {grid} = bands[Math.floor(rows[j]/height)-first];
        const offset = rows[j]%height * width;
        for (let i = 0; i < size; i++) {
          const t = grid[offset + cols[i]%width];
          if (t !== missing) pixels.data.set(colours[Math.max(0, Math.min(320, t))], (j * size + i) * 4);
        }
      }
      ctx.putImageData(pixels, 0, 0);
    }
    return { centre, paint };
  };
}
