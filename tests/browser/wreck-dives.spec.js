import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";
import { mockCloud } from "./cloud-api.js";

const release = "/chart/wreck-dives/v4-20261211/";
const retired = "/chart/wreck-dives/v3-20261210/";
const oldWorker = `
  self.addEventListener("install", e => e.waitUntil(caches.open("diveatlas-shell-v65")
    .then(c => c.put("/src/field-wreck-dives.js", new Response("/* installed dive-only renderer */")))));
  self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
`;
const go = (page, center, zoom) => page.evaluate(([center, zoom]) => {
  chartUnderTest.jumpTo({ center, zoom });
}, [center, zoom]);
const pins = page => page.evaluate(() => chartUnderTest.getLayer("wreck-dive-pin")
  ? chartUnderTest.queryRenderedFeatures({ layers: ["wreck-dive-pin"] }).map(f => f.properties.name) : []);
const contains = async (page, ...names) => expect.poll(() => pins(page)).toEqual(expect.arrayContaining(names));
const toggle = page => page.getByRole("switch", { name: "Wrecks", exact: true });
const layers = page => page.getByRole("button", { name: "Layers", exact: true }).click();
const hilma = [-68.290118, 12.103752], gozo = [14.286296, 36.016902];
const {sites} = JSON.parse(await readFile(`.${release}wrecks.json`, "utf8"));
const registerWreck = sites.find(s => s.id === "ie_W09908");

