import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";
import { mockCloud } from "./cloud-api.js";

const release = "/chart/dive-facilities/v1-20261212/";
const go = (page, center, zoom) => page.evaluate(([center, zoom]) => {
  window.chartUnderTest.jumpTo({ center, zoom });
}, [center, zoom]);

test("regional facilities load independently, cancel on disable, and survive an offline revisit", async ({ page, context }) => {
  const transfers = [], errors = [], delayed = Promise.withResolvers();
  const cape = [18.429, -34.189], gozo = [14.236, 36.074];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const { status, headers, body } = await serveStatic({ method: req.method, url: url.href }, process.cwd());
    if (url.pathname.startsWith(release)) {
      const key = url.pathname.slice(release.length);
      transfers.push({ key, cookie: req.headers.cookie, referer: req.headers.referer });
      if (key === "access/97_63.json") await delayed.promise;
    }
    res.writeHead(status, headers).end(url.pathname === "/src/field-cartography.js"
      ? body.toString().replace("return map;", "return window.chartUnderTest = map;") : body);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    await mockCloud(page);
    await context.addCookies([{ name: "test-account-only", value: "private", url: origin }]);
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(origin);
    await page.waitForFunction(() => window.chartUnderTest?.loaded() && navigator.serviceWorker.controller);
    const layers = page.getByRole("button", { name: "Layers", exact: true });
    const centre = page.getByRole("switch", { name: "Dive centres" });
    const access = page.getByRole("switch", { name: "Shore entries & boat departures" });
    const marker = name => page.getByRole("button", { name, exact: true });
    const pisces = marker("Dive centre: Pisces Divers");
    const shore = marker("Shore entry: Long Beach, Simon's Town");
    const boat = marker("Boat departure / launch: Simon's Town Jetty");
    const ramp = marker("Boat departure / launch: False Bay Yacht Club slipway");
    const info = page.locator(".field-facility-details");
    const keys = () => transfers.map(t => t.key);

    await layers.click();
    await expect(centre).not.toBeChecked();
    await expect(access).not.toBeChecked();
    await go(page, cape, 14);
    expect(keys()).toEqual([]);
    await go(page, [0, 0], 1);
    await centre.check();
    await access.check();
    await expect(page.locator(".field-facility")).toHaveCount(0);
    await access.uncheck();
    expect(keys()).toEqual([]);

    await go(page, cape, 15);
    await expect(pisces).toBeVisible();
    expect(keys()).toEqual(["centres/index.json", "centres/99_27.json"]);
    await expect(shore).toHaveCount(0);
    await pisces.click();
    await expect(info.getByRole("heading")).toHaveText("Pisces Divers");
    await expect(info.getByRole("link", { name: "Listed website" })).toHaveAttribute("href", "https://piscesdivers.co.za/facilities/");
    await expect(info).toContainText("air and nitrox fills");
    await layers.click();
    await access.check();
    await expect(boat).toBeVisible();
    await centre.uncheck();
    await expect(pisces).toHaveCount(0);
    await expect(info).toHaveCount(0);
    expect(keys().slice(2)).toEqual(["access/index.json", "access/99_27.json"]);
    await shore.focus();
    await page.keyboard.press("Enter");
    await expect(info).toContainText("Marine protected area dive permit required");
    await expect(info.getByRole("link", { name: "Wikivoyage" })).toHaveAttribute("href", /5346737$/);
    await page.getByRole("button", { name: "Close popup" }).click();
    await boat.click();
    await expect(info).toContainText("passenger boarding");
    await page.getByRole("button", { name: "Close popup" }).click();
    await ramp.click();
    await expect(info).toContainText("Club members' boats only");
    await go(page, gozo, 14);
    await expect.poll(keys).toContain("access/97_63.json");
    await expect(info).toHaveCount(0);
    await layers.click();
    await access.uncheck();
    delayed.resolve();
    await expect(page.locator(".field-facility")).toHaveCount(0);
    await centre.check();
    await expect(marker("Dive centre: Atlantis Diving Centre")).toBeVisible();
    await access.check();
    await expect(marker("Shore entry: Reqqa Point")).toBeVisible();
    await go(page, [0, 0], 12);
    await expect(page.locator(".field-facility")).toHaveCount(0);
    const warm = keys();
    await go(page, cape, 15);
    await expect(pisces).toBeVisible();
    await expect(boat).toBeVisible();
    expect(keys()).toEqual(warm);
    expect(transfers.some(t => t.cookie || t.referer)).toBe(false);

    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.clearBrowserCache");
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => window.chartUnderTest?.loaded());
    await go(page, cape, 15);
    await expect(shore).toBeVisible();
    await expect(pisces).toBeVisible();
    await expect(ramp).toBeVisible();
    await layers.click();
    await expect(centre).toBeChecked();
    await expect(access).toBeChecked();
    expect(keys()).toEqual(warm);
    expect(errors).toEqual([]);
  } finally {
    delayed.resolve(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
