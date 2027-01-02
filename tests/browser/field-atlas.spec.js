import { expect, test } from "@playwright/test";
import { mockCloud } from "./cloud-api.js";
import { firstMonday, week, weeksThrough } from "../../server/sst-snapshot.js";
import { weekCalendar } from "../../src/field-sst-calendar.js";
import { gzipSync } from "node:zlib";
import { readFile, rm, writeFile } from "node:fs/promises";
import { bathymetryGrids, numericTileURL, tileAt } from "../../src/field-bathymetry.js";
import { numeric, oceanPolygon, oceanTile, summitTile, vectorLayer } from "../fixtures/ocean-grid.js";

const sites = [
  ["El Cotillo", -14.022, 28.684],
  ["El Tostón", -14.02, 28.722],
  ["Majanicho", -13.939, 28.754],
  ["Corralejo norte", -13.884, 28.763],
  ["Lobos oeste", -13.837, 28.742],
  ["Lobos norte", -13.815, 28.775],
  ["Grandes Playas", -13.826, 28.695],
];
function fixture(
  api,
  places = sites,
  sequence = [3, 4, 2, 0, 4, 5, 2, 3, 1, 6, 5, -1],
) {
  const { data } = api.backup;
  for (const [key, [site, longitude, latitude]] of places.entries())
    data.mappings.push({
      key: `site-${key}`,
      site,
      location: "Fixture",
      latitude,
      longitude,
      confidence: "Exact",
    });
  for (const [i, s] of sequence.entries()) {
    const id = `fixture-${i}`,
      number = 128 - i;
    data.dives.push({
      id,
      number,
      mappingKey: `site-${s}`,
      site: places[s]?.[0] ?? "Unmapped dive",
      location: "Fixture",
      contentHash: id,
      computer: {},
      decompression: {},
      dateTime: `2025-06-${String(20 - i).padStart(2, "0")}T10:00:00Z`,
      maxDepth: 27 + i,
      durationSeconds: 2800 + i * 70,
      minTemperature: 22,
    });
    data.profiles.push({
      diveId: id,
      samples:
        s < 0
          ? []
          : [
              { time: 0, depth: 0 },
              { time: 240, depth: 18 + i },
              { time: 615, depth: 26 + i },
              { time: 1140, depth: 27 + i },
              { time: 1820, depth: 17 + i },
              { time: 2400, depth: 6 },
              { time: 2800 + i * 70, depth: 0 },
            ],
    });
  }
}
async function open(page, width, height, places, sequence, options) {
  await page.setViewportSize({ width, height });
  const module = await readFile("src/field-cartography.js", "utf8");
  await page.route("**/src/field-cartography.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: module.replace(
        "return map;",
        "return window.chartUnderTest = map;",
      ),
    }),
  );
  const api = await mockCloud(page, options);
  fixture(api, places, sequence);
  await page.goto("/");
  await expect(page.locator("#workspace")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.waitForFunction(() => document.getElementById("field-gate").hidden ||
    document.getElementById("field-stage").hasAttribute("data-map-error"));
  return api;
}

async function enableSeaLevel(page) {
  await page.locator("#field-sea").click();
  await page.getByRole("switch", {name:"Sea level"}).check();
}

async function gpuPixel(page) {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        chartUnderTest.once("render", () => {
          const gl = chartUnderTest.getCanvas().getContext("webgl2"),
            rgba = new Uint8Array(4);
          gl.readPixels(
            Math.floor(gl.drawingBufferWidth / 2),
            Math.floor(gl.drawingBufferHeight / 2),
            1,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            rgba,
          );
          resolve([...rgba]);
        });
        chartUnderTest.triggerRepaint();
      }),
  );
}

test("lake beds render and fit alongside terrain, retain lake-relative colours and readouts offline, and exclude islands", async ({page,context}) => {
  const {z,x,y} = tileAt(-78,43.6,9), key = `${z}/${x}/${y}`;
  const at = col => [(x+(col+.5)/256)*360/2**z-180,
    Math.atan(Math.sinh(Math.PI*(1-2*(y+.5)/2**z)))*180/Math.PI];
  const box = (l,t,r,b) => [[l,t],[r,t],[r,b],[l,b]].map(pair=>pair.map(v=>v*16));
  const mask = vectorLayer("water_polygons",[
    {id:12063103,kind:"water",rings:[box(0,0,200,256),box(170,80,190,180).reverse()]},
    {id:999,kind:"water",rings:[box(201,0,256,256)]},
  ]);
  const bytes = numeric(0), beds = new Float32Array(bytes,0,256*256);
  for (let i=0;i<beds.length;i++) beds[i] = 74-(3*(i%256)+1);
  for (let row=0;row<256;row++) {
    beds[row*256+60] = 74; // flat water surface, not a sounding
    if (row>=80 && row<180) beds[row*256+180] = -9999; // island must not enter the fit
    new Uint8Array(bytes,256*256*4)[row*32+4] = 0;
  }
  await page.route(`**/osm-vector/${key}`,r=>r.fulfill({body:Buffer.from(mask),contentType:"application/x-protobuf"}));
  await page.route("**/ImageServer/query?**",r=>r.fulfill({json:{features:bathymetryGrids.map((g,i)=>({
    attributes:{Name:g.name,LowPS:g.arcsec/3600,OBJECTID:i+1},
  }))}}));
  const url = numericTileURL(1,{z,x,y}), missing = Buffer.from(numeric(0,0));
  await page.route("**/ImageServer/exportImage?**",r=>r.fulfill({
    body:r.request().url() === url ? Buffer.from(bytes) : missing,contentType:"application/octet-stream",
  }));
  await open(page,800,550,[],[]);
  const go = col => page.evaluate(center=>{chartUnderTest.jumpTo({center,zoom:9});},at(col));
  await go(128);
  const reading = page.locator("#field-sounding"), status = page.locator("#field-chart-status");
  await expect(reading).toHaveText("≈−385 m");
  await expect(status).toContainText("385 m below Lake Ontario reference surface (74 m EGM2008)");
  await expect(status).toContainText("lake bed -311 m EGM2008");
  await page.locator("#field-layers").click();
  await expect(page.locator("#field-terrain-window")).toBeVisible();
  await page.locator("#field-fit-depths").check();
  await expect(page.locator("#field-depth-window")).toHaveText("1 – 598 m");
  await enableSeaLevel(page);
  await page.locator("#field-level-metres").fill("-310");
  await expect(reading).toHaveText("Actual: ≈−385 m");
  // The bed is at -311, not -385. A one metre change exposes it.
  await expect(page.locator("#field-depth-window")).toHaveText("1 – 9,689 m");
  await expect.poll(()=>gpuPixel(page)).toEqual([225,239,218,255]);
  await page.locator("#field-level-metres").fill("-311");
  await expect.poll(()=>gpuPixel(page)).toEqual([193,209,150,255]);
  await page.locator("#field-level-reset").click();
  await expect(page.locator("#field-depth-window")).toHaveText("1 – 598 m");
  await context.setOffline(true);
  for (const [col,text] of [[35,"No matching grid value"],[60,"No matching grid value"],
    [180,"No matching grid value"],[220,"No centre reading over inland water"],[10,"31 m below Lake Ontario"]]) {
    await go(col);
    await expect(status).toContainText(text);
  }
  await expect(reading).toHaveText("≈−31 m");
});

test.describe("Regional crossings", () => {
  // Preserve the instrumented chart module across reload; use only the public tile cache.
  test.use({ serviceWorkers: "block" });
  test("Ferry routes loads only visible crossings, independently and from cache offline", async ({ page, context }) => {
    const requests = [];
    page.on("request", r => { if (r.url().includes("/chart/ferry-routes/")) requests.push(r.url()); });
    await open(page, 1100, 740, [["Port", 2.17, 41.38]], [0]);
    const go = (center, zoom) => page.evaluate(camera => { chartUnderTest.jumpTo(camera); }, {center,zoom});
    const visible = () => page.evaluate(() => !!chartUnderTest.getLayer("ferry-routes") &&
      chartUnderTest.queryRenderedFeatures({ layers: ["ferry-routes"] }).length > 0);
    const toggle = page.getByRole("switch", { name: "Ferry routes" });
    await go([2.17,41.38], 7.88);
    await page.locator("#field-layers").click();
    await page.locator("#field-land").click();
    await expect(toggle).not.toBeChecked();
    await go([2.17,41.38], 2.99);
    await toggle.check();
    await expect(toggle).toHaveAccessibleDescription(/zoom 3/);
    expect(requests).toEqual([]);
    await go([2.17,41.38], 7.88);
    await expect.poll(visible).toBe(true);
    expect(requests.map(url => url.split("/").pop())).toEqual(["index.json","36_26.json"]);
    await page.locator("#field-rivers").uncheck();
    await go([2.18,41.36], 11);
    await expect.poll(visible).toBe(true);
    await go([151.21,-33.86], 10);
    await expect.poll(visible).toBe(true);
    await page.reload();
    await page.waitForFunction(() => window.chartUnderTest?.getLayer("field-bathymetry"), null, { timeout: 10000 });
    await page.locator("#field-layers").click();
    await expect(toggle).toBeChecked();
    await context.setOffline(true);
    await go([2.17,41.38], 7.88);
    await expect.poll(visible).toBe(true);
    await toggle.uncheck();
    await expect.poll(visible).toBe(false);
    await expect(page.locator("#field-rivers")).not.toBeChecked();
  });

  for (const [width,height] of [[1440,900],[390,844]]) {
    test(`Ferry routes render Barcelona–Palma at zoom 3 with bounded requests (${width}px)`, async ({page}) => {
      const requests = [];
      page.on("request", r => {
        if (/\/chart\/(ferry-routes|mountain-names)\//.test(r.url())) requests.push(r.url());
      });
      await open(page,width,height,[],[]);
      const go = zoom => page.evaluate(zoom => {
        chartUnderTest.jumpTo({center:[2.235,40.45],zoom});
      },zoom);
      const crossing = () => page.evaluate(() => {
        const map = chartUnderTest, {x,y} = map.project([2.235,40.45]);
        return !!map.getLayer("ferry-routes") && map.queryRenderedFeatures(
          [[x-3,y-3],[x+3,y+3]], {layers:["ferry-routes"]},
        ).some(f => f.id === 6755);
      });
      await go(3);
      await page.locator("#field-layers").click();
      await page.locator("#field-land").click();
      await page.locator("#field-mountains").check();
      expect(requests).toEqual([]);
      const toggle = page.locator("#field-ferries");
      await toggle.check();
      await expect.poll(crossing, {timeout:15000}).toBe(true);
      expect(requests.every(url => url.includes("/overview/"))).toBe(true);
      expect(new Set(requests).size).toBe(requests.length);
      expect(requests.length).toBeLessThanOrEqual(width === 390 ? 9 : 20);
      await go(5.99);
      await expect.poll(crossing).toBe(true);
      expect(requests.every(url => url.includes("/overview/"))).toBe(true);
      await go(6);
      await expect.poll(() => page.evaluate(async () => {
        const data = await chartUnderTest.getSource("ferry-routes").getData();
        return data.features.find(f => f.id === 6755)?.geometry.coordinates.length;
      })).toBe(38);
      expect(requests.some(url => url.includes("/mountain-names/"))).toBe(true);
      await go(2.99);
      await expect.poll(crossing).toBe(false);
      await go(3);
      await expect.poll(crossing).toBe(true);
      await toggle.uncheck();
      await expect.poll(crossing).toBe(false);
    });
  }
});

test("Mountain names hands off regional summits to translated OSM detail without extrema", async ({page}) => {
  const requests = [];
  page.on("request", r => { if (r.url().includes("/chart/mountain-names/")) requests.push(r.url()); });
  await page.addInitScript(() => Object.defineProperty(navigator, "languages", { value:["ca-ES"] }));
  await page.route("**/osm-vector/10/518/378", r => r.fulfill({
    contentType:"application/vnd.mapbox-vector-tile",
    body: Buffer.from(summitTile({name:"Default summit", name_ca:"Cim local", ele:"2881"})),
  }));
  await open(page,980,720,[],[]);
  const go = zoom => page.evaluate(zoom => {chartUnderTest.jumpTo({center:[2.23,42.4],zoom});}, zoom);
  const names = () => page.evaluate(() => {
    const layers = ["mountain-names","osm-mountains"].filter(id=>chartUnderTest.getLayer(id));
    return chartUnderTest.queryRenderedFeatures({layers}).map(f=>f.layer.layout["text-field"].toString().trim());
  });
  await go(7.88);
  await page.locator("#field-layers").click();
  await page.locator("#field-land").click();
  const toggle = page.getByRole("switch", {name:"Mountain names"});
  await expect(toggle).not.toBeChecked();
  expect(requests).toEqual([]);
  await toggle.check();
  await expect.poll(names).toContain("▲\nPuigmal\n+2910 m");
  expect(requests.map(url=>url.split("/").pop())).toEqual(["index.json","18_13.json"]);
  await go(10);
  await expect.poll(names).toEqual(["▲\nCim local\n+2881 m"]);
  await expect(page.locator("#field-extrema")).not.toBeChecked();
  await toggle.uncheck();
  await expect.poll(names).toEqual([]);
  await go(7.88);
  await toggle.check();
  await expect.poll(names).toContain("▲\nPuigmal\n+2910 m");
  expect(requests).toHaveLength(2);
});

test("Undersea landmarks loads only on demand and reveals actual Gazetteer labels by scale", async ({ page }) => {
  await mockChartSources(page, z => z === 7 ? oceanTile() : new Uint8Array());
  let exports = 0;
  await page.route("**/ImageServer/exportImage?*", r => {
    exports++;
    return r.fulfill({contentType:"application/octet-stream",body:Buffer.from(numeric(-1783))});
  });
  const requests = [];
  page.on("request", r => {
    if (/undersea[-_]landmarks|gazetteer|services2\.arcgis\.com/i.test(r.url())) requests.push(r.url());
  });
  await open(page, 1000, 680, [["Test flag", -121.98, 36.68]], [0]);
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  const go = (center, zoom) => page.evaluate(([center, zoom]) => {
    chartUnderTest.jumpTo({ center, zoom });
  }, [center, zoom]);
  const names = () => page.evaluate(() => chartUnderTest.queryRenderedFeatures({ layers: ["landmarks"] })
    .map(f => f.properties.name));
  await go([146, 17], 2.5);
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  const toggle = page.getByRole("switch", { name: "Undersea landmarks" });
  await layers.click();
  await page.locator("#field-sea").click();
  await expect(toggle).not.toBeChecked();
  expect(requests).toEqual([]);
  await toggle.press("Space");
  await expect.poll(names).toContain("Mariana Trench");
  const labels = () => page.evaluate(() => chartUnderTest.queryRenderedFeatures({layers:["landmarks"]})
    .map(f=>f.layer.layout["text-field"].toString()));
  await expect.poll(labels).toContain("Mariana Trench");
  expect(await names()).not.toContain("Mariana Trough");
  await go([-122.4, 36.6], 5);
  await page.waitForFunction(() => chartUnderTest.loaded());
  expect(await names()).not.toContain("Monterey Canyon");
  await go([-122.4, 36.6], 7);
  await expect.poll(names).toEqual(expect.arrayContaining(["Monterey Canyon", "Davidson Seamount"]));
  await expect.poll(labels).toContain("Monterey Canyon\n≈−1783 m");
  // The canyon can have a depth before the other visible tiles finish loading.
  await waitForChartTiles(page);
  const loaded = exports;
  await toggle.uncheck();
  await toggle.check();
  await expect.poll(labels).toContain("Monterey Canyon\n≈−1783 m");
  await waitForChartTiles(page);
  expect(exports).toBe(loaded);
  expect(new Set(requests)).toEqual(new Set([new URL("/chart/undersea-landmarks.json", page.url()).href]));
  await expect(page.getByRole("switch", { name: "Contour lines" })).not.toBeChecked();
  await page.locator("#field-colours").click();
  await expect(page.getByRole("switch", { name: "Fit to view" })).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Test flag, 1 dive" }).click();
  await expect(page.locator("#field-explore b")).toHaveText("1");
  await expect(page.locator("#field-picker")).toBeHidden();
  await layers.click();
  await page.locator("#field-sea").click();
  await toggle.uncheck();
  expect(await page.evaluate(() => !!chartUnderTest.getLayer("landmarks"))).toBe(false);
});

test("a missing Gazetteer snapshot leaves the chart usable and can be retried", async ({ page }) => {
  const path = "**/chart/undersea-landmarks.json";
  await page.route(path, route => route.fulfill({ status: 503, body: "unavailable" }));
  await open(page, 640, 480, [], []);
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page.locator("#field-sea").click();
  const toggle = page.getByRole("switch", { name: "Undersea landmarks" });
  await toggle.check();
  const warning = page.locator("#field-chart-warning");
  await expect(warning).toContainText("Undersea landmarks unavailable");
  await toggle.uncheck();
  await expect(warning).not.toContainText("Undersea landmarks unavailable");
  await page.unroute(path);
  await toggle.check();
  await expect.poll(() => page.evaluate(() => chartUnderTest.queryRenderedFeatures({ layers: ["landmarks"] }).length)).toBeGreaterThan(0);
});

test("Layers remembers its group across reloads but only overlays across browser restarts", async ({ playwright, page: fresh, baseURL }, info) => {
  const profile = info.outputPath("browser-profile");
  const launch = () => playwright.chromium.launchPersistentContext(profile, { baseURL, serviceWorkers: "block" });
  const data = numeric(-1), cells = new Float32Array(data, 0, 256*256);
  for (let i=0; i<cells.length; i++) cells[i] = -501 - 4*(i%256);
  async function setup(page) {
    await page.addInitScript(() => {
      globalThis.contourDrawn = false;
      const stroke = CanvasRenderingContext2D.prototype.strokeText;
      CanvasRenderingContext2D.prototype.strokeText = function(text, ...args) {
        if (text.endsWith(" m")) globalThis.contourDrawn = true;
        return stroke.call(this, text, ...args);
      };
    });
    await mockChartSources(page);
    await page.route("**/ImageServer/exportImage?*", r => r.fulfill({ contentType:"application/octet-stream", body:Buffer.from(data) }));
    await open(page, 800, 600, [], []);
  }
  const menu = async page => {
    await page.waitForFunction(() => window.chartUnderTest?.loaded());
    await page.evaluate(() => { chartUnderTest.jumpTo({ center:[-122.3,36.5], zoom:8 }); });
    await page.getByRole("button", { name:"Layers", exact:true }).click();
  };
  const toggle = (page, name) => page.getByRole("switch", { name });
  async function checkRestored(page, group) {
    await menu(page);
    await expect(page.locator("#field-layer-tray")).toHaveAccessibleName(group);
    if (group !== "Colours") await page.locator("#field-colours").click();
    await expect(page.locator("#field-terrain")).toHaveCount(0);
    await expect(page.locator("#field-terrain-window")).toBeVisible();
    await expect(toggle(page, "Fit land to view")).not.toBeChecked();
    await expect(toggle(page, "Contour lines")).toBeChecked();
    await expect(toggle(page, "Hillshading")).toBeChecked();
    await expect(toggle(page, "Highest & lowest")).toBeChecked();
    await page.locator("#field-land").click();
    await expect(toggle(page, "Mountain names")).toBeChecked();
    await expect(toggle(page, "Roads")).toBeChecked();
    await expect(toggle(page, "Rivers")).not.toBeChecked();
    await page.locator("#field-sea").click();
    await expect(toggle(page, "Undersea landmarks")).toBeChecked();
    await page.locator("#field-colours").click();
    await expect(toggle(page, "Fit to view")).not.toBeChecked();
    await expect(page.getByRole("slider", {name:"Deep colour limit"})).toBeEnabled();
    await expect(page.locator("#field-depth-window")).toHaveText("0 – 12,000 m");
    await expect.poll(() => page.evaluate(() => contourDrawn)).toBe(true);
    await expect.poll(() => page.evaluate(() => chartUnderTest.queryRenderedFeatures({ layers:["landmarks"] })
      .map(f => f.properties.name))).toContain("Monterey Canyon");
  }
  let context = await launch();
  try {
    let page = context.pages()[0];
    await setup(page);
    await menu(page);
    await expect(page.locator("#field-depth-window")).toHaveText("0 – 12,000 m");
    const stored = () => page.evaluate(() => JSON.stringify({...localStorage}));
    const before = await stored();
    for (const [name,val] of [["Shallow colour limit",505],["Deep colour limit",510]]) {
      await page.getByRole("slider", { name }).evaluate((el, value) => {
        el.value = value;
        el.dispatchEvent(new Event("input", { bubbles:true }));
      }, val);
    }
    await expect(page.locator("#field-depth-window")).toHaveText("505 – 510 m");
    expect(await stored()).toBe(before);
    await page.locator("#field-land").click();
    await expect(toggle(page, "Roads")).not.toBeChecked();
    await toggle(page, "Roads").check();
    expect(await page.evaluate(()=>localStorage.getItem("diveatlas-layer-terrain-roads"))).toBe("on");
    await toggle(page, "Rivers").uncheck();
    await toggle(page, "Mountain names").check();
    await page.locator("#field-colours").click();
    await toggle(page, "Fit land to view").check();
    await toggle(page, "Contour lines").check();
    await toggle(page, "Hillshading").check();
    await toggle(page, "Highest & lowest").check();
    await page.locator("#field-sea").click();
    await toggle(page, "Undersea landmarks").check();
    await page.reload();
    await checkRestored(page, "Sea");
    await page.locator("#field-sea").click();
    await context.close();
    context = await launch();
    page = context.pages()[0];
    await setup(page);
    await checkRestored(page, "Colours");
    await toggle(page, "Contour lines").uncheck();
    await page.reload();
    await menu(page);
    await expect(toggle(page, "Contour lines")).not.toBeChecked();
    await page.locator("#field-sea").click();
    await expect(toggle(page, "Undersea landmarks")).toBeChecked();

    await setup(fresh);
    await menu(fresh);
    await expect(toggle(fresh, "Fit to view")).not.toBeChecked();
    await expect(fresh.locator("#field-terrain-window")).toBeVisible();
    await fresh.locator("#field-land").click();
    await expect(toggle(fresh, "Roads")).not.toBeChecked();
    await expect(toggle(fresh, "Rivers")).toBeChecked();
    await expect(toggle(fresh, "Contour lines")).not.toBeChecked();
    await expect(toggle(fresh, "Hillshading")).not.toBeChecked();
    await fresh.locator("#field-sea").click();
    await expect(toggle(fresh, "Undersea landmarks")).not.toBeChecked();
    expect(await fresh.evaluate(() => !!chartUnderTest.getSource("landmarks"))).toBe(false);
  } finally {
    await context.close();
    await rm(profile, { recursive:true, force:true });
  }
});

for (const unavailable of [false, true]) {
  test(`Layers stays usable with ${unavailable ? "blocked" : "malformed"} browser preferences`, async ({ page }) => {
    await page.addInitScript(blocked => {
      if (blocked) {
        for (const key of ["localStorage", "sessionStorage"]) Object.defineProperty(window, key, {
          get() { throw new DOMException("Storage blocked", "SecurityError"); },
        });
      } else {
        sessionStorage.setItem("diveatlas-last-layer-group", "field-layers");
        localStorage.setItem("diveatlas-layer-landmarks", "{");
        localStorage.setItem("diveatlas-layer-contours", '"true"');
      }
    }, unavailable);
    await open(page, 640, 480, [], []);
    await page.getByRole("button", { name: "Layers", exact: true }).click();
    await expect(page.getByRole("switch", {name:"Contour lines"})).not.toBeChecked();
    const fit = page.getByRole("switch", {name:"Fit to view"});
    await expect(fit).not.toBeChecked();
    await expect(page.getByRole("slider", {name:"Deep colour limit"})).toBeEnabled();
    await page.locator("#field-sea").click();
    const landmarks = page.getByRole("switch", {name:"Undersea landmarks"});
    await expect(landmarks).not.toBeChecked();
    await landmarks.check();
    await expect.poll(() => page.evaluate(() => chartUnderTest.queryRenderedFeatures({layers:["landmarks"]}).length)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await page.locator("#field-layers").press("Enter");
    await expect(landmarks).toBeChecked();
  });
}

for (const width of [960, 375]) {
  test(`Layers resizes Find without blocking the picker at ${width}px`, async ({ page }) => {
    await open(page, width, 460);
    await page.getByRole("button", { name:"Find dives", exact:true }).click();
    const picker = page.locator("#field-picker"), layers = page.locator("#field-layers");
    const contours = page.getByRole("switch", {name:"Contour lines"});
    const closed = await picker.boundingBox();
    await layers.click();
    await expectDockGap(picker);
    expect((await picker.boundingBox()).height).toBeLessThan(closed.height);
    await contours.click();
    await expect(contours).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(layers).toBeFocused();
    await expect.poll(() => picker.boundingBox()).toEqual(closed);
    const query = picker.getByRole("searchbox");
    await query.click();
    await query.fill("El Cotillo");
    await expect(page.locator("#field-rows")).toContainText("El Cotillo");
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await page.getByRole("button", { name:"Settings", exact:true }).click();
    expect(await layers.evaluate(el => {
      const r = el.getBoundingClientRect();
      return !el.contains(document.elementFromPoint(r.x + 8, r.y + 8)) && !!document.querySelector("dialog:modal");
    })).toBe(true);
  });
}

test("Layers keeps a chosen metre band through partial tiles, camera changes and independent contours", async ({ page }, info) => {
  const light = [225, 239, 218], dark = [13, 35, 58];
  const late = Promise.withResolvers();
  await mockChartSources(page, () => oceanTile(3840)); // last 16 columns are land
  await page.route("**/ImageServer/exportImage?*", async route => {
    const url = new URL(route.request().url()), bbox = url.searchParams.get("bbox").split(",").map(Number);
    const world = 2 * Math.PI * 6378137, z = Math.round(Math.log2(world / (bbox[2] - bbox[0])));
    const tx = Math.round((bbox[0] / world + 0.5) * 2 ** z);
    const ty = Math.round((0.5 - bbox[3] / world) * 2 ** z);
    if (z === 9 && tx === 256 && ty === 255) await late.promise;
    const bytes = numeric(-3), cells = new Float32Array(bytes, 0, 256 * 256);
    const mask = new Uint8Array(bytes, cells.byteLength);
    for (let i = 0; i < cells.length; i++) {
      const x = i % 256;
      cells[i] = x >= 240 ? -11000 : x < 150 && tx === 255 ? -10 : x < 40 && tx === 256 ? -100
        : x > 200 ? -635 : -Math.max(1, x * 3);
      if (x === 110) { cells[i] = -11900; mask[i >> 3] &= ~(128 >> (i & 7)); }
      if (x === 111) cells[i] = 4;
    }
    return route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(bytes) });
  });
  await open(page, 640, 480, [], []);
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  const fit = page.getByRole("switch", { name: "Fit to view", exact:true }),
    toggle = page.getByRole("switch", { name: "Contour lines" }),
    lo = page.getByRole("slider", { name: "Shallow colour limit" }),
    hi = page.getByRole("slider", { name: "Deep colour limit" });
  const go = (center, zoom) => page.evaluate(([center, zoom]) =>
    { chartUnderTest.jumpTo({ center, zoom }); }, [center, zoom]);
  // Sample the actual WebGL framebuffer, not the provider's intended colours.
  const pixels = (points) => page.evaluate(points => new Promise(resolve => {
    chartUnderTest.once("render", () => {
      const gl = chartUnderTest.getCanvas().getContext("webgl2");
      if (points.length > 8 && points.every((p,i) => p[0] === i && p[1] === points[0][1])) {
        const row = new Uint8Array(points.length * 4);
        gl.readPixels(0,gl.drawingBufferHeight-1-points[0][1],points.length,1,gl.RGBA,gl.UNSIGNED_BYTE,row);
        return resolve(points.map((_,i) => [...row.subarray(4*i,4*i+3)]));
      }
      resolve(points.map(([x, y]) => {
        const rgba = new Uint8Array(4);
        gl.readPixels(x, gl.drawingBufferHeight - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        return [...rgba.slice(0, 3)];
      }));
    });
    chartUnderTest.triggerRepaint();
  }), points);
  const west = [24, 120], east = [560, 120], middle = [380, 360], land = [308, 120];
  const points = [west, middle, land];
  await go([0, 0], 9);
  const window = page.locator("#field-depth-window");
  await layers.focus();
  await page.keyboard.press("Enter");
  await expect(layers).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).not.toBeChecked();
  const thumb = () => toggle.evaluate(el => getComputedStyle(el, "::before").transform);
  expect(await thumb()).toBe("none");
  for (const id of ["colours", "land", "sea", "geology", "contours", "hillshading", "extrema"]) {
    await page.keyboard.press("Tab");
    await expect(page.locator(`#field-${id}`)).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(page.getByRole("slider", {name:"Low land colour limit"})).toBeFocused();
  for (let i=0; i<3; i++) await page.keyboard.press("Tab");
  await expect(lo).toBeFocused();
  const set = (slider,value) => slider.evaluate((el,v) => {
    el.value = v; el.dispatchEvent(new Event("input",{bubbles:true}));
  }, value);
  const rail = page.locator("#field-depth-band");
  const band = () => rail.evaluate(el => ({
    shallow: getComputedStyle(el).getPropertyValue("--shallow").trim(),
    deep: getComputedStyle(el).getPropertyValue("--deep").trim(),
  }));
  async function checkFullSpanRail() {
    const png = await rail.screenshot();
    const appearance = await page.evaluate(async data => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type:"image/png" }));
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const row = y => ctx.getImageData(0, y, bitmap.width, 1).data;
      const track = row(bitmap.height / 2);
      const luma = ([r,g,b]) => .2126*r + .7152*g + .0722*b;
      // The paper rings are centred on the limits. Sample the rail just inside them.
      const left = track.slice(12*4,12*4+3), right = track.slice((bitmap.width-13)*4,(bitmap.width-13)*4+3);
      bitmap.close();
      return { contrast: luma(left)-luma(right) };
    }, png.toString("base64"));
    expect(appearance.contrast).toBeGreaterThan(120);
  }
  try {
    await expect(fit).not.toBeChecked();
    await expect(lo).toBeEnabled();
    await expect(hi).toBeEnabled();
    await expect(window).toHaveText("0 – 12,000 m");
    await expect.poll(band).toEqual({ shallow: "0%", deep: "100%" });
    await checkFullSpanRail();
    await set(lo,19); await lo.press("ArrowRight");
    await set(hi,181); await hi.press("ArrowLeft");
    await expect(window).toHaveText("20 – 180 m");
    await expect.poll(() => pixels([west,middle])).toEqual([light,[100,161,164]]);
  } finally { late.resolve(); }
  await expect.poll(() => pixels([west, east, middle])).toEqual([light,dark,[100,161,164]]);
  const before = await pixels(points), sounding = page.locator("#field-sounding");
  const transect = Array.from({length: 640}, (_,x) => [x,120]);
  const withoutLines = await pixels(transect);
  await expect(sounding).toHaveText("≈−100 m");
  await expect(page.locator(".field-grid-spacing")).toHaveText("Topo grid ≈460 m");
  await page.evaluate(() => {
    globalThis.contourText = [];
    const p = CanvasRenderingContext2D.prototype, stroke = p.strokeText;
    p.strokeText = function (text,...args) {
      if (text.endsWith(" m")) contourText.push([
        chartUnderTest.getZoom(), Number(text.slice(0,-2).replaceAll(",","")), this.canvas.width, this.font, this.lineWidth,
      ]);
      return stroke.call(this,text,...args);
    };
  });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  expect(await thumb()).not.toBe("none");
  await expect.poll(() => page.evaluate(() => contourText.length)).toBeGreaterThan(0);
  const [, , nativeWidth, font, outline] = await page.evaluate(() => contourText[0]);
  expect(font).toContain("4.3px");
  expect(outline).toBeCloseTo(1.1);
  await expect.poll(async () => (await pixels(transect)).filter((rgb,i) =>
    rgb.some((v,c) => Math.abs(v-withoutLines[i][c]) > 5)).length).toBeGreaterThan(1);
  await expect(sounding).toHaveText("≈−100 m");
  await expect(window).toHaveText("20 – 180 m");
  await expect.poll(() => pixels([land])).toEqual([before[2]]);
  // The 250 m line at x=487.67 brackets 249/252 m. Its lighter sample
  // sits on dark fill in manual mode. Sample a physical pixel inside the
  // sub-CSS-pixel stroke, not a blended edge.
  const luma = ([r,g,b]) => .2126*r + .7152*g + .0722*b;
  const strokeDelta = async (x,y) => {
    const [water,stroke]=await pixels([[x-2,y],[x,y]]);
    return luma(stroke)-luma(water);
  };
  await page.evaluate(() => { chartUnderTest.setPixelRatio(4); });
  // A label from the first tile doesn't mean the worker reached the eastern tile yet.
  await expect.poll(()=>strokeDelta(1950,480), {timeout:15000}).toBeGreaterThan(35);
  await expect.poll(() => page.evaluate(() => contourText.at(-1)[2])).toBe(nativeWidth * 2);
  await fit.check();
  await expect(window).toHaveText("10 – 635 m");
  await expect.poll(async()=>Math.abs(await strokeDelta(1950,480))).toBeGreaterThan(25);
  await fit.uncheck();
  await set(lo,300);
  await page.evaluate(() => { chartUnderTest.setPixelRatio(1); });
  // The same ordinary line now lies on the palest fill. Even its
  // antialiased subpixel stroke must visibly separate at native DPR 1.
  await expect.poll(()=>strokeDelta(487,120)).toBeLessThan(-30);
  await page.evaluate(() => { chartUnderTest.setPixelRatio(4); });
  await set(lo,20); await set(hi,180);
  await expect.poll(()=>strokeDelta(1950,480)).toBeGreaterThan(35);
  await page.evaluate(() => { chartUnderTest.setPixelRatio(null); });
  await page.keyboard.press("Escape");
  await expect(layers).toBeFocused();
  await expect(toggle).not.toBeVisible();
  // Zoom past the ETOPO display cap: real centre reading, no shadings.
  await go([0, 0], 12);
  await expect(page.locator("#field-sounding")).toContainText("coarse");
  await expect.poll(() => pixels([middle])).toEqual([[176, 209, 201]]);
  // Both Monterey scales use the finer source, independent of the colour band.
  for (const [zoom, interval] of [[11.75,50],[14,20]]) {
    await page.evaluate(() => { contourText.length = 0; });
    await go([-121.812,36.802],zoom);
    const readings = () => page.evaluate(z => contourText.filter(([level]) => level === z).map(([,value]) => value), zoom);
    await expect.poll(readings).not.toEqual([]);
    const labels = await readings();
    expect(labels.every(n => n % interval === 0)).toBe(true);
    await expect(page.locator(".field-grid-spacing")).toHaveText("Topo grid ≈10 m");
    await expect(window).toHaveText("20 – 180 m");
  }
  await go([0, 0], 9);
  await expect.poll(() => pixels([west, east])).toEqual([light, dark]);
  await page.setViewportSize({ width: 320, height: 480 });
  await layers.click();
  await expect(toggle).toBeChecked();
  await page.getByText("Contour lines", { exact: true }).click();
  await expect(toggle).not.toBeChecked();
  await page.setViewportSize({ width: 640, height: 480 });
  await expect.poll(() => pixels(points)).toEqual(before);
  const menu = page.locator(".field-layers");
  async function checkFittedRail() {
    const png = await rail.screenshot();
    const appearance = await page.evaluate(async data => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type:"image/png" }));
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      // Above the track, only the faces of the native thumbs are grey.
      const row = y => ctx.getImageData(0, y, bitmap.width, 1).data;
      const thumbs = row(bitmap.height / 2 - 6), ink = [];
      for (let x=0; x<bitmap.width; x++) {
        const [r,g,b] = thumbs.subarray(x*4,x*4+3);
        if (r === g && r === b && r < 245) ink.push(x);
      }
      const track = row(bitmap.height / 2);
      const grey = track.every((v,i) => i%4 === 3 || Math.abs(v-track[i-i%4]) <= 1);
      bitmap.close();
      return { left:ink[0], right:thumbs.length/4-1-ink.at(-1), grey,
        darkest: Math.min(...track), thumb: thumbs[1*4] };
    }, png.toString("base64"));
    expect(appearance.left).toBeLessThan(8);
    expect(appearance.right).toBeLessThan(8);
    expect(appearance.grey).toBe(true);
    expect(appearance.darkest).toBeGreaterThan(190);
    expect(appearance.thumb).toBeGreaterThan(220);
  }
  await menu.screenshot({path:info.outputPath("fit-manual.png")});
  await fit.check();
  await expect.poll(band).toEqual({ shallow: "0%", deep: "100%" });
  await checkFittedRail();
  await expect(window).toHaveText("10 – 635 m");
  await expect.poll(() => pixels([west,[244,120],middle])).toEqual([light,dark,[184,218,202]]);
  const cdp = await page.context().newCDPSession(page);
  const {data:preview} = await cdp.send("Page.captureScreenshot", {clip:{...await menu.boundingBox(), scale:2}});
  await writeFile(info.outputPath("fit-automatic.png"), Buffer.from(preview,"base64"));
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(window).toHaveText("100 – 635 m");
  await checkFittedRail();
  const camera = () => page.evaluate(() => [chartUnderTest.getCenter().toArray(),chartUnderTest.getZoom()]);
  const pose = await camera();
  const drag = async (slider, dir) => {
    const [x,y] = await slider.evaluate(el => {
      const box = el.getBoundingClientRect(), thumb = parseFloat(getComputedStyle(el).getPropertyValue("--thumb"));
      return [box.x + thumb/2 + (box.width-thumb)*el.valueAsNumber/el.max, box.y + box.height/2];
    });
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
    for (let d=5;d<=35;d+=5)
      await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x+dir*d,y}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  };
  await drag(lo,1); await drag(hi,-1);
  await expect(fit).toBeChecked();
  await expect(window).toHaveText("100 – 635 m");
  await fit.uncheck();
  await expect(lo).toHaveValue("100");
  await expect(hi).toHaveValue("635");
  await expect(rail).toHaveCSS("filter", "none");
  for (const [slider,dir] of [[lo,1],[hi,-1]]) {
    const before = Number(await slider.inputValue());
    await drag(slider,dir);
    expect(dir * (Number(await slider.inputValue()) - before)).toBeGreaterThan(0);
  }
  expect(await camera()).toEqual(pose);
  await page.context().setOffline(true);
  const warning = page.locator("#field-chart-warning");
  await expect(warning).toContainText("Offline");
  const [message, options, button, scale, zoom] = await Promise.all([
    warning, page.locator("#field-layer-options"), layers, page.locator(".field-scale-row"), page.locator(".field-maptools"),
  ].map(el => el.boundingBox()));
  expect(message.y + message.height).toBeLessThan(options.y);
  expect(options.y + options.height).toBe(button.y);
  expect(scale.y + scale.height).toBeLessThan(options.y);
  expect(zoom.y + zoom.height).toBeLessThan(options.y);
});

