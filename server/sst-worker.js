import { File } from "jsfive";
import { parentPort, workerData } from "node:worker_threads";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { SST_EDITION } from "../src/config.js";

const archive = "https://www.ncei.noaa.gov/data/sea-surface-temperature-optimum-interpolation/v2.1/access/avhrr/";
const mirror = "https://noaa-cdr-sea-surface-temp-optimum-interpolation-pds.s3.amazonaws.com/data/v2.1/avhrr/";
const day = 86400000, cells = 720 * 1440;

let transferred = 0;

async function daily(time) {
  const date = new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
  const path = `${date.slice(0, 6)}/oisst-avhrr-v02r01.${date}`;
  const recent = Date.now() - time < 30 * day;
  // The public mirror lags NCEI and may not have the preliminary analyses.
  const urls = recent ? [`${archive}${path}.nc`, `${archive}${path}_preliminary.nc`] :
    [`${mirror}${path}.nc`, `${archive}${path}.nc`];
  for (const url of urls) {
    let response;
    try {
      response = await fetch(url, {
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
    } catch (error) {
      if (url.startsWith(mirror)) continue;
      throw error;
    }
    if (!response.ok) {
      if (url.startsWith(mirror) || response.status === 404) continue;
      throw Error(`NOAA unavailable (${response.status})`);
    }
    const bytes = await response.arrayBuffer();
    transferred += bytes.byteLength;
    return { values: decodeAnalysis(bytes, time), preliminary: url.endsWith("_preliminary.nc") };
  }
  throw Error(`NOAA analysis missing for ${date}`);
}

export function decodeAnalysis(bytes, time) {
  const file = new File(bytes, new Date(time).toISOString());
  const sst = file.get("sst"), lat = file.get("lat").value, lon = file.get("lon").value;
  if (file.get("time").value[0] !== (time - Date.UTC(1978, 0, 1)) / day ||
      sst.shape.join(",") !== "1,1,720,1440" || sst.dtype !== "<i2" ||
      lat.length !== 720 || lon.length !== 1440 ||
      lat.some((v,i) => v !== i/4 - 89.875) || lon.some((v,i) => v !== i/4 + .125))
    throw Error("Unexpected NOAA date or grid");
  return sst.value;
}

export async function analysis(start, read = daily) {
  const sum = new Int32Array(cells);
  let next = 0, preliminary = false;
  async function accumulate() {
    while (next < 7) {
      const data = await read(start + next++ * day);
      preliminary ||= data.preliminary;
      // OISST v2.1 stores signed hundredths of °C with -999 for missing.
      for (let i = 0; i < cells; i++) {
        const t = data.values[i];
        if (t === -999) sum[i] = -99999;
        else if (!(t >= -300 && t <= 4500)) throw Error("Invalid NOAA temperature");
        else if (sum[i] !== -99999) sum[i] += t;
      }
    }
  }
  await Promise.all([accumulate(), accumulate(), accumulate()]);
  const grid = Int16Array.from(sum, t => t === -99999 ? -9999 : Math.round(t / 70));
  const history = Int16Array.from(sum, t => t === -99999 ? -9999 : Math.round(t / 7));
  return { grid, history, preliminary };
}

async function typical(start) {
  const result = new Int16Array(cells);
  const packaged = new URL("../public/", import.meta.url);
  const root = new URL(`chart/sst/${SST_EDITION}/`, existsSync(packaged) ? packaged : new URL("../", import.meta.url));
  let used = 0;
  while (used < 7) {
    const date = new Date(start + used * day);
    const month = date.getUTCMonth() + 1, offset = date.getUTCDate() - 1;
    const stride = new Date(Date.UTC(2000, month, 0)).getUTCDate();
    const days = Math.min(7 - used, new Date(Date.UTC(date.getUTCFullYear(), month, 0)).getUTCDate() - offset);
    const mean = gunzipSync(await readFile(new URL(`${month}.gz`, root)));
    const delta = gunzipSync(await readFile(new URL(`${month}-days.gz`, root)));
    if (mean.length !== cells * 2 || delta.length !== cells * stride) throw Error("Invalid SST normals");
    used += days;
    for (let i = 0; i < cells; i++) {
      let t = mean.readInt16LE(2 * i);
      if (t === -9999 || result[i] === -9999) {
        result[i] = -9999;
        continue;
      }
      let j = i * stride;
      for (let d = 0; d < offset; d++) t += delta.readInt8(j++);
      let sum = result[i];
      for (let d = 0; d < days; d++) {
        t += delta.readInt8(j++);
        sum += t;
      }
      result[i] = used === 7 ? Math.round(sum / 7) : sum;
    }
  }
  return { grid: result, preliminary: false };
}

// Equal-angle tiles preserve the source cells, including polar rows and the
// Greenwich seam. Coarser levels average valid cells from the native grid.
export function pyramid(grid) {
  const tiles = {};
  for (let z = 0; z <= 3; z++) {
    const n = 2 ** z, step = 8 / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const tile = Buffer.alloc(180 * 90 * 2);
      for (let i = 0; i < 180 * 90; i++) {
        const start = ((y * 90 + Math.floor(i / 180)) * 1440 + x * 180 + i % 180) * step;
        let sum = 0, count = 0;
        for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
          const t = grid[start + dy * 1440 + dx];
          if (t !== -9999) { sum += t; count++; }
        }
        tile.writeInt16LE(count ? Math.round(sum / count) : -9999, i * 2);
      }
      tiles[`${z}/${x}/${y}`] = gzipSync(tile).toString("base64");
    }
  }
  return tiles;
}

if (parentPort && workerData?.start !== undefined) {
  const { start, normals } = workerData;
  const { grid, preliminary } = await (normals ? typical(start) : analysis(start));
  parentPort.postMessage({ tiles: pyramid(grid), preliminary, transferred });
}
