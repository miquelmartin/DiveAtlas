// Opt-in: public guest on the real origin, or an explicitly local synthetic approved library.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { serveStatic } from "../server/static.js";
import { depthColours } from "../src/field-bathymetry.js";

const view = process.argv[2] ?? "guest";
assert.ok(["guest", "world", "Atlantic", "Monterey", "owner"].includes(view));
const rounds = Number(process.env.BENCH_RELOADS ?? 4);
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 10);
const delays =
  view === "owner" ? { session: 380, library: 534, "admin/access": 404 } : { session: 300, library: 300 };
const local = view !== "guest";
const lng = view === "Atlantic" ? -35.04 : -122.09,
  lat = view === "Atlantic" ? -2.14 : 36.78;
const server =
  local &&
  createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (["/api/session", "/api/library", "/api/admin/access"].includes(url.pathname)) {
      const type = url.pathname.slice(5);
      await sleep(view === "world" ? 10 : delays[type]);
      const data = { dives: [], mappings: [], profiles: [], imports: [], settings: [] };
      for (let i = 0; view !== "world" && i < 2; i++) {
        const key = `site-${i}`,
          id = `fixture-${i}`;
        const offset = (i ? 1 : -1) * (view === "Atlantic" ? 0.9 : 0.11);
        data.dives.push({
          id,
          number: i + 1,
          dateTime: "2025-01-01T10:00:00Z",
          contentHash: id,
          mappingKey: key,
          site: key,
          location: "Fixture",
          computer: {},
          decompression: {},
          durationSeconds: 600,
          maxDepth: 10,
        });
        data.profiles.push({
          diveId: id,
          samples: [
            { time: 0, depth: 0 },
            { time: 60, depth: 10 },
          ],
        });
        data.mappings.push({
          key,
          site: key,
          location: "Fixture",
          longitude: lng + offset,
          latitude: lat,
          confidence: "Exact",
          ...(view === "owner" ? { country: "United States", countryCode: "US" } : {}),
        });
      }
      return res
        .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
        .end(
          JSON.stringify(
            type === "session"
              ? {
                    status: view === "owner" ? "owner" : "approved",
                    user: { id: "local-fixture", name: "Fixture" },
                    csrfToken: "local-only",
                  }
              : type === "admin/access"
                ? { users: [], invitations: [] }
                : {
                    revision: "fixture",
                    backup: {
                      format: "diveatlas-backup",
                      version: 1,
                      appVersion: "1.1.0",
                      createdAt: "2025-01-01T00:00:00Z",
                      data,
                    },
                  },
          ),
        );
    }
    const response = await serveStatic({ method: req.method, url: url.href }, process.cwd());
    const probes = { "/src/field-bathymetry.js": ["decodeCatalog", "decodeOcean", "decodeBip", "paintUnresolved"], "/src/field-depth-layer.js": ["indexTile"] };
    if (probes[url.pathname]) {
      response.body = response.body.toString() + probes[url.pathname].map(name =>
        `\n${name} = globalThis.navTrace?.measure("${name}", ${name}) ?? ${name};`).join("");
    }
    res.writeHead(response.status, response.headers).end(response.body);
  });
if (server) await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = local ? `http://127.0.0.1:${server.address().port}` : "https://dive.miquelmartin.org";

