import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { pointYear, temperatureService } from "../sst.js";
import { HttpError } from "../library.js";
import { day, isoDate, weekCalendar } from "../../src/field-sst-calendar.js";
import { bandCells, cells, firstMonday, prefix, validateSnapshot, week, weeksThrough } from "../sst-snapshot.js";
import { refreshSnapshot } from "../sst-refresh.js";

function storage() {
  const records = new Map();
  return {
    records,
    read: async key => records.get(key),
    async write(key, value, revision) {
      if (revision !== (records.get(key)?.revision ?? "0")) throw new HttpError(412, "stale_revision", "Reload");
      const next = String(Number(revision)+1);
      records.set(key, { value, revision:next });
      return next;
    },
  };
}

const tile = "/api/sst/v2/year/2025-07-14/3/0/5";
const point = "/api/sst/v2/history/2025/10/516";
const example = {tiles:{"3/0/5":"AQI=", "3/1/5":"AwQ="}, preliminary:true};

function archive() {
  const latest = "2024-01-14", base = weeksThrough(Date.parse(latest))-2;
  const snapshot = validateSnapshot({version:3,latest,base,pending:["2024-01-05"],
    bands:Array.from({length:cells/bandCells},(_,i)=>String(i).padStart(64,"0")),
    segments:[{hash:"f".repeat(64),count:2}]});
  const store = storage();
  store.records.set(`${prefix}/current.json`,{value:snapshot,revision:"1"});
  return {store,snapshot};
}

test("latest returns only the last published Sunday, even across a partially published New Year", async () => {
  const {store,snapshot} = archive();
  for (const [latest,weekEnding] of [["2021-01-02","2020-12-27"],["2021-01-03","2021-01-03"]]) {
    Object.assign(snapshot,{latest,base:weeksThrough(Date.parse(latest))-2,pending:[latest]});
    const serve = temperatureService({history:assert.fail,build:assert.fail});
    const result = await serve("/api/sst/v3/latest",{sst:store});
    assert.deepEqual(result.jsonBody,{weekEnding});
    assert.equal(result.headers["Cache-Control"],"no-store");
  }
  await assert.rejects(temperatureService()("/api/sst/v3/latest",{}),{code:"sst_snapshot_missing"});
});

test("a full cell uses two exact ranges; isolated provisional weeks do not mark later data preliminary", async () => {
  const {store,snapshot} = archive();
  const serve = temperatureService({history:assert.fail,build:assert.fail});
  const cell = 516*1440+10, reads = [];
  store.readRange = async (key,offset,length) => {
    reads.push([key,offset,length]);
    if (key.endsWith(snapshot.segments[0].hash)) return Buffer.from(Int16Array.of(2030,-9999).buffer);
    return Buffer.alloc(length);
  };
  const result = await serve("/api/sst/v3/history/10/516",{sst:store});
  assert.deepEqual(reads,[
    [`${prefix}/points/${snapshot.bands[51]}`,cell%bandCells*snapshot.base*2,snapshot.base*2],
    [`${prefix}/points/${snapshot.segments[0].hash}`,cell*4,4],
  ]);
  assert.equal(result.body.readInt16LE(result.body.length-4),2030);
  assert.equal(result.body.readInt16LE(result.body.length-2),-9999);
  assert.deepEqual(JSON.parse(result.headers["X-SST-Preliminary"]),[snapshot.base]);
  for (const [date,flags,status] of [["2024-01-01","0000100","preliminary"],["2024-01-08","0000000","final"]]) {
    store.records.set(`${prefix}/weeks/${date}-${flags}.json`,{value:example});
    const tile = await serve(`/api/sst/v2/year/${date}/3/0/5`,{sst:store});
    assert.equal(tile.headers["X-SST-Status"],status);
    assert.deepEqual(tile.body,Buffer.from([1,2]));
  }
  await assert.rejects(serve("/api/sst/v2/year/2024-01-15/3/0/5",{sst:store}),{code:"sst_not_published"});
  await assert.rejects(serve("/api/sst/v3/history/1440/516",{sst:store}),{code:"invalid_sst"});
});

