import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { settingsTool } from "./settings-tools.js";
import { mockCloud, mockedUpload } from "./cloud-api.js";
import { MicrosoftAuth } from "../../server/auth.js";

const fixture = join(process.cwd(), "tests", "fixtures", "representative.uddf");

test("the shared Microsoft sign-in page submits the one-year default or the shared-device opt-out", async ({ page }) => {
  const api = await mockCloud(page);
  api.session = { status: "unauthenticated", user: null, csrfToken: null };
  const auth = new MicrosoftAuth({
    origin: "https://dive.example.test", clientId: "test", clientSecret: "test", sessionSecret: Buffer.alloc(32).toString("base64url"),
  });
  const form = await auth.handle(new Request(`${auth.origin}/api/auth/login`));
  await page.route("**/api/auth/login", route => route.request().method() === "GET"
    ? route.fulfill(form)
    : route.fulfill({ status: 204 })); // Stop at the form submission; never contact Microsoft.
  await page.goto("/");
  await page.getByRole("link", {name:"Sign in with Microsoft"}).click();
  const remember = page.getByRole("checkbox", { name: /Keep me signed in.*365 days/ });
  await expect(remember).toBeChecked();
  await expect(page.getByText(/On a shared device.*8 hours/)).toBeVisible();
  for (const body of ["remember=1", ""]) {
    if (!body) await remember.uncheck();
    const submitted = page.waitForRequest(request => request.url().endsWith("/api/auth/login") && request.method() === "POST");
    await page.getByRole("button", { name: "Continue with Microsoft" }).click();
    const request = await submitted;
    expect(await request.headerValue("origin")).toBe(new URL(page.url()).origin);
    expect(await request.headerValue("content-type")).toContain("application/x-www-form-urlencoded");
    expect(request.postData() ?? "").toBe(body);
  }
});

test("Settings bulk upload retains exact originals and distinguishes upload failures from parser failures", async ({ page }) => {
  const api = await mockCloud(page);
  api.rejectUpload = "unavailable.uddf";
  const good = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), await readFile(fixture)]);
  const bad = Buffer.from([0x3c, 0, 0xff, 0x0d, 0x0a]);
  const docs = [
    { name: "unavailable.uddf", buffer: good },
    { name: "broken.uddf", buffer: bad },
    { name: "no-dives.uddf", buffer: Buffer.from('<uddf version="3.2"/>') },
    { name: "valid.uddf", buffer: good },
  ].map((file) => ({ ...file, mimeType: "application/octet-stream" }));
  await page.goto("/");
  await settingsTool(page, "upload");
  await expect(page.locator("#dive-files")).toBeVisible();
  await page.locator("#dive-files").setInputFiles(docs);
  const results = page.locator("#dive-import-results");
  await expect(results).toContainText("4 file(s) processed");
  await expect(results).toContainText("Upload not confirmed; file was not parsed");
  await expect(results).toContainText("no dive records were found");
  expect([...api.originals.values()].map((item) => item.status)).toEqual(["processing_failed", "no_dives", "parsed"]);
  expect(api.originals.get("valid.uddf").bytes).toEqual(good);
  expect(api.originals.get("broken.uddf").bytes).toEqual(bad);
  expect(api.backup.data.imports.map((record) => record.sourceHash)).toEqual([api.originals.get("valid.uddf").sourceHash]);
  expect(api.backup.data.dives).toHaveLength(1);
  await page.locator("#dive-files").setInputFiles(docs[3]);
  await expect(results).toContainText("Exact source already imported; skipped");
  expect(api.originals.size).toBe(3);
  await settingsTool(page, "maintenance");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#clear-all-data").click();
  await expect(page.locator("#dive-count")).toHaveText("0");
  expect(api.originals.size).toBe(0);
});

test("Microsoft navigation and invite-only admission gate all mutations", async ({ page }) => {
  const api = await mockCloud(page);
  api.session = { status: "unauthenticated", user: null, csrfToken: null };
  await page.goto("/");
  await settingsTool(page, "account");
  await expect(page.locator("#sign-in")).toHaveAttribute("href", "api/auth/login");
  await expect(page.locator("#dive-files")).toBeDisabled();
  api.session = { status: "uninvited", user: { id: "new", name: "New Diver" }, csrfToken: "test-csrf" };
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#cloud-status")).toContainText("invitation from the owner");
  await expect(page.locator("#redeem-invitation")).toBeVisible();
  await expect(page.getByRole("button", { name: /Request.*approval|Approve$/ })).toHaveCount(0);
  await page.locator("#invitation-token").fill("owner-issued-token");
  await page.getByRole("button", { name: "Redeem invitation" }).click();
  await expect(page.locator("#dive-files")).toBeEnabled();
  await expect(page.locator("#redeem-invitation")).toBeHidden();
  api.session.status = "denied";
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#cloud-status")).toContainText("Access has been revoked");
  await expect(page.locator("#dive-files")).toBeDisabled();
  await expect(page.locator("#redeem-invitation")).toBeVisible();
  await page.locator("#invitation-token").fill("new-owner-issued-token");
  await page.getByRole("button", { name: "Redeem invitation" }).click();
  await expect(page.locator("#dive-files")).toBeEnabled();
});

