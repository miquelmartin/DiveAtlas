// Opt-in subroutine of bench-field-zoom.mjs; only the fixed public Monterey fixture is recorded.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

async function tour() {
  const map = window.benchMap,
    source = "field-bathymetry",
    startZ = map.getZoom();
  const now = () => performance.now(),
    pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frames = [],
    motions = [],
    inputs = [];
  let firstMove, sharp, ended, begin, footprint;
  const nativeWidth = map.getCanvas().width,
    widths = new Set([nativeWidth]);
  if (nativeWidth !== Math.round(map.getCanvas().clientWidth * devicePixelRatio))
    throw Error("The previous gesture left the chart below display resolution");
  const ix = zoomCounts.slice(),
    rx = zoomRequests.length;
  const wheel = (e) => {
    begin ??= e.timeStamp;
    inputs.push(e.timeStamp);
  };
  window.addEventListener("wheel", wheel, true);
  const zoom = () => {
    firstMove ??= now();
  };
  const render = () => {
    const at = now(),
      z = map.getZoom();
    frames.push(at);
    widths.add(map.getCanvas().width);
    if (z !== (motions.at(-1)?.[1] ?? startZ)) {
      motions.push([at, z]);
      sharp = undefined;
    }
    if (map.getCanvas().width !== nativeWidth) {
      sharp = undefined;
      return;
    }
    const coverage = map.getLayer(source)?.implementation?.getCoverage();
    if (sharp || !motions.length || !(coverage?.loaded ?? map.isSourceLoaded(source))) return;
    const level = Math.round(z);
    const b = map.getBounds(),
      nw = xyz(b.getWest(), b.getNorth(), level),
      se = xyz(b.getEast(), b.getSouth(), level);
    const keys = coverage?.keys ?? new Set(map.style.tileManagers[source].getVisibleCoordinates()
      .map(({canonical:t}) => `${t.z}/${t.x}/${t.y}`));
    for (let x = nw.x; x <= se.x; x++) for (let y = nw.y; y <= se.y; y++) if (!keys.has(`${level}/${x}/${y}`)) return;
    sharp = at;
    footprint = [...keys].sort();
  };
  const end = () => {
    ended = now();
  };
  const subscriptions = [map.on("render", render), map.on("zoom", zoom), map.on("zoomend", end)];
  try {
    await new Promise((resolve) => {
      window.finishInputs = resolve;
    });
    const status = document.querySelector("#field-chart-status"),
      settled = () =>
        ended && sharp && !map.isMoving() && map.loaded() && status.textContent.includes(" m below ");
    while (!settled() && now() - begin < 30000) await pause(25);
    if (!settled() || !firstMove || zoomErrors.length)
      throw Error(
        `Missing camera/target tiles: ${JSON.stringify({ ended, firstMove, sharp, errors: zoomErrors, status: status.textContent })}`,
      );
    const last = motions.at(-1)[0],
      moving = frames.filter((f) => f >= motions[0][0] && f <= last);
    const gaps = moving
      .slice(1)
      .map((v, i) => v - moving[i])
      .sort((a, b) => a - b);
    return {
      startZ: +startZ.toFixed(2),
      endZ: +map.getZoom().toFixed(2),
      inputs: inputs.length,
      inputMs: Math.round(inputs.at(-1) - begin),
      firstMove: Math.round(firstMove - begin),
      firstFrame: Math.round(motions[0][0] - begin),
      oneLevel: Math.round(motions.find(([, z]) => Math.abs(z - startZ) >= 1)?.[0] - begin) || null,
      lastMotion: Math.round(last - begin),
      zoomend: Math.round(ended - begin),
      sharp: Math.round(sharp - begin),
      frames: moving.length,
      widths: [...widths],
      p95gap: Math.round(gaps[Math.ceil(gaps.length * 0.95) - 1]),
      worst: Math.round(gaps.at(-1)),
      over50: gaps.filter((n) => n > 50).length,
      work: zoomCounts.map((v, i) => v - ix[i]),
      requests: zoomRequests.slice(rx),
      footprint,
      readout: status.textContent,
    };
  } finally {
    subscriptions.forEach((s) => s.unsubscribe());
    window.removeEventListener("wheel", wheel, true);
  }
}