test("refresh only checks pending and unseen dates; incomplete weeks and failed publication preserve the previous index", async () => {
  const {store,snapshot} = archive();
  const names = [], staged = new Map();
  store.container = {getBlobClient:key=>({exists:async()=>staged.has(key)})};
  store.putImmutable = async (key,bytes) => staged.set(key,bytes);
  const download = async name => { names.push(name); return null; };
  const time = Date.parse("2024-01-16");
  assert.deepEqual(await refreshSnapshot(store,download,time),{changed:false,latest:"2024-01-14"});
  assert.deepEqual(names,["20240105.nc","20240115.nc","20240115_preliminary.nc"]);
  staged.set(`${prefix}/daily/20240115.nc`,Buffer.alloc(1));
  const write = store.write;
  store.write = async () => {throw Error("lost publication race");};
  await assert.rejects(refreshSnapshot(store,download,time),/lost publication race/);
  assert.equal((await store.read(`${prefix}/current.json`)).value,snapshot);
  store.write = write;
  assert.equal((await refreshSnapshot(store,download,time)).weeks,0);
  const next = (await store.read(`${prefix}/current.json`)).value;
  assert.equal(next.latest,"2024-01-15");
  assert.deepEqual(next.segments,snapshot.segments);
  assert.equal(firstMonday+(next.base+2)*week,time-day);
  names.length = 0;
  await refreshSnapshot(store,download,time);
  assert.deepEqual(names,["20240105.nc"]);
});

test("only complete Monday weeks, valid grid cells and native or coarser tiles are allowed", async () => {
  const serve = temperatureService();
  for (const path of [tile.replace("07-14","07-15"), tile.replace("07-14","02-31"),
    tile.replace("2025-07-14","1981-08-31"),tile.replace("2025","2999"),
    tile.replace("3/0","2/0"),tile.replace("3/0","4/0"),point.replace("/10/", "/1440/"),
    point.replace("516","720"),point.replace("2025","1980")])
    await assert.rejects(serve(path, {}), {code:"invalid_sst"});
  assert.equal(weekCalendar(2012).count, 54);
  assert.equal(weekCalendar(2012).range(54).title, "31 Dec–6 Jan");
});

test("a cold week is claimed once across callers and instances; expired preliminary data refreshes", async () => {
  const store = storage();
  let loads = 0;
  const build = async () => ({ ...example, preliminary:++loads === 1 });
  const serve = temperatureService({build}), another = temperatureService({build});
  const [a,b,c] = await Promise.all([serve(tile,store), serve(tile.replace("/0/5","/1/5"),store), another(tile,store)]);
  assert.equal(loads, 1);
  assert.deepEqual(a.body, Buffer.from([1,2]));
  assert.deepEqual(b.body, Buffer.from([3,4]));
  assert.equal(c.headers["X-SST-Status"], "preliminary");
  assert.ok(+c.headers["X-SST-Expires"] <= Date.now() + day / 4);
  const record = [...store.records.values()][0];
  record.value.until = 0;
  assert.equal((await temperatureService({build})(tile,store)).headers["X-SST-Status"], "final");
  assert.equal(loads, 2);
});

test("cold jobs are bounded, failed builds briefly back off, and abandoned claims recover", async () => {
  const store = storage();
  const { promise, resolve } = Promise.withResolvers();
  const serve = temperatureService({build:() => promise});
  const a = serve(tile, store), b = serve(tile.replace("07-14","07-21"),store);
  await assert.rejects(serve(tile.replace("07-14","07-28"),store), {status:429});
  resolve(example);
  await Promise.all([a,b]);
  const record = [...store.records.values()][0];
  record.value = { busy:Date.now()-1 };
  const fail = temperatureService({build:async () => { throw Error("NOAA timeout"); }});
  await assert.rejects(fail(tile,store), /NOAA timeout/);
  await assert.rejects(fail(tile,store), {status:503});
});

