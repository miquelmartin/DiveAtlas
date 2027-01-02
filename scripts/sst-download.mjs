import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { day, firstAnalysis, isoDate } from "../src/field-sst-calendar.js";

const mirror = "https://noaa-cdr-sea-surface-temp-optimum-interpolation-pds.s3.amazonaws.com/data/v2.1/avhrr/";
const archive = "https://www.ncei.noaa.gov/data/sea-surface-temperature-optimum-interpolation/v2.1/access/avhrr/";
const dir = ".sst-cache/raw";
await mkdir(dir, {recursive:true});
const today = Math.floor(Date.now()/day)*day;
const start = Date.parse(process.argv[2] ?? isoDate(firstAnalysis));
if (!(start >= firstAnalysis && start <= today)) throw Error("Invalid first date");
let bytes = 0, fetched = 0, skipped = 0, next = start;
const began = Date.now();
const missing = [];
async function exists(path) {
  try { return (await stat(path)).size > 0; }
  catch (e) { if (e.code !== "ENOENT") throw e; return false; }
}
async function get(url) {
  for (let n = 0; ; n++) {
    let retry = 2 ** n;
    try {
      const response = await fetch(url, {signal:AbortSignal.timeout(45000), redirect:"error"});
      if (response.ok) {
        const data = Buffer.from(await response.arrayBuffer());
        if (data.subarray(0,8).toString("hex") !== "894844460d0a1a0a") throw Error("Not NetCDF4");
        return data;
      }
      await response.body?.cancel();
      if (response.status === 404) return;
      if (response.status === 401 || response.status === 403) throw Error(`Denied ${url}`, {cause:"denied"});
      retry = Math.max(retry, Number(response.headers.get("Retry-After")) || 0);
      throw Error(`HTTP ${response.status}`);
    } catch (e) {
      if (e.cause === "denied" || n === 4) throw e;
      console.warn(url, e.message, "retry in", retry);
      await wait(retry * 1000);
    }
  }
}
async function download(time) {
  const date = isoDate(time).replaceAll("-","");
  const file = `${dir}/${date}`;
  if (await exists(`${file}.nc`)) { skipped++; return; }
  const path = `${date.slice(0,6)}/oisst-avhrr-v02r01.${date}`;
  let data;
  if (time < today - 60 * day) data = await get(`${mirror}${path}.nc`);
  data ??= await get(`${archive}${path}.nc`);
  let suffix = ".nc";
  if (!data) {
    suffix = "_preliminary.nc";
    if (await exists(file+suffix)) { skipped++; return; }
    data = await get(`${archive}${path}${suffix}`);
  }
  if (!data) { missing.push(date); return; }
  await writeFile(file+".part", data);
  await rename(file+".part", file+suffix);
  bytes += data.length;
  fetched++;
  if (fetched === 1 || fetched % 100 === 0)
    console.log(date, {fetched, skipped, bytes, seconds:Math.round((Date.now()-began)/1000)});
}
async function worker() {
  while (next < today) {
    const time = next;
    next += day;
    await download(time);
  }
}
await Promise.all(Array.from({length:8}, worker));
console.log({fetched, skipped, bytes, missing:missing.sort()});
