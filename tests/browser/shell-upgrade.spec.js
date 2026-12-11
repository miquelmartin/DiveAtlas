import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";
import { mockCloud } from "./cloud-api.js";
import { bathymetryGrids, numericTileURL } from "../../src/field-bathymetry.js";
import { numeric, oceanTile } from "../fixtures/ocean-grid.js";

const retired = ["/chart/fuerteventura.json", "/chart/fuerteventura.f32", "/src/field-region.js"];
const priorShell = ["/index.html", "/src/field-depth-layer.js", "/src/field-bathymetry.js", "/src/field-cartography.js"];
const oldWorker = `
  self.addEventListener("install", e => e.waitUntil(caches.open("diveatlas-shell-v64")
    .then(cache => Promise.all(${JSON.stringify(priorShell)}.map(url => cache.put(url, new Response(
      url === "/index.html" ? '<input id="field-fit-depths" type="checkbox" checked>' : "/* previous contour renderer */")))))));
  self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
`;

function v64Coast() {
  const key = "9/256/255", grid = bathymetryGrids[0], data = numeric(-37);
  const values = new Float32Array(data,0,65536);
  for (let y=0;y<256;y++) values.fill(2,y*256+128,(y+1)*256);
  const noaa = "https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer";
  const vector = `https://tiles.versatiles.org/tiles/osm-vector/${key}`;
  const catalog = bathymetryGrids.map((g,i)=>({attributes:{Name:g.name,OBJECTID:i+1,LowPS:g.arcsec/3600}}));
  // These are the previous shell's raw byte recipes, not renderer output.
  return {
    urls: [vector,numericTileURL(1,{z:9,x:256,y:255})],
    entries: [
      [`catalog-v1:${noaa}:${JSON.stringify(bathymetryGrids.map(g=>[g.name,g.arcsec,g.datum]))}`, Buffer.from(JSON.stringify({features:catalog}))],
      [`shortbread-v1:${vector}`, Buffer.from(oceanTile(2062))],
      [`noaa-bip256-nearest-3857-v1:${noaa}:${grid.name}:${grid.arcsec}:${grid.datum}:1/${key}`, Buffer.from(data)],
    ].map(([k,b])=>[k,b.toString("base64")]),
  };
}