test("Roads and Rivers toggle independently above elevation without changing lake or ocean pixels", async ({page}) => {
  const strip = x => [[[x,0],[x+256,0],[x+256,4096],[x,4096]]];
  const vector = Buffer.concat([
    oceanTile(1024),
    vectorLayer("water_polygons", [{kind:"water",rings:strip(1408)}, {kind:"river",rings:strip(1920)}]),
    vectorLayer("water_lines", [{kind:"river",line:[[2560,0],[2560,4096]]}]),
    vectorLayer("streets", [{kind:"primary",line:[[3072,0],[3072,4096]]}]),
  ]);
  const bytes = numeric(250), cells = new Float32Array(bytes,0,65536);
  for (let i=0;i<cells.length;i++) if (i%256<64) cells[i] = -100;
  await mockChartSources(page,()=>vector);
  await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({contentType:"application/octet-stream",body:Buffer.from(bytes)}));
  await open(page, 390, 640, [], []);
  const jumpToCoast = () => page.evaluate(()=>{chartUnderTest.jumpTo({
    center:[180/512,Math.atan(Math.sinh(Math.PI/512))*180/Math.PI],zoom:9,
  });});
  const pixels = () => page.evaluate(()=>new Promise(resolve=>{
    const map = chartUnderTest, gl = map.getCanvas().getContext("webgl2");
    map.once("render",()=>{
      const row = new Uint8Array(390*4);
      gl.readPixels(0,320,390,1,gl.RGBA,gl.UNSIGNED_BYTE,row);
      // A 512 px tile centred in 390 px: sample ocean, lake, river area, stream and road.
      const left = (390-512)/2;
      resolve([80,192,256,320,384].map(x=>Array.from(row.slice((x+left)*4,(x+left)*4+3))));
    });
    map.triggerRepaint();
  }));
  await jumpToCoast();
  await page.locator("#field-layers").click();
  await page.locator("#field-land").click();
  const roads = page.getByRole("switch",{name:"Roads"}), rivers = page.getByRole("switch",{name:"Rivers"});
  await expect.poll(async()=> (await pixels())[1]).toEqual([176,209,201]);
  await expect(roads).not.toBeChecked();
  await expect.poll(async()=> (await pixels())[4]).toEqual([157,181,125]);
  const water = await pixels();
  await roads.check();
  await expect.poll(async()=> (await pixels())[4]).not.toEqual(water[4]);
  const both = await pixels();
  expect(both.slice(0,4)).toEqual(water.slice(0,4));
  await rivers.uncheck();
  await expect.poll(async()=> (await pixels())[3]).toEqual(water[4]);
  const roadsOnly = await pixels();
  expect(roadsOnly[2]).not.toEqual(water[2]);
  expect(roadsOnly[2]).not.toEqual(water[4]); // no invented elevation in the river mask
  expect(roadsOnly.slice(0,2)).toEqual(water.slice(0,2));
  expect(roadsOnly[4]).toEqual(both[4]);
  await roads.uncheck();
  await rivers.check();
  await enableSeaLevel(page);
  for (const key of ["Home", "End"]) {
    await page.locator("#field-sea-level").press(key);
    await expect(page.locator("#field-rivers")).toBeDisabled();
    await expect.poll(async()=> {
      const row = await pixels();
      return row.slice(1).every(p => p.every((c,i) => c === row[4][i]));
    }).toBe(true);
  }
  await page.locator("#field-level-toggle").uncheck();
  await expect.poll(pixels).toEqual(water);
  await page.locator("#field-land").click();
  await expect(rivers).toBeEnabled();
  await rivers.uncheck();
  await page.evaluate(()=>{chartUnderTest.jumpTo({zoom:3});});
  await jumpToCoast();
  await expect.poll(pixels).toEqual([...roadsOnly.slice(0,4),water[4]]);
  await page.locator("#field-colours").click();
  await page.locator("#field-land").click();
  await expect(rivers).not.toBeChecked();
  await expect(roads).not.toBeChecked();
});

test("Land elevation shares cached grids and contour control without changing marine colours or readings", async ({page,context}) => {
  const coast = Buffer.concat([
    oceanPolygon([[[0,0],[1760,0],[1760,4096],[0,4096]],[[640,0],[640,4096],[928,4096],[928,0]]]),
    oceanPolygon([[[2656,0],[2848,0],[2848,4096],[2656,4096]]], "water_polygons"),
  ]);
  const bytes = numeric(0), cells = new Float32Array(bytes,0,65536), valid = new Uint8Array(bytes,65536*4);
  for (let i=0; i<cells.length; i++) {
    const x = i%256;
    cells[i] = x>=40 && x<58 ? 0 : x===75 ? 1500 : x<110 || x===194 ? -10*(x+1) : 10*(x-110);
    if (x===170 || x===186) cells[i] = 7000; // lake and invalid data must not set the scale
    if (x===186) valid[i>>3] &= ~(128>>(i&7));
  }
  let exports = 0;
  await mockChartSources(page, () => coast);
  await page.route("**/osm-vector/9/257/*", r=>r.fulfill({contentType:"application/vnd.mapbox-vector-tile",body:Buffer.alloc(0)}));
  await page.route("**/ImageServer/exportImage?*", r=>{
    exports++;
    return r.fulfill({contentType:"application/octet-stream",body:Buffer.from(bytes)});
  });
  await page.addInitScript(()=>localStorage.setItem("diveatlas-layer-terrain","off"));
  await open(page,440,360,[],[]);
  const at = x => [x/256*360/512, Math.atan(Math.sinh(Math.PI/512))*180/Math.PI];
  await page.evaluate(center=>{chartUnderTest.jumpTo({center,zoom:9});}, at(105));
  await waitForChartTiles(page);
  const status = page.locator("#field-chart-status");
  await expect(status).toContainText("1,060 m below EGM2008");
  await page.locator("#field-layers").click();
  const lines = page.getByRole("switch",{name:"Contour lines"});
  await expect(page.locator("#field-terrain")).toHaveCount(0);
  await expect(page.locator("#field-terrain-window")).toBeVisible();
  await page.locator("#field-fit-depths").check();
  const range = await page.locator("#field-depth-window").textContent();
  const row = () => page.evaluate(origin=>new Promise(resolve=>{
    const map = chartUnderTest, gl = map.getCanvas().getContext("webgl2");
    map.once("render",()=>{
      const pixels = new Uint8Array(400*4);
      gl.readPixels(Math.round(map.project(origin).x),180,400,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      resolve(Array.from({length:400},(_,i)=>Array.from(pixels.slice(4*i,4*i+3))));
    });
    map.triggerRepaint();
  }),at(0));
  const requests = exports;
  await expect(page.locator("#field-terrain-window")).toHaveText("0 – 5,000 m");
  const coloured = await row();
  expect(coloured[90]).toEqual([193,209,150]); // zero elevation on an island
  expect(coloured[270]).toEqual([157,181,125]);
  const fitLand = page.getByRole("switch",{name:"Fit land to view"});
  await fitLand.check();
  // The clipped left tile also contributes five visible columns at 1,410–1,450 m.
  const ticks = page.locator("#field-terrain-window");
  await expect(ticks).toHaveText("0 – 1,450 m");
  const fitted = await row();
  expect(fitted[270]).not.toEqual(coloured[270]);
  for (const x of [15,75,170,186,194]) // ocean, dry mismatch, lake, missing, submerged mismatch
    expect(fitted[2*x]).toEqual(coloured[2*x]);
  expect(fitted.slice(0,80)).toEqual(coloured.slice(0,80));
  await expect(page.locator("#field-depth-window")).toHaveText(range);
  await page.locator("#field-fit-depths").uncheck();
  await expect(ticks).toHaveText("0 – 1,450 m");
  expect((await row())[270]).toEqual(fitted[270]);
  await page.locator("#field-fit-depths").check();
  await fitLand.uncheck();
  expect(await row()).toEqual(fitted);
  const high = page.getByRole("slider",{name:"High land colour limit"});
  await high.press("ArrowLeft");
  await expect(ticks).toHaveText("0 – 1,449 m");
  await high.press("ArrowRight");
  const slider = page.getByRole("slider",{name:"Sea level"});
  const metres = page.locator("#field-level-metres");
  const depths = page.locator("#field-depth-window");
  await enableSeaLevel(page);
  await metres.fill("-120");
  await expect(slider).toHaveValue("-120");
  await expect(depths).toHaveText("10 – 1,830 m");
  await page.locator("#field-colours").click();
  await fitLand.check();
  await expect(ticks).toHaveText("0 – 7,120 m");
  const exposed = await row();
  expect(exposed[22]).toEqual([193,209,150]); // exactly -120 m
  expect(exposed[24]).toEqual([225,239,218]); // -130 m
  await page.locator("#field-sea").click();
  await metres.fill("10");
  await expect(page.locator("#field-chart-warning")).toContainText("Simulated sea level +10 m");
  await expect(depths).toHaveText("10 – 1,960 m");
  await expect(ticks).toHaveText("0 – 6,990 m");
  const flooded = await row();
  expect(flooded[90]).toEqual([225,239,218]); // zero elevation is now submerged
  expect(flooded[222]).toEqual([193,209,150]); // +10 m
  await slider.press("End");
  await expect(depths).toHaveText("2,000 – 10,950 m");
  await expect(ticks).toBeHidden();
  const wet = await row();
  expect(wet[388]).toEqual([13,35,58]); // negative cell outside today's ocean
  expect(wet[340]).toEqual([225,239,218]); // surface height inside an unnamed lake
  expect(wet[372]).toEqual([213,213,210]); // no data, no present-day fill
  expect(wet[270][0]).toBeGreaterThan(wet[48][0]);
  await slider.press("Home");
  await expect(ticks).toHaveText("10,050 – 19,000 m");
  await expect(depths).toBeHidden();
  const dry = await row();
  expect(dry[388]).toEqual([193,209,150]);
  expect(dry[340]).toEqual([248,243,227]);
  expect(dry[372]).toEqual(wet[372]);
  expect(dry[270]).not.toEqual(dry[48]);
  await expect(page.locator("#field-sounding")).toHaveText("Actual: ≈−1,060 m");
  await page.locator("#field-level-reset").click();
  await expect(slider).toHaveValue("0");
  await page.locator("#field-colours").click();
  await expect(page.locator("#field-fit-depths")).toBeChecked();
  await expect(page.locator("#field-depth-window")).toHaveText(range);
  await expect(fitLand).not.toBeChecked();
  await expect.poll(row).toEqual(fitted);
  await lines.check();
  await expect.poll(async()=> (await row()).slice(266,276)).not.toEqual(fitted.slice(266,276));
  const both = await row();
  expect(both.slice(144,150)).not.toEqual(fitted.slice(144,150));
  await lines.uncheck();
  expect(await row()).toEqual(fitted);
  expect(exports).toBe(requests);
  await expect(page.locator("#field-depth-window")).toHaveText(range);
  await expect(status).toContainText("1,060 m below EGM2008");
  const probe = x => page.evaluate(center=>{chartUnderTest.jumpTo({center,zoom:9});}, at(x+.5));
  const reading = page.locator("#field-sounding");
  await probe(45);
  await expect(reading).toHaveText("≈0 m");
  await expect(status).toContainText("0 m relative to EGM2008");
  await probe(170);
  await expect(status).toHaveText("No centre reading over inland water");
  await waitForChartTiles(page); // Finish the newly visible eastern tile before leaving it.
  await expect(reading).toBeHidden();
  for (const x of [75,186,194]) {
    await probe(x);
    await expect(status).toHaveText("No matching grid value at centre");
    await expect(reading).toBeHidden();
  }
  await probe(256+135);
  await expect(reading).toHaveText("≈+250 m");
  await expect(status).toContainText("250 m above EGM2008 at centre");
  await expect(page.locator(".field-grid-spacing")).toHaveAccessibleDescription(/250 m above EGM2008/);
  await expect(page.locator("#field-depth-window")).toHaveText("No visible depths");
  await expect.poll(async()=> (await gpuPixel(page)).slice(0,3)).toEqual(fitted[270]);
  expect(exports).toBe(requests+1);
  await expect(page.locator("#field-depth-window")).toHaveText("No visible depths");
  await context.setOffline(true);
  await probe(256+136);
  await expect(reading).toHaveText("≈+260 m");
  await probe(256+135);
  await expect(reading).toHaveText("≈+250 m");
  await fitLand.check();
  // Here the vector tile is entirely land, so the same 7,000 m cell is valid.
  await expect(ticks).toHaveText("0 – 7,000 m");
  const inland = await gpuPixel(page);
  await fitLand.uncheck();
  await expect.poll(()=>gpuPixel(page)).toEqual(inland);
});

test("sea level fits follow simulated surfaces while folded and reload returns to today", async ({page}) => {
  const lake = oceanPolygon([[[0,0],[4096,0],[4096,4096],[0,4096]]], "water_polygons");
  await mockChartSources(page, z => z===10 ? lake : z===9 ? oceanTile() : new Uint8Array());
  const slopes = new Map();
  for (const z of [8,9]) {
    const bytes = numeric(0), samples = new Float32Array(bytes,0,65536);
    for (let i=0;i<samples.length;i++) samples[i]=(z===8 ? 1 : -1)*(100.25+i%256);
    for (const y of [2**(z-1)-1,2**(z-1)])
      slopes.set(numericTileURL(1,{z,x:2**(z-1),y}),bytes);
  }
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({
    contentType:"application/octet-stream",body:Buffer.from(slopes.get(r.request().url()) ?? numeric(-750)),
  }));
  await open(page,390,844,[],[]);
  await page.locator("#field-layers").click();
  const level = page.locator("#field-sea-level");
  await enableSeaLevel(page);
  await level.press("End");
  await page.locator("#field-colours").click();
  const fit = page.locator("#field-fit-depths");
  const output = page.locator("#field-depth-window");
  await expect(output).toHaveText("0 – 21,000 m");
  await fit.check();
  const camera = (z,x=.5) => page.evaluate(c=>{chartUnderTest.jumpTo(c);},{center:[x*360/2**z,0],zoom:z});
  // Only columns 30–225 intersect the viewport. Neither range contains zero.
  await camera(8);
  await expect(output).toHaveText("8,674.75 – 8,869.75 m");
  await page.locator("#field-sea").click();
  await expect(output).toBeHidden();
  await camera(9);
  await expect(output).toHaveText("9,130.25 – 9,325.25 m");
  await page.locator("#field-colours").click();
  await expect(fit).toBeChecked();
  await fit.uncheck();
  await expect(page.locator("#field-deep")).toHaveValue("9325.25");
  await fit.check();
  await camera(9,1.5);
  await expect(output).toHaveText("9,750 m");
  await expect.poll(()=>gpuPixel(page)).toEqual([225,239,218,255]);
  await page.locator("#field-sea").click();
  await level.press("Home");
  await page.locator("#field-colours").click();
  const ground = page.locator("#field-terrain-window");
  await expect(ground).toHaveText("0 – 21,000 m");
  await page.locator("#field-fit-terrain").check();
  await expect(ground).toHaveText("11,250 m");
  await expect.poll(()=>gpuPixel(page)).toEqual([193,209,150,255]);
  await page.locator("#field-layers").click();
  await camera(8);
  await expect(ground).toHaveText("12,130.25 – 12,325.25 m");
  await page.locator("#field-layers").click();
  await expect(fit).toBeChecked();
  await camera(9);
  await expect(ground).toHaveText("11,674.75 – 11,869.75 m");
  await page.locator("#field-sea").click();
  await level.press("End");
  await camera(10);
  // The whole tile is mapped inland water. Colour its raw grid, not a sounding.
  await expect(output).toHaveText("9,115.25 – 9,212.25 m");
  await expect(page.locator("#field-chart-status")).toContainText("No centre reading over inland water");
  await expect(page.locator("#field-sounding")).toBeEmpty();
  await camera(12);
  await expect(output).toHaveText("No visible depths");
  await expect.poll(()=>gpuPixel(page)).toEqual([213,213,210,255]);
  await page.reload();
  await page.locator("#field-layers").click();
  await expect(level).toHaveValue("0");
  await expect(page.locator("#field-level-toggle")).not.toBeChecked();
  await expect(level).toBeHidden();
  await page.locator("#field-colours").click();
  await expect(fit).not.toBeChecked();
  await expect(output).toHaveText("0 – 12,000 m");
  await expect(page.getByRole("slider")).toHaveCount(5);
  const rails = page.locator(".field-scale .field-band:visible");
  const [land, depth] = await rails.evaluateAll(elements=>elements.map(el=>{
    const {width,height}=el.getBoundingClientRect();
    return [width,height,getComputedStyle(el.firstElementChild,"::-webkit-slider-thumb").width];
  }));
  expect(land).toEqual(depth);
});

test("regional land, ocean and depths use one mask below the full basemap transition", async ({page,context}) => {
  const maskReady=Promise.withResolvers(), tileURL="https://tiles.versatiles.org/tiles/osm-vector/4/7/5";
  let maskLoads=0;
  await mockChartSources(page,()=>oceanTile());
  await page.route(tileURL,async r=>{
    maskLoads++; await maskReady.promise;
    await r.fulfill({contentType:"application/vnd.mapbox-vector-tile",body:Buffer.from(oceanTile(2048))});
  });
  const bytes=numeric(-12000), valid=new Uint8Array(bytes,256*256*4);
  for(let y=0;y<256;y++) valid[y*32+15]=0; // water, no NOAA data in columns 120–127
  await page.route("**/ImageServer/exportImage?*",r=>r.fulfill({contentType:"application/octet-stream",body:Buffer.from(bytes)}));
  await open(page,370,310,[],[]);
  await page.waitForFunction(()=>window.chartUnderTest?.loaded());
  // This real location is offshore. Only the rounded z4 fixture has land
  // east of column 128; a floored z3 mask or the world overview has none.
  const center=x=>[(7+x/256)*360/16-180,Math.atan(Math.sinh(Math.PI*(1-2*(5+180/256)/16)))*180/Math.PI];
  const go=(x,zoom)=>page.evaluate(c=>{chartUnderTest.jumpTo(c);},{center:center(x),zoom});
  const land=[238,230,205,255], sea=[176,209,201,255], depth=[13,35,58,255];
  try {
    await go(135,3.74);
    await expect.poll(()=>maskLoads).toBe(1);
    await expect.poll(()=>gpuPixel(page)).toEqual(sea); // overview while the vector is pending
  } finally { maskReady.resolve(); }
  for(const zoom of [3.74,4.05]) {
    await go(135,zoom);
    await expect.poll(()=>gpuPixel(page)).toEqual(land);
    await expect(page.locator("#field-chart-status")).toHaveText("No matching grid value at centre");
    await go(123,zoom);
    await expect.poll(()=>gpuPixel(page)).toEqual(sea);
    await expect(page.locator("#field-chart-status")).toHaveText("No matching grid value at centre");
    await go(114,zoom);
    await expect.poll(()=>gpuPixel(page)).toEqual(depth);
    await expect(page.locator("#field-chart-status")).toContainText("12,000 m below EGM2008");
  }
  await go(135,3.74);
  await expect.poll(()=>gpuPixel(page)).toEqual(land);
  await context.setOffline(true);
  await expect(page.locator("#field-chart-warning")).toHaveText("Offline · saved map tiles only");
  await expect.poll(()=>gpuPixel(page)).toEqual(land);
  expect(maskLoads).toBe(1);
});

