// Opt-in public-coordinate benchmark; see chart/BATHYMETRY.md for record/replay instructions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const mode = process.argv[2] ?? "replay";
assert.ok(["record", "live", "replay", "restart"].includes(mode));
const rev = process.env.BENCH_REV;
if (rev) assert.match(rev, /^[a-f0-9]{7,40}$/);
const dir = new URL("../node_modules/.cache/field-loading/", import.meta.url);
await mkdir(dir, { recursive: true });
const file = (url) => new URL(createHash("sha256").update(url).digest("hex"), dir);
const remote = /^https:\/\/(?:gis\.ngdc\.noaa\.gov|tiles\.versatiles\.org)\//;
const sourceFile = (name) => rev
  ? execFileSync("git", ["show", `${rev}:${name}`])
  : readFile(new URL(`../${name}`, import.meta.url));
const html = `<link rel="stylesheet" href="/vendor/maplibre-gl.css">
  <div id="map" style="position:fixed;inset:0"></div>
  <div><strong id="field-depth-title"></strong><small id="field-chart-status"></small></div>
  <p id="field-chart-warning" hidden></p><i id="field-reticle"><span id="field-sounding"></span></i>
  <div hidden id="field-depth-band"><input id="field-exaggerate" type="checkbox">
  <input id="field-shallow" type="range" step="any"><input id="field-deep" type="range" step="any"><input id="field-contours" type="checkbox">
  <span id="field-depth-window"></span><input id="field-fit-depths" type="checkbox" checked>
  <input id="field-roads" type="checkbox" checked><input id="field-rivers" type="checkbox" checked>
  <input id="field-terrain" type="checkbox"><div id="field-terrain-options">
  <div id="field-terrain-key"></div><input id="field-fit-terrain" type="checkbox"></div></div>`;

// No account, logbook, or analytics. Live/record use the normal browser HTTP cache.
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/") return res.setHeader("Content-Type", "text/html").end(html);
  if (!/^\/(?:src\/(?:field-[\w-]+|public-chart-cache)\.js|vendor\/[\w.-]+|chart\/[\w.-]+)$/.test(path))
    return res.writeHead(404).end();
  try {
    const body = path.startsWith("/src/")
      ? await sourceFile(path.slice(1))
      : await readFile(new URL(`..${path}`, import.meta.url));
    const type = path.endsWith(".css") ? "text/css" :
      /\.m?js$/.test(path) ? "text/javascript" : "application/octet-stream";
    res.setHeader("Content-Type", type).end(body);
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
}).listen(0, "127.0.0.1");

async function prepareChart() {
  const { chartMap, attachChart } = await import("/src/field-cartography.js");
  window.xyz = (await import("/src/field-bathymetry.js")).tileAt;
  window.trace = { requests: [], paint: [], errors: [] };
  const fetch = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    if (!String(url).startsWith("https:")) return fetch(url, opts);
    const item = { url: String(url), start: performance.now() };
    trace.requests.push(item);
    try {
      const r = await fetch(url, opts);
      item.headers = performance.now();
      item.policy = r.headers.get("cache-control");
      item.status = r.status;
      for (const method of ["arrayBuffer", "json"]) {
        const read = r[method].bind(r);
        r[method] = async () => {
          try {
            const body = await read();
            item.bytes = body.byteLength ?? JSON.stringify(body).length;
            return body;
          } finally {
            item.end = performance.now();
            item.aborted = opts?.signal?.aborted;
          }
        };
      }
      return r;
    } catch (error) {
      item.aborted = opts?.signal?.aborted;
      item.end = performance.now();
      throw error;
    }
  };
  const timing = new WeakMap(), proto = OffscreenCanvasRenderingContext2D.prototype;
  const create = proto.createImageData, bitmap = window.createImageBitmap.bind(window);
  proto.createImageData = function (...args) {
    timing.set(this.canvas, performance.now());
    return create.apply(this, args);
  };
  window.createImageBitmap = async (canvas, ...args) => {
    const image = await bitmap(canvas, ...args);
    if (timing.has(canvas)) trace.paint.push(performance.now() - timing.get(canvas));
    return image;
  };
  window.chart = chartMap(document.getElementById("map"));
  // Start with just the world overview so all upstream requests belong to the measured camera.
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  attachChart(chart, document.getElementById("field-chart-status"));
  chart.on("error", (e) => trace.errors.push(e.error?.message));
}

