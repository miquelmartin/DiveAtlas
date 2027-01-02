import { setTimeout as wait } from "node:timers/promises";
import { day, isoDate } from "../src/field-sst-calendar.js";
import { analysis, decodeAnalysis, pyramid } from "./sst-worker.js";
import { cells, dailyName, digest, firstMonday, prefix, publish, validateSnapshot,
  week, weekKey, weeksThrough } from "./sst-snapshot.js";

const origin = "https://www.ncei.noaa.gov/data/sea-surface-temperature-optimum-interpolation/v2.1/access/avhrr/";
async function fetchDay(name) {
  const url = `${origin}${name.slice(0,6)}/oisst-avhrr-v02r01.${name}`;
  for (let attempt=0; ; attempt++) {
    try {
      const response = await fetch(url,{signal:AbortSignal.timeout(20000),redirect:"error"});
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      await response.body?.cancel();
      if (response.status === 404) return null;
      if (response.status < 500 || response.headers.has("Retry-After"))
        throw Error(`NOAA deferred refresh: ${response.status}`,{cause:"defer"});
      throw Error(`NOAA unavailable: ${response.status}`);
    } catch (error) {
      if (attempt >= 2 || error.cause === "defer") throw error;
      await wait(1000*2**attempt);
    }
  }
}

function decode(data,time) {
  return decodeAnalysis(data.buffer.slice(data.byteOffset,data.byteOffset+data.length),time);
}

export async function refreshSnapshot(store, download = fetchDay, now = Date.now()) {
  const saved = await store.read(`${prefix}/current.json`);
  if (!saved) throw Error("No SST baseline published");
  const previous = validateSnapshot(saved.value);
  if (previous.paused) return {changed:false,paused:true};
  const oldLatest = Date.parse(previous.latest), pending = [];
  let latest = oldLatest;
  const yesterday = Math.floor(now/day)*day-day;
  // Only advance contiguous prefixes. A late day is checked again next run.
  async function stage(time, isFinal) {
    const name = dailyName(time,!isFinal);
    const key = `${prefix}/daily/${name}`;
    if (await store.container.getBlobClient(key).exists()) return true;
    const data = await download(name);
    if (!data) return false;
    decode(data,time);
    await store.putImmutable(key,data);
    return true;
  }
  for (const date of previous.pending)
    if (!await stage(Date.parse(date),true)) pending.push(date);
  while (latest < Math.min(yesterday,oldLatest+week)) {
    if (!await stage(latest+day,true)) {
      if (!await stage(latest+day,false)) break;
      pending.push(isoDate(latest+day));
    }
    latest += day;
  }
  if (latest === oldLatest && pending.length === previous.pending.length) return {changed:false,latest:previous.latest};

  const segments = previous.segments.slice(), changes = new Map();
  const total = weeksThrough(latest);
  for (let i = previous.base; i < total; i++) {
    const start = firstMonday+i*week;
    if (i < weeksThrough(oldLatest) && weekKey(start,previous.pending) === weekKey(start,pending)) continue;
    const {grid,history} = await analysis(start, async time => {
      const preliminary = pending.includes(isoDate(time));
      const data = await store.readRange(`${prefix}/daily/${dailyName(time,preliminary)}`);
      return {values:decode(data,time),preliminary};
    });
    const tiles = Buffer.from(JSON.stringify({tiles:pyramid(grid)}));
    await store.putImmutable(`${prefix}/weeks/${weekKey(start,pending)}.json`,tiles);
    changes.set(i,history);
  }
  // Replace only affected 52-week tails; immutable base bands never move.
  for (const index of new Set([...changes.keys()].map(i => Math.floor((i-previous.base)/52)))) {
    const start = previous.base+index*52, count = Math.min(52,total-start);
    const old = segments[index];
    const bytes = old && await store.readRange(`${prefix}/points/${old.hash}`);
    if (old && (bytes.length !== old.count*cells*2 || digest(bytes) !== old.hash))
      throw Error("Invalid SST history tail");
    const data = Buffer.alloc(cells*count*2);
    for (let i=0; i<cells; i++) {
      if (old) bytes.copy(data,i*count*2,i*old.count*2,(i+1)*old.count*2);
      for (const [w,grid] of changes) {
        if (w >= start && w < start+count) data.writeInt16LE(grid[i],2*(i*count+w-start));
      }
    }
    const hash = digest(data);
    await store.putImmutable(`${prefix}/points/${hash}`,data);
    segments[index] = {count,hash};
  }
  const next = {...previous,segments,latest:isoDate(latest),pending};
  await publish(store,next,saved.revision);
  return {changed:true,latest:next.latest,pending:pending.length,weeks:changes.size};
}