test.describe("device-resolution shoreline", () => {
  test.use({deviceScaleFactor:2});
  test("borrows colour across a tile edge only between same-grid water and a nearby coastline", async ({page}) => {
    // At z11, four chart cells share one ETOPO export cell. The wet donor at
    // x=63 is in the previous chart tile; the coast is at x=64.75 or 66.5.
    const bytes=numeric(-37), values=new Float32Array(bytes,0,65536), mask=new Uint8Array(bytes,65536*4);
    for (let y=0;y<256;y++) {
      for (let x=64;x<256;x++) values[y*256+x]=2;
      values[y*256+59]=2; // offshore gap, not bounded by a shoreline
      if (y===92) mask[(y*256+64)>>3] &= ~128; // genuinely missing
    }
    await mockChartSources(page);
    await page.route("**/ImageServer/exportImage?*",r=>r.fulfill({contentType:"application/octet-stream",body:Buffer.from(bytes)}));
    await page.route("https://tiles.versatiles.org/**",r=>{
      const [z,x]=r.request().url().split("/").slice(-3).map(Number);
      const shore=oceanPolygon([
        [[0,0],[48,0],[48,2112],[160,2112],[160,4096],[0,4096]],
        [[10,1920],[10,2048],[21,2048],[21,1920]], // narrow island; don't borrow through it
      ]);
      return r.fulfill({contentType:"application/vnd.mapbox-vector-tile",body:Buffer.from(z===11 && x%4===1 ? shore : oceanTile())});
    });
    const at=(x,y)=>[(256+x/256)*360/512-180,Math.atan(Math.sinh(Math.PI*(1-2*(255+y/256)/512)))*180/Math.PI];
    await open(page,370,310,[],[]);
    await page.waitForFunction(()=>window.chartUnderTest?.loaded());
    await page.getByRole("button",{name:"Layers",exact:true}).click();
    await page.getByRole("switch",{name:"Fit to view",exact:true}).check();
    await page.keyboard.press("Escape");
    await page.evaluate(center=>{
      chartUnderTest.jumpTo({center,zoom:11.4});
      for (const id of ["osm-paper","osm-ocean","world-land"]) chartUnderTest.setPaintProperty(id,"fill-color","#000000");
      chartUnderTest.setPaintProperty("sea","background-color","#000000");
    },at(64.4,90.5));
    const status=page.locator("#field-chart-status");
    await expect(status).toHaveText("No matching grid value at centre");
    const points=[[63.5,90.5],[64.4,90.5],[64.9,90.5],[64.45,92.5],[64.28,95.5],
      [64.55,95.5],[64.4,99.5],[65.95,99.5],[59.5,90.5]];
    const locations=points.map(([x,y])=>at(x,y));
    const frame=()=>page.evaluate(coords=>new Promise(resolve=>{
      chartUnderTest.once("render",()=>{
        const map=chartUnderTest, gl=map.getCanvas().getContext("webgl2"), dpr=gl.drawingBufferWidth/map.getCanvas().clientWidth;
        resolve(coords.map(c=>{
          const p=map.project(c), pixel=new Uint8Array(4);
          gl.readPixels(Math.floor(p.x*dpr),gl.drawingBufferHeight-1-Math.floor(p.y*dpr),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
          return pixel[0];
        }));
      });
      chartUnderTest.triggerRepaint();
    }),locations);
    // Beyond the coast, the valid +2 m cell gets lowland green, not borrowed water.
    const expected=[225,225,193,0,0,0,0,0,0];
    await expect.poll(frame).toEqual(expected);
    await expect(page.locator("#field-depth-window")).toHaveText("37 m");
    await page.locator("#field-contours").evaluate(el=>el.click());
    await expect.poll(frame).toEqual(expected);
    await page.evaluate(center=>{chartUnderTest.jumpTo({center});},at(63.5,90.5));
    await expect(status).toContainText("37 m below EGM2008");
    await expect(page.locator("#field-depth-window")).toHaveText("37 m");
    await expect.poll(frame).toEqual(expected);
  });
  test("clips a diagonal shore across a tile seam without filling an island or a missing cell", async ({page}) => {
    const data=numeric(-37);
    for (let y=0; y<256; y++) {
      const gap=y*256+90;
      new Uint8Array(data,256*256*4)[gap>>3] &= ~(128>>(gap&7));
    }
    await mockChartSources(page);
    await page.route("**/ImageServer/exportImage?*",r=>r.fulfill({contentType:"application/octet-stream",body:Buffer.from(data)}));
    await page.route("https://tiles.versatiles.org/**",r=>{
      const north=Number(r.request().url().split("/").at(-1))%2===1, edge=north?1024:2048;
      const rings=[[[0,0],[edge,0],[edge+1024,4096],[0,4096]]];
      if (!north) rings.push([[1770,45],[1770,94],[1823,94],[1823,45]]);
      return r.fulfill({contentType:"application/vnd.mapbox-vector-tile",body:Buffer.from(oceanPolygon(rings))});
    });
    await open(page,370,310,[],[]);
    await page.waitForFunction(()=>window.chartUnderTest?.loaded());
    await page.evaluate(()=>{
      for (const layer of ["osm-paper","osm-ocean","world-land"])
        chartUnderTest.setPaintProperty(layer,"fill-color","#000000");
      chartUnderTest.setPaintProperty("sea","background-color","#000000");
    });
    async function check() {
      await expect.poll(()=>page.evaluate(()=>new Promise(resolve=>{
        chartUnderTest.once("render",()=>{
          const map=chartUnderTest, gl=map.getCanvas().getContext("webgl2");
          const w=gl.drawingBufferWidth, h=gl.drawingBufferHeight, dpr=w/map.getCanvas().clientWidth;
          const pixels=new Uint8Array(w*h*4);
          gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          // Coordinates relative to the shore crossing at the common z9 tile edge.
          const origin=map.project([.3515625,0]), unit=512*2**(map.getZoom()-9)*dpr/4096;
          let wet=0, invalid=0, hole=0, wrong=0, aa=0;
          for(let j=0;j<h;j++) for(let i=0;i<w;i++){
            const x=2048+(i+.5-origin.x*dpr)/unit, y=(j+.5-origin.y*dpr)/unit;
            if(x<1400 || x>2190 || Math.abs(y)>165) continue;
            const red=pixels[((h-1-j)*w+i)*4], distance=(x-2048-y/4)*unit/Math.hypot(1,.25);
            if (Math.abs(distance)<1.5) { if(red>1 && red<224) aa++; continue; }
            const island=Math.min(x-1770,1823-x,y-45,94-y)*unit;
            if(Math.abs(island)<1.5) continue;
            if (Math.min(Math.abs(x-1440),Math.abs(x-1456))*unit < 1) continue;
            const missing=x>=1440&&x<1456, water=distance<0 && !missing && island<0;
            wet+=water; invalid+=missing; hole+=island>0;
            wrong+=Math.abs(red-(water?225:0))>1;
          }
          resolve(wet>100 && invalid>20 && hole>10 && aa>8 ? wrong : -1);
        });
        chartUnderTest.triggerRepaint();
      }))).toBe(0);
    }
    await page.evaluate(()=>chartUnderTest.jumpTo({center:[.3515625,0],zoom:9.4}));
    await check();
    await page.evaluate(()=>chartUnderTest.panBy([12.25,-8.5],{duration:0}));
    await check();
    await page.setViewportSize({width:413,height:286});
    await page.evaluate(()=>chartUnderTest.jumpTo({zoom:9.15}));
    await check();
  });
});

async function mockImagery(page) {
  const state = { requests: [], metadata: { copyrightText: "Esri, Fixture contributors" }, status: 200 };
  const tile = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "rgb(60, 100, 140)";
    ctx.fillRect(0,0,256,256);
    return canvas.toDataURL().split(",")[1];
  });
  await page.route("https://server.arcgisonline.com/**", async route => {
    const request = route.request();
    state.requests.push({ url: request.url(), headers: request.headers() });
    if (request.url().endsWith("MapServer?f=json")) {
      await state.hold;
      return route.fulfill({ json:state.metadata });
    }
    if (request.url().includes("/tilemap/")) {
      await state.holdCoverage;
      const [z, top, left, width, height] = new URL(request.url()).pathname.split("/").slice(-5).map(Number);
      const data = Array.from({length: width * height}, (_, i) =>
        Number(state.available?.(z, left + i % width, top + Math.floor(i / width)) ?? true));
      return route.fulfill({ json: { valid:true, location:{top, left, width, height}, data } });
    }
    if (state.tile) return state.tile(route, Buffer.from(tile, "base64"));
    return route.fulfill({ status:state.status, contentType:"image/png", body:Buffer.from(tile,"base64") });
  });
  return state;
}

async function temperatureRoutes(page, coverage = {weekEnding:"2026-12-27"}) {
  const expires = await page.evaluate(() => String(Date.now() + 6*3600000));
  await page.route("**/api/sst/**", async r => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/api/sst/v3/latest") return r.fulfill({json:coverage});
    const date = path.split("/year/")[1]?.split("/")[0];
    const reading = {
      "2026-12-21":156, "2026-12-28":151, "2026-07-13":277, "2025-12-29":220,
      "2024-01-01":154, "2024-02-26":266, "2024-07-01":235,
    }[date];
    if (!reading) return r.fulfill({status:404});
    // The inland viewport around 100° W, 40° N has no sea temperature.
    const grid = new Int16Array(180 * 90).fill(path.endsWith("/3/5/5") ? -9999 : reading);
    grid[66 * 180 + 11] = -9999;
    await r.fulfill({body:gzipSync(grid),headers:{
      "X-SST-Status":date.startsWith("2026-12") ? "preliminary" : "final","X-SST-Expires":expires}});
  });
}

test("Sea surface temperature blends the latest published week without changing depth or chart ink", async ({page}) => {
  await page.clock.setFixedTime(new Date(2027,0,2,12));
  const requests = [];
  page.on("request", r => { if (r.url().includes("/api/sst/")) requests.push(r); });
  await mockImagery(page);
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({body:Buffer.from(numeric(-230))}));
  await open(page,1080,740,[],[]);
  await temperatureRoutes(page);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[2.625,39.125],zoom:9});});
  await waitForChartTiles(page);
  const base = await gpuPixel(page);
  const value = page.locator("#field-sst-value");
  await page.locator("#field-layers").click();
  await page.locator("#field-sea").click();
  const toggle = page.getByRole("switch",{name:"Sea surface temperature"});
  await expect(toggle).not.toBeChecked();
  expect(requests).toHaveLength(0);
  await toggle.check();
  await expect(value).toHaveText("≈15.6 °C");
  await expect(page.locator("#field-sst-selection")).toHaveText("21–27 Dec");
  await expect(page.locator("#field-sst-hint")).toContainText("Preliminary");
  await expect(page.locator("#field-sst-panel")).not.toContainText("Typical");
  await expect(page.locator("#field-sst-key")).toHaveCount(0);
  await waitForChartTiles(page);
  const blended = await gpuPixel(page);
  for (const [i, channel] of [112,212,213].entries())
    expect(Math.abs(blended[i] - (base[i]*0.58 + channel*0.42))).toBeLessThanOrEqual(2);
  await expect(page.locator("#field-sounding")).toHaveText("≈−230 m");
  expect(requests.filter(r => r.url().endsWith("/v3/latest"))).toHaveLength(1);
  for (const request of requests) {
    expect(request.url()).toMatch(/\/api\/sst\/(v3\/latest|v2\/year\/2026-12-21\/3\/\d\/\d)$/);
    expect(request.headers().referer).toBeUndefined();
  }
  await page.locator("#field-colours").click();
  await page.locator("#field-imagery").check();
  await expect(page.locator("#field-imagery-credits")).not.toBeEmpty();
  const order = () => page.evaluate(() => chartUnderTest.getLayersOrder().filter(id =>
    ["field-imagery","field-sst","field-chart-ink"].includes(id)));
  expect(await order()).toEqual(["field-imagery","field-sst","field-chart-ink"]);
  await page.locator("#field-imagery").uncheck();
  expect(await order()).toEqual(["field-sst","field-chart-ink"]);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[-100,40],zoom:9});});
  await expect(value).toBeEmpty();
  await waitForChartTiles(page);
  expect(await gpuPixel(page)).toEqual(base);
  await enableSeaLevel(page);
  await page.locator("#field-sea-level").press("ArrowRight");
  await expect(page.locator("#field-sst")).toBeDisabled();
  expect(await order()).toEqual([]);
  await page.locator("#field-level-toggle").uncheck();
  await expect.poll(order).toEqual(["field-sst","field-chart-ink"]);
  await toggle.uncheck();
  await expect(value).toBeEmpty();
  expect(await order()).toEqual([]);
});

test("Sea surface temperature follows published weeks through a delayed year rollover", async ({page,context}) => {
  await page.clock.setFixedTime(new Date(2027,0,14,12));
  const dates = [];
  page.on("request", r => { if (r.url().includes("/year/")) dates.push(r.url().split("/year/")[1].split("/")[0]); });
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({body:Buffer.from(numeric(-15))}));
  await open(page,360,700,[],[]);
  const coverage = {weekEnding:"2026-12-27"};
  await temperatureRoutes(page,coverage);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[2.625,39.125],zoom:9});});
  await page.locator("#field-layers").click();
  await page.locator("#field-sea").click();
  const toggle = page.locator("#field-sst"), value = page.locator("#field-sst-value");
  const year = page.getByRole("slider",{name:"Year",exact:true});
  const week = page.locator("#field-sst-week");
  await page.route("**/api/sst/v3/latest", r => r.fulfill({status:503}), {times:1});
  await toggle.click();
  await expect(page.locator("#field-sst-hint")).toContainText("Latest week unavailable");
  await expect(toggle).not.toBeChecked();
  expect(dates).toEqual([]);
  await toggle.check();
  await expect(value).toHaveText("≈15.6 °C");
  await expect(page.locator("#field-sst-panel").getByRole("button")).toHaveText(["History"]);
  await expect(year).toHaveAttribute("max","2026");
  await expect(year).toHaveValue("2026");
  await expect(week).toHaveValue("52");
  await expect(week).toHaveAttribute("max","52");
  await week.press("Home");
  await year.fill("1981");
  await expect(page.locator("#field-sst-hint")).toContainText("7 Sep 1981");
  await year.fill("2026");
  await expect(value).toHaveText("≈22.0 °C");
  expect([...new Set(dates)]).toEqual(["2026-12-21","2025-12-29"]);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[2.875,39.125],zoom:9});});
  await expect(value).toBeEmpty();
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[2.625,39.125],zoom:9});});
  await expect(value).toHaveText("≈22.0 °C");
  await year.fill("2025");
  await expect(page.locator("#field-chart-warning")).toContainText("temperature unavailable");
  await expect(value).toBeEmpty();
  await toggle.uncheck();
  await toggle.check();
  await expect(year).toHaveValue("2026");
  await expect(week).toHaveValue("52");
  await expect(value).toHaveText("≈15.6 °C");
  coverage.weekEnding = "2027-01-03";
  await toggle.uncheck();
  await toggle.check();
  await expect(year).toHaveValue("2027");
  await expect(year).toHaveAttribute("max","2027");
  await expect(week).toHaveValue("1");
  await expect(week).toHaveAttribute("aria-valuetext","28 Dec–3 Jan");
  await expect(value).toHaveText("≈15.1 °C");
  await year.fill("2026");
  await toggle.uncheck();
  await toggle.check();
  await expect(year).toHaveValue("2027");
  await expect(value).toHaveText("≈15.1 °C");
  await context.setOffline(true);
  await expect(value).toBeEmpty();
  await expect(toggle).toBeDisabled();
  await expect(page.locator("#field-sounding")).toHaveText("≈−15 m");
});

test("Sea surface temperature history compares and zooms all years from one cached cell", async ({page}) => {
  await page.clock.setFixedTime(new Date(2027,0,2,12));
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({body:Buffer.from(numeric(-508))}));
  await open(page,390,844,[],[]);
  await temperatureRoutes(page);
  const paths = [];
  page.on("request", r => { if (r.url().includes("/api/sst/")) paths.push(new URL(r.url()).pathname); });
  const slow = Promise.withResolvers();
  let requests = 0;
  await page.route("**/api/sst/v3/history/**", async route => {
    if (++requests === 1) return route.fulfill({status:503});
    await slow.promise;
    const grid = Int16Array.from({length:weeksThrough(Date.parse("2026-12-31"))}, (_,i) => {
      const d = new Date(firstMonday+i*week);
      if (d.getUTCMonth() === 11 && d.getUTCDate() >= 26 || d.getUTCMonth() === 0 ||
          d.toISOString().startsWith("2000-07-03")) return -9999;
      return d.getUTCMonth() === 6 ? 1000 + d.getUTCFullYear()%10 : 2400;
    });
    for (let year=1981; year<=2026; year++) {
      const i = (+weekCalendar(year).range(36).start-firstMonday)/week;
      grid[i] = ({1990:1500,2000:1800,2020:1800})[year] ?? -9999;
      grid[i+1] = year === 2020 ? 1700 : -9999;
      grid[i+2] = 2200 - (year-1981)*3;
    }
    await route.fulfill({body:Buffer.from(grid.buffer),headers:{"X-SST-Expires":"2000000000000",
      "X-SST-Latest":"2026-12-31","X-SST-Preliminary":"[2363]"}});
  });
  await page.evaluate(() => {chartUnderTest.jumpTo({center:[2.625,39.125],zoom:8});});
  await page.locator("#field-layers").click();
  await page.locator("#field-sea").click();
  await page.locator("#field-sst").check();
  await page.locator("#field-sst-week").fill("29");
  await expect(page.locator("#field-sst-value")).toContainText("°C");
  await waitForChartTiles(page);
  expect(paths.some(path => path.includes("/history/"))).toBe(false);
  await expect(page.locator("#field-sst-history")).toBeInViewport({ratio:1});
  paths.length = 0;
  await page.locator("#field-sst-history").click();
  const q = suffix => page.locator(`#field-history-${suffix}`);
  await expect(q("area")).toContainText("≈22 × 28 km");
  await expect(q("retry")).toBeVisible();
  await expect(q("comparison")).toHaveText("History unavailable");
  await q("retry").click();
  await expect(q("temperature")).toHaveText("Loading…");
  slow.resolve();
  await expect(q("temperature")).toHaveText("10.06 °C");
  await expect(q("date")).toHaveText("13–19 Jul · 2026");
  await expect(q("tip")).toHaveText("13–19 Jul");
  await expect(q("map")).toHaveAccessibleName(/NOAA grid cell at 39.125° latitude, 2.625° longitude/);
  await expect(q("map")).not.toHaveAccessibleName(/unavailable/);
  await expect(q("fade")).toHaveValue("80");
  const oldest = q("chart").locator('[data-year="1981"]');
  const faded = await oldest.getAttribute("stroke");
  await q("current").click();
  await expect(oldest).toHaveAttribute("opacity","0.2");
  expect(await oldest.getAttribute("stroke")).not.toEqual(faded);
  await q("fade").press("ArrowRight");
  await expect(q("amount")).toHaveText("1%");
  await q("strong").click();
  await expect(oldest).toHaveAttribute("stroke",faded);
  await expect(q("across")).toHaveAccessibleName("Compare 13–19 Jul across years");
  await expect(q("chart")).toContainText("Mar");
  const trend = q("chart").locator(".field-trend-line");
  await expect(trend).toHaveCount(0);
  await expect(q("trend")).toBeHidden();
  await expect(q("chart")).not.toContainText("W29");
  await expect(q("comparison")).toContainText("10.00–10.09 °C across 45 years");
  await expect(q("chart")).toHaveAccessibleDescription(/compare that week across years/);
  await expect(page.locator("#field-history")).not.toContainText(/years loaded|Weeks through/);
  await expect(q("chart").locator("[data-year]")).toHaveCount(46);
  await expect(q("chart")).toContainText("24");
  for(let i=0;i<4;i++) await q("in").click();
  await expect(q("in")).toBeDisabled();
  await expect(q("chart")).not.toContainText("24");
  await expect(q("chart")).toContainText("10.1");
  await expect(q("window")).toHaveText("6 Jul – 2 Aug");
  await q("across").click();
  await expect(q("fading")).toBeHidden();
  await expect(q("window")).toHaveText("1981–2026");
  await expect(q("chart").locator("[data-year]")).toHaveCount(0);
  await expect(q("chart").locator("[data-week='29']")).toHaveCount(1);
  await expect(trend).toBeVisible();
  await q("week").fill("36");
  await expect(q("trend")).toHaveText("Trend +0.86 °C/decade");
  await expect(q("chart")).toHaveAccessibleDescription(/Trend \+0.86 °C\/decade/);
  await expect(q("chart").locator("circle")).toHaveCount(3);
  const endpoints = () => trend.evaluate(line => {
    const w = line.ownerSVGElement.clientWidth-49;
    return [line.x1.baseVal.value,line.x2.baseVal.value].map(x=>(x-33)/w);
  });
  const [start,end] = await endpoints();
  expect(start).toBeCloseTo((1990-1981)/45);
  expect(end).toBeCloseTo((2020-1981)/45);
  await q("in").click();
  await expect(q("trend")).toHaveText("Trend +0.86 °C/decade");
  expect((await endpoints())[0]).toBe(0);
  await q("reset").click();
  await q("week").fill("37");
  await expect(trend).toHaveCount(0);
  await expect(q("trend")).toBeHidden();
  await q("week").fill("38");
  await expect(q("trend")).toHaveText("Trend -0.30 °C/decade");
  expect(await trend.evaluate(line=>line.y1.baseVal.value < line.y2.baseVal.value)).toBe(true);
  await q("week").fill("9");
  await expect(q("trend")).toHaveText("Trend 0.00 °C/decade");
  await q("week").fill("29");
  await q("chart").press("ArrowLeft");
  await expect(q("date")).toHaveText("14–20 Jul · 2025");
  await expect(q("temperature")).toHaveText("10.05 °C");
  await q("in").click();
  await expect(q("window")).toHaveText("2003–2026");
  await q("reset").click();
  await q("chart").click({position:{x:33,y:105}});
  await expect(q("tip")).toHaveText("1981");
  await expect(q("temperature")).toHaveText("No data");
  await q("chart").press("End");
  await q("across").click();
  await expect(q("window")).toHaveText("6 Jul – 2 Aug");
  await expect(trend).toHaveCount(0);
  await expect(q("trend")).toBeHidden();
  await expect(q("range")).toHaveText("13–19 Jul");
  await q("chart").click({position:{x:33,y:100}});
  await expect(q("range")).toHaveText("6–12 Jul");
  await q("chart").press("ArrowRight");
  await q("prev").click();
  await expect(q("temperature")).toHaveText("10.05 °C");
  await expect(q("date")).toHaveText("14–20 Jul · 2025");
  await expect(q("range")).toHaveText("14–20 Jul");
  await expect(q("comparison")).toContainText("14–20 Jul");
  await q("reset").click();
  await expect(q("chart")).toContainText("24");
  await q("chart").press("ArrowUp");
  await expect(q("chart").locator("[data-year='2026']")).toHaveAttribute("stroke","#bc471e");
  const opacities = await q("chart").locator("[data-year]").evaluateAll(lines=>lines.map(line=>+line.getAttribute("opacity")));
  expect(opacities[0]).toBeLessThan(opacities[1]);
  await q("chart").press("ArrowLeft");
  await expect(q("range")).toHaveText("6–12 Jul");
  await expect(q("week")).toHaveAttribute("aria-valuetext","6–12 Jul · 2026");
  await q("chart").click({position:{x:33,y:100}});
  await expect(q("range")).toHaveText("29 Dec–4 Jan");
  await expect(q("date")).toHaveText("29 Dec–4 Jan · 2025/26");
  await expect(q("temperature")).toHaveText("No data");
  await expect(q("comparison")).toHaveText("29 Dec–4 Jan · No data");
  await expect(q("chart").locator("circle")).toHaveCount(0);
  await q("year").selectOption("2024");
  await q("week").fill("9");
  await expect(q("range")).toHaveText("26 Feb–3 Mar");
  await page.setViewportSize({width:320,height:680});
  for(let i=0;i<4;i++) await q("in").click();
  await expect(q("chart").locator("circle")).toHaveCount(1);
  await q("week").press("Home");
  await expect(q("temperature")).toHaveText("No data");
  expect(await q("chart").innerHTML()).not.toMatch(/NaN|Infinity/);
  await q("week").press("End");
  await expect(q("range")).toHaveText("30 Dec–5 Jan");
  await q("across").click();
  await q("year").selectOption("2026");
  await q("week").fill("52");
  await expect(q("date")).toContainText("Preliminary");
  await q("week").fill("28");
  await q("year").selectOption("2000");
  await expect(q("temperature")).toHaveText("No data");
  for (const width of [320,1280]) {
    await page.setViewportSize({width,height:800});
    await expect(q("trend")).toBeInViewport();
    expect(await page.locator("#field-history").evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
  }
  const line = await q("chart").locator("[data-week='28']").getAttribute("d");
  expect(line.match(/M/g)).toHaveLength(2);
  await q("across").click();
  await expect(q("year")).toHaveValue("2000");
  await expect(q("range")).toHaveText("3–9 Jul");
  expect(await page.locator("#field-history").evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
  expect(paths).toEqual(Array(2).fill("/api/sst/v3/history/10/516"));
  await page.keyboard.press("Escape");
  await expect(page.locator("#field-history")).not.toBeVisible();
  await expect(page.locator("#field-sst-week")).toHaveValue("29");
  await expect(page.locator("#field-sounding")).toHaveText("≈−508 m");
  await page.locator("#field-sst-history").click();
  await expect(q("comparison")).toContainText("across 45 years");
  expect(paths).toHaveLength(2);
});

test("History locator wraps at the date line and never paints a failed coast as land", async ({page}) => {
  await mockChartSources(page);
  await open(page,390,844,[],[]);
  const result = await page.evaluate(async () => {
    const {drawLocator} = await import("/src/field-sst-locator.js");
    const canvas = document.getElementById("field-history-map");
    const ctx = canvas.getContext("2d"), tiles = [];
    const signal = new AbortController().signal;
    const ocean = {marineFootprintFor: async tile => {
      tiles.push(tile);
      return tile.x === 0;
    }};
    const pixel = x => [...ctx.getImageData(x,60,1,1).data];
    await drawLocator(canvas,ocean,179.875,-.125,signal);
    const west = pixel(30), east = pixel(290);
    await drawLocator(canvas,{marineFootprintFor:async () => { throw Error("Unavailable"); }},179.875,-.125,signal);
    return {tiles,west,east,unavailable:pixel(30),description:canvas.getAttribute("aria-label")};
  });
  expect(result.tiles).toHaveLength(4);
  expect(new Set(result.tiles.map(t => t.x))).toEqual(new Set([127,0]));
  expect(result.west).not.toEqual(result.east);
  expect(result.unavailable).not.toEqual(result.west);
  expect(result.unavailable).not.toEqual(result.east);
  expect(result.description).toContain("Coast unavailable");
});

test("leaving a history cell cancels the single archive request", async ({page}) => {
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({body:Buffer.from(numeric(-508))}));
  await open(page,390,844,[],[]);
  await temperatureRoutes(page);
  await page.evaluate(() => {chartUnderTest.jumpTo({center:[-110.875,-4.375],zoom:8});});
  await page.locator("#field-layers").click();
  await page.locator("#field-sea").click();
  await page.locator("#field-sst").check();
  const requests = [], aborted = [];
  await page.route("**/api/sst/v3/history/**", route => { requests.push(route); });
  page.on("requestfailed", r => { if (r.url().includes("/sst/v3/history/")) aborted.push(r.url()); });
  await page.locator("#field-sst-history").click();
  await expect(page.locator("#field-history-area")).toContainText("≈28 × 28 km");
  await expect.poll(() => requests.length).toBe(1);
  await page.evaluate(() => {chartUnderTest.jumpTo({center:[3.125,39.125]});});
  await expect(page.locator("#field-history")).not.toBeVisible();
  await expect.poll(() => aborted.length).toBe(1);
  expect(requests).toHaveLength(1);
});

test("Sea surface temperature changes weekly on mobile, including leap day, and persists beside depth", async ({page}) => {
  await page.clock.setFixedTime(new Date(2027,0,2,12));
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({body:Buffer.from(numeric(-125))}));
  await open(page,390,844,[],[]);
  await temperatureRoutes(page);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[-110.875,-4.375],zoom:7});});
  await page.locator("#field-layers").click();
  await page.locator("#field-sea").click();
  await page.locator("#field-sst").check();
  const value = page.locator("#field-sst-value"), week = page.getByRole("slider",{name:"Week of year"});
  await page.locator("#field-sst-year").fill("2024");
  await week.fill("9");
  await expect(week).toHaveAttribute("aria-valuetext","26 Feb–3 Mar");
  await expect(value).toHaveText("≈26.6 °C");
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[2.625,39.125],zoom:7});});
  await week.press("Home");
  await expect(value).toHaveText("≈15.4 °C");
  await waitForChartTiles(page);
  const january = await gpuPixel(page);
  await week.fill("10");
  await week.fill("20");
  await week.fill("27");
  await expect(week).toHaveAttribute("aria-valuetext","1–7 Jul");
  await expect(value).toHaveText(/≈23\.\d °C/);
  await waitForChartTiles(page);
  expect(await gpuPixel(page)).not.toEqual(january);
  const reading = page.locator("#field-readings");
  const box = await reading.boundingBox();
  expect(box.y+box.height).toBeLessThan((await page.locator(".field-scale-row").boundingBox()).y);
  await page.keyboard.press("Escape");
  await expect(value).toBeVisible();
  await expect(page.locator("#field-sounding")).toHaveText("≈−125 m");
  await page.locator("#field-layers").click();
  await expect(week).toHaveAttribute("aria-valuetext","1–7 Jul");
  await week.press("End");
  await page.locator("#field-sst").uncheck();
  await page.waitForTimeout(250);
  await expect(value).toBeEmpty();
  expect(await page.evaluate(()=>!!chartUnderTest.getSource("field-sst"))).toBe(false);
});

