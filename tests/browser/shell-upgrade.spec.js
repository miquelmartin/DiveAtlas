import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";
import { mockCloud } from "./cloud-api.js";
import { bathymetryGrids, numericTileURL, tileAt } from "../../src/field-bathymetry.js";
import { numeric, oceanTile, vectorLayer } from "../fixtures/ocean-grid.js";

const retiredDashboard = ["/src/map.js", "/src/profile-chart.js", "/vendor/leaflet.js", "/vendor/leaflet.markercluster.js", "/images/welcome-dashboard.jpg"];
const retired = [...retiredDashboard, "/chart/fuerteventura.json", "/chart/fuerteventura.f32", "/src/field-region.js", "/src/field-facilities.js"];
const priorShell = [...retiredDashboard, "/index.html", "/src/field-depth-layer.js", "/src/field-bathymetry.js", "/src/field-cartography.js", "/src/field-facilities.js"];
const oldWorker = `
  self.addEventListener("install", e => e.waitUntil(caches.open("diveatlas-shell-v94")
    .then(cache => Promise.all(${JSON.stringify(priorShell)}.map(url => cache.put(url, new Response(
      url === "/index.html" ? '<input id="field-centres" type="checkbox"><input id="field-access" type="checkbox">' : "/* previous shell module */")))))));
  self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
`;

test("an open depth-only tab can start its contour worker after the shell upgrades", async ({page}) => {
  await page.goto("/sw.js");
  const result = await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    const worker = new Worker("/src/field-contour-worker.js", {type:"module"});
    try {
      const samples = new Float32Array(256*256*2), sources = new Uint8Array(256*256);
      for (const y of [71,72]) for (const x of [69,70]) {
        const i = y*256+x;
        sources[i] = 1;
        samples.set([x === 69 ? 200 : 300, 1],i*2);
      }
      const keys = Array(9);
      keys[4] = 1;
      const reply = new Promise((resolve,reject) => {
        worker.onmessage = ({data}) => resolve(data);
        worker.onerror = event => reject(new Error(event.message));
      });
      worker.postMessage({z:8,keys,inputs:[{generation:1,samples,sources,gridIds:new Set([1])}]});
      const {segments,labels} = await reply;
      return {spans:segments.length/8,levels:labels.map(l=>l.level)};
    } finally {
      worker.terminate();
    }
  });
  expect(result).toEqual({spans:1,levels:[250]});
});

function cachedCoast() {
  const key = "9/256/255", grid = bathymetryGrids[0], data = numeric(-37);
  const values = new Float32Array(data,0,65536);
  for (let y=0;y<256;y++) values.fill(2,y*256+128,(y+1)*256);
  const noaa = "https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer";
  const vector = `https://tiles.versatiles.org/tiles/osm-vector/${key}`;
  const lake = tileAt(-81.3,42.2,9), lakeKey = `${lake.z}/${lake.x}/${lake.y}`;
  const lakeVector = `https://tiles.versatiles.org/tiles/osm-vector/${lakeKey}`;
  const numericKey = `noaa-bip256-nearest-3857-v1:${noaa}:${grid.name}:${grid.arcsec}:${grid.datum}:1/`;
  const catalog = bathymetryGrids.map((g,i)=>({attributes:{Name:g.name,OBJECTID:i+1,LowPS:g.arcsec/3600}}));
  // These are the previous shell's raw byte recipes, not renderer output.
  return {
    catalog,
    urls: [vector,numericTileURL(1,{z:9,x:256,y:255}),lakeVector,numericTileURL(1,lake)],
    entries: [
      [`catalog-v1:${noaa}:${JSON.stringify(bathymetryGrids.map(g=>[g.name,g.arcsec,g.datum]))}`, Buffer.from(JSON.stringify({features:catalog}))],
      [`shortbread-v1:${vector}`, Buffer.from(oceanTile(2062))],
      [numericKey+key, Buffer.from(data)],
      [`shortbread-v1:${lakeVector}`, Buffer.from(vectorLayer("water_polygons",[
        {id:40399003,kind:"water",rings:[[[-16,-16],[4112,-16],[4112,4112],[-16,4112]]]},
      ]))],
      [numericKey+lakeKey, Buffer.from(numeric(152))],
    ].map(([k,b])=>[k,b.toString("base64")]),
  };
}