function instrument({ probePixels, hashTiles, colours }) {
  const t = (window.navTrace = {
    mark: {},
    db: [],
    worker: [],
    shader: [],
    reads: [],
    long: [],
    errors: [],
    views: [],
    decode: {},
    measure(name, fn) {
      return (...args) => {
        const start = performance.now();
        try { return fn(...args); }
        finally {
          const end = performance.now(), row = t.decode[name] ??= {first:start, last:end, cpu:0, count:0};
          row.last=end; row.cpu+=end-start; row.count++;
        }
      };
    },
  });
  const ramp = new Set();
  for (let i=1; i<colours.length; i++) for (let j=0; j<=512; j++) {
    const rgb = colours[i].map((v,c) => Math.round(colours[i-1][c]+(v-colours[i-1][c])*j/512));
    ramp.add((rgb[0]<<16)|(rgb[1]<<8)|rgb[2]);
  }
  const now = () => Math.round(performance.now());
  if (hashTiles) {
    const bitmap = window.createImageBitmap.bind(window);
    t.images = [];
    window.createImageBitmap = async (canvas, ...args) => {
      if (canvas instanceof OffscreenCanvas && canvas.width === 256 && canvas.height === 256) {
        const rgba = canvas.getContext("2d").getImageData(0, 0, 256, 256).data;
        const hash = await crypto.subtle.digest("SHA-256", rgba);
        t.images.push(Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join(""));
      }
      return bitmap(canvas, ...args);
    };
  }
  const once = (name) => {
    t.mark[name] ??= now();
  };
  performance.setResourceTimingBufferSize(2000);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) t.long.push([Math.round(e.startTime), Math.round(e.duration)]);
  }).observe({ type: "longtask", buffered: true });
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (name, ...args) {
    const start = now(),
      req = open.call(this, name, ...args);
    req.addEventListener("success", () => t.db.push([name, start, now()]), { once: true });
    return req;
  };
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (...args) {
    const req = get.apply(this, args);
    if (this.transaction.db.name === "diveatlas-public-chart" && this.name === "bytes") {
      const start = now();
      req.addEventListener("success", () => t.reads.push([start, now(), req.result?.byteLength ?? 0]), {
        once: true,
      });
    }
    return req;
  };
  const ctx = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...args) {
    if (type !== "webgl2" || t.mark.gpuEnd) return ctx.call(this, type, ...args);
    once("gpuStart");
    const gl = ctx.call(this, type, ...args);
    once("gpuEnd");
    return gl;
  };
  const compile = WebGL2RenderingContext.prototype.compileShader;
  WebGL2RenderingContext.prototype.compileShader = function (...args) {
    t.shader.push(now());
    return compile.apply(this, args);
  };
  const WorkerClass = window.Worker;
  window.Worker = class extends WorkerClass {
    constructor(url, ...args) {
      super(url, ...args);
      const phase = [now()];
      t.worker.push(phase);
      this.addEventListener("message", () => phase.push(now()), { once: true });
    }
  };
  const watch = new MutationObserver(() => {
    if (document.getElementById("field-gate-login")?.hidden === false) once("guestGate");
    if (document.getElementById("workspace")?.getAttribute("aria-busy") === "false") once("workspace");
    const status = document.getElementById("field-chart-status")?.textContent;
    if (status?.includes("m below") || status?.includes("outside ocean")) once("readout");
  });
  watch.observe(document, { subtree: true, attributes: true, childList: true });
  // The app already imported this module before DOMContentLoaded. Do not fetch it early.
  document.addEventListener(
    "DOMContentLoaded",
    async () => {
      const { Map: GLMap } = await import("/vendor/maplibre-gl.mjs");
      const fire = GLMap.prototype.fire;
      GLMap.prototype.fire = function (e, ...args) {
        const type = typeof e === "string" ? e : e.type;
        if (type === "style.load") once("style");
        if (type === "error") t.errors.push(e.error?.message);
        if (type === "render" || type === "idle") {
          const map = this,
            canvas = map.getCanvas();
          const center = map.getCenter(),
            zoom = map.getZoom();
          const pos = [center.lng, center.lat, zoom].map((n) => Number(n.toFixed(3))).join("/");
          if (t.views.at(-1)?.[0] !== pos) t.views.push([pos, now()]);
          once("frame");
          const id = "field-bathymetry",
            b = map.style.tileManagers[id];
          const coverage = map.getLayer(id)?.implementation?.getCoverage();
          const keys = coverage?.keys ?? new Set((b?.getVisibleCoordinates() ?? []).map(({canonical:v}) => `${v.z}/${v.x}/${v.y}`));
          if (keys.size && !t.mark.depth && probePixels && document.getElementById("field-gate")?.hidden !== false) {
            const gl = canvas.getContext("webgl2");
            const pixels = new Uint8Array(gl.drawingBufferWidth * 4);
            for (const y of [0.2, 0.5, 0.8]) {
              gl.readPixels(
                0,
                Math.floor(y * gl.drawingBufferHeight),
                gl.drawingBufferWidth,
                1,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                pixels,
              );
              for (let i = 40; i < pixels.length; i += 40)
                if (ramp.has((pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2])) {
                  once("depth");
                  break;
                }
              if (t.mark.depth) break;
            }
          }
          if (document.getElementById("field-gate")?.hidden !== false && (
            t.mark.depth ||
            (map.getSource("world") &&
              map.isSourceLoaded("world") &&
              map.style.tileManagers.world.getVisibleCoordinates().length)
          ))
            once("useful");
          if (
            (t.mark.depth || !probePixels) &&
            keys.size &&
            [...keys].every(k => k.startsWith(`${Math.min(Math.round(zoom), map.getSource(id)?.maxzoom ?? Infinity)}/`)) &&
            (coverage?.loaded ?? map.isSourceLoaded(id))
          ) {
            const tiles = [...keys].sort().join(",");
            if (t.target !== tiles) {
              t.target = tiles;
              t.mark.full = now();
            }
          }
          if (type === "idle") {
            t.idleAt = now();
            t.idleView = pos;
          }
        }
        return fire.call(this, e, ...args);
      };
    },
    { once: true },
  );
}

