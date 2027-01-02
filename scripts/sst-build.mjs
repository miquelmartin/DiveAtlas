import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { once } from "node:events";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { day, firstAnalysis, isoDate } from "../src/field-sst-calendar.js";
import { analysis, decodeAnalysis, pyramid } from "../server/sst-worker.js";

const root = ".sst-cache";
const name = time => isoDate(time).replaceAll("-","");
const raw = new Set(await readdir(`${root}/raw`));
const input = time => raw.has(`${name(time)}.nc`) ? `${name(time)}.nc` : `${name(time)}_preliminary.nc`;

async function save(path, data) {
  await writeFile(`${path}.part`, data);
  await rename(`${path}.part`, path);
}

async function build({start, key}) {
  const {grid, history} = await analysis(start, async time => {
    const file = input(time);
    const bytes = await readFile(`${root}/raw/${file}`);
    return {values:decodeAnalysis(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),time),
      preliminary:file.endsWith("_preliminary.nc")};
  });
  await save(`${root}/weeks/${key}.bin`, Buffer.from(history.buffer));
  await save(`${root}/weeks/${key}.json`, JSON.stringify({tiles:pyramid(grid)}));
}

if (!isMainThread) {
  parentPort.on("message", async job => {
    await build(job);
    parentPort.postMessage(job.key);
  });
} else {
  await mkdir(`${root}/weeks`, {recursive:true});
  const existing = new Set(await readdir(`${root}/weeks`));
  const first = Date.parse(process.argv[2] ?? isoDate(firstAnalysis + 6*day));
  const last = Date.parse(process.argv[3]);
  if (new Date(first).getUTCDay() !== 1 || first < firstAnalysis || !(last >= first && last < Date.now()))
    throw Error("Expected a starting Monday and the last published date");
  const jobs = [];
  for (let start = first; start+6*day <= last; start += 7*day) {
    const dates = Array.from({length:7}, (_,i) => input(start+i*day));
    for (const date of dates) if (!raw.has(date)) throw Error(`Missing ${date}`);
    const flags = dates.map(date => Number(date.endsWith("_preliminary.nc"))).join("");
    const key = `${isoDate(start)}-${flags}`;
    if (!existing.has(`${key}.bin`) || !existing.has(`${key}.json`)) jobs.push({start,key});
  }
  const began = Date.now();
  let completed = 0;
  async function processWeeks() {
    const worker = new Worker(new URL(import.meta.url));
    try {
      while (jobs.length) {
        const job = jobs.shift();
        worker.postMessage(job);
        const [key] = await once(worker,"message");
        if (++completed % 50 === 0 || completed === 1)
          console.log(key, {completed, remaining:jobs.length, seconds:Math.round((Date.now()-began)/1000)});
      }
    } finally { await worker.terminate(); }
  }
  await Promise.all(Array.from({length:Math.min(10,jobs.length)}, processWeeks));
  console.log({completed});
}
