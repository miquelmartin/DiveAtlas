import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";
import { mockCloud } from "./cloud-api.js";

const retired = ["/chart/fuerteventura.json", "/chart/fuerteventura.f32", "/src/field-region.js"];
const priorShell = ["/index.html", "/src/field-depth-layer.js", "/src/field-bathymetry.js", "/src/field-cartography.js"];
const oldWorker = `
  self.addEventListener("install", e => e.waitUntil(caches.open("diveatlas-shell-v56")
    .then(cache => Promise.all(${JSON.stringify(priorShell)}.map(url => cache.put(url, new Response(
      url === "/index.html" ? '<input id="field-fit-depths" type="checkbox">' : "/* previous contour renderer */")))))));
  self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
`;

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
      res.writeHead(status, headers).end(body);
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const origin = `http://127.0.0.1:${server.address().port}`;
      const api = await mockCloud(page);
      api.session = { status: "unauthenticated", user: null, csrfToken: null };
      if (upgrade) {
        await page.goto(`${origin}/chart/README.md`);
        await page.evaluate(async () => {
          await navigator.serviceWorker.register("/sw.js");
          await navigator.serviceWorker.ready;
          const { CloudCache } = await import("/src/cloud-cache.js");
          const cache = new CloudCache(), user = { id: "fixture" };
          await cache.write({ user, revision: "fixture-revision" }, await cache.bind(user.id));
          const { publicChartCache } = await import("/src/public-chart-cache.js");
          await publicChartCache.write("public-fixture", Uint8Array.of(42).buffer, 0, Date.now());
          await caches.open("unrelated-cache");
        });
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        expect(await page.evaluate(async () => (await (await caches.open("diveatlas-shell-v56")).keys())
          .map(r => new URL(r.url).pathname).sort())).toEqual([...priorShell].sort());
        legacy = false;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await expect.poll(() => page.evaluate(() => caches.has("diveatlas-shell-v56"))).toBe(false);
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
      await expect(page.getByRole("switch", { name: "Fit depth range to view" })).toBeChecked();
      await expect(page.locator("#field-depth-window")).toHaveText("No visible depths");
      await expect(page.getByRole("slider", { name: "Deep colour limit" })).toBeDisabled();
      await expect(page.getByRole("slider", { name: "Shallow colour limit" })).toBeVisible();
      await expect(page.getByRole("switch", { name: "Contour lines" })).not.toBeChecked();
      await expect(page.getByRole("switch", { name: "Undersea landmarks" })).not.toBeChecked();
      await expect(page.getByRole("switch", { name: "Wreck dives" })).not.toBeChecked();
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