export async function measureCoastalZoom(page, origin) {
  const record = process.argv.includes("--record");
  const dir = new URL("../node_modules/.cache/coastal-zoom/", import.meta.url);
  await mkdir(dir, { recursive: true });
  const missing = new Set();
  await page.route(/^https:\/\/(?:gis\.ngdc\.noaa\.gov|tiles\.versatiles\.org)\//, async (route) => {
    const url = route.request().url(),
      file = new URL(createHash("sha256").update(url).digest("hex"), dir);
    let bytes;
    try {
      bytes = await readFile(file);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      if (!record) {
        missing.add(url);
        return route.abort();
      }
      const r = await route.fetch();
      assert.equal(r.status(), 200);
      assert.doesNotMatch(r.headers()["cache-control"] ?? "", /\b(no-store|private)\b/i);
      bytes = await r.body();
      await writeFile(file, bytes);
    }
    await sleep(url.includes("exportImage") ? 300 : 120);
    await route.fulfill({
      body: bytes,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": url.includes("/query?") ? "application/json" : "application/octet-stream",
      },
    });
  });
  await page.addInitScript(() => {
    window.zoomCounts = [0, 0, 0, 0]; // provider reads, painted bitmaps, texture uploads, public IDB payload reads
    window.zoomRequests = [];
    const fetch = window.fetch;
    window.fetch = (...args) => {
      if (!/^https:\/\/(?:gis\.ngdc\.noaa\.gov|tiles\.versatiles\.org)\//.test(args[0]))
        return fetch(...args);
      zoomCounts[0]++;
      const req = { path: new URL(args[0]).pathname.split("/").slice(-3).join("/") };
      zoomRequests.push(req);
      args[1]?.signal?.addEventListener("abort", () => (req.aborted = true), { once: true });
      return fetch(...args);
    };
    const original = window.createImageBitmap;
    window.createImageBitmap = (image, ...args) => {
      if (image instanceof OffscreenCanvas && image.width === 256) zoomCounts[1]++;
      return original(image, ...args);
    };
    const upload = WebGL2RenderingContext.prototype.texImage2D;
    WebGL2RenderingContext.prototype.texImage2D = function (...args) {
      zoomCounts[2]++;
      return upload.apply(this, args);
    };
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) {
      if (this.name === "bytes" && this.transaction.db.name === "diveatlas-public-chart") zoomCounts[3]++;
      return get.apply(this, args);
    };
  });
  await page.goto(origin);
  await page.waitForFunction(
    () =>
      window.benchMap?.getLayer("field-bathymetry") &&
      benchMap.loaded() &&
      document.querySelector("#field-sites").textContent === "63 mapped sites" &&
      document.querySelector(".field-pin"),
  );
  console.log(
    await page.evaluate(async () => {
      window.xyz = (await import("/src/field-bathymetry.js")).tileAt;
      window.zoomErrors = [];
      benchMap.on("error", (e) => zoomErrors.push(e.error?.message));
      const gl = benchMap.getCanvas().getContext("webgl2");
      const renderer = gl.getExtension("WEBGL_debug_renderer_info");
      return {
        gpu: renderer ? gl.getParameter(renderer.UNMASKED_RENDERER_WEBGL) : "unreported",
        dpr: devicePixelRatio,
        markers: document.querySelectorAll(".field-pin").length,
      };
    }),
  );
  const cdp = await page.context().newCDPSession(page);
  const dpr = await page.evaluate(() => devicePixelRatio);
  const profile = process.argv.includes("--profile");
  if (profile) await cdp.send("Profiler.enable");
  for (const kind of ["wheel", "trackpad"]) {
    for (let cycle = 0; cycle < 3; cycle++) {
      await page.evaluate(() => benchMap.jumpTo({ center: [-121.912, 36.633], zoom: 11 }));
      await page
        .waitForFunction(
          () =>
            benchMap.loaded() &&
            document.querySelector("#field-chart-status").textContent.includes(" m below "),
        )
        .catch(async (e) => {
          console.error(
            await page.evaluate(() => [
              benchMap.getCenter(),
              benchMap.getZoom(),
              benchMap.loaded(),
              zoomErrors,
              document.querySelector("#field-chart-status").textContent,
            ]),
          );
          throw e;
        });
      if (profile && cycle === 2) await cdp.send("Profiler.start");
      for (const sign of [-1, -1, 1, 1]) {
        const rect = await page.locator("#field-map canvas").boundingBox(),
          result = page.evaluate(tour);
        await page.waitForFunction(() => window.finishInputs);
        const n = kind === "wheel" ? (process.argv.includes("--half-wheel") ? 3 : 6) : 32,
          dt = kind === "wheel" ? 75 : 12;
        const start = performance.now(),
          pending = [];
        for (let i = 0; i < n; i++) {
          await sleep(Math.max(0, start + i * dt - performance.now()));
          pending.push(
            cdp.send("Input.dispatchMouseEvent", {
              type: "mouseWheel",
              x: rect.x + rect.width / 2,
              y: rect.y + rect.height / 2,
              deltaX: 0,
              deltaY: sign * (kind === "wheel" ? 120 : 3) * dpr,
            }),
          );
        }
        await Promise.all(pending);
        await page.evaluate(() => {
          window.finishInputs();
          window.finishInputs = null;
        });
        console.log(JSON.stringify({ cycle, kind, direction: sign < 0 ? "in" : "out", ...(await result) }));
      }
      if (profile && cycle === 2) {
        const { profile: p } = await cdp.send("Profiler.stop");
        const nodes = new Map(p.nodes.map((n) => [n.id, n.callFrame])),
          times = new Map();
        p.samples.forEach((s, i) => {
          const f = nodes.get(s),
            key = `${f.functionName} ${f.url.split("/").at(-1)}:${f.lineNumber}`;
          times.set(key, (times.get(key) ?? 0) + p.timeDeltas[i] / 1000);
        });
        console.log("Warm CPU (ms)", [...times].sort((a, b) => b[1] - a[1]).slice(0, 20));
      }
    }
  }
  // Compare identical final cameras without making GPU readbacks during timed motion.
  await page.evaluate(async () => {
    const idle = benchMap.once("idle");
    benchMap.jumpTo({ center: [-121.912, 36.633], zoom: 13 });
    await idle;
  });
  console.log(
    "Matched z13 frame",
    await page.evaluate(async () => {
      const rgba = await new Promise((resolve) => {
        benchMap.once("render", () => {
          const gl = benchMap.getCanvas().getContext("webgl2"),
            w = gl.drawingBufferWidth,
            h = gl.drawingBufferHeight;
          const bytes = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          resolve(bytes);
        });
        benchMap.triggerRepaint();
      });
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256", rgba))]
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
    }),
  );
  assert.equal(missing.size, 0, `Replay lacks ${missing.size} provider responses`);
}
