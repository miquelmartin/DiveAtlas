import { Worker } from "node:worker_threads";
import { setTimeout as pause } from "node:timers/promises";
import { SST_EDITION } from "../src/config.js";
import { day, firstAnalysis, isoDate, weekCalendar } from "../src/field-sst-calendar.js";
import { HttpError } from "./library.js";
import { firstMonday, prefix, preliminaryWeeks, readPoint, validateSnapshot, week, weekKey, weeksThrough } from "./sst-snapshot.js";

const hour = 3600000;
const unavailable = (code = "sst_unavailable") => new HttpError(503, code, "Temperature unavailable. Try again later.");
const invalid = () => new HttpError(400, "invalid_sst", "Choose an available week or chart cell.");

function buildWeek(start, normals) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./sst-worker.js", import.meta.url), { workerData: { start, normals } });
    const timer = setTimeout(() => worker.terminate(), 80000);
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(unavailable());
    });
  });
}

// ERDDAP accepts UTC epoch seconds in parentheses. Use coordinates, not row
// indices: gaps in the final NOAA record must not shift subsequent weeks.
async function pointRange(request, signal, x, y, from, last) {
  const noon = time => `(${(time + day / 2) / 1000})`;
  const range = last === null ? `(${isoDate(from)}T12:00:00Z):1:last` : `${noon(from)}:1:${noon(last)}`;
  const query = `sst[${range}][0][${y}][${x}]`;
  const url = "https://upwell.pfeg.noaa.gov/erddap/griddap/oisst_rclone.csv?" + encodeURIComponent(query);
  let csv;
  try {
    const response = await request(url, { signal, redirect: "manual" });
    if (!response.ok) {
      const code = response.headers.has("Retry-After") ? "sst_noaa_backoff" : `sst_noaa_http_${response.status}`;
      await response.body?.cancel();
      throw unavailable(code);
    }
    csv = await response.text();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (signal.aborted) throw unavailable("sst_noaa_timeout");
    if (error instanceof TypeError) throw unavailable("sst_noaa_network");
    throw error;
  }
  const rows = csv.trim().split(/\r?\n/);
  if (rows[0] !== "time,depth,latitude,longitude,sst" || rows.length < 3 || rows.length > 450)
    throw unavailable("sst_noaa_format");
  const values = new Map();
  for (const row of rows.slice(2)) {
    const [date, depth, lat, lon, t] = row.split(",");
    const time = Date.parse(date) - day / 2;
    if (!Number.isInteger(time / day) || time < from || (last !== null && time > last) ||
        +depth !== 0 || +lat !== y / 4 - 89.875 || +lon !== x / 4 + 0.125)
      throw unavailable("sst_noaa_grid");
    if (t === "NaN") continue;
    if (!t || !(+t >= -3 && +t <= 45)) throw unavailable("sst_noaa_format");
    values.set(time, Math.round(+t * 100));
  }
  return { values, transferred: Buffer.byteLength(csv) };
}

export async function pointYear(year, x, y, request = fetch) {
  const calendar = weekCalendar(year);
  const first = +calendar.range(1).start, last = +calendar.range(calendar.count).end;
  // In early January the first day may be newer than the last final analysis.
  const from = Math.max(Math.min(first, Math.floor(Date.now() / day) * day - 60 * day), firstAnalysis);
  const recent = last > Date.now() - 60 * day;
  // One deadline covers the entire query, including any smaller range retries.
  const signal = AbortSignal.timeout(165000);
  const read = (a,b) => pointRange(request, signal, x, y, a, b);
  let result;
  try {
    result = await read(from, recent ? null : last);
  } catch (error) {
    // Never amplify throttling, access denials, or an expired deadline.
    if (recent || signal.aborted || !/^sst_noaa_(?:http_(?:400|413|5\d\d)|format|network)$/.test(error.code))
      throw error;
    const middle = from + Math.ceil((last - from) / (2 * day)) * day;
    const a = await read(from, middle - day);
    const b = await read(middle, last);
    result = { values: new Map([...a.values, ...b.values]), transferred: a.transferred + b.transferred };
  }
  const { values, transferred } = result;
  const temperatures = Array.from({ length: calendar.count }, (_, i) => {
    const start = first + i * 7 * day;
    let sum = 0;
    for (let d = 0; d < 7; d++) {
      const t = values.get(start + d * day);
      if (t === undefined) return null;
      sum += t;
    }
    return Math.round(sum / 7) / 100;
  });
  return { firstMonday: isoDate(first), temperatures, transferred };
}

