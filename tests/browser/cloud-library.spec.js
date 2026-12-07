import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mockCloud } from "./cloud-api.js";

const fixture = join(process.cwd(), "tests", "fixtures", "representative.uddf");

async function dismissWelcome(page) {
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
  if (await page.locator("#welcome-dialog").isVisible()) await page.locator("#accept-welcome").click();
}

test("Microsoft navigation and invite-only admission gate all mutations", async ({ page }) => {
  const api = await mockCloud(page);
  api.session = { status: "unauthenticated", user: null, csrfToken: null };
  await page.goto("/");
  await dismissWelcome(page);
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

test("cloud changes survive reload, offline cache is read-only, and logout clears other tabs", async ({ page, context }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await dismissWelcome(page);
  await page.locator("#dive-files").setInputFiles(fixture);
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
  api.offline = false;
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#dive-files")).toBeEnabled();
  const second = await context.newPage();
  const secondApi = await mockCloud(second);
  secondApi.backup = api.backup;
  secondApi.revision = api.revision;
  await second.goto("/");
  await expect(second.locator("#dive-count")).toHaveText("1");
  await page.locator("#sign-out").click();
  await expect(page.locator("#dive-count")).toHaveText("0");
  await expect(second.locator("#dive-count")).toHaveText("0");
  await expect(second.locator("#cloud-status")).toContainText("Account changed");
});

test("revision conflict retains cache and switching account never reveals prior data", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await dismissWelcome(page);
  api.conflict = true;
  await page.locator("#dive-files").setInputFiles(fixture);
  await expect(page.locator("#cloud-status")).toContainText("Another device changed");
  await expect(page.locator("#dive-count")).toHaveText("0");
  expect(api.writes).toBe(1);
  api.conflict = false;
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#dive-files")).toBeEnabled();
  await page.locator("#dive-files").setInputFiles(fixture);
  await expect(page.locator("#dive-count")).toHaveText("1");
  api.session = { status: "uninvited", user: { id: "other-account", name: "Other Diver" }, csrfToken: "other-csrf" };
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#dive-count")).toHaveText("0");
  await expect(page.locator("#dive-table-body")).not.toContainText("Blue Wall");
  api.offline = true;
  await page.reload();
  await expect(page.locator("#dive-count")).toHaveText("0");
});

test("legacy libraries are exported explicitly and never uploaded automatically", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await dismissWelcome(page);
  await page.evaluate(async () => {
    const { importSources } = await import("/src/importer.js");
    const text = await (await fetch("/samples/bajon-del-rio.uddf")).text();
    await importSources([new File([text], "legacy.uddf")]);
  });
  await page.reload();
  await dismissWelcome(page);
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
  await dismissWelcome(page);
  await expect(page.locator("#owner-access")).toBeVisible();
  await expect(page.getByRole("button", { name: "Revoke access" })).toHaveCount(1);
  await page.locator("#create-invitation").click();
  await expect(page.locator("#created-invitation")).toContainText("owner-token");
  await page.getByRole("button", { name: "Revoke access" }).click();
  await expect(page.locator("#access-users")).toContainText("Invited Diver - denied");
  expect(api.writes).toBe(0);
});

test("cloud restore and deletion keep profiles and import history consistent", async ({ page }) => {
  const api = await mockCloud(page);
  await page.goto("/");
  await dismissWelcome(page);
  await page.locator("#dive-files").setInputFiles(fixture);
  await expect(page.locator("#dive-count")).toHaveText("1");
  const backup = structuredClone(api.backup);
  page.on("dialog", (dialog) => dialog.accept());
  await page.locator("#select-all-dives").check();
  await page.locator("#remove-dives").click();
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
