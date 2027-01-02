import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { day, isoDate } from "../src/field-sst-calendar.js";
import { firstMonday, week, cells, bandCells, digest, transpose, validateSnapshot, weekKey, weeksThrough } from "../server/sst-snapshot.js";

const root = ".sst-cache";
await mkdir(`${root}/points`, {recursive:true});
const inputs = new Set(await readdir(`${root}/raw`));
const days = [...inputs].filter(f => /^\d{8}(_preliminary)?\.nc$/.test(f)).sort();
const date = name => Date.parse(name.slice(0,8).replace(/(....)(..)(..)/,"$1-$2-$3"));
const end = date(days.at(-1)), pending = [];
for (let time = firstMonday - 6*day; time <= end; time += day) {
  const name = isoDate(time).replaceAll("-","");
  if (inputs.has(`${name}.nc`)) continue;
  if (!inputs.has(`${name}_preliminary.nc`)) throw Error(`Missing NOAA analysis ${name}`);
  pending.push(isoDate(time));
}
const base = weeksThrough(pending.length ? Date.parse(pending[0])-day : end), count = weeksThrough(end);
const grids = [];
for (let i=0; i<count; i++) {
  const key = weekKey(firstMonday+i*week,pending);
  const bytes = await readFile(`${root}/weeks/${key}.bin`);
  if (bytes.length !== cells*2) throw Error(`Invalid weekly grid ${key}`);
  grids.push(new Int16Array(bytes.buffer,bytes.byteOffset,cells));
}
const bands = [], segments = [];
async function save(data) {
  const hash = digest(data);
  await writeFile(`${root}/points/${hash}`, data);
  return hash;
}
for (let offset=0; offset<cells; offset+=bandCells) {
  const bytes = transpose(grids.slice(0,base),offset,bandCells);
  bands.push(await save(bytes));
  if (bands.length%10 === 0) console.log("Indexed rows",bands.length*10);
}
for (let i=base; i<count; i+=52) {
  const tail = grids.slice(i,i+52);
  segments.push({hash:await save(transpose(tail,0,cells)),count:tail.length});
}
const snapshot = validateSnapshot({version:3, latest:isoDate(end), pending, base, bands, segments});
await writeFile(`${root}/snapshot.part`,JSON.stringify(snapshot));
await rename(`${root}/snapshot.part`,`${root}/snapshot.json`);
console.log({base,count,latest:snapshot.latest,pending});