for (const upgrade of [false, true]) {
  test(`${upgrade ? "upgrading an installed" : "installing a cold guest"} shell keeps public assets but locks the offline guest map`, async ({ page, context }) => {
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
      if (!upgrade) api.session = { status: "unauthenticated", user: null, csrfToken: null };
      const coast = upgrade ? cachedCoast() : null, downloads = [];
      if (upgrade) {
        // The opening inland centre may refresh the catalog before we visit the saved coast.
        await page.route("**/ImageServer/query?*", r => r.fulfill({ json: { features: coast.catalog } }));
        await page.setViewportSize({width:320,height:280});
        page.on("request",r=>{if(coast.urls.includes(r.url())) downloads.push(r.url());});
        await page.goto(`${origin}/chart/README.md`);
        await page.evaluate(async entries => {
          await navigator.serviceWorker.register("/sw.js");
          await navigator.serviceWorker.ready;
          localStorage.setItem("diveatlas-layer-centres", "on");
          localStorage.setItem("diveatlas-layer-access", "on");
          const { CloudCache } = await import("/src/cloud-cache.js");
          const cache = new CloudCache(), user = { id: "fixture" };
          await cache.write({ user, revision: "fixture-revision" }, await cache.bind(user.id));
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          for (const [k,v] of entries) await publicChartCache.write(k,Uint8Array.fromBase64(v).buffer,0,Date.now());
          await publicChartCache.write("public-fixture", Uint8Array.of(42).buffer, 0, Date.now());
          await caches.open("unrelated-cache");
        },coast.entries);
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        expect(await page.evaluate(async () => (await (await caches.open("diveatlas-shell-v94")).keys())
          .map(r => new URL(r.url).pathname).sort())).toEqual([...priorShell].sort());
        legacy = false;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await expect.poll(() => page.evaluate(() => caches.has("diveatlas-shell-v94"))).toBe(false);
        expect(await page.evaluate(async () => {
          const { CloudCache } = await import("/src/cloud-cache.js");
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          const tile = await publicChartCache.read("public-fixture", b => new Uint8Array(b)[0]);
          return [await caches.has("unrelated-cache"), (await new CloudCache().read())?.revision, tile.value];
        })).toEqual([true, "fixture-revision", 42]);
      }
      await page.goto(origin);
      if (!upgrade) await expect(page.locator("#field-gate-login")).toBeVisible();
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      const assets = await page.evaluate(async () => {
        const [shell] = (await caches.keys()).filter(k => k.startsWith("diveatlas-shell-"));
        return (await (await caches.open(shell)).keys()).map(r => new URL(r.url).pathname);
      });
      expect(assets.filter(p => p.startsWith("/chart/"))).toEqual([]);
      if (!upgrade) expect(requests.some(p => p.startsWith("/chart/"))).toBe(false);
      expect(assets).toContain("/src/public-chart-cache.js");
      expect(assets).toEqual(expect.arrayContaining(["/src/field-profile.js", "/src/statistics-chart.js", "/src/view-model.js"]));
      expect(assets).toEqual(expect.arrayContaining(["/src/field-depth-band.js", "/src/field-contours.js",
        "/src/field-contour-worker.js", "/src/field-hillshade.js", "/src/field-imagery.js", "/src/field-chart-tiles.js", "/src/field-regional.js", "/src/field-extrema.js",
        "/src/field-geology.js", "/src/field-earthquakes.js", "/src/field-sst.js", "/src/field-sst-normals.js",
        "/src/field-sst-calendar.js", "/src/field-sst-history.js", "/src/field-sst-locator.js"]));
      expect(assets.filter(p => retired.includes(p))).toEqual([]);
      expect(requests.filter(p => retired.includes(p))).toEqual([]);
      await expect(page.locator("#field-access, #field-centres, a[href*='dive-facilities']")).toHaveCount(0);
      if (upgrade) {
        await page.waitForFunction(()=>window.upgradedChart?.getLayer("field-bathymetry"));
        await expect(page.getByRole("button",{name:"My location"})).toBeVisible();
        await expect(page.getByRole("button",{name:"Fit mapped dives"})).toBeVisible();
        await expect(page.locator(".field-location-dot")).toHaveCount(0);
        await page.getByRole("button",{name:"Layers",exact:true}).click();
        await page.locator("#field-land").click();
        for (const name of ["Roads", "Rivers", "Contour lines", "Hillshading", "Ferry routes", "Highest & lowest", "Mountain names"])
          await expect(page.getByRole("switch", { name, exact: true })).toBeVisible();
        await page.locator("#field-sea").click();
        for (const name of ["Wrecks", "Undersea landmarks"])
          await expect(page.getByRole("switch", { name, exact: true })).toBeVisible();
        await page.locator("#field-colours").click();
        const fit=page.getByRole("switch",{name:"Fit to view",exact:true});
        await expect(fit).not.toBeChecked();
        await fit.check();
        await page.keyboard.press("Escape");
        await page.evaluate(()=>{upgradedChart.jumpTo({zoom:9.4,center:[
          (256+128.1/256)*360/512-180, Math.atan(Math.sinh(Math.PI*(1-2*255.5/512)))*180/Math.PI,
        ]});});
        await expect(page.locator("#field-chart-status")).toHaveText("No matching grid value at centre");
        await expect.poll(()=>page.evaluate(()=>new Promise(resolve=>{
          upgradedChart.once("render",()=>{
            const gl=upgradedChart.getCanvas().getContext("webgl2"), rgba=new Uint8Array(4);
            gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
            resolve([...rgba]);
          });
          upgradedChart.triggerRepaint();
        }))).toEqual([225,239,218,255]); // painted from the adjacent cached 37 m cell
        await page.evaluate(()=>{upgradedChart.panBy([20,0],{animate:false});});
        await expect(page.locator("#field-sounding")).toHaveText("≈+2 m");
        await page.evaluate(()=>{upgradedChart.panBy([-40,0],{animate:false});});
        await expect(page.locator("#field-sounding")).toHaveText("≈−37 m");
        await page.evaluate(()=>{upgradedChart.jumpTo({zoom:9,center:[-81.3,42.2]});});
        await expect(page.locator("#field-sounding")).toHaveText("≈−21 m");
        await expect(page.locator("#field-chart-status")).toContainText("below Lake Erie reference surface");
        await expect.poll(()=>page.evaluate(()=>upgradedChart.getLayer("field-bathymetry")
          .implementation.depthAt(-81.3,42.2))).toBe(21);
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
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await page.locator("#field-account").click();
        await page.locator("#sign-out").click();
        await expect(page.locator("#account-status")).toHaveText("Not signed in");
      }
      // Check the installed shell, not the browser's regular HTTP cache.
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      offline = true;
      api.offline = true;
      await context.setOffline(true);
      expect((await page.reload()).fromServiceWorker()).toBe(true);
      await expect(page.locator("#field-gate")).toContainText("Map unavailable offline");
      await expect(page.locator("#field-map canvas")).toHaveCount(0);
      await expect(page.locator("#field-layers")).toBeHidden();
      expect(requests.some(p => p.startsWith("/chart/wreck-dives/"))).toBe(false);
      expect(requests.some(p => p.startsWith("/chart/ferry-routes/"))).toBe(false);
      expect(requests.some(p => p.startsWith("/chart/mountain-names/"))).toBe(false);
      expect(requests.some(p => p.startsWith("/chart/dive-facilities/"))).toBe(false);
      expect(requests).not.toContain("/chart/undersea-landmarks.json");
      expect(requests.some(p => p.startsWith("/chart/obstructions/"))).toBe(false);
      await expect(page.locator("#field-exaggerate")).toHaveCount(0);
      await expect(page.locator("#field-reticle")).toBeHidden();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