test("Satellite blends chart pixels under overlays and measurements, and releases the source at zero", async ({page,context}) => {
  const imagery = await mockImagery(page);
  await mockChartSources(page);
  const data = numeric(-1), cells = new Float32Array(data,0,65536);
  for (let i=0;i<cells.length;i++) cells[i] = -400-20*(i%256);
  await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({ contentType:"application/octet-stream",body:Buffer.from(data) }));
  await open(page,1080,740,[["Fixture reef",0.38,0.38]],[0]);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[180/512,Math.atan(Math.sinh(Math.PI/512))*180/Math.PI],zoom:9});});
  await waitForChartTiles(page);
  const toggle = page.getByRole("switch",{name:"Satellite"});
  const slider = page.getByRole("slider",{name:"Satellite opacity"});
  const credits = page.locator("#field-imagery-credits"), reading = page.locator("#field-sounding");
  const pixels = page.locator(".field-imagery-spacing");
  await page.locator("#field-layers").click();
  await expect(toggle).not.toBeChecked();
  await expect(pixels).toBeHidden();
  await expect(slider).toBeDisabled();
  await expect(reading).toHaveText("≈−2,960 m");
  const base = await gpuPixel(page), photo = [60,100,140,255];
  expect(imagery.requests).toHaveLength(0);
  await toggle.check();
  await expect(credits).toHaveText(imagery.metadata.copyrightText);
  await expect(credits).toBeHidden();
  await waitForChartTiles(page);
  await expect(pixels).toHaveText("Satellite ≈150 m/px");
  const half = await gpuPixel(page);
  for (let i=0;i<3;i++) expect(Math.abs(half[i]-(base[i]+photo[i])/2)).toBeLessThanOrEqual(1);
  const count = imagery.requests.length;
  expect(imagery.requests.some(r => r.url.endsWith("/World_Imagery/MapServer/tile/10/511/512?blankTile=false"))).toBe(true);
  for (const {url,headers} of imagery.requests) {
    expect(headers.authorization).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(url).not.toMatch(/key=|token=/i);
  }
  await slider.press("End");
  await expect.poll(()=>gpuPixel(page)).toEqual(photo);
  await expect(page.locator(".field-pin").first()).toBeVisible();
  await expect(reading).toHaveText("≈−2,960 m");
  await page.locator("#field-hillshading").check();
  await expect.poll(()=>gpuPixel(page)).not.toEqual(photo);
  await page.locator("#field-hillshading").uncheck();
  await expect.poll(()=>gpuPixel(page)).toEqual(photo);
  await page.locator("#field-contours").check();
  await expect.poll(()=>page.evaluate(()=>new Promise(resolve=>{
    chartUnderTest.once("render",()=>{
      const gl=chartUnderTest.getCanvas().getContext("webgl2"), row=new Uint8Array(400*4);
      gl.readPixels(340,370,400,1,gl.RGBA,gl.UNSIGNED_BYTE,row);
      resolve(row.filter((v,i)=>i%4===0 && v!==60).length);
    });
    chartUnderTest.triggerRepaint();
  }))).toBeGreaterThan(5);
  await enableSeaLevel(page);
  await page.locator("#field-level-metres").fill("30");
  await expect(page.locator("#field-chart-warning")).toContainText("Photos show present-day geography");
  await expect(reading).toHaveText("Actual: ≈−2,960 m");
  await page.locator("#field-level-reset").click();
  await page.locator("#field-colours").click();
  await page.locator("#field-contours").uncheck();
  expect(imagery.requests).toHaveLength(count);
  await slider.press("Home");
  await expect(pixels).toBeHidden();
  await expect.poll(()=>gpuPixel(page)).toEqual(base);
  await expect(credits).toBeEmpty();
  await page.evaluate(()=>{chartUnderTest.jumpTo({zoom:10});});
  await waitForChartTiles(page);
  expect(imagery.requests).toHaveLength(count);
  await toggle.uncheck();
  await toggle.check();
  expect(imagery.requests).toHaveLength(count);
  await slider.press("End");
  await expect.poll(()=>gpuPixel(page)).toEqual(photo);
  await context.setOffline(true);
  await expect(credits).toBeEmpty();
  await expect(pixels).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>!!chartUnderTest.getSource("field-imagery"))).toBe(false);
  await expect.poll(()=>gpuPixel(page)).not.toEqual(photo);
});

test("Satellite at zoom 22 combines adjacent coverage, shares a correctly cropped parent and follows the centre", async ({page}) => {
  const imagery = await mockImagery(page);
  const split = 2 ** 22 + 16;
  // One z18 tile straddles the coverage boundary. A stale Tilemap entry
  // advertises the last missing column as available.
  imagery.available = (z, x) => z === 18 || (z === 23 && x >= split - 1);
  const parent = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = "lime";
    ctx.fillRect(0, 128, 128, 128);
    return canvas.toDataURL().split(",")[1];
  }), "base64");
  imagery.tile = (route, tile) => {
    const [z,,x] = new URL(route.request().url()).pathname.split("/").slice(-3).map(Number);
    if (z === 23 && x === split - 1) return route.fulfill({status:404});
    return route.fulfill({contentType:"image/png", body:z === 18 ? parent : tile});
  };
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({body:Buffer.from(numeric(-500))}));
  await open(page, 1080, 740, [], []);
  const step = 360 / 2 ** 23;
  await page.evaluate(center => {
    chartUnderTest.jumpTo({center, zoom:21});
  }, [15.5 * step, -15.5 * step]);
  await page.locator("#field-plus").click();
  await expect(page.locator("#field-plus")).toBeDisabled();
  await expect(page.locator(".field-grid-spacing")).toHaveText("Topo grid ≈460 m");
  expect(imagery.requests).toHaveLength(0);
  await page.locator("#field-layers").click();
  const toggle = page.locator("#field-imagery"), pixels = page.locator(".field-imagery-spacing");
  await toggle.check();
  await page.locator("#field-opacity").press("End");
  await expect(pixels).toHaveText("Satellite ≈0.6 m/px x32");
  await expect(pixels).toHaveAccessibleDescription(/level 18.*Magnified x32.*≈0.0187 m per CSS pixel.*not sensor resolution or positional accuracy/);
  await expect(pixels).toHaveCSS("color", "rgb(161, 42, 27)");
  await expect(page.locator(".field-grid-spacing")).toHaveCSS("color", "rgb(25, 63, 59)");
  await page.waitForFunction(() => chartUnderTest.loaded());
  expect(await gpuPixel(page)).toEqual([255,0,0,255]);
  const urls = imagery.requests.map(r => r.url);
  expect(urls.filter(url => url.includes("/tilemap/"))).toHaveLength(6);
  expect(urls.filter(url => url.includes("/tile/18/"))).toHaveLength(1);
  expect(urls.filter(url => /\/tile\/(19|20|21|22)\//.test(url))).toHaveLength(0);
  await page.evaluate(() => { chartUnderTest.panBy([0,256],{duration:0}); });
  await expect.poll(() => gpuPixel(page)).toEqual([0,255,0,255]);
  await page.evaluate(() => { chartUnderTest.panBy([256,0],{duration:0}); });
  await expect(pixels).toHaveText("Satellite ≈0.019 m/px");
  await expect(pixels).toHaveCSS("color", "rgb(25, 63, 59)");
  await expect.poll(() => gpuPixel(page)).toEqual([60,100,140,255]);
  await page.evaluate(() => { chartUnderTest.jumpTo({zoom:21.75}); });
  await expect(pixels).toHaveText("Satellite ≈0.019 m/px");
  await expect(pixels).toHaveAccessibleDescription(/level 23.*≈0.0222 m per CSS pixel/);
  await expect(page.locator("#field-plus")).toBeEnabled();
  await toggle.uncheck();
  await expect(pixels).toBeHidden();
  await expect(page.locator(".field-grid-spacing")).toHaveText("Topo grid ≈460 m");
});

test("Satellite at Dibba Rock keeps imagery and CSS pixel scales clear of mobile Layers", async ({page}) => {
  const imagery = await mockImagery(page);
  imagery.available = z => z <= 18;
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({body:Buffer.from(numeric(-9))}));
  await open(page, 320, 690, [], []);
  await page.evaluate(() => {
    chartUnderTest.setPixelRatio(2);
    chartUnderTest.jumpTo({center:[56.35024,25.60343],zoom:23});
  });
  expect(await page.evaluate(() => chartUnderTest.getZoom())).toBe(22);
  await page.locator("#field-layers").click();
  const hold = Promise.withResolvers();
  imagery.holdCoverage = hold.promise;
  const pixels = page.locator(".field-imagery-spacing");
  try {
    await page.locator("#field-imagery").check();
    await expect(pixels).toHaveText("Satellite …");
    await expect(pixels).toHaveCSS("color", "rgb(25, 63, 59)");
  } finally { hold.resolve(); }
  await expect(pixels).toHaveText("Satellite ≈0.54 m/px x32");
  await expect(pixels).toHaveAccessibleDescription(/≈0.0168 m per CSS pixel/);
  await expect(page.locator(".field-grid-spacing")).toHaveText("Topo grid ≈460 m");
  await expect(pixels).toBeInViewport({ratio:1});
  for (const open of [true, false]) {
    if (!open) await page.locator("#field-layers").click();
    await expect.poll(() => page.evaluate(() =>
      document.querySelector(".field-layers").getBoundingClientRect().top -
      document.querySelector(".field-scale-row").getBoundingClientRect().bottom)).toBeGreaterThan(0);
  }
  expect(imagery.requests.some(r => /\/tile\/(19|2\d)\//.test(r.url))).toBe(false);
  await page.evaluate(() => { chartUnderTest.jumpTo({zoom:19}); });
  await expect(pixels).toHaveText("Satellite ≈0.54 m/px x4");
  await page.evaluate(() => { chartUnderTest.jumpTo({zoom:17.25}); });
  await expect(pixels).toHaveText("Satellite ≈0.54 m/px");
  await expect(pixels).toHaveCSS("color", "rgb(25, 63, 59)");
  await page.evaluate(() => { chartUnderTest.jumpTo({center:[56.35024,60],zoom:22}); });
  await expect(pixels).toHaveText("Satellite ≈0.3 m/px x32");
  await expect(pixels).toHaveAccessibleDescription(/≈0.00933 m per CSS pixel/);
  imagery.status = 429;
  await page.evaluate(() => { chartUnderTest.jumpTo({center:[56.35024,45]}); });
  await expect(page.locator("#field-chart-warning")).toContainText("Satellite unavailable");
  await expect(pixels).toBeHidden();
});

test("Satellite blends building footprints above terrain and restores them without imagery", async ({page}) => {
  const imagery = await mockImagery(page);
  const buildings = vectorLayer("buildings", [
    {rings:[[[1792,1984],[2016,1984],[2016,2208],[1792,2208]]]},
  ]);
  await mockChartSources(page, () => buildings);
  const land = Buffer.from(numeric(250));
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({contentType:"application/octet-stream", body:land}));
  await open(page, 980, 700, [], []);
  // In the Florida grid, the centre falls inside the footprint on the z14 vector tile.
  await page.evaluate(() => { chartUnderTest.jumpTo({center:[-80.19,25.77], zoom:14}); });
  await waitForChartTiles(page);
  const building = [214,205,183,255], photo = [60,100,140,255];
  expect(await gpuPixel(page)).toEqual(building);
  await page.locator("#field-layers").click();
  const toggle = page.getByRole("switch",{name:"Satellite"});
  const slider = page.getByRole("slider",{name:"Satellite opacity"});
  await toggle.check();
  await expect(page.locator("#field-imagery-credits")).toHaveText(imagery.metadata.copyrightText);
  await waitForChartTiles(page);
  const half = await gpuPixel(page);
  for (let i=0;i<3;i++) expect(Math.abs(half[i]-(building[i]+photo[i])/2)).toBeLessThanOrEqual(1);
  await slider.press("End");
  await expect.poll(()=>gpuPixel(page)).toEqual(photo);
  await page.evaluate(() => { chartUnderTest.jumpTo({zoom:15}); });
  await waitForChartTiles(page);
  expect(await gpuPixel(page)).toEqual(photo);
  await slider.press("Home");
  await expect.poll(()=>gpuPixel(page)).toEqual(building);
  await enableSeaLevel(page);
  await page.locator("#field-level-metres").fill("30");
  await expect.poll(()=>gpuPixel(page)).not.toEqual(building);
  await page.locator("#field-level-reset").click();
  await page.locator("#field-colours").click();
  await expect.poll(()=>gpuPixel(page)).toEqual(building);
  imagery.status = 429;
  await slider.press("End");
  await expect(toggle).not.toBeChecked();
  await expect.poll(()=>gpuPixel(page)).toEqual(building);
});

test("Satellite cancels pending activation and removes imagery on sign-out", async ({page}) => {
  const imagery = await mockImagery(page);
  await open(page,960,700,[],[]);
  const hold = Promise.withResolvers();
  imagery.hold = hold.promise;
  await page.locator("#field-layers").click();
  const toggle = page.getByRole("switch",{name:"Satellite"});
  try {
    await toggle.check();
    await expect.poll(()=>imagery.requests.length).toBe(1);
    await toggle.uncheck();
  } finally { hold.resolve(); }
  const credits = page.locator("#field-about-page #field-imagery-credits");
  await expect(credits).toBeEmpty();
  expect(imagery.requests).toHaveLength(1);
  await toggle.check();
  await expect(credits).toHaveText(imagery.metadata.copyrightText);
  await page.locator("#field-account").click();
  await page.locator("#sign-out").click();
  await expect(page.locator("#field-map canvas")).toHaveCount(0);
  await expect(credits).toBeEmpty();
});

test("Satellite on mobile rejects missing credits and quota errors without disturbing the map", async ({page}) => {
  const imagery = await mockImagery(page);
  await open(page,390,690,[],[]);
  const toggle = page.getByRole("switch",{name:"Satellite"});
  const warning = page.locator("#field-chart-warning"), credits = page.locator("#field-imagery-credits");
  await page.locator("#field-layers").click();
  const original = await gpuPixel(page);
  imagery.metadata = {error:{code:498}};
  await toggle.check();
  await expect(warning).toContainText("Satellite unavailable");
  await expect(toggle).not.toBeChecked();
  expect(imagery.requests).toHaveLength(1);
  imagery.metadata = {copyrightText:"Esri, local test imagery"};
  imagery.status = 429;
  await toggle.check();
  await expect.poll(()=>imagery.requests.length).toBeGreaterThan(2);
  await expect(toggle).not.toBeChecked();
  await expect(credits).toBeEmpty();
  await expect(warning).toContainText("Satellite unavailable");
  await expect.poll(()=>gpuPixel(page)).toEqual(original);
  imagery.status = 200;
  await toggle.check();
  const slider = page.getByRole("slider",{name:"Satellite opacity"});
  await slider.press("End");
  await expect(slider).toBeInViewport({ratio:1});
  await expect.poll(()=>gpuPixel(page)).toEqual([60,100,140,255]);
  await expect(credits).toHaveText(imagery.metadata.copyrightText);
  await expect(credits).toBeHidden();
  await page.reload();
  await page.locator("#field-layers").click();
  await expect(toggle).not.toBeChecked();
  await expect(credits).toBeEmpty();
});

test("Hillshading lights land and seabed across a tile edge without changing readings or fetching data", async ({page}) => {
  await mockChartSources(page, () => oceanTile(2048));
  const bytes = numeric(-1), cells = new Float32Array(bytes,0,256*256);
  for (let i=0;i<cells.length;i++) {
    const x = i%256;
    cells[i] = x < 128 ? -400-20*x : 4000-20*(x-128);
  }
  let requests = 0;
  await page.route("**/ImageServer/exportImage?*", r => {
    requests++;
    return r.fulfill({ contentType:"application/octet-stream",body:Buffer.from(bytes) });
  });
  await open(page,512,400,[],[]);
  await page.evaluate(()=>{chartUnderTest.jumpTo({center:[.3515625,0],zoom:9});});
  await waitForChartTiles(page);
  await page.locator("#field-layers").click();
  const toggle = page.getByRole("switch",{name:"Hillshading"});
  const reading = page.locator("#field-sounding");
  await expect(reading).toHaveText("≈+4,000 m");
  const count = requests;
  const sample = () => page.evaluate(()=>new Promise(resolve=>{
    chartUnderTest.once("render",()=>{
      const gl=chartUnderTest.getCanvas().getContext("webgl2");
      const pixel=new Uint8Array(4), red=[];
      for (const x of [128,384]) for (const y of [180,199,200,220]) {
        gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        red.push(pixel[0]);
      }
      resolve(red);
    });
    chartUnderTest.triggerRepaint();
  }));
  await expect(toggle).not.toBeChecked();
  const today = await sample();
  await enableSeaLevel(page);
  for (const level of [0,-120,10,-12000,9000]) {
    await page.locator("#field-level-metres").fill(String(level));
    const before = await sample();
    await toggle.check();
    await expect.poll(async()=>Math.min(...(await sample()).map((v,i)=>before[i]-v))).toBeGreaterThan(5);
    await expect(reading).toHaveText(`${level ? "Actual: " : ""}≈+4,000 m`);
    await toggle.uncheck();
    expect(await sample()).toEqual(before);
  }
  await toggle.check();
  await page.locator("#field-level-reset").click();
  await expect(toggle).toBeChecked();
  await expect.poll(async()=>Math.min(...(await sample()).map((v,i)=>today[i]-v))).toBeGreaterThan(5);
  await toggle.uncheck();
  expect(await sample()).toEqual(today);
  expect(requests).toBe(count);
});

test("a held world pan reuses contour drawing across the wrap and honours live style changes", async ({ page }) => {
  await mockChartSources(page, () => oceanTile(3550));
  const bytes = numeric(-50), depths = new Float32Array(bytes,0,256*256);
  for (let i=0;i<depths.length;i++)
    depths[i] = i%256 >= 222 ? 750 : -50 - 29*(i%256) - 10*Math.floor(i/256);
  await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({
    contentType:"application/octet-stream",body:Buffer.from(bytes),
  }));
  await open(page,820,384,[],[]);
  await page.evaluate(()=>{
    const map=chartUnderTest, gl=map.getCanvas().getContext("webgl2");
    map.jumpTo({center:[178,0],zoom:.25});
    const layer=map.getLayer("field-bathymetry").implementation;
    const render=layer.render, draw=gl.drawArrays;
    let drawing=false;
    layer.render=function(...args) {
      drawing=true; window.spansDrawn=0;
      try { return render.apply(this,args); } finally { drawing=false; }
    };
    gl.drawArrays=function(mode,first,count) {
      if (drawing && mode===gl.TRIANGLES) window.spansDrawn+=count/6;
      return draw.call(this,mode,first,count);
    };
  });
  const contours=on=>page.locator("#field-contours").evaluate((el,on)=>{
    el.checked=on; el.dispatchEvent(new Event("change"));
  },on);
  const limit=metres=>page.locator("#field-deep").evaluate((el,metres)=>{
    el.value=metres; el.dispatchEvent(new Event("input"));
  },metres);
  const frame=()=>page.evaluate(()=>new Promise(resolve=>{
    chartUnderTest.once("render",()=>{
      const gl=chartUnderTest.getCanvas().getContext("webgl2");
      const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
      gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      resolve({pixels:pixels.toBase64(),spans:window.spansDrawn,moving:chartUnderTest.isMoving()});
    });
    chartUnderTest.triggerRepaint();
  }));
  await contours(true);
  await expect.poll(async()=>(await frame()).spans).toBeGreaterThan(0);
  await page.mouse.move(350,200);
  await page.mouse.down();
  await page.mouse.move(390,207,{steps:4});
  const ink=await frame();
  expect(ink.moving).toBe(true);
  expect(ink.spans).toBe(0);
  await contours(false);
  const terrain=await frame();
  await page.locator("#field-fit-terrain").evaluate(el=>el.click());
  await expect(page.locator("#field-terrain-window")).toHaveText("750 m");
  const fitted=await frame();
  await page.locator("#field-fit-terrain").evaluate(el=>el.click());
  expect((await frame()).pixels).toBe(fitted.pixels);
  await contours(true);
  const fittedInk=await frame();
  await contours(false);
  await limit(2200);
  const recoloured=await frame();
  // Hold before releasing so there is no glide between the two pixel samples.
  await page.waitForTimeout(250);
  await page.mouse.up();
  await expect.poll(()=>page.evaluate(()=>chartUnderTest.isMoving())).toBe(false);
  const difference=(a,b)=>{
    const first=Buffer.from(a.pixels,"base64"), second=Buffer.from(b.pixels,"base64");
    let sum=0;
    for (let i=0;i<first.length;i++) sum+=Math.abs(first[i]-second[i]);
    return sum/(first.length*.75);
  };
  // Fractional translation can filter an edge by one device pixel in motion.
  expect(difference(recoloured,await frame())).toBeLessThan(1);
  await limit(12000);
  expect(difference(fitted,await frame())).toBeLessThan(1);
  await contours(true);
  const settled=await frame();
  expect(settled.spans).toBeGreaterThan(0);
  expect(difference(fittedInk,settled)).toBeLessThan(1);
  expect(difference(fitted,settled)).toBeGreaterThan(.1);
  expect(difference(terrain,ink)).toBeGreaterThan(.1);
  expect(difference(terrain,fitted)).toBeGreaterThan(1);
  expect(difference(fitted,recoloured)).toBeGreaterThan(5);
});

test("the moving world chart paints newly arrived depths without waiting for release", async ({ page }) => {
  const late=Promise.withResolvers(), missing=numericTileURL(1,{z:1,x:0,y:0});
  await mockChartSources(page, z=>z===1 ? oceanTile() : new Uint8Array());
  await page.route("**/ImageServer/exportImage?*",async r=>{
    const deferred=r.request().url()===missing;
    if (deferred) await late.promise;
    return r.fulfill({contentType:"application/octet-stream",body:Buffer.from(numeric(deferred?-900:-120))});
  });
  try {
    await open(page,390,310,[],[]);
    await page.evaluate(()=>{
      chartUnderTest.setPixelRatio(3);
      chartUnderTest.jumpTo({center:[65,55],zoom:.75});
      document.querySelector("#field-fit-depths").click();
    });
    const band=page.locator("#field-depth-window");
    await expect(band).toHaveText("120 m");
    // At this height the notice can wrap on Linux and the GPS toolbar
    // spans two columns. Start below the notice and finish left of the tools.
    expect(await page.evaluate(()=>document.elementFromPoint(72,195)?.tagName)).toBe("CANVAS");
    await page.mouse.move(72,195);
    await page.mouse.down();
    await page.mouse.move(285,195,{steps:5});
    await page.waitForFunction(()=>chartUnderTest.getCenter().lng<0 && chartUnderTest.dragPan.isActive());
    late.resolve();
    await expect(band).toHaveText("120 – 900 m");
    await expect.poll(()=>gpuPixel(page)).toEqual([13,35,58,255]);
    expect(await page.evaluate(()=>chartUnderTest.dragPan.isActive())).toBe(true);
    await page.mouse.up();
    await page.setViewportSize({width:413,height:333});
    await expect.poll(()=>gpuPixel(page)).toEqual([13,35,58,255]);
  } finally { late.resolve(); }
});