await mkdir("node_modules/.cache", { recursive: true });
const profile = await mkdtemp(resolve("node_modules/.cache/navigation-"));
let ctx;
try {
  ctx = await chromium.launchPersistentContext(profile, { viewport: { width: 960, height: 640 } });
  const p = ctx.pages()[0],
    cdp = await ctx.newCDPSession(p);
  await ctx.addInitScript(instrument, {
    probePixels: !process.env.BENCH_NO_READPIXELS,
    hashTiles: !!process.env.BENCH_HASH,
    colours: depthColours,
  });
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: ["https://miquelmartin.goatcounter.com/*"] });
  if (view === "owner") {
    // HTTP/1.1 static origin; only static assets get the synthetic link, not the two chart providers or fixture APIs.
    await cdp.send("Network.emulateNetworkConditionsByRule", {
      offline: false,
      matchedNetworkConditions: [
        { urlPattern: `${origin}/api/*`, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
        {
          urlPattern: `${origin}/*`,
          latency: 150,
          downloadThroughput: 1.5 * 1024 ** 2,
          uploadThroughput: -1,
        },
      ],
    });
  }
  if (process.env.BENCH_CPU_RATE)
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.BENCH_CPU_RATE) });
  if (process.env.BENCH_CPU) await cdp.send("Profiler.enable");
  const rows = new Map();
  cdp.on("Network.requestWillBeSent", ({ requestId, request, timestamp, wallTime }) =>
    rows.set(requestId, { url: request.url, timestamp, wallTime }));
  cdp.on("Network.responseReceived", ({ requestId, response: r }) =>
    Object.assign(rows.get(requestId) ?? {}, { sw: r.fromServiceWorker, code: r.status }));
  cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength, timestamp }) => {
    if (rows.has(requestId)) Object.assign(rows.get(requestId), {wire:encodedDataLength, end:timestamp});
  });
  for (let i = 0; i <= rounds; i++) {
    rows.clear();
    const profileCpu = process.env.BENCH_CPU && i === rounds;
    if (profileCpu) await cdp.send("Profiler.start");
    const hard = !!process.env.BENCH_HARD && i === rounds;
    if (i === 0) await p.goto(origin);
    else if (hard) await Promise.all([p.waitForNavigation(), cdp.send("Page.reload", { ignoreCache: true })]);
    else await p.reload();
    try {
      await p.waitForFunction(
        (view) =>
          (view === "guest" && navTrace.mark.guestGate) || (navTrace.mark.full &&
          navTrace.idleAt &&
          navTrace.mark.readout &&
          (["guest", "world"].includes(view) || document.getElementById("field-sites").textContent.includes("2 mapped sites"))),
        view,
        { timeout: 45000 },
      );
    } catch (e) {
      console.error(
        await p.evaluate(() => ({
          mark: navTrace.mark,
          views: navTrace.views,
          target: navTrace.target,
          errors: navTrace.errors,
          status: document.querySelector("#field-chart-status")?.textContent,
          sites: document.querySelector("#field-sites")?.textContent,
          gate: document.querySelector("#field-gate")?.innerText,
          decode: navTrace.decode,
        })),
        [...rows.values()].filter(r=>/ngdc|versatiles/.test(r.url)).map(r=>[r.url.split("?")[0],r.code,r.wire]),
      );
      throw e;
    }
    if (profileCpu) {
      const { profile } = await cdp.send("Profiler.stop");
      const nodes = new Map(profile.nodes.map((n) => [n.id, n.callFrame])),
        counts = new Map();
      profile.samples.forEach((id, j) => {
        const f = nodes.get(id),
          k = `${f.functionName} @ ${f.url.split("/").at(-1)}:${f.lineNumber}`;
        counts.set(k, (counts.get(k) ?? 0) + profile.timeDeltas[j] / 1000);
      });
      console.log("Warm main-thread profile (ms)", [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20));
    }
    const summary = await p.evaluate(() => {
      const t = navTrace,
        nav = performance.getEntriesByType("navigation")[0],
        resources = performance.getEntriesByType("resource");
      const timing = (e) => e && [Math.round(e.startTime), Math.round(e.responseEnd)];
      const find = (s) => timing(resources.find((r) => new URL(r.name).pathname === s));
      const scripts = resources.filter(
        (e) =>
          new URL(e.name).origin === location.origin &&
          /\.(mjs|js)$/.test(new URL(e.name).pathname) &&
          !e.name.includes("worker"),
      );
      const gl = document.querySelector("#field-map canvas")?.getContext("webgl2"),
        gpu = gl?.getExtension("WEBGL_debug_renderer_info");
      return {
        gpu: gpu ? gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL) : "unreported",
        timeOrigin: performance.timeOrigin, decode:t.decode,
        nav: nav.type,
        sw: nav.workerStart > 0,
        html: [Math.round(nav.responseStart), Math.round(nav.responseEnd)],
        shellJS: Math.ceil(Math.max(...scripts.map((e) => e.responseEnd))),
        dcl: Math.round(nav.domContentLoadedEventEnd),
        load: Math.round(nav.loadEventEnd),
        fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime),
        session: find("/api/session"),
        library: find("/api/library"),
        admin: find("/api/admin/access"),
        app: find("/src/app.js"),
        cartography: find("/src/field-cartography.js"),
        engine: find("/vendor/maplibre-gl.mjs"),
        country: find("/vendor/country-coder.js"),
        helpImage: find("/images/welcome-dashboard.jpg"),
        analytics: find("/src/page-view.js"),
        ...t.mark,
        idle: t.idleAt,
        views: t.views,
        target: t.target,
        worker: t.worker,
        shader: t.shader.length ? [t.shader[0], t.shader.at(-1)] : [],
        chartOpen: t.db.filter(([name]) => name === "diveatlas-public-chart"),
        chartGets: t.reads.length,
        chartReadWindow: t.reads.length
          ? [Math.min(...t.reads.map((r) => r[0])), Math.max(...t.reads.map((r) => r[1]))]
          : [],
        chartReadsMs: t.reads.reduce((sum, [s, e]) => sum + e - s, 0),
        longTasks: t.long,
        errors: t.errors,
        images: t.images?.sort(),
      };
    });
    const all = [...rows.values()],
      provider = all.filter((r) =>
        /^https:\/\/(?:gis\.ngdc\.noaa\.gov|tiles\.versatiles\.org)\//.test(r.url),
      );
    const sources = {};
    for (const r of provider) {
      const k = r.url.includes("versatiles") ? "mask" : r.url.includes("/query?") ? "catalog" : "numeric";
      const begin = Math.round(r.wallTime*1000-summary.timeOrigin);
      const end = Math.round(begin + (r.end-r.timestamp)*1000);
      const row = sources[k] ??= { first:begin, last:begin, count:0 };
      row.first=Math.min(row.first,begin); if (Number.isFinite(end)) row.last=Math.max(row.last,end); row.count++;
    }
    assert.deepEqual(summary.errors, []);
    if (summary.guestGate) assert.equal(provider.length, 0);
    if (i && !hard) assert.equal(summary.sw, true);
    console.log(
      JSON.stringify({
        view,
        run: i,
        hard,
        ...summary,
        sources,
        swResponses: all.filter((r) => r.sw).length,
        provider: provider.length,
        providerWire: provider.reduce((v, r) => v + (r.wire ?? 0), 0),
        duplicates: provider.length - new Set(provider.map((r) => r.url)).size,
      }),
    );
    if (i === 0) {
      await p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await p.waitForFunction(() => navigator.serviceWorker.controller);
    }
  }
} finally {
  await ctx?.close();
  if (server) server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
