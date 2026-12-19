import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { mockCloud } from "./cloud-api.js";
import { bathymetryGrids, numericTileURL } from "../../src/field-bathymetry.js";
import { numeric, oceanTile } from "../fixtures/ocean-grid.js";

const canvas = "#field-map canvas.maplibregl-canvas";
const gate = "#field-gate";
const guest = { status: "unauthenticated", user: null, csrfToken: null };
async function expectSplash(page) {
  await expect(page.locator(gate).getByRole("status")).toHaveText("Getting things ready");
  await expect(page.getByRole("img", { name: "DiveAtlas" })).toBeVisible();
  await expect(page.locator(gate)).toHaveJSProperty("innerText", "Getting things ready");
  await expect(page.locator(".field-brand")).toBeHidden();
  await expect(page.locator("#field-map")).toHaveCSS("opacity", "0");
  await expect(page.locator(".field-utilities")).toBeHidden();
  await expect(page.locator("#field-gate-login")).toBeHidden();
}
function watchTiles(page) {
  const requests = [];
  page.on("request", r => {
    if (/tiles\.versatiles|ngdc\.noaa|arcgisonline|tile\.openstreetmap|tiles\.openseamap|\/chart\//.test(r.url()))
      requests.push(r.url());
  });
  return requests;
}
async function capture(page, info, name) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: "image/png" });
}
const catalog = JSON.stringify({ features: bathymetryGrids.map((g,i) =>
  ({ attributes: { Name: g.name, OBJECTID: i+1, LowPS: g.arcsec/3600 } })) });