for (const upgrade of [false, true]) {
  test(`${upgrade ? "upgrading an installed" : "installing a cold guest"} shell keeps only the world overview`, async ({ page, context }) => {
    let legacy = upgrade, offline = false;
    const requests = [];
    const server = createServer(async (req, res) => {
      requests.push(new URL(req.url, "http://localhost").pathname);
      if (offline) return res.writeHead(503).end();
      if (req.url === "/sw.js" && legacy)
        return res.setHeader("Content-Type", "text/javascript").end(oldWorker);
      const { status, headers, body } = await serveStatic(
        { method: req.method, url: new URL(req.url, "http://localhost").href }, process.cwd(),
      );
      res.writeHead(status, headers).end(upgrade && req.url === "/src/field-cartography.js" ?
        body.toString().replace("  return map;","  return window.upgradedChart = map;") : body);
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const origin = `http://127.0.0.1:${server.address().port}`;
      const api = await mockCloud(page);
      api.session = { status: "unauthenticated", user: null, csrfToken: null };
      const coast = upgrade ? v64Coast() : null, downloads = [];
      if (upgrade) {
        await page.setViewportSize({width:320,height:280});
        page.on("request",r=>{if(coast.urls.includes(r.url())) downloads.push(r.url());});
        await page.goto(`${origin}/chart/README.md`);
        await page.evaluate(async entries => {
          await navigator.serviceWorker.register("/sw.js");
          await navigator.serviceWorker.ready;
          const { CloudCache } = await import("/src/cloud-cache.js");
          const cache = new CloudCache(), user = { id: "fixture" };
          await cache.write({ user, revision: "fixture-revision" }, await cache.bind(user.id));
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          for (const [k,v] of entries) await publicChartCache.write(k,Uint8Array.fromBase64(v).buffer,0,Date.now());
          await publicChartCache.write("public-fixture", Uint8Array.of(42).buffer, 0, Date.now());
          await caches.open("unrelated-cache");
        },coast.entries);
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        expect(await page.evaluate(async () => (await (await caches.open("diveatlas-shell-v64")).keys())
          .map(r => new URL(r.url).pathname).sort())).toEqual([...priorShell].sort());
        legacy = false;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await expect.poll(() => page.evaluate(() => caches.has("diveatlas-shell-v64"))).toBe(false);
        expect(await page.evaluate(async () => {
          const { CloudCache } = await import("/src/cloud-cache.js");
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          const tile = await publicChartCache.read("public-fixture", b => new Uint8Array(b)[0]);
          return [await caches.has("unrelated-cache"), (await new CloudCache().read())?.revision, tile.value];
        })).toEqual([true, "fixture-revision", 42]);
      }
      await page.goto(origin);
      await expect(page.locator("#field-notice")).toHaveText("Sign in with Microsoft");
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      const assets = await page.evaluate(async () => {
        const [shell] = (await caches.keys()).filter(k => k.startsWith("diveatlas-shell-"));
        return (await (await caches.open(shell)).keys()).map(r => new URL(r.url).pathname);
      });
      expect(assets.filter(p => p.startsWith("/chart/"))).toEqual(["/chart/world-land.json"]);
      expect(assets).toContain("/src/public-chart-cache.js");
      expect(assets).toEqual(expect.arrayContaining(["/src/field-depth-band.js", "/src/field-contours.js", "/src/field-contour-worker.js"]));
      expect(assets.filter(p => retired.includes(p))).toEqual([]);
      expect(requests.filter(p => retired.includes(p))).toEqual([]);
      if (upgrade) {
        await page.waitForFunction(()=>window.upgradedChart?.getLayer("field-bathymetry"));
        await page.getByRole("button",{name:"Layers",exact:true}).click();
        const fit=page.getByRole("switch",{name:"Fit to view",exact:true});
        await expect(fit).not.toBeChecked();
        await fit.check();
        await page.keyboard.press("Escape");
        await page.evaluate(()=>{upgradedChart.jumpTo({zoom:9.4,center:[
          (256+128.1/256)*360/512-180, Math.atan(Math.sinh(Math.PI*(1-2*255.5/512)))*180/Math.PI,
        ]});});
        await expect(page.locator("#field-chart-status")).toHaveText("No submerged grid value at centre");
        await expect.poll(()=>page.evaluate(()=>new Promise(resolve=>{
          upgradedChart.once("render",()=>{
            const gl=upgradedChart.getCanvas().getContext("webgl2"), rgba=new Uint8Array(4);
            gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
            resolve([...rgba]);
          });
          upgradedChart.triggerRepaint();
        }))).toEqual([225,239,218,255]); // painted from the adjacent cached 37 m cell
        expect(downloads).toEqual([]);
        await page.locator("#field-settings").click();
        await page.locator("#field-go-maintenance").click();
        await page.getByRole("button", { name: "Clear saved map tiles" }).click();
        await expect(page.locator("#public-chart-status")).toContainText("Saved map tiles cleared");
        expect(await page.evaluate(async () => {
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          return (await publicChartCache.read("public-fixture", b => b.byteLength)).value;
        })).toBeUndefined();
        expect(api.writes).toBe(0);
      }
      // Check the installed shell, not the browser's regular HTTP cache.
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      offline = true;
      await context.setOffline(true);
      const world = page.waitForResponse(r => r.url() === `${origin}/chart/world-land.json`);
      await page.reload();
      expect((await world).fromServiceWorker()).toBe(true);
      await page.getByRole("button", { name: "Layers", exact: true }).click();
      await expect(page.getByRole("switch", { name: "Fit to view" })).not.toBeChecked();
      await expect(page.locator("#field-depth-window")).toHaveText("0 – 12,000 m");
      await expect(page.getByRole("slider", { name: "Deep colour limit" })).toBeEnabled();
      await expect(page.getByRole("slider", { name: "Shallow colour limit" })).toBeVisible();
      await expect(page.getByRole("switch", { name: "Contour lines" })).not.toBeChecked();
      await expect(page.getByRole("switch", { name: "Undersea landmarks" })).not.toBeChecked();
      await expect(page.getByRole("switch", { name: "Wrecks", exact: true })).not.toBeChecked();
      expect(requests.some(p => p.startsWith("/chart/wreck-dives/"))).toBe(false);
      expect(requests).not.toContain("/chart/undersea-landmarks.json");
      expect(requests.some(p => p.startsWith("/chart/obstructions/"))).toBe(false);
      await expect(page.locator("#field-exaggerate")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.locator("#field-chart-warning")).toHaveText("Offline · world overview only");
      await expect(page.locator("#field-chart-warning")).toBeVisible();
      await expect(page.locator("#field-reticle")).toBeHidden();
      await expect.poll(async () => {
        const canvas = page.locator("#field-map .maplibregl-canvas");
        const png = await canvas.screenshot();
        return page.evaluate(async (data) => {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: "image/png" }));
          const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
          ctx.drawImage(bitmap, 0, 0);
          const { data: pixels } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
          bitmap.close();
          let land = 0;
          for (let i = 0; i < pixels.length; i += 4)
            if (pixels[i] === 238 && pixels[i + 1] === 230 && pixels[i + 2] === 205) land++;
          return land;
        }, png.toString("base64"));
      }).toBeGreaterThan(1000);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