test("zoom restores the same closed contour and its label without changing the sampled tile", async ({ page }) => {
  await mockChartSources(page);
  const bytes=numeric(-5013), depths=new Float32Array(bytes,0,256*256);
  // With the fine wide-view stroke, this ring's opening is <2 CSS px at
  // z2.51 and >4 CSS px at z3.49 (the numeric tile stays the same).
  for (let y=72;y<=73;y++) for (let x=70;x<=71;x++) depths[y*256+x]=-4998;
  await page.route("**/ImageServer/exportImage?*",route=>route.fulfill({
    contentType:"application/octet-stream",body:Buffer.from(bytes),
  }));
  await open(page,320,240,[],[]);
  // Keep the 5,000 m ring at screen centre and stay on XYZ level 3.
  await page.getByRole("button",{name:"Layers",exact:true}).click();
  await page.getByRole("switch",{name:"Fit to view",exact:true}).check();
  await page.keyboard.press("Escape");
  const centre=[(4+71/256)*45-180,
    Math.atan(Math.sinh(Math.PI*(1-2*(3+73/256)/8)))*180/Math.PI];
  const go=zoom=>page.evaluate(([center,zoom])=>{chartUnderTest.jumpTo({center,zoom});},[centre,zoom]);
  const lines=enabled=>page.locator("#field-contours").evaluate((el,on)=>{
    el.checked=on; el.dispatchEvent(new Event("change"));
  },enabled);
  const frame=()=>page.evaluate(()=>new Promise(resolve=>{
    chartUnderTest.once("render",()=>{
      const gl=chartUnderTest.getCanvas().getContext("webgl2"), rgba=new Uint8Array(80*60*4);
      gl.readPixels(gl.drawingBufferWidth/2-40,gl.drawingBufferHeight/2-30,80,60,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      resolve(rgba.toBase64());
    });
    chartUnderTest.triggerRepaint();
  }));
  await go(3.49);
  await expect(page.locator("#field-depth-window")).toHaveText("4,998 – 5,013 m");
  const plain=Buffer.from(await frame(),"base64");
  await lines(true);
  // Beyond the ring's footprint, only its metre label can change pixels.
  await expect.poll(async()=>{
    const ink=Buffer.from(await frame(),"base64");
    let label=0;
    for (let i=0;i<ink.length;i+=4)
      if (Math.abs((i/4%80)-40)>10 && Math.abs(plain[i]-ink[i])>4) label++;
    return label;
  }).toBeGreaterThan(10);
  const readable=await frame();
  await go(2.51);
  const hidden=await frame();
  await lines(false);
  expect(await frame()).toBe(hidden);
  await lines(true);
  await go(3.49);
  await expect.poll(frame).toBe(readable);
});

test("only fifth contour strokes gain weight as the camera zooms into a local area", async ({page}) => {
  await mockChartSources(page);
  const bytes=numeric(-20), depths=new Float32Array(bytes,0,256*256);
  for (let i=0;i<depths.length;i++) depths[i]=-20-25*(i%256);
  await page.route("**/ImageServer/exportImage?*",route=>route.fulfill({
    contentType:"application/octet-stream",body:Buffer.from(bytes),
  }));
  await open(page,320,240,[],[]);
  await page.evaluate(()=>{ chartUnderTest.setPixelRatio(4); });
  for (const [zoom, expectedIndex] of [[2.75,.625],[9,.625],[9.75,.90],[10.25,1.22],[11,1.5]]) {
    // At higher zooms the same z9 ETOPO grid is enlarged; its 5,000 m line
    // remains an index and its neighbour remains ordinary at every camera zoom.
    const native = Math.min(9, Math.round(zoom)), n = 2 ** native;
    const interval = native === 3 ? 1000 : 250, halfGap = interval / (2 * 25);
    const x = (5000 - 20) / 25 + .5 - halfGap;
    const center = [x/256 * 360/n, Math.atan(Math.sinh(Math.PI * 2 * .43/n))*180/Math.PI];
    await page.evaluate(v=>{ chartUnderTest.jumpTo(v); },{center,zoom});
    const layers=page.locator("#field-layers");
    if (zoom===2.75) {
      await expect(page.locator("#field-depth-window")).toContainText(" m");
      await layers.click();
      await page.locator("#field-fit-depths").uncheck();
      // Collapse to the shallow endpoint: the transect is all the same dark water.
      await page.locator("#field-deep").press("Home");
      await page.locator("#field-contours").check();
      await page.keyboard.press("Escape");
    }
    const row=()=>page.evaluate(()=>new Promise(resolve=>{
      chartUnderTest.once("render",()=>{
        const gl=chartUnderTest.getCanvas().getContext("webgl2"), w=gl.drawingBufferWidth,
          ratio=w/chartUnderTest.getCanvas().clientWidth, row=new Uint8Array(w*4);
        gl.readPixels(0,gl.drawingBufferHeight/2,w,1,gl.RGBA,gl.UNSIGNED_BYTE,row);
        resolve({ w, ratio, data: row.toBase64() });
      });
      chartUnderTest.triggerRepaint();
    }));
    const setLines = on => page.locator("#field-contours").evaluate((el, enabled) => {
      el.checked = enabled;
      el.dispatchEvent(new Event("change"));
    }, on);
    const luma = (data, x) => .2126 * data[x*4] + .7152 * data[x*4+1] + .0722 * data[x*4+2];
    function estimate(ink, plain, x, ratio) {
      let sum = 0, peak = 0;
      for (let i = x - 8; i <= x + 8; i++) {
        const diff = Math.abs(luma(ink, i) - luma(plain, i));
        sum += diff;
        peak = Math.max(peak, diff);
      }
      return peak ? sum / peak / ratio : 0;
    }
    // Take one settled background per zoom. Leave contours enabled while the
    // worker processes the new grid, rather than interrupting it on every poll.
    await setLines(false);
    await waitForChartTiles(page);
    const base = await row();
    const plain = Buffer.from(base.data, "base64");
    await setLines(true);
    // Integrate antialiased coverage across each line in CSS pixels.
    await expect.poll(async()=>{
      const ink = await row();
      const line = Buffer.from(ink.data, "base64");
      const offset = halfGap * 2 ** (zoom - native + 1) * base.ratio;
      const ordinaryX = Math.round(base.w / 2 - offset);
      const indexX = Math.round(base.w / 2 + offset);
      const ordinary = estimate(line, plain, ordinaryX, base.ratio);
      const index = estimate(line, plain, indexX, base.ratio);
      return Math.max(Math.abs(ordinary-.625),Math.abs(index-expectedIndex));
    }, {timeout:15000, message: `Rendered ordinary and index widths at camera zoom ${zoom}`}).toBeLessThan(.12);
  }
});

test("adaptive contour ink keeps contrast and stable middle-tone polarity with fit off/on", async ({ page }) => {
  await mockChartSources(page);
  const bytes = numeric(-125), cells = new Float32Array(bytes, 0, 256 * 256);
  for (let i=0; i<cells.length; i++) cells[i] = -(125 + (i % 256)*50);
  await page.route("**/ImageServer/exportImage?*", route =>
    route.fulfill({contentType:"application/octet-stream",body:Buffer.from(bytes)}));
  await open(page, 384, 256, [], []);
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  // Fit one complete transect inside one z9 tile. Partial worker results from
  // another tile must not stand in for shallow, middle or deep evidence.
  await page.evaluate(() => {
    chartUnderTest.setPixelRatio(4);
    chartUnderTest.jumpTo({center:[256.5/512*360-180,
      Math.atan(Math.sinh(Math.PI*(1-2*255.5/512)))*180/Math.PI],zoom:9});
  });
  await page.waitForFunction(() => {
    const coverage=chartUnderTest.getLayer("field-bathymetry")?.implementation.getCoverage();
    return coverage?.loaded && coverage.keys.size===1 && coverage.keys.has("9/256/255");
  });
  const layers = page.getByRole("button", { name: "Layers", exact: true });
  const contours = page.getByRole("switch", { name: "Contour lines" });
  const fit = page.getByRole("switch", { name: "Fit to view" });
  const rows = [32, 48, 64, 80, 96];
  const frame = () => page.evaluate(rows => new Promise(resolve => {
    chartUnderTest.once("render", () => {
      const gl = chartUnderTest.getCanvas().getContext("webgl2"), w = gl.drawingBufferWidth;
      resolve(rows.map(y => {
        const rgba = new Uint8Array(w * 4);
        gl.readPixels(0, gl.drawingBufferHeight - 1 - y, w, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        return rgba.toBase64();
      }));
    });
    chartUnderTest.triggerRepaint();
  }), rows).then(data => data.map(line => Buffer.from(line, "base64")));
  const luma = (data,x) => .2126*data[4*x] + .7152*data[4*x+1] + .0722*data[4*x+2];
  // Marching squares joins sample centres. Depth is 125 + 50*x, with
  // two CSS pixels per grid cell; sample the actual crossings, not labels.
  const column = level => Math.round(4*(192 + ((level-125)/50+.5-128)*2));
  function stroke(plain, ink, level) {
    const at = column(level);
    const deltas = plain.map((row,i) => {
      const candidates = [-2,-1,0,1,2].map(dx => luma(ink[i],at+dx)-luma(row,at+dx));
      return candidates.sort((a,b) => Math.abs(b)-Math.abs(a))[0];
    });
    return deltas.sort((a,b)=>a-b)[2];
  }
  await layers.click();
  for (const fitted of [false,true]) {
    await contours.uncheck();
    await fit.setChecked(fitted);
    await expect(page.locator("#field-depth-window")).toHaveText(fitted ? "1,725 – 11,275 m" : "0 – 12,000 m");
    const plain = await frame();
    await contours.check();
    let changes;
    await expect.poll(async () => {
      const ink = await frame();
      changes=[2500,6000,6250,10000].map(level=>stroke(plain,ink,level));
      return changes.every(delta=>Math.abs(delta)>10);
    }, {timeout:15000}).toBe(true);
    expect(changes[0]).toBeLessThan(-12);
    expect(changes[3]).toBeGreaterThan(12);
    expect(Math.sign(changes[1])).toBe(Math.sign(changes[2]));
    // Both fine strokes have a fully covered pixel at DPR 4. At these
    // extremes the ink should be a light blend, not a solid replacement.
    for (const [level, delta, ink] of [[2500,changes[0],[33,84,97]],[10000,changes[3],[201,230,214]]]) {
      const opacity = delta/(luma(ink,0)-luma(plain[0],column(level)));
      expect(opacity).toBeGreaterThan(.2);
      expect(opacity).toBeLessThan(.4);
    }
  }
});

test("Highest & lowest uses survey positions and clipped recorded summits without label layers", async ({page}) => {
  const requests = [];
  page.on("request", r => { if (r.url().includes("/chart/mountain-names/")) requests.push(r.url().split("/").at(-1)); });
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({
    contentType:"application/octet-stream", body:Buffer.from(numeric(-750)),
  }));
  await open(page, 1140, 760, [], []);
  const go = (center, zoom) => page.evaluate(camera=>{chartUnderTest.jumpTo(camera);}, {center,zoom});
  await go([0,10],1);
  expect(requests).toEqual([]);
  await page.locator("#field-layers").click();
  await page.locator("#field-extrema").check();
  await page.keyboard.press("Escape");
  const cards = page.locator(".field-extreme:visible .field-extreme-card");
  await expect(cards).toHaveText(["Mount Everest+8,849 m","Challenger Deep−10,935 m"]);
  await expect(cards.last()).toHaveAccessibleName("Lowest: Challenger Deep, −10,935 metres");
  const checkPosition = async (index, coords) => {
    const error = await page.locator(".field-extreme:visible g").nth(index).evaluate((tip,position) => {
      const {e,f} = tip.getScreenCTM(), {x,y} = chartUnderTest.project(position);
      return Math.hypot(e-x,f-y);
    }, coords);
    expect(error).toBeLessThan(.01);
  };
  await checkPosition(0,[86.92529,27.98791]);
  await checkPosition(1,[142+35.6/60,11+22.4/60]);
  await expect.poll(()=>requests).toEqual(["recorded.json"]);
  await go([.65661,42.6311],8);
  await expect(cards.first()).toHaveText("Pico de Aneto+3,404 m");
  await checkPosition(0,[.65661,42.6311]);
  await go([.65661,42.6311],12);
  await expect(cards).toHaveText(["Pico de Aneto+3,404 m"]);
  expect(requests.filter(key=>key==="18_13.json")).toHaveLength(1);
  await go([179,-23.27],5);
  await expect(cards.last()).toHaveText("Horizon Deep−10,816 m");
  await checkPosition(1,[185.26,-23.27]);
  await go([-174.74,-23.27],12);
  await expect(cards).toHaveText(["Horizon Deep−10,816 m"]);
  await expect(page.locator(".field-extreme.low:visible")).toHaveCount(1);
  await go([-174,-23.27],12);
  await expect(cards).toHaveCount(0);
});

test("offscreen records, DEM estimates and weaker named points cannot replace a grid extreme", async ({page}) => {
  const peak = [3,41,"Recorded peak",1200,9], outside = [7,42,"Outside",5000,6];
  await page.route("**/mountain-names/*/recorded.json",r=>r.fulfill({json:{span:10,maxima:{"18_13":outside.slice(0,4)}}}));
  await page.route("**/mountain-names/*/18_13.json",r=>r.fulfill({json:[outside,[3,41,"DEM",4400,8,1],peak]}));
  await mockChartSources(page, z=>z===9 ? oceanTile() : new Uint8Array());
  await page.route("**/ImageServer/exportImage?*",r=>r.fulfill({
    contentType:"application/octet-stream",body:Buffer.from(numeric(r.request().url()===deepTile ? -11000 : 2400)),
  }));
  const deepTile = numericTileURL(1,tileAt(142.59333,11.37333,9));
  await open(page,390,844,[],[]);
  const go = (center,zoom) => page.evaluate(camera=>{chartUnderTest.jumpTo(camera);},{center,zoom});
  await go([3,41],12);
  await page.locator("#field-layers").click();
  await page.locator("#field-extrema").check();
  await page.keyboard.press("Escape");
  const cards = page.locator(".field-extreme:visible .field-extreme-card");
  await expect(cards).toHaveText(["Recorded peak+1,200 m"]);
  await go([3,41],8);
  await expect(cards).toHaveText(["High & low≈+2,400 m"]);
  await go([142.59333,11.37333],9);
  await expect(cards.last()).toContainText("≈−11,000 m");
  await expect(cards).not.toContainText(["Challenger Deep"]);
});

for (const width of [360, 960]) {
  test(`Layers overlays both extrema without moving their cards or leaders at ${width}px`, async ({page}) => {
    await mockChartSources(page);
    const marked = numeric(-500), cells = new Float32Array(marked,0,65536);
    cells[128*256+128] = -100;
    cells[184*256+128] = -900;
    const url = numericTileURL(1,{x:256,y:255,z:9});
    await page.route("**/ImageServer/exportImage?*", r=>r.fulfill({
      contentType:"application/octet-stream",body:Buffer.from(r.request().url()===url ? marked : numeric(-500)),
    }));
    await open(page,width,740,[],[]);
    await page.evaluate(width=>{
      chartUnderTest.jumpTo({center:[180/512,Math.atan(Math.sinh(Math.PI/512))*180/Math.PI],zoom:9});
      chartUnderTest.panBy([width/2-Math.min(width/2, 300),-195],{animate:false});
    },width);
    const button = page.locator("#field-layers"), toggle = page.locator("#field-extrema");
    await button.click();
    await toggle.check();
    const cards = page.locator(".field-extreme:visible .field-extreme-card");
    await expect(cards).toHaveText(["Highest≈−100 m","Lowest≈−900 m"]);
    const positions = () => cards.evaluateAll(async nodes=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return nodes.map(card=>{
        const svg = card.previousElementSibling, {x,y} = card.getBoundingClientRect();
        return [x,y,svg.querySelector("g").getAttribute("transform"),svg.querySelector("path").getAttribute("d")];
      });
    });
    const openPositions = await positions();
    await button.click();
    const closed = await positions();
    expect(openPositions).toEqual(closed);
    await button.click();
    const panel = await page.locator("#field-layer-options").boundingBox();
    expect(closed.some(([x,y])=>x>panel.x && x<panel.x+panel.width && y>panel.y && y<panel.y+panel.height)).toBe(true);
    await expect(cards.first()).toHaveCSS("visibility","visible");
    expect(await positions()).toEqual(closed);
    await page.locator("#field-land").click();
    expect(await positions()).toEqual(closed);
    await page.locator("#field-close-tray").click();
    expect(await positions()).toEqual(closed);
    await page.keyboard.press("Escape");
    expect(await positions()).toEqual(closed);
  });
}

test("Highest & lowest anchors only on visible grid cells when records are absent", async ({ page }) => {
  const coast = Buffer.concat([oceanTile(2048),
    oceanPolygon([[[2400,0],[2464,0],[2464,4096],[2400,4096]]], "water_polygons")]);
  await mockChartSources(page, () => coast);
  const bytes = numeric(30), cells = new Float32Array(bytes,0,65536);
  for (let i=0; i<cells.length; i++) if (i%256 < 128) cells[i] = -10;
  const row = 128*256;
  cells[row+128] = 1234.6;
  cells[row+127] = -567.5;
  cells[row+151] = 8000; // lake
  cells[row+186] = 9000;
  new Uint8Array(bytes,65536*4)[(row+186)>>3] &= ~(128>>(186&7));
  cells[row+47] = -9900; // just outside the viewport
  cells[27*256+170] = 9900;
  cells[row+177] = -8800; // depth on dry land
  await page.route("**/ImageServer/exportImage?*", r => r.fulfill({
    contentType:"application/octet-stream", body:Buffer.from(bytes),
  }));
  await open(page,320,400,[],[]);
  const go = (x,zoom=9) => page.evaluate(camera => { chartUnderTest.jumpTo(camera); },
    {center:[x/256*360/512,Math.atan(Math.sinh(Math.PI/512))*180/Math.PI],zoom});
  await go(128);
  await page.locator("#field-layers").click();
  const toggle = page.getByRole("switch", {name:"Highest & lowest"});
  const cards = page.locator(".field-extreme:visible .field-extreme-card");
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.keyboard.press("Escape");
  await expect(cards).toHaveText(["Highest≈+1,235 m","Lowest≈−568 m"]);
  await expect(cards.first()).toHaveAccessibleName("Highest: approximately +1,235 metres");
  await expect(cards.last()).toHaveAccessibleName("Lowest: approximately −568 metres");
  async function checkSize(maxWidth, maxHeight) {
    const sizes = await cards.evaluateAll(nodes => nodes.map(card => {
      const tip = card.parentElement.querySelector("g").getBoundingClientRect();
      return {
        width: card.offsetWidth, height: card.offsetHeight, tip: [tip.width, tip.height],
        fits: card.scrollWidth <= card.clientWidth && card.scrollHeight <= card.clientHeight,
        reading: parseFloat(getComputedStyle(card.querySelector("b")).fontSize),
      };
    }));
    expect(sizes).toHaveLength(2);
    for (const size of sizes) {
      expect(size.width).toBeLessThanOrEqual(maxWidth);
      expect(size.height).toBeLessThanOrEqual(maxHeight);
      expect(size.reading).toBeGreaterThanOrEqual(12);
      expect(size.fits).toBe(true);
      expect(size.tip[0]).toBeCloseTo(10);
      expect(size.tip[1]).toBeCloseTo(9);
    }
  }
  await checkSize(68,29);
  const tips = await page.locator(".field-extreme g").evaluateAll(nodes => nodes.map(n => {
    const {e,f} = n.getScreenCTM();
    return [Math.round(e),Math.round(f)];
  }));
  expect(tips).toEqual([[161,201],[159,201]]);
  const [a,b] = await cards.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
  for (const r of [a,b]) expect(r.left >= 0 && r.top >= 0 && r.right <= 320 && r.bottom <= 400).toBe(true);
  expect(a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left).toBe(true);
  await go(92);
  await expect(cards).toHaveText(["Highest≈+1,235 m","Lowest≈−9,900 m"]);
  await go(92,12);
  await expect(cards).toHaveCount(0);
  await go(128);
  await expect(cards).toHaveCount(2);
  await page.setViewportSize({width:1280,height:800});
  await expect(cards).toHaveText(["Highest≈+9,900 m","Lowest≈−9,900 m"]);
  await checkSize(82,35);
  await page.locator("#field-layers").click();
  await toggle.uncheck();
  await expect(cards).toHaveCount(0);
});

test("Fit land to view follows clipped elevations, late tiles, held pans and flat or empty views", async ({page}) => {
  const late = Promise.withResolvers(), longitude = .3515625;
  await mockChartSources(page, () => new Uint8Array());
  const tile = tileAt(longitude,0,9);
  const north = numericTileURL(1,{...tile,y:tile.y-1}), south = numericTileURL(1,tile);
  const flat = new Set([0,-1].map(dy=>numericTileURL(1,{...tile,x:tile.x+1,y:tile.y+dy})));
  const seam = new Map([0,511].flatMap(x=>[0,-1].map(dy=>
    [numericTileURL(1,{...tile,x,y:tile.y+dy}),x===0 ? 500 : 0])));
  await page.route("**/ImageServer/exportImage?*", async route=>{
    const url = route.request().url();
    if (url === north) await late.promise;
    const bytes = numeric(flat.has(url) ? 900.5 : -32);
    if (url === north || url === south) {
      const cells = new Float32Array(bytes,0,65536);
      for (let i=0;i<cells.length;i++) cells[i] = 20.25 + i%256 + (url === north ? 500 : 0);
    }
    if (seam.has(url)) {
      const cells = new Float32Array(bytes,0,65536);
      for (let i=0;i<cells.length;i++) cells[i] = seam.get(url) + i%256;
    }
    return route.fulfill({contentType:"application/octet-stream",body:Buffer.from(bytes)});
  });
  await open(page,320,480,[],[]);
  await page.waitForFunction(()=>window.chartUnderTest?.loaded());
  const go = (lng,zoom=9) => page.evaluate(([lng,zoom])=>{chartUnderTest.jumpTo({center:[lng,0],zoom});},[lng,zoom]);
  const key = page.locator("#field-terrain-window");
  await go(longitude);
  await page.locator("#field-layers").click();
  const markers = page.locator(".field-extreme:visible b");
  await page.locator("#field-extrema").check();
  await expect(markers).toHaveText(["≈+227","≈+68"]);
  const fit = page.getByRole("switch",{name:"Fit land to view"});
  try {
    await fit.check();
    await expect(key).toHaveText("68.25 – 227.25 m");
  } finally { late.resolve(); }
  await expect(key).toHaveText("68.25 – 727.25 m");
  await expect(markers).toHaveText(["≈+727","≈+68"]);
  await page.keyboard.press("Escape");
  await page.mouse.move(240,190);
  await page.mouse.down();
  try {
    await page.mouse.move(200,190,{steps:8});
    await expect(key).toHaveText("88.25 – 747.25 m");
    expect(await page.evaluate(()=>chartUnderTest.dragPan.isActive())).toBe(true);
    await page.evaluate(()=>{window.dragSettled=chartUnderTest.once("moveend").then(()=>{});});
  } finally { await page.mouse.up(); }
  await page.evaluate(()=>window.dragSettled);
  await go(longitude,10);
  await expect(key).toHaveText("108.25 – 687.25 m");
  await go(longitude + 360/512);
  await expect(key).toHaveText("900.5 m");
  await expect(markers).toHaveText(["≈+901"]);
  await expect(page.locator(".field-extreme:visible .field-extreme-card")).toHaveAccessibleName("High & low: approximately +901 metres");
  await expect.poll(()=>gpuPixel(page)).toEqual([193,209,150,255]);
  await go(longitude + 2*360/512);
  await expect(key).toHaveText("No visible elevations");
  await expect(markers).toHaveCount(0);
  await go(180);
  // Only columns 176–255 of x511 and 0–79 of x0 are visible across the wrap.
  await expect(key).toHaveText("176 – 579 m");
  await expect(markers).toHaveText(["≈+579","≈+176"]);
  await go(longitude);
  await expect(key).toHaveText("68.25 – 727.25 m");
  await page.locator("#field-layers").click();
  await fit.uncheck();
  await expect(key).toHaveText("68.25 – 727.25 m");
  await expect(page.getByRole("slider",{name:"Low land colour limit"})).toHaveValue("68.25");
});

test("Fit to view follows clipped wet cells during a held pan and as a late tile arrives", async ({ page }) => {
  const late = Promise.withResolvers(), longitude = .3515625; // Centre of z9/x256.
  await mockChartSources(page, z => z === 9 ? oceanTile() : new Uint8Array());
  const t = tileAt(longitude, 0, 9);
  const north = numericTileURL(1, { ...t, y: t.y-1 }), south = numericTileURL(1,t);
  const uniform = new Set([0,-1].map(dy => numericTileURL(1,{ ...t, x:t.x+1, y:t.y+dy })));
  await page.route("**/ImageServer/exportImage?*", async route => {
    const url = route.request().url();
    if (url === north) await late.promise;
    const bytes = numeric(uniform.has(url) ? -900.5 : 2);
    if (url === north || url === south) {
      const cells = new Float32Array(bytes, 0, 256*256);
      for (let i=0; i<cells.length; i++) cells[i] = -(20.25 + (i % 256) + (url === north ? 500 : 0));
    }
    return route.fulfill({ contentType:"application/octet-stream", body:Buffer.from(bytes) });
  });
  await open(page,320,480,[],[]);
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  const go = x => page.evaluate(lng => { chartUnderTest.jumpTo({ center:[lng,0], zoom:9 }); }, x);
  const label = page.locator("#field-depth-window"), layers = page.getByRole("button",{ name:"Layers",exact:true });
  const fit = page.getByRole("switch",{ name:"Fit to view" }), lo = page.locator("#field-shallow"), hi = page.locator("#field-deep");
  await layers.click();
  await fit.check();
  try {
    await go(longitude);
    await expect(label).toHaveText("68.25 – 227.25 m");
    await expect(lo).toHaveAttribute("aria-valuetext", "68.25 metres");
    await expect(hi).toHaveAttribute("aria-valuetext", "227.25 metres");
  } finally { late.resolve(); }
  await expect(label).toHaveText("68.25 – 727.25 m");
  await expect(hi).toHaveAttribute("aria-valuetext", "727.25 metres");
  await layers.click(); // Drag the map, not the expanded Layers panel on a short screen.
  expect(await page.evaluate(()=>document.elementFromPoint(240,190) === chartUnderTest.getCanvas())).toBe(true);
  await page.mouse.move(240,190);
  await page.mouse.down();
  try {
    await page.mouse.move(200,190,{ steps:8 });
    await expect(label).toHaveText("88.25 – 747.25 m");
    expect(await page.evaluate(() => chartUnderTest.dragPan.isActive())).toBe(true);
    await page.evaluate(() => { window.dragSettled = chartUnderTest.once("moveend").then(() => {}); });
  } finally { await page.mouse.up(); }
  // The queued release/glide must not move the camera after the next jump.
  await page.evaluate(() => window.dragSettled);
  await go(longitude);
  await layers.click();
  await expect(label).toHaveText("68.25 – 727.25 m");
  await fit.uncheck();
  await expect(lo).toHaveValue("68.25");
  await expect(hi).toHaveValue("727.25");
  await go(longitude + 360/512);
  await expect(page.locator("#field-sounding")).toHaveText("≈−901 m");
  await expect(label).toHaveText("68.25 – 727.25 m");
  await expect.poll(() => gpuPixel(page)).toEqual([13,35,58,255]);
  await fit.check();
  await expect(label).toHaveText("900.5 m");
  await expect.poll(() => gpuPixel(page)).toEqual([225,239,218,255]);
  await go(longitude + 2*360/512);
  await expect(label).toHaveText("No visible depths");
  await expect(lo).toBeDisabled();
  await expect(hi).toBeDisabled();
  await go(longitude);
  await expect(label).toHaveText("68.25 – 727.25 m");
});

// At camera 8.6 the basemap requests z8 and the raster mask z9. Hold just
// one tile so the other source (and the rest of the viewport) can settle.
async function holdTile(page, z) {
  const gate = Promise.withResolvers();
  let url;
  await page.route(`https://tiles.versatiles.org/tiles/osm-vector/${z}/**`, async route => {
    url ??= route.request().url();
    if (route.request().url() === url && await gate.promise === "fail")
      return route.fulfill({ status: 503, body: "Tile unavailable" });
    await route.fallback();
  });
  return gate.resolve;
}

async function jump(page, zoom) {
  await page.evaluate(z => {
    chartUnderTest.jumpTo({ center: z === 1 ? [0, 18] : [-35, -2], zoom: z });
  }, zoom);
}

// MapLibre's loaded() excludes the custom layer. Leaving early cancels its
// pending requests, turning the return trip into a cold load.
async function waitForChartTiles(page) {
  await page.waitForFunction(() => {
    const map = window.chartUnderTest;
    const coverage = map?.getLayer("field-bathymetry")?.implementation.getCoverage();
    return map?.loaded() && coverage?.loaded && coverage.keys.size &&
      [...coverage.keys].every(k => k.startsWith(`${Math.round(map.getZoom())}/`));
  });
}

async function mockChartSources(page, mask = () => oceanTile()) {
  await page.route("**/ImageServer/query?*", route => route.fulfill({ json: {
    features: bathymetryGrids.map((g, i) => ({ attributes: { Name: g.name, OBJECTID: i + 1, LowPS: g.arcsec / 3600 } })),
  } }));
  await page.route("https://tiles.versatiles.org/**", route => route.fulfill({
    contentType: "application/vnd.mapbox-vector-tile",
    body: Buffer.from(mask(Number(route.request().url().split("/").at(-3)))),
  }));
}

async function checkScaleStatus(page, reduced = false) {
  const indicator = page.locator(".field-tile-status");
  await expect(indicator).toHaveText("Loading map tiles");
  await expect(indicator).toHaveRole("status");
  const [scale, grid, ring] = await Promise.all([
    page.locator(".maplibregl-ctrl-scale").boundingBox(),
    page.locator(".field-grid-spacing").boundingBox(),
    indicator.boundingBox(),
  ]);
  if (grid) {
    expect(grid.x - scale.x - scale.width).toBeCloseTo(7, 0);
    expect(Math.abs(grid.y + grid.height / 2 - scale.y - scale.height / 2)).toBeLessThan(1);
  }
  const previous = grid ?? scale;
  expect([ring.width, ring.height]).toEqual([13, 13]);
  expect(ring.x - previous.x - previous.width).toBeCloseTo(7, 0);
  expect(Math.abs(ring.y + ring.height / 2 - scale.y - scale.height / 2)).toBeLessThan(1);
  const sweep = indicator.locator("circle");
  await expect(sweep).toHaveCSS("stroke", "rgb(255, 255, 255)");
  await expect(sweep).toHaveCSS("fill", "none");
  expect(await indicator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.tagName;
  })).toBe("CANVAS");
  const motion = await sweep.evaluate(arc => {
    const svg = arc.ownerSVGElement, animations = svg.getAnimations({ subtree: true });
    const sample = time => {
      for (const a of animations) { a.pause(); a.currentTime = time; }
      return [getComputedStyle(svg).transform, getComputedStyle(arc).strokeDasharray];
    };
    const wide = sample(300), narrow = sample(900);
    for (const a of animations) a.play();
    return [wide[0] !== narrow[0], parseFloat(wide[1]) > parseFloat(narrow[1])];
  });
  expect(motion).toEqual([!reduced, !reduced]);
}

test("Geology loads independent plate and volcano catalogues on demand and inspects them offline", async ({page,context}) => {
  const requests = [];
  page.on("request",r=>{ if (r.url().includes("/chart/geology/")) requests.push(r.url().split("/").at(-1)); });
  await open(page,1024,650,[],[]);
  const go = (center,zoom)=>page.evaluate(({center,zoom})=>{ chartUnderTest.jumpTo({center,zoom}); },{center,zoom});
  await go([-71.369,-23.14],6);
  await page.locator("#field-layers").click();
  await page.locator("#field-geology").press("ArrowUp");
  await expect(page.locator("#field-plates")).toBeFocused();
  expect(requests).toEqual([]);
  await page.keyboard.press("Space");
  const centre = page.locator("#field-map canvas.maplibregl-canvas");
  const visible = id=>page.waitForFunction(layer=>{
    const map = chartUnderTest;
    return map.getLayer(layer) && map.queryRenderedFeatures(map.project(map.getCenter()),{layers:[layer]}).length;
  },id);
  await visible("plates");
  expect(requests).toEqual(["plates.json"]);
  await centre.press("Enter");
  const details = page.locator(".field-geology-details");
  await expect(details).toContainText("Nazca beneath South America");
  await expect(details).toContainText("79.7 mm/year");
  await go([178.478,-35.745],7);
  await page.locator("#field-layers").click();
  await page.locator("#field-volcanoes").check();
  await visible("volcanoes");
  await centre.click();
  await expect(details).toContainText("Rumble III");
  await expect(details).toContainText("Summit depth: 220 m");
  await expect(details).toContainText("2008 CE");
  await expect(details.locator("a")).toHaveAttribute("href","https://volcano.si.edu/volcano.cfm?vn=241130");
  await context.setOffline(true);
  await page.locator("#field-layers").click();
  await page.locator("#field-volcanoes").uncheck();
  await expect(details).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>!!chartUnderTest.getSource("plates"))).toBe(true);
  await page.locator("#field-volcanoes").check();
  await visible("volcanoes");
  expect(requests).toEqual(["plates.json","volcanoes.json"]);
});

test("Earthquakes adapt across the date line, keep manual limits and recolour without refetching", async ({page,context}) => {
  const requests = [];
  await page.route("https://earthquake.usgs.gov/**",async route=>{
    const request = route.request(), url = new URL(request.url()), params = url.searchParams;
    requests.push(params);
    expect(request.headers().referer).toBeUndefined();
    expect(request.headers().cookie).toBeUndefined();
    const local = +params.get("maxlongitude")-Number(params.get("minlongitude")) < 15;
    const rows = ["time,latitude,longitude,depth,mag,magType,nst,gap,dmin,rms,net,id,updated,place,type"];
    for (let i=0;i<301;i++) {
      const mag = i === 0 ? 8.1 : i < 250 ? (local ? 4.6 : 7.7) : (local ? 4.5 : 7.69);
      rows.push(`${i%2 ? 2020 : 1910}-01-01T01:02:03Z,0,${i%2 ? -179.95 : 179.95},12,${mag},mw,,,,,us,test${i},,Fiji,earthquake`);
    }
    await route.fulfill({contentType:"text/csv",body:rows.join("\n"),headers:{"Access-Control-Allow-Origin":"*"}});
  });
  await open(page,390,760,[],[]);
  const go = zoom=>page.evaluate(z=>{ chartUnderTest.jumpTo({center:[179.95,0],zoom:z}); },zoom);
  await go(2);
  await page.locator("#field-layers").click();
  await page.locator("#field-geology").click();
  expect(requests).toHaveLength(0);
  const toggle = page.locator("#field-earthquakes"), mag = page.locator("#field-magnitude");
  await toggle.check();
  await expect(mag).toHaveValue("");
  const status = page.locator("#field-quake-status");
  const size = ()=>page.evaluate(async()=> (await chartUnderTest.getSource("earthquakes").getData()).features.length);
  await expect(status).toContainText("M7.7+ (auto)");
  expect(await size()).toBe(250);
  await mag.fill("8.0");
  await expect.poll(size).toBe(1);
  await go(8);
  await expect(status).toContainText("M8.0+");
  expect(await size()).toBe(1);
  await mag.fill("");
  await expect(status).toContainText("M4.6+ (auto)");
  await expect.poll(size).toBe(250);
  const palette = ()=>page.evaluate(()=>chartUnderTest.getPaintProperty("earthquakes","circle-color"));
  const before = await palette();
  await page.getByRole("slider",{name:"Older earthquake colour year"}).press("ArrowRight");
  await expect(page.locator("#field-quake-window")).toHaveText(`1901 – ${new Date().getUTCFullYear()}`);
  expect(await palette()).not.toEqual(before);
  expect(await size()).toBe(250);
  await context.setOffline(true);
  await toggle.uncheck();
  await toggle.check();
  await expect(status).toContainText("saved snapshot");
  expect(requests).toHaveLength(2);
  for (const params of requests) {
    expect(params.get("eventtype")).toBe("earthquake");
    expect(params.get("limit")).toBe("301");
    expect(params.get("orderby")).toBe("magnitude");
    expect(params.get("starttime")).toBe("1900-01-01");
    expect(Number(params.get("maxlongitude"))).toBeGreaterThan(180);
  }
});