test.describe("map admission", () => {
  test.use({ serviceWorkers: "block" });
  test("the first mobile paint shows the splash before scripts, then the sign-in screen", async ({ page }, info) => {
    await page.setViewportSize({width:390, height:844});
    const api = await mockCloud(page);
    api.session = guest;
    const script = Promise.withResolvers(), session = Promise.withResolvers();
    await page.route("**/src/app.js", async r => { await script.promise; await r.fallback(); });
    await page.route("**/api/session", async r => { await session.promise; await r.fallback(); });
    try {
      await page.goto("/", {waitUntil:"commit"});
      await expectSplash(page);
      script.resolve();
      await page.waitForLoadState();
      await expectSplash(page);
      await capture(page, info, "Mobile splash");
      const logo = page.locator(`${gate} img`);
      await logo.evaluate(img => img.decode());
      expect(await logo.evaluate(img => img.naturalWidth)).toBeGreaterThanOrEqual(400);
      for (const [width, height, compact] of [[390,844,false],[1280,720,false],[568,240,true],[260,480,true]]) {
        await page.setViewportSize({width, height});
        const box = await logo.boundingBox();
        if (compact) expect(box.width).toBeLessThan(200);
        else expect(box.width).toBe(200);
        expect(box.height).toBeCloseTo(box.width, 0);
        expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
        await expect(page.locator("#field-gate-title")).toBeInViewport({ratio:1});
      }
      await page.setViewportSize({width:390, height:844});
      session.resolve();
      await expect(page.locator("#field-gate-login")).toBeVisible();
      await capture(page, info, "Mobile sign in");
    } finally { script.resolve(); session.resolve(); }
  });
  test("guest, pending identity, invitation and dashboard do not start maps; redemption opens the chart", async ({page}, info) => {
    const api = await mockCloud(page);
    api.session = guest;
    await page.addInitScript(() => {
      localStorage.setItem("diveatlas-layer-landmarks", "on");
      localStorage.setItem("diveatlas-layer-obstructions", "on");
    });
    const hold = Promise.withResolvers(), requests = watchTiles(page);
    await page.route("**/api/session", async r => { await hold.promise; await r.fallback(); });
    try {
      await page.goto("/");
      await expectSplash(page);
      await capture(page, info, "Splash");
      await expect(page.locator(canvas)).toHaveCount(0);
      hold.resolve();
      await expect(page.locator("#account-status")).toHaveText("Not signed in");
      await expect(page.locator("#field-gate-login")).toBeVisible();
      await capture(page, info, "Sign in");
      await page.locator("#field-settings").click();
      await page.locator("#field-go-view").click();
      await expect(page.locator("#map")).toContainText("Map locked");
      await expect(page.locator(".leaflet-tile")).toHaveCount(0);
      await page.locator(".return-atlas").click();
      await expect(page.locator("#field-gate-login")).toHaveAttribute("href", "api/auth/login");
      await page.locator("#field-account").click();
      api.session = { status: "uninvited", user: { id: "new", name: "New diver" }, csrfToken: "test-csrf" };
      await page.locator("#refresh-cloud").click();
      await page.getByRole("button", { name: "Close account" }).click();
      await expect(page.locator(gate)).toContainText("An invitation is required");
      await expect(page.locator(canvas)).toHaveCount(0);
      expect(requests).toEqual([]);
      await capture(page, info, "Invitation required");
      await page.locator("#field-gate-account").click();
      await expect(page.locator("#invitation-token")).toBeFocused();
      await page.locator("#invitation-token").fill("invitation");
      await page.getByRole("button", {name: "Redeem invitation", exact: true}).click();
      await page.getByRole("button", { name: "Close account" }).click();
      await expect(page.locator(gate)).toBeHidden();
      await expect(page.locator(canvas)).toBeVisible();
      expect(requests.length).toBeGreaterThan(0);
    } finally { hold.resolve(); }
  });

  test("bound cache never starts a chart during verification, an online failure or an account switch", async ({ page }) => {
    const api = await mockCloud(page);
    await page.goto("/");
    await expect(page.locator(gate)).toBeHidden();
    const requests = watchTiles(page), hold = Promise.withResolvers();
    await page.route("**/api/session", async route => { await hold.promise; await route.fallback(); });
    try {
      api.offline = true; // API unreachable while the browser is still online.
      await page.reload();
      await expect(page.locator("#cloud-status")).toContainText("Viewing the saved library");
      await expectSplash(page);
      await expect(page.locator(canvas)).toHaveCount(0);
      hold.resolve();
      await expect(page.locator(gate)).toContainText("Map access unavailable");
      await expect(page.locator(canvas)).toHaveCount(0);
      api.offline = false;
      api.session = { status: "denied", user: { id: "other", name: "Other" }, csrfToken: "other" };
      await page.locator("#field-gate-retry").click();
      await expect(page.locator(gate)).toContainText("An invitation is required");
      await expect(page.locator(canvas)).toHaveCount(0);
      expect(requests).toEqual([]);
    } finally { hold.resolve(); }
  });

  test("a verified saved view stays interactive and keeps its selection while a newer library reconciles", async ({ page }) => {
    const module = await readFile("src/field-cartography.js", "utf8");
    await page.route("**/src/field-cartography.js", r => r.fulfill({ contentType:"text/javascript",
      body:module.replace("return map;", "return window.chartUnderTest = map;") }));
    const api = await mockCloud(page);
    function add(id) {
      const { dives, mappings, profiles } = api.backup.data;
      dives.push({id, number:dives.length+1, mappingKey:id, site:id, location:"Fixture", contentHash:id, computer:{}, decompression:{}});
      mappings.push({key:id, site:id, location:"Fixture", latitude:28, longitude:-14+dives.length/1000, confidence:"Exact", country:"Spain"});
      profiles.push({diveId:id, samples:[]});
    }
    add("saved");
    await page.goto("/");
    await expect(page.locator(gate)).toBeHidden();
    const library = Promise.withResolvers();
    await page.route("**/api/library", async r => { await library.promise; await r.fallback(); });
    add("new");
    api.revision = "1";
    try {
      await page.reload();
      await page.getByRole("button", {name:"saved, 1 dive", exact:true}).click();
      await page.evaluate(() => chartUnderTest.jumpTo({center:[-14.015,28.01], zoom:9}));
      await expect(page.locator("#dive-files")).toBeDisabled();
      library.resolve();
      await expect(page.getByRole("button", {name:"2 sites, 2 dives", exact:true})).toHaveAccessibleDescription(/1 of 2 selected/);
      expect(await page.evaluate(() => chartUnderTest.getZoom())).toBeCloseTo(9);
      expect(await page.evaluate(() => chartUnderTest.getCenter().lng)).toBeCloseTo(-14.015, 4);
      await expect(page.locator(gate)).toBeHidden();
    } finally { library.resolve(); }
  });

  test("first visible depth reveals the chart while other depth tiles and overlays are pending; logout locks immediately", async ({ page }, info) => {
    await mockCloud(page);
    const first = Promise.withResolvers(), rest = Promise.withResolvers(), signedOut = Promise.withResolvers();
    const requests = watchTiles(page);
    const firstUrl = numericTileURL(1, { z: 1, x: 1, y: 0 });
    const bytes = Buffer.from(numeric(-1250));
    await page.addInitScript(() => localStorage.setItem("diveatlas-layer-landmarks", "on"));
    await page.route("**/chart/undersea-landmarks.json", async r => { await rest.promise; await r.fallback(); });
    await page.route("https://tiles.versatiles.org/**", r => r.fulfill({ contentType:"application/vnd.mapbox-vector-tile", body: Buffer.from(oceanTile()) }));
    await page.route("**/ImageServer/query?*", r => r.fulfill({ contentType: "application/json", body: catalog }));
    await page.route("**/ImageServer/exportImage?*", async r => {
      await (r.request().url() === firstUrl ? first : rest).promise;
      await r.fulfill({ contentType: "application/octet-stream", body: bytes });
    });
    await page.route("**/api/auth/logout", async r => { await signedOut.promise; await r.fallback(); });
    try {
      await page.goto("/");
      await expect.poll(() => requests.includes(firstUrl)).toBe(true);
      await expectSplash(page);
      await expect(page.locator("#field-map")).toHaveAttribute("inert", "");
      await capture(page, info, "Loading depth");
      first.resolve();
      await expect(page.locator(gate)).toBeHidden();
      await capture(page, info, "First visible depths");
      await page.locator("#field-plus").click();
      await expect(page.locator(gate)).toBeHidden();
      await page.locator("#field-account").click();
      await page.locator("#sign-out").click();
      await expect(page.locator(canvas)).toHaveCount(0);
      rest.resolve();
      signedOut.resolve();
      await expect(page.locator("#account-status")).toHaveText("Not signed in");
      await expect(page.locator(canvas)).toHaveCount(0);
    } finally { first.resolve(); rest.resolve(); signedOut.resolve(); }
  });

  test("unchanged revision reuses the saved snapshot; a failed opening can be retried into a confirmed dry view", async ({page}) => {
    const api = await mockCloud(page);
    api.revision = '"same"';
    await page.route("https://tiles.versatiles.org/**", r => r.fulfill({status:404, body:"not available"}));
    await page.goto("/");
    await expect(page.locator(gate)).toContainText("Depth chart unavailable");
    await page.unroute("https://tiles.versatiles.org/**");
    await page.locator("#field-gate-retry").click();
    await expect(page.locator(gate)).toBeHidden();
    const savedAt = () => page.evaluate(async () => {
      const { CloudCache } = await import("/src/cloud-cache.js");
      const cache = new CloudCache();
      try { return (await cache.read()).cachedAt; } finally { (await cache.connection).close(); }
    });
    const saved = await savedAt();
    const library = Promise.withResolvers();
    await page.route("**/api/library", async route => {
      expect(route.request().headers()["if-none-match"]).toBe('"same"');
      await library.promise;
      await route.fulfill({ status: 304, headers: { etag: '"same"', "cache-control": "no-store" } });
    });
    try {
      await page.reload();
      await expect(page.locator(gate)).toBeHidden();
      await expect(page.locator("#dive-files")).toBeDisabled();
    } finally { library.resolve(); }
    await expect(page.locator("#dive-files")).toBeEnabled();
    expect(await savedAt()).toBe(saved);
  });
});