async function measure({ step, x, y, zoom, delta }) {
  const start = performance.now(), req = trace.requests.length, paint = trace.paint.length;
  const id = "field-bathymetry", gl = chart.getCanvas().getContext("webgl2");
  const status = document.getElementById("field-chart-status");
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let first, full, readoutMs;
  const observer = new MutationObserver(() => {
    if (readoutMs === undefined && status.textContent.includes(" m below "))
      readoutMs = performance.now() - start;
  });
  const render = () => {
    const ids = chart.style.tileManagers[id]?.getVisibleCoordinates() ?? [];
    const coverage = chart.getLayer(id)?.implementation?.getCoverage();
    if (!(coverage?.keys.size ?? ids.length)) return;
    if (first === undefined) {
      // Only real deep-water colours in these fixtures have this dark blue signature.
      // Read the delivered WebGL frame, not the numerical label or a network completion.
      const row = new Uint8Array(gl.drawingBufferWidth * 4);
      for (const f of [0.2, 0.5, 0.8]) {
        gl.readPixels(0, Math.floor(gl.drawingBufferHeight * f), gl.drawingBufferWidth, 1,
          gl.RGBA, gl.UNSIGNED_BYTE, row);
        for (let i = 40; i < row.length; i += 40) {
          if (row[i] < 100 && row[i + 2] > row[i + 1] && row[i + 1] > row[i]) {
            first = performance.now() - start;
            break;
          }
        }
        if (first !== undefined) break;
      }
    }
    if (first === undefined || full !== undefined || !(coverage?.loaded ?? chart.isSourceLoaded(id))) return;
    // At these north-up, non-wrapping views every visible XYZ must be rendered at target zoom.
    const b = chart.getBounds(), nw = xyz(b.getWest(), b.getNorth(), zoom),
      se = xyz(b.getEast(), b.getSouth(), zoom);
    const target = coverage?.keys ?? new Set(ids.map(({canonical:t}) => `${t.z}/${t.x}/${t.y}`));
    for (let col = nw.x; col <= se.x; col++)
      for (let row = nw.y; row <= se.y; row++)
        if (!target.has(`${zoom}/${col}/${row}`)) return;
    full = performance.now() - start;
  };
  if (step === "interrupted") {
    chart.jumpTo({ center: [x + 4.4 * delta, y], zoom });
    await wait(90);
  }
  observer.observe(status, { childList: true });
  chart.on("render", render);
  chart.jumpTo({ center: [x, y], zoom });
  chart.triggerRepaint();
  try {
    while ((full === undefined || readoutMs === undefined) && performance.now() - start < 30000)
      await wait(20);
    if (full === undefined || readoutMs === undefined)
      throw Error(`Missing target coverage/readout: ${status.textContent}; ${trace.errors.join("; ")}`);
  } finally {
    chart.off("render", render);
    observer.disconnect();
  }
  await wait(100); // include cancellations from the obsolete camera
  return {
    firstMs: Math.round(first), fullMs: Math.round(full), readoutMs: Math.round(readoutMs),
    readout: status.textContent, paint: trace.paint.slice(paint), errors: [...trace.errors],
    requests: trace.requests.slice(req).map((v) => ({
      ...v, start: Math.round(v.start - start), end: Math.round(v.end - start),
    })),
  };
}