test("the centred Layers button folds independently of the keyboard-accessible quick trays", async ({page}) => {
  await page.addInitScript(()=>{
    localStorage.setItem("diveatlas-layer-terrain","off");
    localStorage.setItem("diveatlas-layer-roads","off");
    localStorage.setItem("diveatlas-layer-terrain-roads","on");
  });
  await open(page,1180,654,[],[]);
  const tab = page.locator("#field-layers"), tray = page.locator("#field-layer-tray");
  const land = page.locator("#field-land"), sea = page.locator("#field-sea");
  const closed = await tab.boundingBox();
  expect(closed.x + closed.width / 2).toBe(590);
  await tab.press("Enter");
  await expect(tray).toHaveAccessibleName("Colours");
  await expect(tray.locator("label:visible")).toHaveText(["Fit land to view","Fit to view","Satellite"]);
  await expect(tray.getByRole("slider")).toHaveCount(5);
  await expect(page.locator("#field-terrain")).toHaveCount(0);
  await land.press("ArrowUp");
  await expect(page.locator("#field-mountains")).toBeFocused();
  await expect(tray).toHaveAccessibleName("Land");
  await expect(page.locator("#field-roads")).toBeChecked();
  await expect(tray.locator("label:visible")).toHaveText(["Mountain names","Roads","Rivers","Ferry routes"]);
  await expect(tray.getByRole("slider")).toHaveCount(0);
  await sea.click();
  await expect(land).toHaveAttribute("aria-expanded","false");
  await expect(tray).toHaveAccessibleName("Sea");
  await expect(tray.locator("label:visible")).toHaveText(["Undersea landmarks","Wrecks","Sea level","Sea surface temperature"]);
  await expect(tray.getByRole("slider")).toHaveCount(0);
  await page.locator("#field-close-tray").press("Enter");
  await expect(tray).toBeHidden();
  await expect(sea).toBeFocused();
  await page.locator("#field-contours").check();
  expect(await tab.boundingBox()).toEqual(closed);
  await tab.click();
  await expect(page.locator("#field-layer-options")).toBeHidden();
  await tab.click();
  await expect(tray).toHaveAccessibleName("Sea");
  await land.press("ArrowUp");
  await page.locator("#field-plus").click();
  await expect(tab).toHaveAttribute("aria-expanded","false");
  await tab.press("Enter");
  await expect(tray).toHaveAccessibleName("Land");
});

test.describe("Touch Layers", () => {
  test.use({ hasTouch: true });
  test("quick and tray switches sit just left of their clickable labels", async ({page}) => {
    await open(page,320,568,[],[]);
    const panel = page.locator("#field-layer-options");
    await page.locator("#field-layers").tap();
    await panel.getByText("Hillshading", {exact:true}).tap({position:{x:50,y:20}});
    const hillshading = panel.getByRole("switch", {name:"Hillshading"});
    await expect(hillshading).toBeChecked();
    await hillshading.press("Space");
    await expect(hillshading).not.toBeChecked();
    for (const width of [280,320,390,1280]) {
      await page.setViewportSize({width,height:740});
      for (const group of ["colours","land","sea","geology"]) {
        const button = panel.locator(`#field-${group}`);
        if (await button.getAttribute("aria-expanded") !== "true") await button.tap();
        const misplaced = await panel.getByRole("switch").evaluateAll(switches => switches.filter(control => {
          const label = control.labels[0], box = label.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents([...label.childNodes].find(node => node.nodeType === Node.TEXT_NODE));
          const text = range.getBoundingClientRect(), toggle = control.getBoundingClientRect();
          const gap = text.left - toggle.right;
          return gap < 3 || gap > 12 || toggle.left < 0 || text.right > innerWidth ||
            text.right > box.right + 1 || text.top < box.top - 1 || text.bottom > box.bottom + 1;
        }).map(control => control.id));
        expect(misplaced, `${group} at ${width}px`).toEqual([]);
      }
    }
  });

  test("tapping the map or collapsing the active group keeps the last tray", async ({page}) => {
    await open(page,390,680,[],[]);
    const layers = page.locator("#field-layers"), geology = page.locator("#field-geology");
    await layers.tap();
    await geology.tap();
    await geology.tap();
    await expect(page.locator("#field-layer-tray")).toBeHidden();
    await page.locator("#field-map .maplibregl-canvas").tap({position:{x:90,y:160}});
    await expect(layers).toHaveAttribute("aria-expanded","false");
    await layers.tap();
    await expect(geology).toHaveAttribute("aria-expanded","true");
    await expect(page.locator("#field-plates")).toBeVisible();
  });
});

test("expanded Layers fits a phone and keeps sea level reachable on short screens", async ({page}) => {
  await open(page,390,680,[],[]);
  const panel = page.locator("#field-layer-options"), button = page.locator("#field-layers");
  const closed = await button.boundingBox();
  await button.click();
  await expect(panel.getByRole("slider")).toHaveCount(5);
  expect(await panel.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(await button.boundingBox()).toEqual(closed);
  await page.locator("#field-sea").click();
  const toggle = panel.getByRole("switch", {name:"Sea level"});
  await expect(toggle).not.toBeChecked();
  await expect(page.locator("#field-level-controls")).toBeHidden();
  await toggle.check();
  const level = panel.getByRole("slider", {name:"Sea level"});
  await level.fill("-120");
  await button.click();
  await button.click();
  await expect(level).toHaveValue("-120");
  await toggle.uncheck();
  await expect(page.locator("#field-level-controls")).toBeHidden();
  await expect(page.locator("#field-chart-warning")).not.toContainText("Simulated sea level");
  await toggle.check();
  await expect(level).toHaveValue("0");
  await page.setViewportSize({width:320,height:280});
  await level.press("ArrowRight");
  await expect(level).toBeFocused();
  await expect(level).toBeInViewport({ratio:1});
  await expect(panel.getByRole("spinbutton")).toHaveValue("1");
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("Layers stays compact and About keeps all guidance and credits with overlays off", async ({page}) => {
  await open(page,1100,800,[],[]);
  const layers = page.locator("#field-layer-options");
  for (const [width,height] of [[1100,800],[360,640]]) {
    await page.setViewportSize({width,height});
    await page.locator("#field-layers").click();
    for (const [group,name] of [["sea","Wrecks"],["land","Mountain names"],[null,"Ferry routes"],[null,"Highest & lowest"]]) {
      if (group) await page.locator(`#field-${group}`).click();
      const initial = await layers.innerText();
      expect(initial).not.toContain("Zoom in");
      const control = layers.getByRole("switch", {name, exact:true});
      await control.check();
      expect(await layers.innerText()).toBe(initial);
      await expect(layers.locator("a")).toHaveCount(0);
      await control.uncheck();
    }
    await expect(layers.getByRole("switch",{name:"Rivers"})).toHaveAccessibleDescription(/smaller waterways/);
    await page.keyboard.press("Escape");
    await page.locator("#field-settings").click();
    await page.getByRole("button",{name:"About",exact:true}).click();
    const about = page.locator("#field-about-page");
    for (const text of ["Highest & lowest","GeoNames","zoom 10","zoom 9","zoom 6","UKHO · NMS · MaSS · Submersion · Scuba Guide"])
      await expect(about).toContainText(text);
    await expect(about.getByRole("link",{name:"Sources, licences and catalogue downloads"}))
      .toHaveAttribute("href",/chart\/wreck-dives\/.+\/credits\.html/);
    await page.getByRole("button",{name:"Close settings"}).click();
  }
});

const camera = page => page.evaluate(() => [
  ...chartUnderTest.getCenter().toArray(), chartUnderTest.getZoom(),
]);

test("My location takes one fix per tap, anchors a single dot and leaves Fit independent", async ({ page, context }) => {
  await context.setGeolocation({ longitude: -15, latitude: 28 });
  await context.grantPermissions(["geolocation"]);
  await open(page, 390, 785, [["Test site", -14, 29]], [0]);
  const locate = page.getByRole("button", { name: "My location" });
  const dot = page.locator(".field-location-dot");
  const startup = await camera(page);
  expect(startup).toEqual([-14, 29, 11.75]);
  await expect(dot).toHaveCount(0);
  const centre = locate.locator(".field-fix");
  await expect(centre).toBeHidden();
  await expect(page.locator(".field-maptools button")).toHaveCount(4);
  await expect(page.locator("#field-minus + button")).toHaveAccessibleName("My location");
  await page.setViewportSize({width:320,height:280});
  await page.locator("#field-layers").click();
  const panel = await page.locator("#field-layer-options").boundingBox();
  const tools = await page.locator(".field-maptools").boundingBox();
  expect(panel.y).toBeGreaterThan(tools.y + tools.height);
  await expect(locate.locator("svg")).toHaveCSS("width", "10px");
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:390,height:785});
  await locate.click();
  await expect(dot).toHaveCount(1);
  await expect(centre).toBeVisible();
  await expect(centre).toHaveCSS("fill", await page.locator("#field-fit").evaluate(el=>getComputedStyle(el).color));
  await expect(dot).toHaveCSS("background-color", "rgb(24, 119, 242)");
  expect(await camera(page)).toEqual([-15, 28, 6]);
  await expect(dot).toHaveCSS("pointer-events", "none");
  await expect(dot).toHaveAttribute("aria-hidden", "true");
  await context.setGeolocation({ longitude: -16, latitude: 27 });
  await page.evaluate(() => { chartUnderTest.jumpTo({ center: [-15.5, 28.25], zoom: 7 }); });
  const offset = coords => dot.evaluate((el, coords) => {
    const box = el.getBoundingClientRect(), map = chartUnderTest.getContainer().getBoundingClientRect();
    const point = chartUnderTest.project(coords);
    return Math.hypot(box.x + box.width / 2 - map.x - point.x, box.y + box.height / 2 - map.y - point.y);
  }, coords);
  expect(await offset([-15, 28])).toBeLessThan(1);
  await locate.press("Enter");
  await expect.poll(() => camera(page)).toEqual([-16, 27, 6]);
  await expect(dot).toHaveCount(1);
  expect(await offset([-16, 27])).toBeLessThan(1);
  await page.getByRole("button", { name: "Fit mapped dives" }).click();
  expect(await camera(page)).toEqual(startup);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect(dot).toHaveCount(0);
  await expect(centre).toBeHidden();
});

test("My location reports denial, timeout and unavailable fixes without moving or accepting late results", async ({ page, context }) => {
  await context.grantPermissions([]);
  await open(page, 960, 640);
  const locate = page.getByRole("button", { name: "My location" });
  const status = page.locator("#field-location-status");
  const startup = await camera(page);
  await expect(status).toHaveRole("status");
  await expect(status).toBeEmpty();
  await locate.click();
  await expect(status).toContainText("access denied");
  await expect(status).toBeVisible();
  expect(await camera(page)).toEqual(startup);
  await page.evaluate(() => {
    window.fixes = [];
    navigator.geolocation.getCurrentPosition = (success, error) => fixes.push({ success, error });
  });
  for (const [code, message] of [[3, "timed out"], [2, "unavailable"]]) {
    await locate.click();
    await page.evaluate(code => fixes.shift().error({ code }), code);
    await expect(status).toContainText(message);
    expect(await camera(page)).toEqual(startup);
  }
  await locate.click();
  await expect(locate).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await page.evaluate(() => fixes.shift().success({ coords: { latitude: 28, longitude: -15 } }));
  await expect(status).toBeEmpty();
  await expect(page.locator(".field-location-dot")).toHaveCount(0);
  expect(await camera(page)).toEqual(startup);
  await page.evaluate(() => Object.defineProperty(navigator, "geolocation", { value: undefined }));
  await locate.click();
  await expect(status).toContainText("unavailable in this browser");
  expect(await camera(page)).toEqual(startup);
});

for (const width of [320, 1100]) {
  test(`map credits appear only in About from startup through Satellite changes at ${width}px`, async ({ page }) => {
    const imagery = await mockImagery(page);
    await page.addInitScript(() => {
      window.mapCreditSeen = false;
      new MutationObserver(() => {
        const stage = document.getElementById("field-stage");
        if (stage?.querySelector("#field-credits, #field-imagery-credits, .maplibregl-ctrl-attrib, .maplibregl-ctrl-logo") ||
            /OpenStreetMap contributors|Powered by Esri|Fixture contributors/.test(stage?.textContent))
          window.mapCreditSeen = true;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await open(page, width, 700, [], []);
    await expect(page).toHaveTitle("Dive Atlas");
    const settings = page.locator("#field-settings");
    const about = page.locator("#field-about-page");
    const credits = about.locator("#field-imagery-credits");
    const toggle = page.getByRole("switch", { name: "Satellite" });
    await settings.click();
    await page.getByRole("button", { name: "About", exact: true }).click();
    await expect(about.getByRole("heading", { name: "At map centre" })).toBeVisible();
    await expect(about).toContainText("© OpenStreetMap contributors");
    await expect(about.getByRole("link", { name: "OpenStreetMap contributors" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    await expect(about.getByRole("link", { name: "Open Database License" })).toHaveAttribute("href", "https://opendatacommons.org/licenses/odbl/1-0/");
    await expect(about.getByRole("link", { name: "VersaTiles" })).toHaveAttribute("href", "https://versatiles.org/");
    await expect(about.getByRole("link", { name: "Esri World Imagery" })).toHaveAttribute("href", "https://www.esri.com/");
    await expect(about).toContainText("Powered by Esri");
    await expect(credits).toBeEmpty();
    await page.keyboard.press("Escape");
    await expect(settings).toBeFocused();
    expect(imagery.requests).toHaveLength(0);

    await page.locator("#field-layers").click();
    await toggle.check();
    await expect(credits).toHaveText(imagery.metadata.copyrightText);
    await expect(credits).toBeHidden();
    await page.keyboard.press("Escape");
    await settings.click();
    await page.getByRole("button", { name: "About", exact: true }).click();
    await expect(credits).toBeVisible();
    await expect(credits).toHaveText(imagery.metadata.copyrightText);
    await page.keyboard.press("Escape");
    await page.locator("#field-layers").click();
    await toggle.uncheck();
    await expect(credits).toBeEmpty();
    expect(await page.evaluate(() => window.mapCreditSeen)).toBe(false);
  });
}

test("tile status waits for bathymetry even after the basemap settles, without flashing on a warm revisit", async ({ page }) => {
  // An empty NOAA catalogue produces failed tiles, which aren't kept warm.
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", route => route.fulfill({
    contentType: "application/octet-stream", body: Buffer.from(numeric(-100)),
  }));
  const release = await holdTile(page, 9);
  await open(page, 960, 640, [], []);
  await waitForChartTiles(page);
  const status = page.locator(".field-tile-status");
  await expect(status).toBeEmpty();
  await status.evaluate(el => {
    window.tileMessages = [];
    new MutationObserver(records => {
      for (const r of records) for (const node of r.addedNodes) tileMessages.push(node.textContent);
    }).observe(el, { childList: true });
  });
  try {
    await jump(page, 8.6);
    await checkScaleStatus(page);
    await page.waitForFunction(() => chartUnderTest.isSourceLoaded("osm"));
    await expect(status).toHaveText("Loading map tiles");
  } finally { release(); }
  await waitForChartTiles(page);
  await expect(status).toBeEmpty();
  for (const z of [1, 8.6]) {
    await jump(page, z);
    await waitForChartTiles(page);
  }
  await expect(status).toBeEmpty();
  expect(await page.evaluate(() => tileMessages)).toEqual(["Loading map tiles"]);
});

test("a missing Genoa tile, its contours and the centre sounding recover without moving or reloading", async ({ page }) => {
  const center = [9, 44], zoom = 7, t = tileAt(...center, zoom);
  const target = numericTileURL(1, t), resume = Promise.withResolvers(), requests = new Map();
  let atGenoa = false, registrations = 0;
  const slope = numeric(-200), cells = new Float32Array(slope, 0, 256*256);
  for (let i=0; i<cells.length; i++) cells[i] -= 6*(i%256);
  const expectedDepth = -cells[Math.floor(t.v*256)*256 + Math.floor(t.u*256)];
  await mockChartSources(page, z => z === zoom ? oceanTile() : new Uint8Array());
  await page.route("**/ImageServer/query?*", route => {
    // The dry opening view has no saved catalogue. Exercise shared recovery
    // on the target view rather than accidentally reusing a successful lookup.
    if (!atGenoa) return route.fulfill({ status:404 });
    if (++registrations === 1) return route.fulfill({ status:503 });
    return route.fallback();
  });
  await page.route("**/ImageServer/exportImage?*", async route => {
    const url = route.request().url(), count = (requests.get(url) ?? 0) + 1;
    requests.set(url,count);
    if (url === target && count === 1) return route.fulfill({ status:503, body:"Temporarily unavailable" });
    if (url === target) await resume.promise;
    return route.fulfill({ contentType:"application/octet-stream", body:Buffer.from(url === target ? slope : numeric(-3000)) });
  });
  await open(page,640,480,[],[]);
  await page.waitForFunction(() => window.chartUnderTest?.getLayer("field-bathymetry") && chartUnderTest.loaded());
  await page.getByRole("button",{name:"Layers",exact:true}).click();
  await page.getByRole("switch",{name:"Contour lines"}).check();
  await page.keyboard.press("Escape");
  atGenoa = true;
  await page.evaluate(({ center, zoom }) => {
    const map = chartUnderTest;
    globalThis.recovery = { moves:0, labels:[], pixels:null };
    const proto = CanvasRenderingContext2D.prototype, stroke = proto.strokeText;
    proto.strokeText = function(text,...args) {
      if (text.endsWith(" m")) recovery.labels.push(text);
      return stroke.call(this,text,...args);
    };
    // Observe real scheduled frames only. Forcing a repaint here would mask a regression.
    map.on("render", () => {
      const gl = map.getCanvas().getContext("webgl2"), mid = Math.floor(gl.drawingBufferWidth/2);
      recovery.pixels = [mid,32].map(x => {
        const rgba = new Uint8Array(4);
        gl.readPixels(x,Math.floor(gl.drawingBufferHeight/2),1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
        return [...rgba.slice(0,3)].join(",");
      });
    });
    map.jumpTo({ center, zoom });
    map.on("move", () => recovery.moves++);
  },{ center, zoom });
  const tileStatus = page.locator(".field-tile-status");
  try {
    await expect.poll(() => requests.get(target)).toBe(2);
    await expect(tileStatus).toHaveText("Loading map tiles");
    // The failed centre footprint remains unshaded while a neighbouring tile renders normally.
    await page.waitForFunction(() => recovery.pixels?.[0] === "176,209,201" && recovery.pixels[1] !== recovery.pixels[0]);
    await expect(page.locator("#field-sounding")).toBeEmpty();
  } finally { resume.resolve(); }
  await expect(page.locator("#field-sounding")).toHaveText(`≈−${expectedDepth} m`);
  await expect(page.locator("#field-chart-status")).toContainText("below EGM2008 at centre");
  await expect(tileStatus).toBeEmpty();
  await page.waitForFunction(() => recovery.pixels[0] !== "176,209,201" && recovery.labels.includes("500 m"));
  await expect(page.locator("#field-chart-warning")).toBeHidden();
  expect(await page.evaluate(() => recovery.moves)).toBe(0);
  expect(registrations).toBe(2);
  expect(requests.get(target)).toBe(2);
  expect([...requests].filter(([url,count]) => url !== target && count !== 1)).toEqual([]);
});

test("phone tile status tracks basemap cancellation and a failed tile without motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const release = await holdTile(page, 8);
  await open(page, 390, 785, [], []);
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  const status = page.locator(".field-tile-status");
  try {
    await jump(page, 8.6);
    await checkScaleStatus(page, true);
    expect(await page.evaluate(() => chartUnderTest.isSourceLoaded("osm"))).toBe(false);
    // The old response is still held; the new (warm) view no longer needs it.
    await jump(page, 1);
    await expect(status).toBeEmpty();
    await jump(page, 8.6);
    await expect(status).toHaveText("Loading map tiles");
  } finally { release("fail"); }
  await expect(page.locator("#field-chart-warning")).toContainText("basemap tiles unavailable", { timeout:15000 });
  await expect(page.locator("#field-chart-warning")).toBeVisible();
  await expect(status).toBeEmpty();
});

test("centre grid and sounding share the valid sample, including a fine-grid hole, and clear together", async ({ page }) => {
  const center = [-122.09, 36.78], t = tileAt(...center, 13);
  const id = bathymetryGrids.findIndex(g => g.name === "monterey_ca_mhw") + 1;
  const hole = numeric(-24), cell = Math.floor(t.v * 256) * 256 + Math.floor(t.u * 256);
  new Uint8Array(hole, 256 * 256 * 4)[cell >> 3] &= ~(128 >> (cell & 7));
  const withHole = numericTileURL(id, t), dry = numericTileURL(id, tileAt(...center, 14));
  const shallow = numericTileURL(id, tileAt(...center, 12));
  const delayed = numericTileURL(1, tileAt(72, -21, 9));
  const pending = Promise.withResolvers(), resume = Promise.withResolvers();
  await page.route("**/ImageServer/exportImage?*", async route => {
    const url = route.request().url();
    if (url === delayed) { pending.resolve(); await resume.promise; }
    return route.fulfill({ contentType: "application/octet-stream",
      body: Buffer.from(url === withHole ? hole : numeric(url === dry ? 5 : url === shallow ? -0.37 : -28.7)) });
  });
  await mockChartSources(page, z => z === 7 ? [] : oceanTile());
  const release = await holdTile(page, 11);
  await open(page, 320, 700, [], []);
  const grid = page.locator(".field-grid-spacing"), sounding = page.locator("#field-sounding");
  const go = zoom => page.evaluate(([center, zoom]) => {
    chartUnderTest.jumpTo({ center, zoom });
  }, [center, zoom]);
  try {
    await expect(grid).toHaveText("Topo grid ≈460 m");
    await expect(grid).toHaveAccessibleDescription(/ETOPO.*15″.*north–south.*more coarsely/);
    await jump(page, 13);
    await expect(grid).toHaveAccessibleDescription(/ETOPO.*Beyond mapped detail/);
    await expect(sounding).toHaveText("≈−29 m · coarse");
    await go(11.6);
    await expect(grid).toHaveText("Topo grid ≈10 m");
    await expect(grid).toHaveAccessibleDescription(/Monterey DEM.*⅓″/);
    await expect(sounding).toHaveText("−<1 m");
    await expect(page.locator("#field-chart-status")).toContainText("<1 m below MHW");
    await checkScaleStatus(page);
    await page.evaluate(() => {
      window.gridAtStart = chartUnderTest.once("movestart")
        .then(() => [document.querySelector(".field-grid-spacing").textContent,
          document.querySelector("#field-sounding").textContent]);
    });
    await grid.hover();
    await page.mouse.wheel(0, -120);
    expect(await page.evaluate(() => window.gridAtStart)).toEqual(["", ""]);
    await page.waitForFunction(() => !chartUnderTest.isMoving() && chartUnderTest.getZoom() > 11.6);
  } finally { release(); }
  await go(13);
  await expect(grid).toHaveText("Topo grid ≈31 m");
  await expect(grid).toHaveAccessibleDescription(/Southern California v2.*1″/);
  await expect(sounding).toHaveText("≈−29 m");
  for (const width of [320, 960]) {
    await page.setViewportSize({ width, height: 700 });
    // The reticle follows CSS layout; MapLibre sizes its canvas in a ResizeObserver.
    await expect.poll(() => page.evaluate(() => chartUnderTest.getCanvas().clientWidth)).toBe(width);
    await expect(sounding).toBeVisible();
    const box = await sounding.boundingBox();
    expect(box.x + box.width / 2).toBeCloseTo(width / 2, 0);
    expect(box.y).toBeCloseTo(350 + 12, 0);
    expect(await page.evaluate(({ x, y, width, height }) =>
      document.elementFromPoint(x + width / 2, y + height / 2)?.tagName, box)).toBe("CANVAS");
    const details = page.locator("#field-chart-status");
    await expect(details).toBeHidden();
    await expect(page.locator("#field-chart-warning")).toBeHidden();
    await page.locator("#field-settings").click();
    await page.getByRole("button", { name: "About", exact: true }).click();
    await expect(details).toBeVisible();
    await expect(details).toContainText("29 m below MSL at centre · NOAA CRM · Southern California v2 · 1″ grid");
    await page.getByRole("button", { name: "Close settings" }).click();
  }
  // An old, readout-only export must not restore its depth after a camera change.
  try {
    await page.evaluate(() => chartUnderTest.jumpTo({ center: [72, -21], zoom: 17 }));
    await pending.promise;
    await expect(sounding).toBeEmpty();
    await expect(sounding).toBeHidden();
    await go(11.6);
    await expect(sounding).toHaveText("−<1 m");
  } finally { resume.resolve(); }
  await page.waitForFunction(() => chartUnderTest.loaded());
  await expect(sounding).toHaveText("−<1 m");
  await go(14);
  await expect(page.locator("#field-chart-status")).toHaveText("No matching grid value at centre");
  await expect(grid).toBeHidden();
  await expect(sounding).toBeHidden();
  await expect(sounding).toBeEmpty();
  await go(13);
  await expect(grid).toHaveText("Topo grid ≈31 m");
  await go(7);
  await expect(page.locator("#field-chart-status")).toHaveText("No matching grid value at centre");
  await expect(grid).toBeHidden();
  await expect(grid).not.toHaveAttribute("title");
  await expect(sounding).toBeHidden();
  await expect(sounding).toBeEmpty();
});

test("a held pan updates the signed crosshair across depths and onto land before release", async ({ page }, info) => {
  const sounding = page.locator("#field-sounding"), status = page.locator("#field-chart-status");
  const start = [(104.25 / 256) * 360 - 180, -2];
  const bytes = numeric(-23);
  const cells = new Float32Array(bytes, 0, 256 * 256);
  for (let y = 0; y < 256; y++) {
    cells.fill(-81, y * 256 + 84, y * 256 + 128);
    cells.fill(450, y * 256 + 128, (y + 1) * 256);
  }
  const exports = [];
  await page.route("**/ImageServer/exportImage?*", async route => {
    exports.push(route.request().url());
    await new Promise(resolve => setTimeout(resolve, 180));
    await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(bytes) });
  });
  await mockChartSources(page, z => oceanTile(z === 7 ? 1024 : 2048));
  await open(page, 860, 540, [], []);
  await page.evaluate(center => chartUnderTest.jumpTo({ center, zoom: 8 }), start);
  await expect(sounding).toHaveText("≈−23 m");
  const url = numericTileURL(1, tileAt(...start, 8));
  const target = await sounding.boundingBox();
  const x = target.x + target.width / 2, y = target.y + target.height / 2;
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y) === chartUnderTest.getCanvas(), [x, y])).toBe(true);
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x - 70, y, { steps: 12 });
    await expect(sounding).toHaveText("Last: ≈−81 m");
    await expect(status).toContainText("81 m below EGM2008");
    await expect(page.locator(".field-grid-spacing")).toBeHidden();
    expect(await page.evaluate(() => chartUnderTest.dragPan.isActive())).toBe(true);
    expect(await sounding.evaluate(el => {
      const b = el.getBoundingClientRect();
      return [b.x + b.width / 2, b.y];
    })).toEqual([x, target.y]);
    await page.screenshot({ path: info.outputPath("pan-depth.png") });
    await page.mouse.move(x - 155, y, { steps: 12 });
    await expect(status).toContainText("450 m above EGM2008");
    await expect(sounding).toHaveText("Last: ≈+450 m");
    await expect(page.locator("#field-reticle")).toBeVisible();
    await page.screenshot({ path: info.outputPath("pan-land.png") });
    await page.mouse.move(x - 14, y, { steps: 12 });
    await expect(sounding).toHaveText("Last: ≈−23 m");
    // Let the held drag come to rest without a fling on mouseup.
    await page.waitForTimeout(200);
  } finally { await page.mouse.up(); }
  await expect(sounding).toHaveText("≈−23 m");
  await expect(status).toContainText("23 m below EGM2008 at centre");
  await expect(page.locator(".field-grid-spacing")).toHaveText("Topo grid ≈460 m");
  expect(exports.filter(u => u === url)).toHaveLength(1);
});

