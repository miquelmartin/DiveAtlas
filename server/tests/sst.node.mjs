import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { pointYear, temperatureService } from "../sst.js";
import { HttpError } from "../library.js";
import { day, isoDate, weekCalendar } from "../../src/field-sst-calendar.js";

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
    assert.match(decodeURIComponent(url), /sst\[\(2024-12-30T12:00:00Z\):1:.*\]\[0\]\[516\]\[10\]$/);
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
    assert.equal(result.jsonBody.firstMonday, "2024-12-30");
    assert.deepEqual(result.jsonBody.temperatures.slice(0,3), [13,null,null]);
    assert.ok(JSON.stringify(result.jsonBody).length < 512);
  }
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
