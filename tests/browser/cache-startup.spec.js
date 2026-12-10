import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { mockCloud } from "./cloud-api.js";

test.use({ serviceWorkers: "block" });

function addDive(backup, id) {
  const { dives, mappings, profiles } = backup.data;
  dives.push({ id, number: dives.length + 1, mappingKey: id, site: id, location: "Fixture", contentHash: id, computer: {}, decompression: {} });
  mappings.push({ key: id, site: id, location: "Fixture", latitude: 28, longitude: -14 + dives.length / 1000, confidence: "Exact", country: "Spain" });
  profiles.push({ diveId: id, samples: [] });
}

test("cached dive flag paints before delayed verification, then reconciles the changed library", async ({ page }) => {
  const api = await mockCloud(page);
  addDive(api.backup, "cached");
  api.revision = '"r1"';
  await page.goto("/");
  await expect(page.getByRole("button", { name: "cached, 1 dive", exact: true })).toBeInViewport();
  addDive(api.backup, "new");
  api.revision = '"r2"';
  await page.route(/\/api\/(session|library)$/, async route => {
    await delay(1200);
    await route.fallback();
  });
  await page.addInitScript(() => {
    window.startup = {};
    function frame() {
      const notice = document.getElementById("field-notice");
      if (notice && !notice.hidden && /checking|confirming|verifying/i.test(notice.textContent)) window.startup.loginPlaceholder = true;
      for (const [id, label] of [["cached", "cached, 1 dive"], ["summary", "2 sites, 2 dives"]]) {
        const box = document.querySelector(`.field-pin[aria-label="${label}"]`)?.getBoundingClientRect();
        if (box?.width && box.height && box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight)
          window.startup[id] ??= Math.round(performance.now());
      }
      if (!window.startup.summary) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  await page.reload();
  await page.waitForFunction(() => window.startup?.summary);
  const times = await page.evaluate(() => ({
    ...window.startup,
    session: Math.round(performance.getEntriesByName(`${location.origin}/api/session`)[0].responseEnd),
    library: Math.round(performance.getEntriesByName(`${location.origin}/api/library`)[0].responseEnd),
  }));
  console.log("Warm reload, ms from navigation (1200 ms delay per API):", times);
  expect(times.cached).toBeLessThan(times.session);
  expect(times.summary).toBeGreaterThanOrEqual(times.library);
  expect(times.loginPlaceholder).toBeUndefined();
});

test("reconciliation keeps a selected cached dive and the user's camera", async ({ page }) => {
  const module = await readFile("src/field-cartography.js", "utf8");
  await page.route("**/src/field-cartography.js", route => route.fulfill({
    contentType: "text/javascript", body: module.replace("return map;", "return window.chartUnderTest = map;"),
  }));
  const api = await mockCloud(page);
  addDive(api.backup, "cached");
  api.revision = '"r1"';
  await page.goto("/");
  const cached = page.getByRole("button", { name: "cached, 1 dive", exact: true });
  await expect(cached).toBeInViewport();

  const session = Promise.withResolvers(), library = Promise.withResolvers();
  await page.route("**/api/session", async route => { await session.promise; await route.fallback(); });
  let conditional;
  await page.route("**/api/library", async route => {
    conditional = route.request().headers()["if-none-match"];
    await library.promise;
    await route.fallback();
  });
  addDive(api.backup, "new");
  api.revision = '"r2"';
  try {
    await page.reload();
    await expect(cached).toBeInViewport();
    await expect(page.locator("#field-notice")).toBeHidden();
    await expect(page.locator("#sign-in")).toBeHidden();
    await expect(page.locator("#account-status")).not.toContainText("Test Diver");
    await expect(page.locator("#owner-access")).toBeHidden();
    await expect(page.locator("#dive-files")).toBeDisabled();
    await cached.click();
    await page.locator('[data-dive="cached"]').check();
    await page.evaluate(() => chartUnderTest.jumpTo({ center: [-14.015, 28.01], zoom: 9 }));
    session.resolve();
    await expect.poll(() => conditional).toBe('"r1"');
    await expect(page.locator("#dive-files")).toBeDisabled();
    library.resolve();
    const summary = page.getByRole("button", { name: "2 sites, 2 dives", exact: true });
    await expect(summary).toBeInViewport();
    await expect(summary).toHaveAccessibleDescription(/Contains selected dives/);
    await expect(page.locator('[data-dive="cached"]')).toBeChecked();
    expect(await page.evaluate(() => chartUnderTest.getZoom())).toBeCloseTo(9);
    expect(await page.evaluate(() => chartUnderTest.getCenter().lng)).toBeCloseTo(-14.015, 4);
    await expect(page.locator("#dive-files")).toBeEnabled();
    await summary.press("Enter");
    const sites = page.getByRole("dialog", { name: "Sites at this flag" });
    await expect(sites.getByRole("button", { name: "new 1 dive" })).toBeVisible();
    await expect(sites.getByRole("button", { name: "cached 1 dive" })).toBeVisible();
  } finally { session.resolve(); library.resolve(); }
});

test("unchanged revision does not replace the flag or rewrite the saved snapshot", async ({ page }) => {
  const api = await mockCloud(page);
  api.revision = '"same"';
  addDive(api.backup, "cached");
  await page.goto("/");
  const pin = page.getByRole("button", { name: "cached, 1 dive", exact: true });
  await expect(pin).toBeInViewport();
  const savedAt = () => page.evaluate(async () => {
    const { CloudCache } = await import("/src/cloud-cache.js");
    const cache = new CloudCache();
    try { return (await cache.read()).cachedAt; } finally { (await cache.connection).close(); }
  });
  const saved = await savedAt();
  const gate = Promise.withResolvers();
  await page.route("**/api/library", async route => {
    await gate.promise;
    expect(route.request().headers()["if-none-match"]).toBe('"same"');
    await route.fulfill({ status: 304, headers: { etag: '"same"', "cache-control": "no-store" } });
  });
  try {
    await page.reload();
    await expect(pin).toBeInViewport();
    await pin.evaluate(el => { window.initialPin = el; });
    gate.resolve();
    await expect(page.locator("#dive-files")).toBeEnabled();
    expect(await pin.evaluate(el => window.initialPin === el)).toBe(true);
    expect(await savedAt()).toBe(saved);
  } finally { gate.resolve(); }
});