test("offline reload draws previously saved depths without provider I/O; cache misses and local sign-out stay covered", async ({ page, context }, info) => {
  const api = await mockCloud(page);
  await page.route("https://tiles.versatiles.org/**", r => r.fulfill({ contentType:"application/vnd.mapbox-vector-tile", body: Buffer.from(oceanTile()) }));
  await page.route("**/ImageServer/query?*", r => r.fulfill({ contentType:"application/json", body: catalog }));
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({ contentType:"application/octet-stream", body: Buffer.from(numeric(-1250)) }));
  await page.goto("/");
  await expect(page.locator(gate)).toBeHidden();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  api.offline = true;
  await context.setOffline(true);
  const requests = watchTiles(page);
  await page.reload();
  await expect(page.locator("#field-notice")).toContainText("Offline library");
  await expect(page.locator(gate)).toBeHidden();
  await expect(page.locator("#field-sounding")).toContainText("1,250 m");
  expect(requests.filter(url => !url.startsWith(page.url()))).toEqual([]);
  await page.evaluate(async () => (await import("/src/public-chart-cache.js")).publicChartCache.clear());
  await page.reload();
  await expect(page.locator(gate)).toContainText("No saved chart for this view");
  await page.setViewportSize({ width:390, height:785 });
  await capture(page, info, "Offline cache miss");
  await expect(page.locator("#field-gate-retry")).toBeVisible();
  await page.locator("#field-account").click();
  await page.locator("#sign-out").click();
  await expect(page.locator("#cloud-status")).toContainText("server sign-out is unconfirmed");
  await page.reload();
  await expect(page.locator(gate)).toContainText("Map unavailable offline");
  await expect(page.locator(canvas)).toHaveCount(0);
  expect(requests.filter(url => !url.startsWith(page.url()))).toEqual([]);
});