const cold = new Map();
async function visit(browser, [basin, lng, lat, z], profile, phase) {
  const options = { viewport: { width: 960, height: 640 }, serviceWorkers: "block" };
  const persistent = profile && await chromium.launchPersistentContext(profile, options);
  try {
    const page = persistent ? persistent.pages()[0] : await browser.newPage(options);
    const transfers = new Map(), cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    if (profile) {
      await cdp.send("Network.clearBrowserCache");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    }
    if (phase === "reopened") await page.route(remote, route => route.abort());
    cdp.on("Network.responseReceived", ({ requestId, response: r }) => {
      if (remote.test(r.url)) transfers.set(requestId, { url: r.url, cached: r.fromDiskCache || r.fromPrefetchCache });
    });
    cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
      const item = transfers.get(requestId);
      if (item) item.encoded = encodedDataLength;
    });
    const pending = [], missing = new Set();
    if (mode === "record") page.on("response", (response) => {
      if (remote.test(response.url()) && response.ok()) {
        pending.push(response.body().then((b) => writeFile(file(response.url()), b)).catch((error) => {
          if (!response.request().failure()) throw error;
        }));
      }
    });
    if (mode === "replay") {
      let nextByte = 0;
      await page.route(remote, async (route) => {
        const url = route.request().url();
        let body;
        try {
          body = await readFile(file(url));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          missing.add(url);
        }
        // Fixed service latency and a shared 2 MiB/s downlink; no browser HTTP cache in replay.
        await sleep(url.includes("exportImage") ? 300 : 120);
        if (!body) return route.abort();
        nextByte = Math.max(performance.now(), nextByte) + body.length / 2097.152;
        await sleep(Math.max(0, nextByte - performance.now()));
        await route.fulfill({ body, headers: {
          "access-control-allow-origin": "*", "cache-control": "no-store",
          "content-type": url.includes("/query?") ? "application/json" : "application/octet-stream",
        } });
      });
    }
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(prepareChart);
    await page.waitForFunction(() => chart.getLayer("osm-streams") && chart.loaded());
    await page.evaluate(() => { delete navigator.onLine; });
    const delta = 360 / 2 ** z, panned = lng + (basin === "Atlantic" ? 1.3 : 0.9) * delta;
    const frames = [];
    for (const [step, x, zoom] of profile ? [[phase, lng, z]] : [
      ["cold", lng, z], ["pan", panned, z], ["zoom", panned, z + 1],
      ["revisit", lng, z], ["interrupted", lng, z],
    ]) {
      transfers.clear();
      const result = await page.evaluate(measure, { step, x, y: lat, zoom, delta });
      assert.deepEqual(result.errors, []);
      assert.match(result.readout, basin === "Atlantic" ? /below EGM2008.*ETOPO/ : /below MHW.*Monterey DEM/);
      const { requests, firstMs, fullMs, readoutMs } = result;
      const urls = requests.map((r) => r.url), numeric = requests.filter((r) => r.url.includes("/exportImage?"));
      for (const r of requests) assert.ok(!missing.has(r.url) || r.aborted, `Missing recording: ${r.url}`);
      const network = [...transfers.values()];
      if (profile) {
        const sample = await page.evaluate(async ({ lng, lat, zoom }) => {
          const { createBathymetryProvider } = await import("/src/field-bathymetry.js");
          const p = createBathymetryProvider({ addProtocol() {}, removeProtocol() {} });
          try { return await p.sample({ lng, lat }, zoom); } finally { p.destroy(); }
        }, { lng, lat, zoom });
        assert.equal(sample.state, "depth");
        if (phase === "cold") {
          assert.ok(numeric.length && urls.some(u => u.includes("versatiles")) && urls.some(u => u.includes("/query?")));
          cold.set(basin, sample);
        } else {
          assert.deepEqual(sample, cold.get(basin));
          assert.equal(await page.evaluate(() => trace.requests.length), 0);
        }
        console.log(`${basin} ${phase}: ${sample.depth} m below ${sample.datum}`);
      }
      console.log(JSON.stringify({
        basin, step, firstMs, fullMs, readoutMs, catalog: urls.filter(u => u.includes("/query?")).length,
        numeric: numeric.length, mask: urls.filter((u) => u.includes("versatiles")).length,
        duplicates: urls.length - new Set(urls).size, bytes: requests.reduce((n, r) => n + (r.bytes || 0), 0),
        aborts: requests.filter((r) => r.aborted).length, firstExportMs: numeric[0]?.start,
        paintMs: Math.round(result.paint.reduce((n, v) => n + v, 0)),
        ...(mode === "replay" ? {} : {
          wireBytes: network.reduce((v, r) => v + (r.encoded || 0), 0),
          cached: network.filter((r) => r.cached || r.encoded === 0).length,
        }),
      }));
      frames.push({ step, ...result, network });
    }
    await Promise.all(pending);
    if (!profile)
      await writeFile(new URL(`trace-${rev ?? "work"}-${mode}-${basin}.json`, dir), JSON.stringify(frames));
    if (!persistent) await page.close();
  } finally {
    if (persistent) await persistent.close();
  }
}

let browser;
try {
  await once(server, "listening");
  if (mode !== "restart") browser = await chromium.launch();
  for (const view of [["Atlantic", -35.04, -2.14, 8], ["Monterey", -122.09, 36.78, 11]]) {
    if (browser) await visit(browser, view);
    else {
      const profile = await mkdtemp(fileURLToPath(new URL("profile-", dir)));
      try {
        await visit(null, view, profile, "cold");
        await visit(null, view, profile, "reopened");
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
} finally {
  await browser?.close();
  server.close();
}
