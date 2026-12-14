import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { serveStatic } from "../server/static.js";
import { mockCloud } from "../tests/browser/cloud-api.js";

const root = resolve("dist-functions-review/public");
const {edition} = JSON.parse(await readFile(new URL("./evidence/visitor-products-edition.json",import.meta.url)));
const {sites} = JSON.parse(await readFile(resolve(root,`chart/wreck-dives/${edition}/wrecks.json`)));
const server = createServer(async (req,res) => {
  const {status,headers,body} = await serveStatic({method:req.method,url:new URL(req.url,"http://localhost").href},root);
  res.writeHead(status,headers).end(body);
}).listen(0,"127.0.0.1");
await once(server,"listening");
let browser;
try {
  const origin=`http://127.0.0.1:${server.address().port}`;
  const {stdout}=await promisify(execFile)(process.execPath,["scripts/verify-wreck-release.mjs",origin,"--review-wrecks"]);
  console.log(stdout.trim());
  browser=await chromium.launch();
  const page=await browser.newPage({serviceWorkers:"block",viewport:{width:1100,height:760}});
  await mockCloud(page);
  const editions=new Set();
  page.on("request",r=>{
    const match=new URL(r.url()).pathname.match(/\/chart\/wreck-dives\/([^/]+)\//);
    if (match) editions.add(match[1]);
  });
  await page.route("**/src/field-cartography.js",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace("return map;","return window.chartUnderTest = map;")});
  });
  await page.goto(origin);
  await page.waitForFunction(()=>window.chartUnderTest?.loaded());
  await page.getByRole("button",{name:"Layers",exact:true}).click();
  await page.getByRole("switch",{name:"Wrecks",exact:true}).check();
  await page.keyboard.press("Escape");
  const liner=sites.filter(s=>s.name==="Baron Gautsch");
  assert.equal(liner.length,1);
  for (const site of [liner[0],sites.find(s=>s.locationRole==="wreck-linked mooring")]) {
    assert.ok(site);
    await page.evaluate(center=>chartUnderTest.jumpTo({center,zoom:16}),site.position);
    await expect.poll(()=>page.evaluate(n=>chartUnderTest.queryRenderedFeatures({layers:["wreck-dive-pin"]})
      .filter(f=>f.properties.name===n).length,site.name)).toBe(1);
    const xy=await page.evaluate(center=>{const {x,y}=chartUnderTest.project(center);return {x,y};},site.position);
    await page.locator("#field-map .maplibregl-canvas").click({position:xy});
    const details=page.locator(".field-wreck-details");
    await expect(details).toContainText(`${site.locationRole}. For regional discovery, not navigation`);
    await expect(details).toContainText(site.sources.find(r=>r.id===site.positionSource).publisher);
    await page.getByRole("button",{name:"Close popup"}).click();
  }
  assert.deepEqual([...editions],[edition]);
  console.log("Packaged chart rendered Baron Gautsch and a source-linked mooring once each with the correct role and publisher.");
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
