import { chromium } from "playwright";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { mockCloud } from "../tests/browser/cloud-api.js";

const server = fork(new URL("./serve.mjs", import.meta.url), ["0"]);
const phone = process.argv.includes("--phone");
const coastal = process.argv.includes("--coastal");
const viewport = phone
  ? { width: 390, height: 785 }
  : coastal ? { width: 960, height: 640 } : { width: 1280, height: 800 };
let browser;
try {
  const [{ port }] = await once(server, "message");
  const origin = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport,
    isMobile: phone,
    deviceScaleFactor: phone ? 2 : Number(process.env.BENCH_DPR || 1),
    hasTouch: true,
    serviceWorkers: "block",
  });
  const page = await context.newPage(),
    api = await mockCloud(page, { liveChart: coastal });
  const { dives, mappings, profiles } = api.backup.data;
  for (let i = 0; i < 63; i++) {
    const key = `site${i}`,
      site = `Site ${i}`,
      location = coastal ? "Monterey fixture" : "Fuerteventura";
    mappings.push({
      key,
      site,
      location,
      longitude: (coastal ? -121.912 : -13.85) + ((i % 9) - 4) * 0.009,
      latitude: (coastal ? 36.633 : 28.749) + (Math.floor(i / 9) - 3) * 0.008,
      confidence: "Exact",
    });
    for (let d = 0; d < 4; d++) {
      const id = `d${i * 4 + d}`;
      dives.push({
        id,
        number: i * 4 + d,
        mappingKey: key,
        site,
        location,
        contentHash: id,
        computer: {},
        decompression: {},
        dateTime: "2025-06-02T10:00:00Z",
        maxDepth: 23,
        durationSeconds: 2400,
      });
      profiles.push({
        diveId: id,
        samples: [
          { time: 0, depth: 0 },
          { time: 200, depth: 20 },
          { time: 2000, depth: 23 },
          { time: 2400, depth: 0 },
        ],
      });
    }
  }
  await page.route("https://miquelmartin.goatcounter.com/**", (r) => r.abort());
  const rev = process.env.BENCH_REV;
  if (rev && !/^[a-f0-9]{7,40}$/.test(rev)) throw Error("Invalid BENCH_REV");
  const source = rev ? execFileSync("git", ["show", `${rev}:src/field-cartography.js`], { encoding: "utf8" })
    : await readFile("src/field-cartography.js", "utf8");
  await page.route("**/src/field-cartography.js", (r) =>
    r.fulfill({
      contentType: "text/javascript",
      body: source.replace("return map;", "return window.benchMap = map;"),
    }),
  );
  if (coastal) {
    const { measureCoastalZoom } = await import("./measure-coastal-zoom.mjs");
    await measureCoastalZoom(page, origin);
  } else await measureControls(page, context, origin);
} finally {
  await browser?.close();
  server.kill();
}

async function measureControls(page, context, origin) {
  await page.goto(origin);
  await page.waitForFunction(() => window.benchMap?.getLayer("field-bathymetry") && benchMap.loaded());
  await page.evaluate(() => {
    const gl = benchMap.getCanvas().getContext("webgl2");
    if (!gl) throw Error("Benchmark requires real WebGL2");
    new PerformanceObserver((list) => {
      if (window.metrics)
        metrics.tasks.push(...list.getEntries().map((e) => e.duration));
    }).observe({ entryTypes: ["longtask"] });
  });
  const cdp = await context.newCDPSession(page);
  const round = (n) => +n.toFixed(2);
  for (const [kind, z] of [
    ["wheel", 12],
    ["wheel", 14],
    ["button", 13],
    ["pinch", 13],
  ]) {
    const trials = [];
    for (let i = 0; i < 3; i++) {
      // MapLibre's 512px zoom convention is one level below Leaflet's 256px convention.
      await page.evaluate(
        (z) => benchMap.jumpTo({ center: [-13.85, 28.749], zoom: z - 1 }),
        z,
      );
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        const m = (window.metrics = {
            start: performance.now(),
            events: [],
            firstZoom: null,
            gaps: [],
            tasks: [],
          }),
          map = benchMap;
        m.end = () =>
          m.events.push([performance.now() - m.start, map.getZoom()]);
        map.on("zoomend", m.end);
        m.zoom = () => {
          m.firstZoom ??= performance.now() - m.start;
        };
        map.on("zoom", m.zoom);
        let last = performance.now();
        function frame(now) {
          if (window.metrics !== m) return;
          m.gaps.push(now - last);
          last = now;
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      });
      if (kind === "wheel") {
        await page.evaluate(async () => {
          for (let i = 0; i < 24; i++) {
            benchMap.getCanvas().dispatchEvent(
              new WheelEvent("wheel", {
                deltaY: -8,
                deltaMode: 0,
                clientX: innerWidth * (700 / 1280),
                clientY: innerHeight * (440 / 800),
                bubbles: true,
                cancelable: true,
              }),
            );
            await new Promise((r) => setTimeout(r, 16));
          }
        });
      } else if (kind === "button") {
        await page.locator("#field-plus").evaluate((b) => b.click());
      } else {
        const points = (offset) => [
          { x: viewport.width / 2 - offset, y: viewport.height / 2, id: 1 },
          { x: viewport.width / 2 + offset, y: viewport.height / 2, id: 2 },
        ];
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: points(55),
        });
        for (let i = 1; i <= 8; i++) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: points(55 + i * 7),
          });
          await page.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      }
      await page.waitForTimeout(550);
      const m = await page.evaluate(() => {
        const m = metrics;
        benchMap.off("zoomend", m.end);
        benchMap.off("zoom", m.zoom);
        window.metrics = null;
        return {
          events: m.events,
          firstZoom: m.firstZoom,
          gaps: m.gaps,
          tasks: m.tasks,
          z: benchMap.getZoom(),
        };
      });
      trials.push({
        delta: round(m.z - (z - 1)),
        commits: m.events.length,
        firstZoomMs: Math.round(m.firstZoom),
        settledMs: Math.round(m.events.at(-1)?.[0] ?? 0),
        maxFrameMs: Math.round(Math.max(...m.gaps)),
        longTasksMs: Math.round(m.tasks.reduce((a, b) => a + b, 0)),
      });
    }
    console.log(JSON.stringify({ viewport, kind, z, trials }));
  }
}