export function temperatureService({ build = buildWeek, history = pointYear } = {}) {
  const pending = new Map(), hot = new Map();
  let builds = 0, queries = 0;
  let current, refreshAt = 0;

  async function snapshot(store) {
    if (Date.now() >= refreshAt) {
      const saved = await store.sst?.read(`${prefix}/current.json`);
      if (store.sst && !saved) throw unavailable("sst_snapshot_missing");
      current = saved ? validateSnapshot(saved.value) : null;
      refreshAt = Date.now() + 60000;
    }
    return current;
  }

  async function archiveWeek(store, start, archive) {
    if (start < firstMonday || start+6*day > Date.parse(archive.latest))
      throw unavailable("sst_not_published");
    const key = `${prefix}/weeks/${weekKey(start,archive.pending)}.json`;
    if (hot.get(key)?.until > Date.now()) return hot.get(key);
    if (!pending.has(key)) {
      pending.set(key, store.read(key).then(saved => {
        if (!saved) throw unavailable("sst_snapshot_missing");
        const preliminary = preliminaryWeeks(archive).includes((start-firstMonday)/week);
        const value = {...saved.value, preliminary, until:Date.now() + (preliminary ? 6*hour : 365*day)};
        hot.set(key,value);
        if (hot.size > 6) hot.delete(hot.keys().next().value);
        return value;
      }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  // Claim a miss using the same conditional blob writes as the library.
  // A crashed builder's claim expires; another instance can then take over.
  async function resolve(store, name, load, point) {
    const deadline = Date.now() + (point ? 180000 : 85000);
    while (Date.now() < deadline) {
      const saved = await store.read(name);
      if (saved?.value.until > Date.now()) {
        if (saved.value.failed) throw unavailable(point ? "sst_history_cooldown" : "sst_unavailable");
        return saved.value;
      }
      if (saved?.value.busy > Date.now()) {
        await pause(point ? 3000 : 750);
        continue;
      }
      if (point ? queries >= 2 : builds >= 2)
        throw new HttpError(429, "sst_busy", "Temperature service busy. Try again shortly.");
      if (point) queries++; else builds++;
      try {
        let revision;
        try {
          revision = await store.write(name, { busy: Date.now() + (point ? 185000 : 90000) }, saved?.revision ?? "0");
        } catch (error) {
          if (error.code === "stale_revision") continue;
          throw error;
        }
        let data;
        try {
          data = await load();
        } catch (error) {
          await store.write(name, { failed: true, until: Date.now() + 15000 }, revision);
          throw error;
        }
        const lifetime = point && +new Date(data.firstMonday) + 450 * day > Date.now() ? day :
          data.preliminary ? 6 * hour : 365 * day;
        const value = { ...data, until: Date.now() + lifetime };
        await store.write(name, value, revision);
        return value;
      } finally {
        if (point) queries--; else builds--;
      }
    }
    throw unavailable();
  }

  function cached(store, key, load, point = false) {
    const name = `public-chart/sst/v2/${key}.json`;
    if (hot.get(name)?.until > Date.now()) return hot.get(name);
    if (!pending.has(name)) {
      const job = resolve(store, name, load, point).then(value => {
        hot.set(name, value);
        if (hot.size > 6) hot.delete(hot.keys().next().value);
        return value;
      }).finally(() => pending.delete(name));
      pending.set(name, job);
    }
    return pending.get(name);
  }

  return async (path, store) => {
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (path === "/api/sst/v3/latest") {
      const archive = await snapshot(store);
      if (!archive) throw unavailable("sst_snapshot_missing");
      const end = firstMonday + weeksThrough(Date.parse(archive.latest))*week - day;
      return { status: 200, headers, jsonBody: { weekEnding: isoDate(end) } };
    }
    const full = /^\/api\/sst\/v3\/history\/(\d{1,4})\/(\d{1,3})$/.exec(path);
    if (full) {
      const [,x,y] = full.map(Number);
      if (x >= 1440 || y >= 720) throw invalid();
      const archive = await snapshot(store);
      if (!archive) throw unavailable("sst_snapshot_missing");
      const body = await readPoint(store.sst,archive,x,y);
      return {status:200,body,headers:{...headers,"Content-Type":"application/octet-stream",
        "X-SST-Expires":String(Date.now()+6*hour),"X-SST-Latest":archive.latest,
        "X-SST-Preliminary":JSON.stringify(preliminaryWeeks(archive))}};
    }
    const point = /^\/api\/sst\/v2\/history\/(\d{4})\/(\d{1,4})\/(\d{1,3})$/.exec(path);
    if (point) {
      const [year, x, y] = point.slice(1).map(Number);
      if (year < 1981 || year > new Date().getUTCFullYear() || x >= 1440 || y >= 720) throw invalid();
      const archive = await snapshot(store);
      if (archive) {
        const data = await readPoint(store.sst,archive,x,y);
        const calendar = weekCalendar(year), start = +calendar.range(1).start;
        const preliminary = preliminaryWeeks(archive);
        const temperatures = Array.from({length:calendar.count},(_,i) => {
          const index = (start-firstMonday)/week+i;
          if (index < 0 || index >= data.length/2 || preliminary.includes(index)) return null;
          const t = data.readInt16LE(index*2);
          return t === -9999 ? null : t/100;
        });
        return {status:200,headers:{...headers,"X-SST-Expires":String(Date.now()+6*hour)},
          jsonBody:{firstMonday:isoDate(start),temperatures}};
      }
      const { firstMonday, temperatures, until } = await cached(store, `point/${year}/${x}/${y}`,
        () => history(year, x, y), true);
      return { status: 200, headers: { ...headers, "X-SST-Expires": String(until) }, jsonBody: { firstMonday, temperatures } };
    }
    const tile = /^\/api\/sst\/v2\/(typical|year)\/(\d{4}-\d\d-\d\d)\/([0-3])\/([0-7])\/([0-7])$/.exec(path);
    if (!tile) throw invalid();
    const [, mode, date, z, x, y] = tile;
    const start = Date.parse(date), normals = mode === "typical";
    if (new Date(start).getUTCDay() !== 1 || isoDate(start) !== date ||
        +x >= 2 ** z || +y >= 2 ** z || start < Date.UTC(1980, 11, 26) ||
        start > Date.UTC(new Date().getUTCFullYear() + 1, 0, 1) ||
        (!normals && (start < firstAnalysis || start + 7 * day > Date.now()))) throw invalid();
    const key = normals ? `${SST_EDITION}/${date.slice(5)}-${isoDate(start + 6 * day).slice(5)}` : date;
    const archive = !normals && await snapshot(store);
    const { tiles, preliminary, until } = archive ? await archiveWeek(store.sst,start,archive) :
      await cached(store, key, () => build(start, normals));
    return {
      status: 200, body: Buffer.from(tiles[`${z}/${x}/${y}`], "base64"),
      headers: { ...headers, "Content-Type": "application/gzip",
        "X-SST-Status": normals ? "typical" : preliminary ? "preliminary" : "final",
        "X-SST-Expires": String(until) },
    };
  };
}