test("verified sign-in survives unavailable access without exposing cached data or a second sign-in prompt", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await settingsTool(page, "upload");
  await page.locator("#dive-files").setInputFiles(await mockedUpload(fixture));
  await expect(page.locator("#dive-count")).toHaveText("1");
  await expect(page.locator("#sign-in")).toBeHidden();
  api.session.status = "access_unavailable";
  await page.reload();
  await expect(page.locator("#field-gate-title")).toHaveText("Map access unavailable");
  await expect(page.locator("#dive-count")).toHaveText("—");
  await page.locator("#field-account").click();
  await expect(page.locator("#account-status")).toContainText("Test Diver - signed in");
  await expect(page.locator("#sign-in")).toBeHidden();
  await expect(page.locator("#redeem-invitation")).toBeHidden();
  await expect(page.locator("#owner-access")).toBeHidden();
  await expect(page.locator("#dive-files")).toBeDisabled();
  await page.locator("#sign-out").click();
  await expect(page.locator("#sign-in")).toBeVisible();
  await expect(page.locator("#sign-out")).toBeHidden();
  await page.getByRole("button", { name: "Close account" }).click();
  await expect(page.locator("#field-gate-login")).toBeVisible();
  api.offline = true;
  await page.reload();
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy","false");
  await expect(page.locator("#dive-count")).toHaveText("—");
});

test("cloud changes survive reload, offline cache is read-only, and logout clears other tabs", async ({ page, context }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await settingsTool(page, "upload");
  await page.locator("#dive-files").setInputFiles(await mockedUpload(fixture));
  await expect(page.locator("#dive-count")).toHaveText("1");
  expect(api.backup.data.profiles).toHaveLength(1);
  await page.evaluate(() => navigator.serviceWorker.ready);
  api.offline = true;
  await page.reload();
  await expect(page.locator("#cloud-status")).toContainText("Identity is not verified offline");
  await expect(page.locator("#dive-count")).toHaveText("1");
  await expect(page.locator("#account-status")).toContainText("identity not verified");
  await expect(page.locator("#dive-files")).toBeDisabled();
  await expect(page.locator("#clear-all-data")).toBeDisabled();
  await expect(page.locator("#backup-file")).toBeDisabled();
  const cachedUrls = await page.evaluate(async () =>
    (await Promise.all((await caches.keys()).map(async (key) => (await (await caches.open(key)).keys()).map((request) => request.url)))).flat());
  expect(cachedUrls.some((url) => new URL(url).pathname.startsWith("/api/"))).toBe(false);
  await settingsTool(page, "account");
  api.offline = false;
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#dive-files")).toBeEnabled();
  const second = await context.newPage();
  const secondApi = await mockCloud(second);
  secondApi.backup = api.backup;
  secondApi.revision = api.revision;
  await second.goto("/");
  await expect(second.locator("#dive-count")).toHaveText("1");
  await second.route("https://server.arcgisonline.com/**", r => r.abort());
  await second.locator("#field-settings").click();
  await second.locator("#field-go-view").click();
  await expect(second.locator("#map.leaflet-container")).toBeVisible();
  await page.locator("#sign-out").click();
  await expect(page.locator("#dive-count")).toHaveText("—");
  await expect(second.locator("#dive-count")).toHaveText("—");
  await expect(second.locator("#cloud-status")).toContainText("Account changed");
  await expect(second.locator("#field-map canvas, #map .leaflet-tile-pane")).toHaveCount(0);
  await expect(second.locator("#map")).toContainText("Map locked");
});

