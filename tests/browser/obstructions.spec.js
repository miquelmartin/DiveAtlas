import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";
import { mockCloud } from "./cloud-api.js";

const release = "/chart/obstructions/v1-20261210/";
const toggleName = { name: "Wrecks and obstructions" };
const go = (page, center, zoom) => page.evaluate(([center, zoom]) =>
  { chartUnderTest.jumpTo({ center, zoom }); }, [center, zoom]);
const rendered = (page, layer) => page.evaluate(id => chartUnderTest.getLayer(id)
  ? chartUnderTest.queryRenderedFeatures({ layers: [id] }).map(f => f.properties) : [], layer);

test("wreck reports load by viewport, retain area precision and survive a real offline reload", async ({ page, context }) => {
  const transfers = [], errors = [];
  const florida = Promise.withResolvers();
  let deny = true;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const { status, headers, body } = await serveStatic({ method: req.method, url: url.href }, process.cwd());
    if (url.pathname.startsWith(release)) {
      const key = url.pathname.slice(release.length);
      transfers.push({ key, bytes: body?.length, cookie: req.headers.cookie, referer: req.headers.referer });
      if (deny && key === "points/388_252.json") return res.writeHead(503).end();
      if (key === "points/199_232.json") await florida.promise;
    }
    res.writeHead(status, headers).end(url.pathname === "/src/field-cartography.js"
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
    await page.goto(origin);
    await expect(page.locator("#field-notice")).toHaveText("Sign in with Microsoft");
    await page.waitForFunction(() => !!navigator.serviceWorker.controller && window.chartUnderTest?.loaded());
    await go(page, [0, 20], 1);
    await page.getByRole("button", { name: "Layers", exact: true }).click();
    const toggle = page.getByRole("switch", toggleName);
    await expect(toggle).not.toBeChecked();
    expect(transfers).toEqual([]);
    // A prior release cached under the same origin must never satisfy the current index request.
    await page.evaluate(async () => {
      const { publicChartCache } = await import("/src/public-chart-cache.js");
      const old = `${location.origin}/chart/obstructions/v1-20261209/index.json`;
      const { epoch } = await publicChartCache.read(old, () => null);
      await publicChartCache.write(old, new TextEncoder().encode('{"obsolete":true}').buffer, epoch, Date.now());
    });
    await toggle.check();
    await expect.poll(async () => (await rendered(page, "report-count")).length).toBeGreaterThan(0);
    expect(transfers[0].key).toBe("index.json");
    expect(transfers.slice(1).every(t => t.key.startsWith("overview/"))).toBe(true);
    expect(transfers.reduce((sum, t) => sum + t.bytes, 0)).toBeLessThan(32 * 1024);
    await page.keyboard.press("Escape");

    await go(page, [14.4, 36.22], 8);
    await expect(page.locator("#field-chart-warning")).toContainText("Some wreck and obstruction reports unavailable");
    const cell = () => rendered(page, "report-count").then(v => v.find(c => c.label === "31 marine feature reports in this area"));
    await expect.poll(cell).toMatchObject({ wreck: 25, other: 1, unknown: 5, step: 1 });
    expect(await page.evaluate(() => chartUnderTest.querySourceFeatures("obstructions").some(f =>
      f.properties.role === "area" && f.properties.label === "31 marine feature reports in this area"))).toBe(true);
    expect((await rendered(page, "reported-position")).some(p => p.name === "MV Karwela")).toBe(false);
    await page.getByRole("button", { name: "Layers", exact: true }).click();
    await toggle.uncheck();
    await expect(page.locator("#field-chart-warning")).not.toContainText("wreck and obstruction");
    expect(await page.evaluate(() => !!chartUnderTest.getSource("obstructions"))).toBe(false);
    const off = transfers.length;
    await go(page, [-80.06, 26.23], 10);
    await page.waitForFunction(() => chartUnderTest.loaded());
    expect(transfers).toHaveLength(off);
    deny = false;
    await toggle.check();
    await expect.poll(() => transfers.some(t => t.key === "points/199_232.json")).toBe(true);
    await go(page, [-80.05, 26.23], 10.1);
    await go(page, [-80.06, 26.23], 10);
    florida.resolve();
    const lady = () => rendered(page, "reported-name").then(v => v.find(p => p.name === "Lady Luck"));
    await expect.poll(lady).toMatchObject({ kind: "vessel reef", quality: "FWC LocAccuracy 3" });
    expect(transfers.filter(t => t.key === "points/199_232.json")).toHaveLength(1);
    await page.keyboard.press("Escape");
    await go(page, [14.4, 36.22], 8);
    const karwela = () => rendered(page, "reported-name").then(v => v.find(p => p.name === "MV Karwela"));
    await expect.poll(karwela).toMatchObject({ kind: "wreck", ref: "node/4159831402" });
    const features = await page.evaluate(() => chartUnderTest.getSource("obstructions").getData());
    const geom = role => features.features.find(f => f.properties.role === role && f.properties.wreck === 25 &&
      f.properties.other === 1 && f.properties.unknown === 5 && f.properties.label === "31 marine feature reports in this area").geometry;
    expect(geom("count").coordinates).toEqual([14.5, 36.5]);
    expect(geom("area").coordinates[0]).toEqual([[14,36],[15,36],[15,37],[14,37],[14,36]]);
    expect(features.features.find(f => f.properties.name === "MV Karwela").geometry.coordinates)
      .toEqual([14.286296, 36.016902]);
    const warm = transfers.length;
    await go(page, [-80.06, 26.23], 10);
    await expect.poll(lady).toBeTruthy();
    await go(page, [14.4, 36.22], 8);
    await expect.poll(karwela).toBeTruthy();
    expect(transfers).toHaveLength(warm);
    const adaptation = JSON.parse(await readFile(`.${release}partitions/wikivoyage.json`, "utf8"));
    const aster = Object.entries(adaptation.tiles).filter(([k]) => k.startsWith("points/"))
      .flatMap(([, v]) => v).find(row => row[3] === "Aster");
    await go(page, aster.slice(0, 2), 14);
    await expect.poll(async () => (await rendered(page, "reported-position")).map(p => p.name))
      .toEqual(expect.arrayContaining(["Aster", "Katsu Maru No. 25"]));
    const canvas = page.locator("#field-map .maplibregl-canvas"), box = await canvas.boundingBox();
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    const details = page.locator(".field-report-details");
    await expect(details).toContainText("Aster · wreck structure");
    await expect(details).toContainText("Mast on the wreck");
    await expect(details).toContainText("Horizontal survey error unknown");
    await expect(details.getByRole("link", { name: "Source record" })).toHaveAttribute("href", /oldid=5428883$/);
    await expect(details.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute("href", /by-sa\/4.0/);
    for (const t of transfers) {
      expect(t.cookie).toBeUndefined(); expect(t.referer).toBeUndefined();
    }
    const beforeReload = transfers.length;
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.clearBrowserCache");
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => window.chartUnderTest?.loaded());
    await go(page, [14.4, 36.22], 8);
    await expect.poll(karwela).toBeTruthy();
    await expect.poll(cell).toBeTruthy();
    await expect(page.locator("#field-chart-warning")).not.toContainText("wreck and obstruction reports unavailable");
    expect(transfers).toHaveLength(beforeReload);
    expect(errors).toEqual([]);
  } finally {
    florida.resolve();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
