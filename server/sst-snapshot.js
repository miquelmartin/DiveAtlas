import { createHash } from "node:crypto";
import { day, firstAnalysis, isoDate } from "../src/field-sst-calendar.js";

export const prefix = "public-chart/sst/v3";
export const containerName = "sst";
export const firstMonday = firstAnalysis + 6 * day;
export const week = 7 * day;
export const cells = 720 * 1440;
export const bandCells = 10 * 1440;
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const weekKey = (start, pending) => `${isoDate(start)}-${Array.from({length:7}, (_,i) =>
  Number(pending.includes(isoDate(start+i*day)))).join("")}`;
export const weeksThrough = time => Math.floor((time + day - firstMonday) / week);
export const dailyName = (time,preliminary) => `${isoDate(time).replaceAll("-","")}${preliminary ? "_preliminary" : ""}.nc`;
export const preliminaryWeeks = snapshot => [...new Set(snapshot.pending.map(date =>
  Math.floor((Date.parse(date)-firstMonday)/week)))].filter(i => i < weeksThrough(Date.parse(snapshot.latest)));

// Each immutable segment is cell-major. One range per segment retrieves the
// entire series without reading any other cell, even for the initial archive.
export function transpose(grids, start, length) {
  const count = grids.length;
  const values = new Int16Array(length*count);
  for (let i=0; i<length; i+=256) {
    for (let w=0; w<count; w++) {
      const grid = grids[w];
      for (let j=i; j<Math.min(length,i+256); j++) values[j*count+w] = grid[start+j];
    }
  }
  return Buffer.from(values.buffer);
}

export function validateSnapshot(snapshot) {
  const {latest,pending,base,bands,segments} = snapshot;
  const end = Date.parse(latest), sealed = pending.length ? Date.parse(pending[0])-day : end;
  if (snapshot.version !== 3 || !(sealed <= end && end < Date.now()) ||
      !pending.every((date,i) => isoDate(date) === date && date <= latest && (!i || date > pending[i-1])) ||
      !Number.isInteger(base) || base < 1 || base > weeksThrough(sealed) ||
      bands.length !== cells/bandCells || !bands.every(h => /^[a-f0-9]{64}$/.test(h)) ||
      !segments.every(({hash,count},i) => /^[a-f0-9]{64}$/.test(hash) && Number.isInteger(count) &&
        count > 0 && count <= 52 && (i === segments.length-1 || count === 52)) ||
      base + segments.reduce((total,s) => total+s.count,0) !== weeksThrough(end))
    throw Error("Invalid SST archive manifest");
  return snapshot;
}

export async function readPoint(store, snapshot, x, y) {
  const cell = y*1440+x;
  const {bands,base,segments} = snapshot;
  const ranges = [{hash:bands[Math.floor(cell/bandCells)],count:base,index:cell%bandCells},
    ...segments.map(s => ({...s,index:cell}))];
  const parts = await Promise.all(ranges.map(async ({hash,count,index}) => {
    const data = await store.readRange(`${prefix}/points/${hash}`,index*count*2,count*2);
    if (data.length !== count*2) throw Error("Incomplete SST cell");
    return data;
  }));
  return Buffer.concat(parts);
}

export async function publish(store, snapshot, revision) {
  validateSnapshot(snapshot);
  const json = Buffer.from(JSON.stringify(snapshot));
  await store.putImmutable(`${prefix}/versions/${digest(json)}.json`,json);
  return store.write(`${prefix}/current.json`,snapshot,revision);
}
