import { expect, test } from "@playwright/test";
import { serveStatic } from "../../server/static.js";

const origin = "https://dive.miquelmartin.org";
const endpoint = "https://miquelmartin.goatcounter.com/count";
test.use({ serviceWorkers: "block" });

async function interceptPage(page) {
  const counts = [];
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin + url.pathname === endpoint) {
      counts.push(request);
      return route.abort(); // Analytics failure must not block the app or cause a retry.
    }
    if (![origin, "https://preview.example"].includes(url.origin)) return route.abort();
    if (url.pathname === "/api/session")
      return route.fulfill({ json: { status: "unauthenticated", user: null, csrfToken: null } });
    if (url.pathname === "/api/auth/callback")
      return route.fulfill({ contentType: "text/html", body: '<script src="/src/page-view.js"></script>' });
    return route.fulfill(await serveStatic({ method: request.method(), url: url.href }, process.cwd()));
  });
  return counts;
}

test("the production entry counts one fixed page without browsing or account data", async ({ page }) => {
  const counts = await interceptPage(page);
  await page.goto(`${origin}/?invite=fixture#selected-fixture`, { referer: "https://referrer.example/private" });
  await expect(page.locator("#field-gate-login")).toBeVisible();
  await expect.poll(() => counts.length).toBe(1);
  const [request] = counts, url = new URL(request.url());
  expect(request.method()).toBe("GET");
  expect(request.resourceType()).toBe("image");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    p: "/diveatlas", t: "DiveAtlas", rnd: expect.stringMatching(/^[0-9a-f-]{36}$/), b: "153",
  });
  expect(await request.headerValue("referer")).toBeNull();
  expect(await request.headerValue("cookie")).toBeNull();
  expect(request.postData()).toBeNull();
  await page.locator("#field-settings").click();
  await expect(page.locator("#field-settings-dialog")).toBeVisible();
  await page.evaluate(() => { location.hash = "other-fixture"; });
  await page.waitForLoadState("networkidle");
  expect(counts).toHaveLength(1);
});

test("existing self-exclusion and the toggle suppress the page view in both directions", async ({ page }) => {
  const counts = await interceptPage(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "webdriver", { value: false }));
  await page.goto(`${origin}/manifest.webmanifest`);
  await page.evaluate(() => localStorage.setItem("skipgc", "t"));
  await page.goto(`${origin}/`);
  expect(counts).toHaveLength(0);
  await page.goto(`${origin}/#toggle-goatcounter`);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("skipgc"))).toBeNull();
  expect(counts).toHaveLength(0);
  await page.goto(`${origin}/index.html`);
  await expect.poll(() => counts.length).toBe(1);
  expect(new URL(counts[0].url()).searchParams.has("b")).toBe(false);
  await page.goto(`${origin}/#toggle-goatcounter`);
  expect(await page.evaluate(() => localStorage.getItem("skipgc"))).toBe("t");
  await page.reload({ waitUntil: "networkidle" });
  expect(await page.evaluate(() => localStorage.getItem("skipgc"))).toBe("t");
  expect(counts).toHaveLength(1);
});

test("callbacks, previews, offline visits and unreadable opt-out settings are not counted", async ({ page, context }) => {
  const counts = await interceptPage(page);
  await page.goto(`${origin}/api/auth/callback?code=fixture`);
  await page.goto("https://preview.example/");
  await page.goto(`${origin}/manifest.webmanifest`);
  await context.setOffline(true);
  await page.goto(`${origin}/`, { waitUntil: "networkidle" });
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  await context.setOffline(false);
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      if (key === "skipgc") throw new Error("storage unavailable");
      return get.call(this, key);
    };
  });
  await page.reload({ waitUntil: "networkidle" });
  expect(counts).toHaveLength(0);
});