test("a cold pan pause cannot put a late depth under the crosshair at a different centre", async ({ page }) => {
  // Overzoom ETOPO: the renderer needs no numeric tiles here, so any export is a readout request.
  const edge = (201 / 512) * 360 - 180, start = [edge - 44 * 360 / (512 * 2 ** 14), -2];
  const cold = numericTileURL(1, tileAt(edge + 0.001, -2, 9));
  const gate = Promise.withResolvers();
  let coldRequests = 0;
  await page.route("**/ImageServer/exportImage?*", async route => {
    const delayed = route.request().url() === cold;
    if (delayed) { coldRequests++; await gate.promise; }
    return route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(numeric(delayed ? -910 : -27)) });
  });
  await mockChartSources(page);
  await open(page, 700, 500, [], []);
  await page.evaluate(center => chartUnderTest.jumpTo({ center, zoom: 14 }), start);
  const sounding = page.locator("#field-sounding");
  await expect(sounding).toHaveText("≈−27 m · coarse");
  await page.evaluate(edge => {
    const label = document.querySelector("#field-sounding");
    window.stalePanDepth = false;
    new MutationObserver(() => {
      if (chartUnderTest.getCenter().lng < edge && label.textContent.includes("910")) window.stalePanDepth = true;
    }).observe(label, { childList: true });
  }, edge);
  await page.mouse.move(350, 266);
  await page.mouse.down();
  try {
    await page.mouse.move(255, 266, { steps: 10 });
    await expect.poll(() => coldRequests).toBe(1);
    await expect(sounding).toHaveText("Last: ≈−27 m · coarse");
    await page.mouse.move(365, 266, { steps: 10 });
    await page.waitForFunction(edge => chartUnderTest.getCenter().lng < edge, edge);
    gate.resolve();
    await page.waitForTimeout(300);
    await expect(sounding).toHaveText("Last: ≈−27 m · coarse");
    expect(await page.evaluate(() => window.stalePanDepth)).toBe(false);
    await page.mouse.move(255, 266, { steps: 12 });
    await expect(sounding).toHaveText("Last: ≈−910 m · coarse");
    expect(await page.evaluate(() => chartUnderTest.dragPan.isActive())).toBe(true);
    await page.waitForTimeout(200);
  } finally { gate.resolve(); await page.mouse.up(); }
  await expect(sounding).toHaveText("≈−910 m · coarse");
  expect(coldRequests).toBeLessThanOrEqual(2);
});

test("the phone crosshair stays visible during a one-finger swipe and its inertial glide", async ({ page }) => {
  await mockChartSources(page);
  await page.route("**/ImageServer/exportImage?*", route => route.fulfill({
    contentType: "application/octet-stream", body: Buffer.from(numeric(-42)),
  }));
  await open(page, 390, 720, [], []);
  await jump(page, 8);
  const sounding = page.locator("#field-sounding");
  await expect(sounding).toHaveText("≈−42 m");
  await page.evaluate(async () => {
    const map = chartUnderTest;
    // Keep the simulated finger speed independent of a software GPU's frame
    // time. Otherwise the real fling handler correctly treats slow CI as a hold.
    const {now,setNow,restoreNow} = await import("/vendor/maplibre-gl.mjs");
    let time = now();
    setNow(time);
    const tick = () => setNow(time += 16);
    map.on("drag",tick);
    let released = false;
    window.glide = { frames: 0, hidden: 0 };
    map.once("dragend", () => {
      released = true;
      const progress = map.on("render",tick);
      map.once("moveend", () => { progress.unsubscribe(); map.off("drag",tick); restoreNow(); });
    });
    map.on("move", () => {
      if (!released) return;
      glide.frames++;
      if (document.querySelector("#field-reticle").hidden) glide.hidden++;
    });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: x === undefined ? [] : [{ x, y: 378 }],
  });
  await touch("touchStart", 195);
  try {
    await touch("touchMove", 170);
    await expect(sounding).toHaveText("Last: ≈−42 m");
    // Inertia needs separate camera samples, not a burst of touch events
    // that a slower renderer can coalesce into one drag frame.
    for (const x of [140, 110, 75, 35]) {
      await page.evaluate(() => { window.nextDrag = chartUnderTest.once("drag"); });
      await touch("touchMove", x);
      await page.evaluate(async () => { await window.nextDrag; });
    }
  } finally { await touch("touchEnd"); }
  await expect.poll(() => page.evaluate(() => glide.frames)).toBeGreaterThan(0);
  await expect(sounding).toHaveText("≈−42 m");
  expect(await page.evaluate(() => glide.hidden)).toBe(0);
});

test("wheel notches travel farther without amplifying fine trackpad input", async ({
  page,
}) => {
  await open(page, 960, 640);
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  await page.mouse.move(520, 325);
  const step = async (delta) => {
    const before = await page.evaluate(() => {
      window.wheelEnded = new Promise((resolve) =>
        chartUnderTest.once("zoomend", () => resolve(chartUnderTest.getZoom())),
      );
      return chartUnderTest.getZoom();
    });
    await page.mouse.wheel(0, delta);
    return (await page.evaluate(() => window.wheelEnded)) - before;
  };
  const inward = await step(-120);
  expect(inward).toBeGreaterThan(0.3);
  expect(inward).toBeLessThan(0.5);
  expect(await step(120)).toBeCloseTo(-inward, 2);
  const fine = await step(-3);
  expect(fine).toBeGreaterThan(0);
  expect(fine).toBeLessThan(0.05);
});

test.describe("high-density zoom", () => {
  test.use({ deviceScaleFactor: 2 });
  test("slow frames soften only the next moving chart, not its final resolution or anchor", async ({
    page,
  }) => {
    await open(page, 960, 640);
    await page.waitForFunction(() => window.chartUnderTest?.loaded());
    await page.evaluate(async () => {
      const map = chartUnderTest;
      const done = map.once("zoomend");
      map.easeTo({ zoom: map.getZoom() + 0.3, duration: 600, essential: true });
      // Simulate a busy display, without depending on the test runner's GPU speed.
      for (let i = 0; i < 4; i++) {
        await new Promise(requestAnimationFrame);
        const until = performance.now() + 65;
        while (performance.now() < until) {
          /* hold this frame */
        }
      }
      await done;
    });
    const start = await page.evaluate(() => {
      const map = chartUnderTest,
        canvas = map.getCanvas();
      const point = [540, 340];
      const at = map.unproject(point);
      window.densityFrames = [];
      map.on("render", () => window.densityFrames.push(canvas.width));
      window.zoomDone = map.once("zoomend").then(() => {
        const { x, y } = map.project(at);
        return { point: [x, y], zoom: map.getZoom(), width: canvas.width };
      });
      return {
        point,
        zoom: map.getZoom(),
        width: canvas.width,
        size: canvas.getBoundingClientRect().toJSON(),
      };
    });
    await page.mouse.move(
      start.size.left + start.point[0],
      start.size.top + start.point[1],
    );
    await page.mouse.wheel(0, -120);
    const end = await page.evaluate(() => window.zoomDone);
    expect(end.width).toBe(start.width);
    expect(
      await page.evaluate(() => [...new Set(window.densityFrames)]),
    ).toContain(start.width / 2);
    expect(end.zoom).toBeGreaterThan(start.zoom + 0.1);
    expect(end.point[0]).toBeCloseTo(start.point[0], 1);
    expect(end.point[1]).toBeCloseTo(start.point[1], 1);
    // A consumed wheel event has no zoomend to restore the drawing buffer.
    await page.evaluate(() => {
      window.prevented = new Promise((resolve) => chartUnderTest.once("wheel", (e) => {
        e.preventDefault();
        resolve(chartUnderTest.getCanvas().width);
      }));
    });
    await page.mouse.wheel(0, -120);
    expect(await page.evaluate(() => window.prevented)).toBe(start.width / 2);
    await expect.poll(() => page.evaluate(() => chartUnderTest.getCanvas().width)).toBe(start.width);
    expect(await page.evaluate(() => chartUnderTest.getZoom())).toBe(end.zoom);
  });
});

// One place feature from VersaTiles Shortbread 5/17/11 (© OpenStreetMap contributors, ODbL).
// Query the placed symbol's evaluated text, not the unevaluated style or the raw tile attributes.
for (const [locale, otherLanguages, expected] of [
  ["en-GB", [], "Belgrade"],
  ["sr-Latn-RS", [], "Beograd"],
  ["zh-TW", [], "貝爾格勒/貝爾格萊德"],
  ["ne-NP", ["es-MX", "en-US"], "Belgrado"],
  ["ne-NP", [], "Београд"],
]) {
  test.describe(`place labels for ${[locale, ...otherLanguages].join(", ")}`, () => {
    test.use({ locale });
    test("renders the preferred available name for Belgrade", async ({ page }) => {
      if (otherLanguages.length) {
        await page.addInitScript((others) => {
          Object.defineProperty(navigator, "languages", { value: [navigator.language, ...others] });
        }, otherLanguages);
      }
      await page.route("https://tiles.versatiles.org/tiles/osm-vector/5/17/11", route =>
        route.fulfill({
          contentType: "application/vnd.mapbox-vector-tile",
          path: "tests/fixtures/belgrade-place.mvt",
        }),
      );
      await open(page, 800, 600, [], []);
      await page.waitForFunction(() => window.chartUnderTest?.getLayer("osm-places"));
      await page.evaluate(() => chartUnderTest.jumpTo({ center: [20.46, 44.82], zoom: 5 }));
      await expect.poll(() => page.evaluate(() => {
        const place = chartUnderTest.queryRenderedFeatures({ layers: ["osm-places"] })
          .find(feature => feature.properties.name === "Београд");
        return place?.layer.layout["text-field"].toString();
      })).toBe(expected);
    });
  });
}

async function expectDockGap(panel) {
  await expect.poll(() => panel.evaluate(el => Math.round(
    document.querySelector(".field-layers").getBoundingClientRect().top - el.getBoundingClientRect().bottom,
  ))).toBe(10);
}

test("desktop Field Atlas compares actual records and keeps map and adjacent panels visible", async ({
  page,
}, info) => {
  await open(page, 1440, 850);
  await expect(page.locator("#field-count")).toHaveText("11 dives in view");
  await expect(page.locator("#field-sites")).toHaveText("7 mapped sites");
  await page.locator("#field-find").click();
  await expect(page.locator("#field-find")).toBeHidden();
  await expect(page.locator("#field-results-count")).toContainText("12 dives");
  await page.locator("#field-rows input").nth(0).check();
  await page.locator("#field-rows input").nth(1).check();
  await expect(page.locator("#field-picker footer button")).toHaveText(["Clear", "Explore →"]);
  await page.getByRole("button", { name: "Back to atlas", exact: true }).press("Enter");
  await expect(page.locator("#field-find")).toBeFocused();
  await page.locator("#field-find").press("Enter");
  await expect(page.locator("#field-picked")).toHaveText("2 selected");
  await page.locator("#field-open-detail").click();
  const panel = page.locator("#field-detail");
  await expect(panel).toContainText("Dive comparison");
  await expect(panel.locator("svg polyline")).toHaveCount(2);
  expect(await page.locator("#field-picker").boundingBox()).toMatchObject({
    x: 16,
    y: 76,
    width: 324,
  });
  expect(await panel.boundingBox()).toMatchObject({
    x: 352,
    y: 76,
  });
  await expect(page.locator("#field-explore")).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !!window.chartUnderTest?.getCanvas().getContext("webgl2") &&
          chartUnderTest.isSourceLoaded("world") &&
          !!chartUnderTest.getLayer("field-bathymetry"),
      ),
    )
    .toBe(true);
  await page.locator("#field-query").fill("Lobos");
  await page.screenshot({ path: info.outputPath("desktop-explore.png") });
  await page.locator("#field-clear").click();
  await expect(panel).toBeHidden();
  await page.locator("#field-query").fill("unmapped");
  await page.locator("#field-rows input").check();
  await page.locator("#field-open-detail").click();
  await expect(panel).toContainText("No recorded profile samples");
  await page.locator("#field-account").click();
  await expect(page.locator("#field-account-dialog")).toContainText(
    "Test Diver",
  );
});

for (const [device, width, height] of [["desktop", 1440, 960], ["phone", 390, 844]]) {
  test.describe(`logbook on ${device}`, () => {
    test.use({ hasTouch: device === "phone", timezoneId: "UTC" });
    test("compact rows retain scrolling, filters and selection across Explore and Layers", async ({page}) => {
      await page.setViewportSize({width, height});
      const api = await mockCloud(page);
      fixture(api, sites, Array.from({ length: 42 }, (_, i) => i % sites.length));
      const longName = "Faro de Pechiguera West Pinnacle, outer reef";
      api.backup.data.dives.forEach((d,i) => {
        d.number = 248 - i;
        d.dateTime = new Date(Date.UTC(2024, 2, 31 - i)).toISOString();
      });
      api.backup.data.dives[0].site = longName;
      await page.goto("/");
      await page.locator("#field-find").click();
      const picker = page.locator("#field-picker"), rows = page.locator("#field-rows");
      const detail = page.locator("#field-detail"), first = rows.locator("label").first();
      const phone = device === "phone";
      await expect(first).toHaveText(`248·${longName}·Mar 2024`);
      await expect(first.locator("input")).toHaveAccessibleName(/248 · Faro de Pechiguera West Pinnacle, outer reef/);
      await expectDockGap(picker);
      expect((await first.boundingBox()).height).toBe(phone ? 44 : 31);
      expect(await rows.evaluate(el => [...el.children].filter(row =>
        row.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom).length)).toBe(phone ? 12 : 19);
      await page.locator("#field-query").fill("Fixture");
      await rows.locator("input").nth(25).check();
      const scroll = await rows.evaluate(el => el.scrollTop);
      expect(scroll).toBeGreaterThan(0);
      await page.locator("#field-open-detail").click();
      await expectDockGap(detail);
      if (phone) await expect(picker).toBeHidden();
      await page.locator("#field-layers").click();
      for (const id of ["colours", "land", "sea", "geology"]) {
        if (id !== "colours") await page.locator(`#field-${id}`).click();
        await expect(page.locator(`#field-${id}-options`)).toBeVisible();
        await expectDockGap(detail);
        if (!phone) await expectDockGap(picker);
      }
      await page.keyboard.press("Escape");
      await expectDockGap(detail);
      if (phone) await page.locator("#field-detail-back").tap();
      else await page.keyboard.press("Escape");
      await expect(page.locator("#field-query")).toHaveValue("Fixture");
      await expect(rows.locator("input").nth(25)).toBeChecked();
      expect(await rows.evaluate(el => el.scrollTop)).toBe(scroll);
      expect(api.writes).toBe(0);
    });
    test("filters sites, inspects unmapped dives and drills into library charts", async ({ page }, info) => {
      await page.setViewportSize({ width, height });
      await mockChartSources(page);
      await page.route("**/ImageServer/exportImage?*", r => r.fulfill({
        contentType: "application/octet-stream", body: Buffer.from(numeric(-75)),
      }));
      const api = await mockCloud(page);
      fixture(api, [
        ["Blue Arch", -13.96, 28.7], ["North Wall", -16.74, 28.04],
        ["The Caves", -8.35, 37.07], ["Twin Peaks", -16.85, 32.63],
      ], [0, 1, 2, 0, 3, 1, 2, 2, 0, 3, 1, -1]);
      const { dives, mappings } = api.backup.data;
      mappings.forEach((m, i) => { m.country = ["Spain", "Spain", "Portugal", "Portugal"][i]; });
      dives.forEach((d, i) => Object.assign(d, {
        dateTime: `2025-0${6 - Math.floor(i / 2)}-${i % 2 ? "10" : "20"}T10:12:45Z`,
        location: ["Fuerteventura", "Tenerife", "Algarve", "Madeira"][Number(d.mappingKey.at(-1))],
        region: "North Atlantic", maxCns: 10 + i, maxGf99: 60 + i,
        computer: { manufacturer: "Example", model: "Ocean One" },
        decompression: { model: "ZHL-16C", gfLow: 35, gfHigh: 85 },
      }));
      api.backup.data.profiles.forEach((p, i) => {
        p.decoStops = i % 3 === 0 ? { 2: 9, 3: 6, 4: 3, 5: 3 } : {};
      });
      Object.assign(dives.at(-1), { location: "Remote Island, East", site: "Blue Arch" });
      await page.goto("/");
      await expect(page.locator("#field-gate")).toBeHidden({ timeout: 15000 });
      await page.locator("#field-find").click();
      const rows = page.locator(".field-row"), panel = page.locator("#field-detail");
      await expect(rows).toHaveCount(12);
      await expect(rows.last().locator("input")).toHaveAccessibleName(/Remote Island, East · Not mapped/);
      await page.locator("#field-filter-toggle").click();
      await page.locator("#field-in-view").check();
      await expect(rows).toHaveCount(11);
      await page.locator("#field-in-view").uncheck();
      await page.locator("#field-sort").selectOption("country");
      await expect(rows.first().locator("input")).toHaveAccessibleName(/Not mapped/);
      await page.locator("#field-direction").selectOption("desc");
      await expect(rows.first().locator("input")).toHaveAccessibleName(/Spain/);
      await page.locator("#field-min-depth").fill("29");
      await page.locator("#field-min-duration").fill("50");
      await page.locator("#field-from").fill("2025-05-01");
      await page.locator("#field-to").fill("2025-05-20");
      await expect(rows).toHaveCount(1);
      await expect(rows.locator(".field-number")).toHaveText("125");
      await expect(page.locator("#field-count")).toHaveText("1 dive in view");
      await page.locator("#field-reset").click();
      await page.locator("#field-filter-toggle").click();
      await page.locator("#field-query").fill("Remote Island");
      await rows.locator("input").check();
      await page.locator("#field-open-detail").click();
      await expect(panel.locator("h1")).toHaveText("Blue Arch");
      await expect(panel).toContainText("10:12:45");
      await expect(panel).toContainText("No recorded profile samples");
      for (const value of ["Remote Island, East", "Blue Arch", "Not mapped", "Example Ocean One", "Unknown", "ZHL-16C", "35 / 85", "71%", "21%"])
        await expect(panel.locator(".field-facts")).toContainText(value);
      await page.keyboard.press("Escape");
      await page.locator("#field-clear").click();
      await page.locator("#field-query").fill("");
      await page.locator("#field-stats").click();
      await expect(panel.locator(".selection-stats section")).toHaveCount(9);
      const month = panel.locator(".monthly-histogram .histogram-hit-area").last();
      await month.focus();
      await expect(panel.locator(".monthly-histogram output")).toHaveText("2025-06 · All dives: 2 · Selected dives: 0");
      await month.press("Enter");
      await expect(panel.locator("tbody tr")).toHaveCount(2);
      await expect(panel.locator("tbody")).toContainText("Fuerteventura");
      if (device === "desktop") {
        const picker = await page.locator("#field-picker").boundingBox();
        const explore = await panel.boundingBox();
        expect(explore.x).toBe(picker.x + picker.width + 12);
        await expect(page.locator(".field-pin.picked")).toHaveCount(2);
        for (const pin of await page.locator(".field-pin.picked").all()) {
          const rect = await pin.boundingBox();
          expect(rect.x).toBeGreaterThan(explore.x + explore.width);
          expect(rect.x + rect.width).toBeLessThan(width);
        }
      }
      const profile = panel.locator(".field-profile svg");
      await expect(profile.locator(".field-stop-depth")).toHaveCount(1);
      const shade = profile.locator(".field-stop-fill");
      await expect(shade).toHaveAttribute("d", /^M[\d.]+,18V[^M]+V18Z$/);
      await expect(shade).toHaveCSS("fill", "rgba(213, 35, 46, 0.15)");
      await expect(profile.locator(".field-stop-depth")).toHaveCSS("stroke", "rgb(197, 27, 37)");
      await expect(panel.locator(".field-stop-key")).toHaveText("Recorded stop depth");
      expect(await panel.locator(".field-stop-key").evaluate(el =>
        getComputedStyle(el, "::before").borderLeftColor)).toBe("rgb(197, 27, 37)");
      await profile.focus();
      await profile.press("ArrowRight");
      await profile.press("ArrowRight");
      await expect(panel.locator(".chart-tooltip")).toContainText("Recorded stop depth: 9 m");
      await page.screenshot({ path: info.outputPath(`stops-${device}.png`) });
      if (device === "phone") await profile.tap();
      else await profile.hover();
      await expect(panel.locator(".chart-tooltip")).toBeVisible();
      await expect(panel.locator(".chart-tooltip")).toHaveText(/Dive 12[78] · (Tenerife|Fuerteventura) · .+ · .+ m · .+ min/);
      await profile.press("ArrowRight");
      await expect(panel.locator(".chart-tooltip")).toBeVisible();
      await page.screenshot({ path: info.outputPath(`profiles-${device}.png`) });
      await panel.getByRole("button", { name: /Library statistics/ }).click();
      await expect(panel.locator(".scatter-point-selected")).toHaveCount(2);
      await expect(panel.locator(".library-totals dd")).toHaveText(["390.0 m", "55.0 m", "10.6 hours", "1.6 hours"]);
      await expect(panel.locator(".donut-legend")).toContainText("Decompression 4 (1 selected)");
      await page.screenshot({ path: info.outputPath(`statistics-${device}.png`) });
      await panel.locator(".donut-segment.donut-decompression").press("Space");
      await expect(panel.locator(".field-profile polygon")).toHaveCount(1);
      await panel.getByRole("button", { name: "Overlay individual profiles" }).click();
      await expect(panel.locator(".field-profile polyline")).toHaveCount(4);
      await expect(profile.locator(".field-stop-depth")).toHaveCount(4);
      await expect(shade).toHaveCount(1);
      await expect(profile.locator(".field-stop-depth").nth(1)).toHaveCSS("stroke-dasharray", "7px, 4px");
      await panel.getByRole("button", { name: /Library statistics/ }).click();
      const point = panel.locator(".scatter-hit-area").first();
      await point.focus();
      await expect(panel.locator(".scatter-tooltip")).toContainText("Dive 128 · Fuerteventura · Blue Arch");
      await point.press("Enter");
      await expect(panel.locator(".field-facts")).toContainText("Spain");
      await expect(panel.locator(".field-facts")).toContainText("Decompression");
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.mouse.click(1, 1);
      await page.screenshot({ path: info.outputPath(`facts-${device}.png`) });
      await panel.getByRole("button", { name: /Library statistics/ }).click();
      await panel.locator(".distribution-chart").first().getByRole("button").last().click();
      await expect(panel).toContainText("Remote Island, East");
      await page.keyboard.press("Escape");
      await expect(rows.locator("input:checked")).toHaveCount(2);
      await expect(rows.last().locator("input")).toBeChecked();
    });
  });
}

for (const [device, width] of [["desktop", 1440], ["phone", 320]]) {
  test.describe(`comparison table on ${device}`, () => {
    test.use({ hasTouch: device === "phone" });
    test("previews and pins a sorted dive and its recorded ceiling without changing the range or selection", async ({ page }, info) => {
      await page.setViewportSize({ width, height: 850 });
      const api = await mockCloud(page);
      fixture(api, sites, [0, 1, 2, 3, -1]);
      const { dives, profiles } = api.backup.data;
      profiles[0].decoStops = { 1: 9, 2: 9, 3: 6, 4: 6, 6: 3 };
      profiles[1].decoStops = {};
      profiles[1].samples[2].depth = 14;
      profiles[1].samples[3].depth = 16;
      profiles[1].samples[4].depth = 12;
      dives[1].maxDepth = 19;
      profiles[2].decoStops = { 3: 9, 4: 6, 5: 3 };
      profiles[2].stopBreaks = [3];
      dives[3].decoDive = true;
      profiles[3].samples[2].nodeco = 0;
      await page.goto("/");
      await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
      await page.locator("#field-find").click();
      await page.locator("#field-select-results").click();
      await page.locator("#field-open-detail").click();
      const detail = page.locator("#field-detail"), table = detail.getByRole("table");
      const graph = detail.locator(".field-profile svg"), label = detail.locator(".field-preview");
      const preview = graph.locator(".field-profile-highlight"), stops = preview.locator(".field-stop-depth");
      const base = () => graph.locator("polygon,polyline,text").evaluateAll(nodes => nodes.map(n => n.outerHTML));
      const baseline = await base();
      expect(baseline.some(n => n.includes("polygon"))).toBe(true);
      const sort = table.getByRole("button", { name: /^Deco:/ });
      await sort.click();
      const values = table.locator("tbody td:last-child");
      await expect(values).toHaveText(["Yes", "Yes", "No", "—", "—"]);
      await sort.press("Enter");
      await expect(values).toHaveText(["No", "Yes", "Yes", "—", "—"]);
      const row = n => table.locator("tbody tr").filter({ hasText: `#${n}` });
      const target = n => row(n).getByRole("button", { name: /^Pin profile/ });
      const activate = locator => device === "phone" ? locator.tap() : locator.click();
      const barCell = n => row(n).locator("td").first();
      if (device === "desktop") await barCell(128).hover();
      else await target(128).focus();
      await expect(label).toContainText("#128 · El Cotillo");
      await expect(stops).toHaveAttribute("d", "M55.07,18V57.90H94.23H149.07V44.60H220.09V18ZM322.44,18V31.30");
      await expect(stops).toHaveCSS("fill", "rgba(213, 35, 46, 0.15)");
      expect(await base()).toEqual(baseline);
      if (device === "desktop") {
        await row(127).hover();
        await expect(label).toContainText("Deco: No");
        await expect(stops).toHaveCount(0);
        await graph.hover();
        await expect(preview.locator("path")).toHaveCount(0);
      }
      await target(126).focus();
      await expect(stops).toHaveAttribute("d", /^M[\d.]+,18V[\d.]+M[\d.]+,18V[\d.]+H[\d.]+V[\d.]+V18Z$/);
      await target(125).focus();
      await expect(label).toContainText("Stop data unavailable");
      await expect(stops).toHaveCount(0);
      await target(124).focus();
      await expect(label).toContainText("No recorded profile");
      await expect(preview.locator("path")).toHaveCount(0);
      await sort.focus();
      await expect(label).not.toContainText("#");
      await activate(target(128));
      await expect(target(128)).toHaveAttribute("aria-pressed", "true");
      await expect(label).toContainText("Pinned · #128");
      await activate(sort);
      await expect(label).toContainText("Pinned · #128");
      await expect(stops).toHaveCount(1);
      expect(await base()).toEqual(baseline);
      if (device === "desktop") {
        await barCell(127).hover();
        await expect(label).toContainText("#127");
        await expect(stops).toHaveCount(0);
        await graph.hover();
        await expect(label).toContainText("Pinned · #128");
      }
      await target(126).focus();
      await expect(label).toContainText("#126");
      await sort.focus();
      await expect(label).toContainText("Pinned · #128");
      await activate(barCell(127));
      await expect(target(128)).toHaveAttribute("aria-pressed", "false");
      await expect(label).toContainText("Pinned · #127");
      await expect(stops).toHaveCount(0);
      await activate(barCell(127));
      await expect(preview.locator("path")).toHaveCount(0);
      await target(128).press("Enter");
      await expect(label).toContainText("Pinned · #128");
      await target(128).press("Space");
      await expect(target(128)).toBeFocused();
      await expect(preview.locator("path")).toHaveCount(0);
      await activate(target(128));
      await detail.evaluate(el => { el.scrollTop = 0; });
      if (device === "phone") {
        const cdp = await page.context().newCDPSession(page);
        const swipe = async (start, end) => {
          const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", {
            type, touchPoints: type === "touchEnd" ? [] : [{ x: 160, y }],
          });
          await touch("touchStart", start);
          for (let i = 1; i <= 18; i++)
            await touch("touchMove", end + (start - end) * (1 - i / 18) ** 2);
          await touch("touchEnd");
        };
        await swipe(740, 510);
        await expect.poll(() => detail.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        await swipe(380, 810);
        await expect.poll(() => detail.evaluate(el => el.scrollTop)).toBe(0);
        await cdp.detach();
      }
      await expect(label).toContainText("Pinned · #128");
      await expect(target(128)).toHaveAttribute("aria-pressed", "true");
      await expect(stops).toHaveCount(1);
      await expect(stops).toHaveCSS("fill", "rgba(213, 35, 46, 0.15)");
      await page.screenshot({ path: info.outputPath(`preview-${device}.png`) });
      await detail.getByRole("button", { name: "Overlay individual profiles" }).click();
      await expect(label).toContainText("Pinned · #128");
      await expect(stops).toHaveCount(1);
      await expect(graph.locator("polyline")).toHaveCount(4);
      await expect(page.locator("#field-rows input:checked")).toHaveCount(5);
      await activate(row(128).getByRole("button", { name: /^Details for dive/ }));
      await expect(detail.locator(".field-facts")).toContainText("Decompression");
      await expect(graph.locator(".field-stop-depth")).toHaveCount(1);
      if (device === "phone") await page.locator("#field-detail-back").tap();
      await activate(page.locator("#field-select-results"));
      await activate(page.locator("#field-open-detail"));
      await expect(table.locator('[aria-pressed="true"]')).toHaveCount(0);
      await expect(preview.locator("path")).toHaveCount(0);
    });

    test("sorts only selected rows and shades raw values from zero", async ({ page }, info) => {
      await page.setViewportSize({ width, height: 850 });
      const api = await mockCloud(page);
      fixture(api, sites, [0, 1, 2, 0, 3]);
      const ds = api.backup.data.dives;
      [
        ["Wall 2", 32, 2521, 4.5],
        ["Cove", 8.5, 2522, -1.5],
        ["Wall 10", 20, 1620, 0],
        ["Wall 2", null, null, null],
        ["Not selected", 99, 9000, 38],
      ].forEach(([site, maxDepth, durationSeconds, minTemperature], i) =>
        Object.assign(ds[i], { site, maxDepth, durationSeconds, minTemperature }));
      await page.goto("/");
      await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
      await page.locator("#field-find").click();
      const checks = page.locator("#field-rows input");
      for (let i = 0; i < 4; i++) await checks.nth(i).check();
      await page.locator("#field-open-detail").click();
      const detail = page.locator("#field-detail");
      const table = detail.getByRole("table", { name: /side by side/i });
      const numbers = table.getByRole("rowheader").locator("small");
      const sort = (label) => table.getByRole("button", { name: new RegExp(`^${label}:`) });
      const profile = await detail.locator(".field-profile svg").elementHandle();
      const measurements = () => table.locator("tbody tr").evaluateAll(rows =>
        Object.fromEntries(rows.map(row => {
          const bar = row.cells[3].querySelector(".field-cell-bar");
          const number = row.cells[0].querySelector("small").textContent;
          if (!bar) return [number, null];
          const style = getComputedStyle(bar, "::before"), width = bar.getBoundingClientRect().width;
          return [number,
            [parseFloat(style.left) / width, parseFloat(style.width) / width]];
        })));
      const before = await measurements();
      expect(before["#127"][0]).toBe(0);
      expect(before["#127"][1]).toBeCloseTo(0.25, 2);
      expect(before["#128"][0]).toBeCloseTo(0.25, 2);
      expect(before["#128"][1]).toBeCloseTo(0.75, 2);
      await expect(table.getByRole("row").filter({ hasText: "#125" }).getByText("Not recorded")).toHaveCount(3);
      await expect(table.getByRole("row").filter({ hasText: "#126" })).toContainText("0 °C");
      await expect(detail.locator("#field-comparison-scales")).toContainText("Min. temp.: -1.5 °C to 4.5 °C");

      for (const [label, firstDirection, first, second] of [
        ["Max depth", "ascending", [127,126,128,125], [128,126,127,125]],
        ["Dive", "ascending", [127,125,128,126], [126,128,125,127]],
        ["Duration", "descending", [127,128,126,125], [126,128,127,125]],
        ["Min. temp.", "descending", [128,126,127,125], [127,126,128,125]],
      ]) {
        const button = sort(label);
        if (device === "phone") await button.tap();
        else await button.click();
        await expect(button.locator("..")).toHaveAttribute("aria-sort", firstDirection);
        await expect(numbers).toHaveText(first.map(n => `#${n}`));
        await button.press(device === "phone" ? "Space" : "Enter");
        await expect(numbers).toHaveText(second.map(n => `#${n}`));
        await expect(button).toBeFocused();
        await expect(table.locator("[aria-sort]")).toHaveCount(1);
      }
      expect(await measurements()).toEqual(before);
      expect(await profile.evaluate(svg => svg.isConnected)).toBe(true);
      expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await table.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`comparison-${device}.png`) });

      if (device === "phone") await page.locator("#field-detail-back").click();
      await expect(page.locator("#field-rows strong")).toHaveText(ds.map(d => d.site));
      await expect(page.locator("#field-rows input:checked")).toHaveCount(4);
      // Only a zero and an absent reading remain: no arbitrary temperature span.
      await checks.nth(0).uncheck();
      await checks.nth(1).uncheck();
      await page.locator("#field-open-detail").click();
      await expect(detail.locator("#field-comparison-scales")).toContainText("Min. temp.: 0 °C");
      await expect(table.locator(".signed.zero")).toHaveCount(1);
      await expect(detail.locator(".field-series")).toHaveText(["Wall 10", "Wall 2"]);
    });
  });
}