test("revision conflict retains cache and switching account never reveals prior data", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await settingsTool(page, "account");
  await settingsTool(page, "upload");
  api.conflict = true;
  await page.locator("#dive-files").setInputFiles(await mockedUpload(fixture));
  await expect(page.locator("#cloud-status")).toContainText("Another device changed");
  await expect(page.locator("#dive-import-results")).toContainText("Original archived; normalized save not confirmed");
  await expect(page.locator("#dive-count")).toHaveText("0");
  expect(api.writes).toBe(1);
  api.conflict = false;
  await settingsTool(page, "account");
  await page.locator("#refresh-cloud").click();
  await settingsTool(page, "upload");
  await page.locator("#dive-files").setInputFiles(await mockedUpload(fixture));
  await expect(page.locator("#dive-count")).toHaveText("1");
  await settingsTool(page, "account");
  api.session = { status: "uninvited", user: { id: "other-account", name: "Other Diver" }, csrfToken: "other-csrf" };
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#dive-count")).toHaveText("—");
  await expect(page.locator("#field-rows")).not.toContainText("Blue Wall");
  api.offline = true;
  await page.reload();
  await expect(page.locator("#dive-count")).toHaveText("—");
});

test("legacy libraries are exported explicitly and never uploaded automatically", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await settingsTool(page, "account");
  await page.evaluate(async () => {
    const { importSources } = await import("/src/importer.js");
    const text = await (await fetch("/samples/bajon-del-rio.uddf")).text();
    await importSources([new File([text], "legacy.uddf")]);
  });
  await page.reload();
  await settingsTool(page, "account");
  await expect(page.locator("#legacy-migration")).toBeVisible();
  await expect(page.locator("#dive-count")).toHaveText("0");
  expect(api.writes).toBe(0);
  const download = page.waitForEvent("download");
  await page.locator("#download-legacy").click();
  expect((await download).suggestedFilename()).toContain("legacy-backup");
  expect(api.writes).toBe(0);
});

test("owner invitations and revocation are distinct from library contents", async ({ page }) => {
  const api = await mockCloud(page);
  api.session = { status: "owner", user: { id: "owner", name: "Owner" }, csrfToken: "test-csrf" };
  await page.goto("/");
  await settingsTool(page, "account");
  await expect(page.locator("#owner-access")).toBeVisible();
  await expect(page.getByRole("button", { name: "Revoke access" })).toHaveCount(1);
  await page.locator("#create-invitation").click();
  await expect(page.locator("#created-invitation")).toContainText("owner-token");
  await page.getByRole("button", { name: "Revoke access" }).click();
  await expect(page.locator("#access-users")).toContainText("Invited Diver - denied");
  expect(api.writes).toBe(0);
});

test("the chart waits for verified library access but not the owner list", async ({ page }) => {
  const api = await mockCloud(page);
  api.session.status = "owner";
  const session = Promise.withResolvers(), library = Promise.withResolvers(), access = Promise.withResolvers();
  for (const [path, gate] of [["session", session], ["library", library], ["admin/access", access]]) {
    await page.route(`**/api/${path}`, async route => { await gate.promise; await route.fallback(); });
  }
  const tiles = [];
  page.on("request", r => {
    if (/^https:\/\/(?:gis\.ngdc\.noaa\.gov|tiles\.versatiles\.org)\//.test(r.url())) tiles.push(r.url());
  });
  try {
    await page.goto("/");
    await expect(page.locator("#field-gate-title")).toHaveText("Getting things ready");
    await expect(page.locator("#field-map canvas")).toHaveCount(0);
    await expect(page.locator("#dive-files")).toBeDisabled();
    expect(tiles).toEqual([]);
    const fetching = page.waitForRequest("**/api/library");
    session.resolve();
    await fetching;
    await expect(page.locator("#field-gate-title")).toHaveText("Getting things ready");
    await expect(page.locator("#field-gate-login")).toBeHidden();
    await expect(page.locator("#field-map canvas")).toHaveCount(0);
    expect(tiles).toEqual([]);
    const admin = page.waitForRequest("**/api/admin/access");
    library.resolve();
    await admin;
    await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => tiles.length).toBeGreaterThan(0);
    await expect(page.locator("#field-notice")).toContainText("Your library is empty");
  } finally {
    session.resolve(); library.resolve(); access.resolve();
  }
});

test("cloud restore and deletion keep profiles and import history consistent", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await settingsTool(page, "upload");
  await page.locator("#dive-files").setInputFiles(await mockedUpload(fixture));
  await expect(page.locator("#dive-count")).toHaveText("1");
  const backup = structuredClone(api.backup);
  await settingsTool(page, "maintenance");
  page.on("dialog", (dialog) => dialog.accept());
  await page.locator("#clear-all-data").click();
  await expect(page.locator("#dive-count")).toHaveText("0");
  expect(api.backup.data.profiles).toEqual([]);
  expect(api.backup.data.imports).toEqual([]);
  await page.locator("#backup-file").setInputFiles({
    name: "restore.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.locator("#restore-backup").click();
  await expect(page.locator("#dive-count")).toHaveText("1");
  expect(api.backup.data.profiles).toEqual(backup.data.profiles);
  expect(api.backup.data.imports).toEqual(backup.data.imports);
});