test("history requests just one cell and returns compact weekly values without filling gaps or building maps", async () => {
  const store = storage();
  let calls = 0;
  const request = async (url, options) => {
    calls++;
    assert.match(decodeURIComponent(url), /sst\[\(1735560000\):1:\(1767528000\)\]\[0\]\[516\]\[10\]$/);
    assert.ok(!options.signal.aborted);
    const rows = ["time,depth,latitude,longitude,sst","UTC,m,degrees_north,degrees_east,degree_C"];
    for (let i=0; i<21; i++) {
      if (i === 8) continue;
      rows.push(`${isoDate(Date.UTC(2024,11,30) + i*day)}T12:00:00Z,0.0,39.125,2.625,${i === 20 ? "NaN" : 10+i}`);
    }
    return new Response(rows.join("\n"));
  };
  const history = (year,x,y) => pointYear(year,x,y,request);
  for (let i=0; i<2; i++) {
    const result = await temperatureService({history,build:assert.fail})(point,store);
    assert.equal(+result.headers["X-SST-Expires"], [...store.records.values()][0].value.until);
    assert.equal(result.jsonBody.firstMonday, "2024-12-30");
    assert.deepEqual(result.jsonBody.temperatures.slice(0,3), [13,null,null]);
    assert.ok(JSON.stringify(result.jsonBody).length < 512);
  }
  assert.equal(calls,1);
});

test("a rejected historical year splits once under one deadline, preserving leap day, gaps and cross-year weeks", async () => {
  const ranges = [], signals = new Set();
  const result = await pointYear(2024,10,516,async (url, {signal}) => {
    signals.add(signal);
    const [,a,b] = /sst\[\((\d+)\):1:\((\d+)\)\]/.exec(decodeURIComponent(url));
    const start = +a * 1000, end = +b * 1000;
    ranges.push([isoDate(start), isoDate(end)]);
    if (ranges.length === 1) return new Response(null, {status:502});
    const rows = ["time,depth,latitude,longitude,sst","UTC,m,degrees_north,degrees_east,degree_C"];
    for (let time = start; time <= end; time += day) {
      const date = isoDate(time);
      if (date !== "2024-07-08")
        rows.push(`${date}T12:00:00Z,0.0,39.125,2.625,${date === "2024-02-29" ? 17 : ranges.length === 2 ? 10 : 24}`);
    }
    return new Response(rows.join("\n"));
  });
  assert.equal(signals.size, 1);
  assert.deepEqual(ranges, [
    ["2024-01-01","2025-01-05"], ["2024-01-01","2024-07-03"], ["2024-07-04","2025-01-05"],
  ]);
  assert.equal(result.temperatures[8], 11);
  assert.deepEqual(result.temperatures.slice(26,29), [18,null,24]);
  assert.equal(result.temperatures[52], 24);
});

test("upstream limits, denials and failed range retries are bounded and distinguished from cached errors", async () => {
  for (const [status,headers,code,count] of [
    [401,{},"sst_noaa_http_401",1], [403,{},"sst_noaa_http_403",1], [429,{},"sst_noaa_http_429",1],
    [503,{"Retry-After":"60"},"sst_noaa_backoff",1], [502,{},"sst_noaa_http_502",2],
  ]) {
    let calls = 0;
    const request = async () => { calls++; return new Response("private upstream error", {status,headers}); };
    const store = storage(), serve = temperatureService({history:(y,x,r) => pointYear(y,x,r,request)});
    await assert.rejects(serve(point,store), {status:503,code,message:"Temperature unavailable. Try again later."});
    await assert.rejects(serve(point,store), {code:"sst_history_cooldown"});
    assert.equal(calls,count);
  }
});

test("recent years keep the last-available endpoint, never splitting a partial record", async () => {
  let calls = 0;
  await assert.rejects(pointYear(new Date().getUTCFullYear(),10,516,async url => {
    calls++;
    assert.match(decodeURIComponent(url), /T12:00:00Z\):1:last\]\[0\]\[516\]\[10\]$/);
    return new Response("invalid CSV");
  }), {code:"sst_noaa_format"});
  assert.equal(calls,1);
});

test("the real normals worker combines two calendar months, caching the same dates across years", async () => {
  const store = storage(), serve = temperatureService();
  const path = "/api/sst/v2/typical/2024-02-26/3/5/3";
  const response = await serve(path, store);
  assert.equal(response.headers["X-SST-Status"],"typical");
  const data = gunzipSync(response.body);
  assert.equal(data.readInt16LE(2 * (72 * 180 + 96)),266);
  assert.equal((await serve(path.replace("2024","1996"),store)).body.compare(response.body),0);
  assert.equal(store.records.size,1);
});