test.describe("borderless focus", () => {
  const paint = (node) => node.evaluate(el => {
    const s = getComputedStyle(el);
    return { outline: s.outlineStyle, border: s.borderStyle === "none" ? "none" : s.border,
      shadow: s.boxShadow, fill: s.backgroundColor };
  });

  test("pointer search stays plain; keyboard highlights Atlas controls, markers and sort headings", async ({ page }, info) => {
    await open(page, 1440, 850);
    await page.locator("#field-find").click();
    const query = page.locator("#field-query"), original = await paint(query);
    await expect(query).toBeFocused();
    expect(original.outline).toBe("none");
    await query.pressSequentially("Lobos");
    expect(await paint(query)).toEqual(original);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(query).toBeFocused();
    expect(await paint(query)).toMatchObject({ outline: "none", border: original.border, shadow: original.shadow });
    expect((await paint(query)).fill).not.toBe(original.fill);
    await query.click();
    expect(await paint(query)).toEqual(original);
    const checks = page.locator("#field-rows input");
    await checks.nth(0).check();
    await checks.nth(1).check();
    await page.locator("#field-open-detail").click();
    const button = page.getByRole("button", { name: /^Duration: sort/ });
    const neutral = await paint(button);
    await page.keyboard.press("Tab");
    await button.focus();
    await button.press("Enter");
    await expect(button).toBeFocused();
    expect(await paint(button)).toMatchObject({ outline: "none", shadow: neutral.shadow, border: neutral.border });
    expect((await paint(button)).fill).not.toBe(neutral.fill);
    await page.locator("#field-detail").screenshot({ path: info.outputPath("keyboard-sort.png") });
    await page.keyboard.press("Escape");
    const settings = page.locator("#field-settings");
    await page.locator("#field-account").focus();
    await page.keyboard.press("Tab");
    await expect(settings).toBeFocused();
    const on = await paint(settings);
    await settings.press("Enter");
    await page.keyboard.press("Escape");
    await page.locator("#field-query").click();
    await page.mouse.move(900, 590);
    const off = await paint(settings);
    expect(on).toMatchObject({ outline: "none", border: off.border, shadow: off.shadow });
    expect(on.fill).not.toBe(off.fill);

    await page.keyboard.press("Tab");
    const marker = page.locator(".field-pin.picked").first();
    await marker.focus();
    await expect(marker).toHaveCSS("outline-style", "none");
    await expect(marker.locator(".flag-ring")).toBeVisible(); // selection, not focus
    await expect(marker.locator(".pin-label")).toBeVisible();
    await expect(marker.locator(".pin-label")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.locator("#field-map canvas").focus();
    expect(await page.locator("#field-map").evaluate(el => getComputedStyle(el,"::after").content)).toContain("Map keyboard focus");
    await page.evaluate(async () => {
      const { NavigationControl } = await import("/vendor/maplibre-gl.mjs");
      chartUnderTest.addControl(new NavigationControl());
    });
    const zoom = page.locator(".maplibregl-ctrl-zoom-in");
    await zoom.focus();
    await expect(zoom).toHaveCSS("box-shadow", "none");
    await expect(zoom).toHaveCSS("outline-style", "none");
  });

  test("file-picker labels show keyboard focus without changing their drop zone border", async ({ page }) => {
    await open(page, 390, 785);
    await page.locator("#field-settings").click();
    await page.locator("#field-go-upload").click();
    const picker = page.locator("#dive-files");
    const label = page.locator("#dive-drop-zone .library-picker");
    const zone = page.locator("#dive-drop-zone");
    const plain = await paint(label), drop = await paint(zone);
    await picker.focus();
    expect(await paint(label)).toEqual(plain);
    expect(await paint(zone)).toEqual(drop);
    await page.locator("#field-upload-dialog [data-dialog-back]").focus();
    await page.keyboard.press("Tab");
    await expect(picker).toBeFocused();
    await expect(label).toHaveCSS("text-decoration-line", "underline");
    expect(await paint(label)).toMatchObject({ outline:"none", border:plain.border, shadow:plain.shadow });
    expect(await paint(zone)).toEqual(drop);
    await zone.dispatchEvent("dragenter");
    expect((await paint(zone)).border).not.toBe(drop.border);
    await zone.dispatchEvent("dragleave");
    expect(await paint(zone)).toEqual(drop);
    await page.emulateMedia({forcedColors:"active"});
    await expect(label).toHaveCSS("text-decoration-line","underline");
    await expect(picker).toBeFocused();
    await expect(picker).toHaveCSS("outline-style","none");
    await page.keyboard.press("Escape");
    await expect(page.locator("#field-go-upload")).toBeFocused();
    await page.keyboard.press("Escape");
    const settings = page.locator("#field-settings");
    await expect(settings).toBeFocused();
    const systemFocus = await paint(settings);
    await page.keyboard.press("Tab");
    expect(systemFocus.fill).not.toBe((await paint(settings)).fill);
    expect(systemFocus.outline).toBe("none");
  });

  test("search and statistics have keyboard cues without rings in dark system mode", async ({ page }) => {
    await page.emulateMedia({colorScheme:"dark"});
    await open(page, 1000, 750);
    await page.locator("#field-find").click();
    const search = page.locator("#field-query");
    await expect(search).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme","dark");
    const plain = await paint(search);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(search).toBeFocused();
    expect((await paint(search)).fill).not.toBe(plain.fill);
    expect(await paint(search)).toMatchObject({ outline:"none", border:plain.border, shadow:plain.shadow });
    await page.locator("#field-stats").press("Enter");
    const point = page.locator(".scatter-hit-area").first();
    await point.focus();
    await expect(point).toHaveCSS("outline-style", "none");
    await expect(point).toHaveCSS("stroke","none");
    await expect(point).not.toHaveCSS("fill","rgba(0, 0, 0, 0)");
  });
});

test("overlapping touch targets of separate flags resolve to their own sites and retain counts", async ({ page }) => {
  const places = [["Shelf", -121.9531, 36.5445], ["Arch", -121.9570, 36.5448]];
  await open(page, 980, 650, places, [...Array(12).fill(0), 1]);
  const shelf = page.getByRole("button", { name: "Shelf, 12 dives", exact: true });
  const arch = page.getByRole("button", { name: "Arch, 1 dive", exact: true });
  const [foot, other] = await Promise.all([shelf, arch].map(pin => pin.locator(".flag-foot").boundingBox()));
  const x = foot.x + foot.width / 2, y = foot.y + foot.height / 2;
  expect(Math.abs(other.x - foot.x)).toBeLessThan(20);
  const anchor = await page.evaluate(coords => {
    const { x, y } = chartUnderTest.project(coords), box = chartUnderTest.getContainer().getBoundingClientRect();
    return [box.left + x, box.top + y];
  }, places[0].slice(1));
  expect(x).toBeCloseTo(anchor[0], 1);
  expect(y).toBeCloseTo(anchor[1], 1);

  // Both transparent targets contain this point, but it is nearer Shelf's foot.
  await page.mouse.click(x + 1, y + 8);
  await expect(page.locator("#field-picker")).toBeHidden();
  await expect(page.locator("#field-explore b")).toHaveText("12");
  await expect(shelf).toBeFocused();
  await expect(shelf).toHaveAccessibleDescription(/12 of 12 selected/);
  await expect(arch).toHaveAccessibleDescription(/0 of 1 selected/);
  await expect(shelf.locator("svg text")).toHaveText("12");
  await expect(shelf.locator(".flag-ring")).toBeVisible();
  await expect(shelf.locator(".pin-label")).toHaveText("Shelf");
  await expect(arch.locator("svg text")).toBeEmpty();

  await arch.press("Space");
  await expect(page.locator("#field-explore b")).toHaveText("13");
  await expect(arch).toBeFocused();
  await expect(arch.locator(".pin-label")).toBeVisible();
  await expect(arch.locator(".flag-ring")).toBeVisible();
  await expect(arch).toHaveCSS("outline-style", "none");
  await page.locator("#field-explore").click();
  await expect(page.locator("#field-detail")).toContainText("13 selected dives");
});

test("a summary adds every represented dive to a partial selection and splits only after zoom settles", async ({ page }) => {
  await open(page, 980, 650, [
    ["Outer Shelf", -121.9555, 36.5485], ["Low Arch", -121.9521, 36.5487], ["Kelp Garden", -121.941, 36.551],
  ], [...Array(12).fill(0), 1, 1, 1, 2, -1]);
  const combined = page.getByRole("button", { name: "2 sites, 15 dives", exact: true });
  const separate = page.getByRole("button", { name: "Kelp Garden, 1 dive", exact: true });
  await expect(page.locator(".field-pin")).toHaveCount(2);
  await expect(separate).toBeVisible();
  await expect(combined.locator("svg text")).toHaveText("15");
  await page.locator("#field-find").click();
  await page.locator('[data-dive="fixture-0"]').check();
  await page.locator('[data-dive="fixture-16"]').check(); // An unmapped dive outside all flags.
  await page.keyboard.press("Escape");
  await expect(combined).toHaveAccessibleDescription(/1 of 15 selected/);
  await combined.press("Enter");
  await expect(combined).toBeFocused();
  await expect(combined).toHaveAccessibleDescription(/15 of 15 selected/);
  await expect(separate).toHaveAccessibleDescription(/0 of 1 selected/);
  await expect(page.locator("#field-explore b")).toHaveText("16");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(combined.locator(".flag-sail")).toHaveCSS("fill", "rgb(191, 50, 135)");
  await expect(combined.locator(".flag-ring")).toBeVisible();
  await expect(combined.locator("svg text")).toHaveCSS("fill", "rgb(252, 251, 242)");
  await expect(page.locator("#field-count")).toHaveText("16 dives in view");
  const during = await page.evaluate(async () => {
    const fixed = document.querySelector('[aria-label="Kelp Garden, 1 dive"]');
    let intact = true;
    const subscription = chartUnderTest.on("zoom", () => {
      intact &&= document.querySelectorAll(".field-pin").length === 2;
    });
    const done = chartUnderTest.once("moveend");
    chartUnderTest.easeTo({ zoom: 13.4, duration: 250, essential: true });
    await done;
    subscription.unsubscribe();
    return intact && fixed.isConnected;
  });
  expect(during).toBe(true);
  const shelf = page.getByRole("button", { name: "Outer Shelf, 12 dives" });
  await expect(combined).toHaveCount(0);
  await expect(page.locator(".field-pin")).toHaveCount(3);
  await expect(shelf).toHaveAccessibleDescription(/12 of 12 selected/);
  await expect(page.getByRole("button", { name: "Low Arch, 3 dives" })).toHaveAccessibleDescription(/3 of 3 selected/);
  await expect(shelf.locator("svg text")).toHaveText("12");
  await page.evaluate(() => chartUnderTest.jumpTo({ zoom: 11 }));
  await expect(combined).toHaveAccessibleDescription(/15 of 15 selected/);
  await page.locator("#field-find").click();
  await expect(page.locator('[data-dive="fixture-16"]')).toBeChecked();
  await page.locator('[data-dive="fixture-0"]').uncheck();
  await expect(combined).toHaveAccessibleDescription(/14 of 15 selected/);
});

test.describe("touch summary", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("coincident wrecks remain inspectable without selecting nearby logbook dives", async ({ page }) => {
    const position = [7.15, 7.15];
    await page.route("**/wreck-dives/*/index.json", route => route.fulfill({ json:{cells:{points:["187_97"],regional:[],overview:[]}} }));
    await page.route("**/wreck-dives/*/mass/index.json", route => route.fulfill({ json:{cells:{points:[],regional:[],overview:[]}} }));
    await page.route("**/points/187_97.json", route => route.fulfill({ json:["A","B"].map(id=>({
      id, name:`Fixture wreck ${id}`, position, role:"Dive site", types:["wreck"], sources:[{id,catalog:"submersion"}],
    })) }));
    await open(page, 375, 740, [["Logbook site", 7.1505, 7.15]], [0,0]);
    await page.locator("#field-find").click();
    await page.locator('[data-dive="fixture-0"]').check();
    await page.keyboard.press("Escape");
    const flag = page.getByRole("button", {name:"Logbook site, 2 dives",exact:true});
    await expect(flag).toHaveAccessibleDescription(/1 of 2 selected/);
    await page.getByRole("button",{name:"Layers",exact:true}).click();
    await page.locator("#field-sea").click();
    await page.getByRole("switch",{name:"Wrecks",exact:true}).check();
    await page.keyboard.press("Escape");
    await page.evaluate(center=>{chartUnderTest.jumpTo({center,zoom:chartUnderTest.getMaxZoom()});},position);
    await expect.poll(()=>page.evaluate(()=>chartUnderTest.getLayer("wreck-group-count") &&
      chartUnderTest.queryRenderedFeatures({layers:["wreck-group-count"]}).map(f=>f.properties.count))).toEqual([2]);
    const point = await page.evaluate(center=>{
      const {x,y}=chartUnderTest.project(center);
      return {x,y};
    },position);
    await page.locator("#field-map .maplibregl-canvas").tap({position:point});
    const group = page.locator(".field-wreck-details");
    await expect(group.getByText("2 mapped wrecks",{exact:true})).toBeVisible();
    await expect(group.getByRole("button",{name:"Zoom in"})).toHaveCount(0);
    await expect(group.locator("summary")).toHaveText(["Fixture wreck A","Fixture wreck B"]);
    await group.getByText("Fixture wreck B",{exact:true}).tap();
    await expect(group.locator("details[open]")).toContainText("Submersion");
    await expect(flag).toHaveAccessibleDescription(/1 of 2 selected/);
  });

  test("tapping coincident sites selects all represented dives without a chooser or toggle", async ({ page }) => {
    await open(page, 375, 740, [["Wall", -122, 36.6], ["Reef", -122, 36.6], ["Arch", -121.9999875, 36.6]], [0, 0, 1, 2]);
    await expect(page.getByRole("button", { name: "3 sites, 4 dives", exact: true })).toBeVisible();
    await page.evaluate(() => chartUnderTest.jumpTo({ zoom: chartUnderTest.getMaxZoom() }));
    await expect(page.getByRole("button", { name: "Arch, 1 dive", exact: true })).toBeInViewport();
    const summary = page.getByRole("button", { name: "2 sites, 3 dives", exact: true });
    await summary.tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Dives at this site" })).toHaveCount(0);
    await expect(page.locator("#field-explore b")).toHaveText("3");
    await expect(summary).toHaveAccessibleDescription(/3 of 3 selected/);
    await summary.tap();
    await page.locator("#field-find").tap();
    await expect(page.locator("#field-rows input:checked")).toHaveCount(3);
    await expect(page.locator('[data-dive="fixture-3"]')).not.toBeChecked();
  });
});

test("selected flags use fuchsia ink while controls and depth plots keep the Field Atlas accents", async ({ page }) => {
  await open(page, 1440, 850);
  const sail = page.locator(".field-pin .flag-sail").first();
  const original = await sail.evaluate(el => getComputedStyle(el).fill);
  await page.locator("#field-find").click();
  const rows = page.locator("#field-rows input");
  await rows.nth(0).check();
  await rows.nth(1).check();
  await page.locator("#field-open-detail").click();

  // Change the inherited tokens after rendering: existing SVG and DOM should update together.
  const solid = "rgb(65, 53, 95)", tint = "rgb(240, 233, 246)";
  await page.locator("#atlas-workspace").evaluate((root, { solid, tint }) => {
    root.style.setProperty("--field-accent", solid);
    root.style.setProperty("--field-accent-tint", tint);
  }, { solid, tint });
  const detail = page.locator("#field-detail");
  await expect(page.locator("#field-open-detail")).toHaveCSS("background-color", solid);
  await expect(rows.first()).toHaveCSS("background-color", solid);
  await expect(page.locator(".field-pin.picked .flag-sail").first()).toHaveCSS("fill", "rgb(191, 50, 135)");
  expect(await detail.locator(".field-cell-bar").first().evaluate(el => getComputedStyle(el, "::before").backgroundColor)).toBe(tint);
  await expect(detail.locator("svg polyline").first()).toHaveCSS("stroke", solid);
  expect(await detail.locator(".field-series").evaluateAll((keys) =>
    keys.map((key) => getComputedStyle(key, "::before").borderTopStyle),
  )).toEqual(["solid", "dashed"]);

  await rows.nth(2).check();
  await rows.nth(3).check();
  await expect(page.locator(".field-row:has(:checked)").first()).toHaveCSS("background-color", tint);
  await expect(detail.locator("svg polygon")).toHaveCSS("fill", tint);
  await expect(detail.locator("svg polyline")).not.toHaveCSS("stroke", solid);
  await page.getByRole("button", { name:"Clear", exact:true }).click();
  await expect(page.locator(".field-pin.picked")).toHaveCount(0);
  await expect(sail).toHaveCSS("fill", original);
});

test("phone site flags select directly; only explicit Find opens full-screen search", async ({
  page,
}, info) => {
  await open(page, 390, 785);
  await expect(page.locator("#field-count")).toHaveText("7 dives in view");
  const pin = page.getByRole("button", {
    name: "Lobos oeste, 2 dives",
    exact: true,
  });
  await pin.click();
  await expect(page.getByRole("region", { name: "Dives at this site" })).toHaveCount(0);
  await expect(page.locator("#field-picker")).toBeHidden();
  await expect(page.locator("#field-explore b")).toHaveText("2");
  await page.screenshot({ path: info.outputPath("phone-selection.png") });
  await page.locator("#field-explore").click();
  await expect(page.locator("#field-detail")).toContainText("Depth profile");
  await expectDockGap(page.locator("#field-detail"));
  await expect.poll(() => page.locator("#field-detail").boundingBox()).toMatchObject({
    x: 0,
    y: 0,
    width: 390,
    height: 721,
  });
  await page.screenshot({ path: info.outputPath("phone-detail.png") });
  await page.locator("#field-detail-back").click();
  await page.locator("#field-find").click();
  await page.locator("#field-query").fill("Lobos");
  expect(await page.locator("#field-picker").boundingBox()).toMatchObject({
    x: 0,
    y: 0,
    width: 390,
    height: 721,
  });
  await page.screenshot({ path: info.outputPath("phone-find.png") });
  await page.getByRole("button", { name: "Back to atlas", exact: true }).click();
  await expect(page.locator("#field-find")).toBeFocused();
  await expect(page.locator("#field-explore")).toBeVisible();
  await page.locator("#field-settings").click();
  await page.getByRole("button", { name: "About", exact: true }).click();
  await expect(page.locator("#field-settings-heading")).toHaveText(
    "About & credits",
  );
  await expect(page.locator("#field-about-page")).toContainText(
    "Not for navigation or safety at sea",
  );
  await page.locator("#field-settings-back").click();
  await page.locator("#field-go-mappings").click();
  await expect(page.locator("#locations-heading")).toBeFocused();
});

test("world chart restores after context loss; changing account clears the detail, location and readout", async ({
  page,
}) => {
  await mockChartSources(page, () => []);
  await page.route("**/ImageServer/exportImage?*", route => route.fulfill({
    contentType: "application/octet-stream", body: Buffer.from(numeric(.4)),
  }));
  const api = await open(
    page,
    1000,
    800,
    [["Mapped site", -13.85, 28.749]],
    [0],
  );
  await expect(page.locator("#field-chart-status")).toContainText(
    "<1 m above EGM2008",
  );
  await expect(page.locator("#field-sounding")).toContainText("+<1 m");
  await expect(page.locator("#field-map .maplibregl-canvas")).toBeVisible();
  await page.evaluate(() => {
    const gl = chartUnderTest.getCanvas().getContext("webgl2");
    window.lossUnderTest = gl.getExtension("WEBGL_lose_context");
    lossUnderTest.loseContext();
  });
  await expect(page.locator("#field-chart-warning")).toContainText(
    "WebGL chart interrupted",
  );
  await expect(page.locator("#field-chart-warning")).toBeVisible();
  await page.evaluate(() => lossUnderTest.restoreContext());
  await expect(page.locator("#field-chart-status")).toContainText(
    "<1 m above EGM2008",
  );
  await page.locator("#field-area").click();
  await page.locator("#field-open-detail").click();
  await page.locator("#field-account").click();
  api.session = {
    status: "denied",
    user: { id: "other", name: "Other" },
    csrfToken: "other",
  };
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#field-count")).toHaveText("No dives in view");
  await expect(page.locator("#field-detail")).toBeHidden();
  await expect(page.locator("#field-map .field-pin")).toHaveCount(0);
  await expect(page.locator("#field-chart-status")).toHaveText("No centre reading yet.");
  await expect(page.locator("#field-map canvas")).toHaveCount(0);
  await expect(page.locator("#field-gate")).toContainText("An invitation is required");
});

test("fitting and selecting visible sites works across the date line; polar dives stay in Find", async ({
  page,
}) => {
  await open(
    page,
    1000,
    700,
    [
      ["East", 179.96, 12],
      ["West", -179.97, 12],
      ["Pole", 20, 89],
    ],
    [0, 1, 2],
  );
  await expect(page.locator("#field-count")).toHaveText("2 dives in view");
  expect(
    await page.evaluate(
      () =>
        chartUnderTest.getBounds().getEast() -
        chartUnderTest.getBounds().getWest(),
    ),
  ).toBeLessThan(2);
  await page.evaluate(() => chartUnderTest.jumpTo({ center: [180, 12], zoom: 7 }));
  await expect(page.getByRole("button", { name: "2 sites, 2 dives", exact: true })).toBeVisible();
  await expect(page.locator("#field-notice")).toContainText("85.05");
  await page.locator("#field-area").click();
  await expect(page.locator("#field-picked")).toHaveText("2 selected");
  await page.locator("#field-query").fill("Pole");
  await expect(page.locator("#field-rows")).toContainText("Pole");
});

test("without WebGL2 the logbook, comparison and Settings remain available", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type.includes("webgl") ? null : get.call(this, type, ...args);
    };
  });
  await open(page, 390, 785);
  await expect(page.locator("#field-gate")).toContainText(
    "WebGL 2 chart unavailable",
  );
  await expect(page.locator("#field-gate-retry")).toBeVisible();
  await expect(page.locator("#field-area")).toBeDisabled();
  await page.locator("#field-find").click();
  await page.locator("#field-rows input").first().check();
  await page.locator("#field-open-detail").click();
  await expect(page.locator("#field-detail")).toContainText("Depth profile");
  await page.locator("#field-detail-back").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#field-find")).toBeFocused();
  await page.locator("#field-settings").click();
  await expect(page.locator("#field-go-upload")).toBeVisible();
});

test("a failed tile is not invented land or depth", async ({
  page,
}) => {
  await page.route("https://tiles.versatiles.org/**", (route) =>
    route.abort("internetdisconnected"),
  );
  await open(page, 800, 600, [["Pacific site", -151.5, -16.5]], [0]);
  await expect(page.locator("#field-chart-warning")).toContainText(
    "basemap tiles unavailable",
    { timeout:15000 },
  );
  await expect(page.locator("#field-chart-status")).toContainText(
    "Centre grid unavailable",
  );
  await page.context().setOffline(true);
  await expect(page.locator("#field-chart-warning")).toContainText("Offline");
  await expect(page.locator("#field-gate-retry")).toBeVisible();
  await expect(page.locator("#field-reticle")).toBeHidden();
});

test("live NOAA grid is drawn by WebGL in three basins and refines off Monterey", async ({
  page,
}) => {
  test.skip(
    process.env.LIVE_OCEAN_TILES !== "1",
    "Explicit opt-in: public internet services; no private dive coordinates.",
  );
  await open(page, 520, 460, [], [], { liveChart: true });
  await page.waitForFunction(() =>
    window.chartUnderTest?.getLayer("field-bathymetry"),
  );
  const requested = [];
  page.context().on("request", (request) => requested.push(request.url()));
  for (const [center, zoom, source, min, max] of [
    [[-13.94, 28.805], 11, "ETOPO", 832, 834],
    [[-35, 0], 6, "ETOPO", 4000, 5000],
    [[-145, 0], 8, "ETOPO", 3600, 4800],
    [[75, -20], 8, "ETOPO", 4200, 5000],
    [[-122.025, 36.78], 12, "Monterey", 900, 1100],
    [[-122.025, 36.78], 15, "Monterey", 900, 1100],
  ]) {
    const start = requested.length;
    await page.evaluate(
      ({ center, zoom }) => chartUnderTest.jumpTo({ center, zoom }),
      { center, zoom },
    );
    const status = page.locator("#field-chart-status");
    await expect(status).toContainText(source, { timeout: 25000 });
    const depth = Number(
      (await status.textContent())
        .match(/([\d,]+) m below/)[1]
        .replaceAll(",", ""),
    );
    expect(depth).toBeGreaterThan(min);
    expect(depth).toBeLessThan(max);
    // The local paper/sea/transparent fallback is never blue at this intensity.
    await expect
      .poll(
        async () => {
          const [r, g, b] = await gpuPixel(page);
          return r < 100 && b > g && g > r;
        },
        { timeout: 20000 },
      )
      .toBe(true);
    if (center[0] === -13.94) {
      expect(requested.slice(start).some((url) => url.includes("/exportImage?"))).toBe(true);
      expect(requested.slice(start).some((url) => url.includes("/tiles/osm-vector/11/"))).toBe(true);
      await expect(status).toContainText("below EGM2008");
    }
  }
  await page.evaluate(() => chartUnderTest.jumpTo({ center: [-13.94, 28.805], zoom: 13 }));
  await expect(page.locator("#field-chart-status")).toContainText("beyond mapped detail", { timeout: 25000 });
  expect(requested.some((url) => /\/chart\/fuerteventura\./.test(url))).toBe(false);
});
