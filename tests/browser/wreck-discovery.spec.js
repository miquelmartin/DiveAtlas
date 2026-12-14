import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mockCloud } from "./cloud-api.js";

test.use({ serviceWorkers: "block" });

test("regional wreck discovery renders the passenger liner, hull and associated entry once each", async ({ page }, info) => {
  const dir = info.outputPath("discovery-fixture");
  execFileSync("python", ["tests/fixtures/build-wreck-discovery.py", dir]);
  execFileSync(process.execPath, ["scripts/build-wreck-groups.mjs", dir]);
  const json = async path => JSON.parse(await readFile(join(dir, path), "utf8"));
  const { sites } = await json("wrecks.json");
  expect(sites).toHaveLength(3);
  expect(sites.every(site => Array.isArray(site.position))).toBe(true);
  expect(await json("selection.json")).toMatchObject({records:3,pins:3,unplottedRecords:1});
  const { cells } = await json("index.json");
  const detail = (await Promise.all(cells.points.map(cell => json(`points/${cell}.json`)))).flat();
  expect(detail.sort((a,b) => a.id.localeCompare(b.id))).toEqual(sites);
  for (const z of [2,4,6,8]) {
    const level = `groups-v1/z${z}`;
    const parts = (await Promise.all((await readdir(join(dir,level))).map(tile => json(`${level}/${tile}`)))).flat();
    expect(parts.reduce((total,row) => total+(row.count ?? 1),0)).toBe(3);
  }
  await mockCloud(page);
  await page.route("**/src/config.js", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body:(await response.text()).replace(/(export const WRECK_EDITION = )"[^"]+"/,
      '$1"test-discovery"') });
  });

  await page.route("**/src/field-cartography.js", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body:(await response.text()).replace("return map;", "return window.chartUnderTest = map;") });
  });
  await page.route("**/chart/wreck-dives/test-discovery/**", route =>
    route.fulfill({ path:join(dir,new URL(route.request().url()).pathname.split("/test-discovery/")[1]),contentType:"application/json" }));
  await page.goto("/");
  await page.waitForFunction(() => window.chartUnderTest?.loaded());
  await page.getByRole("button",{name:"Layers",exact:true}).click();
  await page.getByRole("switch",{name:"Wrecks",exact:true}).check();
  await page.keyboard.press("Escape");
  for (const [name,role] of [["Baron Gautsch","wreck-feature point"],["Fixture hull","wreck-feature point"],
                             ["Fixture proxy","wreck-linked entry point"]]) {
    const site = sites.find(row => row.name===name);
    await page.evaluate(center => chartUnderTest.jumpTo({center,zoom:15}),site.position);
    await expect.poll(() => page.evaluate(name => chartUnderTest.queryRenderedFeatures({ layers:["wreck-dive-pin"] })
      .filter(f => f.properties.name===name).length,name)).toBe(1);
    const xy = await page.evaluate(center => {
      const {x,y}=chartUnderTest.project(center); return {x,y};
    },site.position);
    await page.locator("#field-map .maplibregl-canvas").click({position:xy});
    const details=page.locator(".field-wreck-details");
    await expect(details).toContainText(`${role}. For regional discovery, not navigation`);
    await expect(details.getByRole("link",{name:"Discovery test fixture"})).toHaveAttribute("href","https://example.invalid/test-chart");
    if (name==="Baron Gautsch") await expect(details).toContainText("same OpenStreetMap object");
    await page.getByRole("button",{name:"Close popup"}).click();
  }
});

test("a wreck without a position cannot enter the chart or survive in its public tile cache", async ({page}) => {
  const key="/chart/wreck-dives/test-discovery/points/0_0.json";
  await page.route(`**${key}`,route=>route.fulfill({json:[{id:"unpositioned"}]}));
  await page.route("**/cache-fixture",route=>route.fulfill({contentType:"text/html",body:"<!doctype html><title>Cache test</title>"}));
  await page.goto("/cache-fixture");
  const result=await page.evaluate(async key => {
    const {publicChartCache:cache}=await import("/src/public-chart-cache.js");
    const {loadChartJson}=await import("/src/field-chart-tiles.js");
    const {sharedCache}=await import("/src/field-bathymetry.js");
    const {validateWreckTile}=await import("/src/field-wreck-groups.js");
    const url=new URL(key,location.origin).href;
    await cache.write(url,new TextEncoder().encode('[{"id":"old-bad-record"}]').buffer,0,Date.now());
    let error;
    try { await loadChartJson(sharedCache(1),url,new AbortController().signal,validateWreckTile); }
    catch (e) { error=e.message; }
    return {error,stillStored:(await cache.read(url,() => true)).value===true};
  },key);
  expect(result).toEqual({error:"Wreck tile contains a missing or invalid position",stillStored:false});
});