for (const upgrade of [false, true]) {
  test(`${upgrade ? "Installed dive-only" : "Fresh"} client sees the general wreck catalogue, including after offline reload`, async ({ page, context }) => {
    let legacy = upgrade, deny = !upgrade;
    const transfers = [], retiredRequests = [], errors = [], delayed = Promise.withResolvers();
    const server = createServer(async (req, res) => {
      const { pathname, href } = new URL(req.url, "http://localhost");
      if (pathname === "/sw.js" && legacy) return res.setHeader("Content-Type", "text/javascript").end(oldWorker);
      if (pathname.startsWith(retired) || pathname === "/src/field-obstructions.js") retiredRequests.push(pathname);
      const { status, headers, body } = await serveStatic({ method: req.method, url: href }, process.cwd());
      if (pathname.startsWith(release)) {
        const key = pathname.slice(release.length);
        transfers.push({ key, bytes: body?.length, cookie: req.headers.cookie, referer: req.headers.referer });
        if (key === "points/194_126.json" && deny) return res.writeHead(503).end();
        if (key === "points/111_102.json") await delayed.promise;
      }
      res.writeHead(status, headers).end(pathname === "/src/field-cartography.js"
        ? body.toString().replace("return map;", "return window.chartUnderTest = map;") : body);
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const origin = `http://127.0.0.1:${server.address().port}`;
      const api = await mockCloud(page);
      api.session = { status: "unauthenticated", user: null, csrfToken: null };
      page.on("pageerror", e => errors.push(e.message));
      await page.setViewportSize({ width: 1100, height: 760 });
      await context.addCookies([{ name: "not-for-public-tiles", value: "private", url: origin }]);
      if (upgrade) {
        await page.goto(`${origin}/chart/README.md`);
        await page.evaluate(async root => {
          await navigator.serviceWorker.register("/sw.js");
          await navigator.serviceWorker.ready;
          localStorage.setItem("diveatlas-layer-obstructions", "on");
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          const old = {
            index: { tiles: ["points/38_25"] },
            "points/38_25": [{id:"fixture",name:"Obsolete inventory",position: [14.286296,36.016902],types:["wreck"]}],
          };
          for (const [k, rows] of Object.entries(old)) {
            await publicChartCache.write(`${location.origin}${root}${k}.json`,
              new TextEncoder().encode(JSON.stringify(rows)).buffer, 0, Date.now());
          }
        }, retired);
        await page.waitForFunction(() => !!navigator.serviceWorker.controller);
        legacy = false;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await expect.poll(() => page.evaluate(() => caches.has("diveatlas-shell-v65"))).toBe(false);
        // The new shell is installed, but only the previous catalogue was saved.
        // Even a disconnected first visit to the same region must not show it.
        await context.setOffline(true);
        await page.goto(origin);
        await page.waitForFunction(() => window.chartUnderTest?.loaded());
        await go(page, gozo, 14);
        await expect(page.locator("#field-chart-warning")).toContainText("Some wrecks unavailable");
        expect(await pins(page)).toEqual([]);
        expect(await page.evaluate(() => !!chartUnderTest.getSource("obstructions"))).toBe(false);
        expect(transfers).toEqual([]);
        await context.setOffline(false);
      }
      await page.goto(origin);
      await expect(page.locator("#field-notice")).toHaveText("Sign in with Microsoft");
      await page.waitForFunction(() => !!navigator.serviceWorker.controller && window.chartUnderTest?.loaded());
      await go(page, [0, 20], 1);
      await layers(page);
      if (!upgrade) {
        await expect(toggle(page)).not.toBeChecked();
        expect(transfers).toEqual([]);
        await toggle(page).check();
      } else {
        await expect(toggle(page)).toBeChecked();
      }
      await expect.poll(async () => (await pins(page)).length).toBeGreaterThan(0);
      expect(transfers[0].key).toBe("index.json");
      if (!upgrade) {
        expect(transfers.slice(1).every(t => t.key.startsWith("overview/"))).toBe(true);
        expect(transfers.reduce((sum, t) => sum + t.bytes, 0)).toBeLessThan(40 * 1024);
      }
      await page.keyboard.press("Escape");
      await go(page, gozo, 6);
      await expect.poll(() => transfers.some(t => t.key.startsWith("regional/"))).toBe(true);
      await go(page, gozo, 14);
      if (deny) {
        await expect(page.locator("#field-chart-warning")).toContainText("Some wrecks unavailable");
        deny = false;
      } else await contains(page, "MV Karwela");
      await layers(page);
      await toggle(page).uncheck();
      expect(await page.evaluate(() => !!chartUnderTest.getSource("wreck-dives"))).toBe(false);
      const off = transfers.length;
      await go(page, hilma, 13);
      await page.waitForFunction(() => chartUnderTest.loaded());
      expect(transfers).toHaveLength(off);
      await toggle(page).check();
      await expect.poll(() => transfers.some(t => t.key === "points/111_102.json")).toBe(true);
      await go(page, hilma, 14);
      await go(page, hilma, 13);
      delayed.resolve();
      await contains(page, "Hilma Hooker");
      expect(transfers.filter(t => t.key === "points/111_102.json")).toHaveLength(1);
      await page.keyboard.press("Escape");
      const canvas = page.locator("#field-map .maplibregl-canvas"), box = await canvas.boundingBox();
      await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
      const details = page.locator(".field-wreck-details");
      await expect(details).toContainText("Approximate published wreck position");
      await expect(details).toContainText("same OpenStreetMap object");
      await expect(details).toContainText("Type: wreck");
      await expect(details).toContainText("Submersion");
      await expect(details.getByRole("link", { name: "Researched guide" })).toHaveAttribute("href", "https://scuba.guide/site/bonaire-hilma-hooker");
      await page.getByRole("button", { name: "Close popup" }).click();
      await go(page, gozo, 14);
      await contains(page, "MV Karwela", "MV Xlendi", "MV Cominoland");
      await expect(page.locator("#field-chart-warning")).not.toContainText("wrecks unavailable");
      const data = await page.evaluate(() => chartUnderTest.getSource("wreck-dives").getData());
      expect(data.features.every(f => f.geometry.type === "Point" && f.properties.name && f.properties.icon === "dive-liner")).toBe(true);
      const style = await page.evaluate(async () => {
        const { diveSiteIcon } = await import("/src/field-wreck-dives.js");
        const layer = chartUnderTest.getStyle().layers.find(l => l.id === "wreck-dive-pin");
        const icons = [["reef", "artificial_reef", "wreck"], ["cave", "quarry"], ["lake"], ["dive-spot"]].map(diveSiteIcon);
        return { type: layer.type, image: layer.layout["icon-image"], icons,
          registered: icons.slice(0, 3).every(icon => chartUnderTest.hasImage(icon)) };
      });
      expect(style).toEqual({ type: "symbol", image: ["get", "icon"], icons: ["dive-liner", "dive-bridge", "dive-ridge", undefined], registered: true });
      expect(await page.evaluate(() => chartUnderTest.getStyle().layers.map(l => l.id))).not.toContain("report-outline");
      await go(page, registerWreck.position, 13);
      await contains(page, registerWreck.name);
      const warm = transfers.length;
      await go(page, [0, 0], 11);
      await expect.poll(() => pins(page)).toEqual([]);
      await go(page, hilma, 13);
      await contains(page, "Hilma Hooker");
      await go(page, gozo, 14);
      await contains(page, "MV Karwela");
      expect(transfers).toHaveLength(warm);
      expect(transfers.some(t => t.key === "wrecks.json" || t.cookie || t.referer)).toBe(false);
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      await context.setOffline(true);
      await page.reload();
      await page.waitForFunction(() => window.chartUnderTest?.loaded());
      await go(page, registerWreck.position, 13);
      await contains(page, registerWreck.name);
      await go(page, gozo, 14);
      await contains(page, "MV Karwela", "MV Xlendi", "MV Cominoland");
      await go(page, hilma, 13);
      await contains(page, "Hilma Hooker");
      expect(await page.evaluate(() => !!chartUnderTest.getSource("obstructions"))).toBe(false);
      expect(retiredRequests).toEqual([]);
      expect(transfers).toHaveLength(warm);
      expect(errors).toEqual([]);
    } finally {
      delayed.resolve();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
