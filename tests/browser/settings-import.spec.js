import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { expect, test as base } from "@playwright/test";
import { createApi } from "../../server/api.js";
import { serveStatic } from "../../server/static.js";
import { memoryBlobStore } from "../fixtures/memory-blob-store.js";
import { settingsTool } from "./settings-tools.js";

const user = { id: "fixture-diver", name: "Fixture Diver" };
const test = base.extend({
  library: async ({ context }, use) => {
    const { store, archives } = memoryBlobStore();
    await store.createInvitation({ id: "fixture-invite", expiresAt: "2099-01-01" });
    await store.redeemInvitation("fixture-invite", user);
    const access = { store, ownerId: "fixture-owner" };
    const writes = [];
    let origin, handle;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, origin);
      if (url.pathname.startsWith("/api/")) {
        const writing = req.method !== "GET";
        if (writing) writes.push(url.pathname);
        const request = new Request(url, { method: req.method, headers: req.headers,
          ...(writing ? { body: req, duplex: "half" } : {}) });
        const { status, headers, jsonBody } = await handle(request);
        res.writeHead(status, headers).end(JSON.stringify(jsonBody));
      } else {
        const { status, headers, body } = await serveStatic({ method: req.method, url: url.href }, process.cwd());
        res.writeHead(status, headers).end(body);
      }
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      origin = `http://127.0.0.1:${server.address().port}`;
      handle = createApi({ origin, loadAccess: () => access, auth: {
        session: async () => ({ user, csrfToken: "fixture-csrf" }),
        validCsrf: (session, token) => session.csrfToken === token,
      }, log: () => {} });
      await context.route("https://**/*", (route) => route.abort());
      await use({ origin, store, access, archives, writes });
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  },
});

async function openCog(page) {
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
  await page.locator("#field-settings").click();
}

async function chooseFromCog(page, action, file, touch = false) {
  const dive = action === "Import UDDF files";
  await settingsTool(page, dive ? "upload" : "add-locations");
  const picker = page.locator(dive ? "#dive-files" : "#coordinate-file");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    touch ? picker.tap() : picker.press("Enter"),
  ]);
  await chooser.setFiles(file);
}

const csv = new URL("../fixtures/mappings.csv", import.meta.url);
const uddf = new URL("../fixtures/representative.uddf", import.meta.url);

test("recovers mandatory stops from a retained original without reuploading or changing the cloud library", async ({ page, library }) => {
  const xml = (await readFile(uddf, "utf8"))
    .replace("<depth>12.5</depth>", '<depth>12.5</depth><decostop kind="mandatory" decodepth="6" duration="90"/>')
    .replace("<depth>24.2</depth>", '<depth>24.2</depth><decostop kind="mandatory" decodepth="3" duration="0"/>');
  await page.goto(library.origin);
  await chooseFromCog(page, "Import UDDF files", { name: "retained.uddf", mimeType: "application/xml", buffer: Buffer.from(xml) });
  await expect(page.locator("#dive-import-status")).toContainText("saved to your cloud library");
  const { backup, revision } = await library.store.getLibrary(user.id);
  expect(backup.data.profiles[0].decoStops).toEqual({ 1: 6, 2: 3 });
  delete backup.data.profiles[0].decoStops;
  backup.data.dives[0].decoDive = false;
  backup.data.imports[0].importVersion = 3;
  const legacyRevision = await library.store.putLibrary(user.id, backup, revision);
  library.writes.length = 0;
  await page.reload();
  await page.locator("#field-find").click();
  await page.locator("#field-select-results").click();
  await page.locator("#field-open-detail").click();
  await expect(page.locator(".field-stop-depth")).toHaveAttribute("d", /^M.+H.+V.+$/);
  await expect(page.locator(".field-facts")).toContainText("Decompression");
  expect(library.writes).toEqual(["/api/sources/stops"]);
  expect((await library.store.getLibrary(user.id)).revision).toBe(legacyRevision);
  expect([...library.archives.values()][0].values().next().value.bytes).toEqual(Buffer.from(xml));
  await page.reload();
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
  await page.locator("#field-find").click();
  await page.locator("#field-select-results").click();
  await page.locator("#field-open-detail").click();
  await expect(page.locator(".field-stop-depth")).toHaveCount(1);
  expect(library.writes).toEqual(["/api/sources/stops"]);
});

for (const width of [1280, 390]) test.describe(`Settings at ${width}px`, () => {
  test.use({ viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390 });
  test("imports original bytes, dives and mappings", async ({ page, context, library }, info) => {
    await page.goto(library.origin);
    const bytes = width === 390 ? await readFile(uddf) : Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), await readFile(uddf)]);
    await chooseFromCog(page, "Import UDDF files", width === 390 ? fileURLToPath(uddf) : { name: "fixture.uddf", mimeType: "application/xml", buffer: bytes }, width === 390);
    await expect(page.locator("#dive-import-status")).toContainText("saved to your cloud library");
    const [archive] = library.archives.values();
    expect([...archive.values()]).toEqual([expect.objectContaining({ bytes,
      metadata: expect.objectContaining({ parsestatus: "parsed" }) })]);
    await page.reload();
    await settingsTool(page, "add-locations");
    const edits = [];
    page.on("request", request => {
      if (request.method() !== "GET" && request.url().startsWith(`${library.origin}/api/`)) {
        edits.push([request.method(), new URL(request.url()).pathname, request.postDataJSON()]);
      }
    });
    await page.locator("#coordinate-drop-zone").drop({ files: { name: "sites.csv", mimeType: "text/csv", buffer: await readFile(csv) } });
    await expect(page.locator("#coordinate-selection-status")).toContainText("saved to your cloud library");
    await expect(page.locator("#coordinate-import-results")).toContainText("2 mapping(s) added");
    const { backup } = await library.store.getLibrary(user.id);
    expect(backup.data.dives).toMatchObject([{ number: 42, site: "Blue Wall" }]);
    expect(backup.data.profiles[0].samples).toHaveLength(4);
    expect(backup.data.mappings).toHaveLength(2);
    expect(backup.data.mappings).toContainEqual(expect.objectContaining({ site: "Blue Wall", latitude: 28.12345 }));
    await expect(page.locator("#field-sites")).toContainText("Blue Wall");
    await expect(page.locator(".field-pin")).toHaveCount(1);
    expect(edits).toEqual([["PATCH", "/api/library/mappings", { upsert: backup.data.mappings, remove: [] }]]);
    await page.locator("#coordinate-file").setInputFiles(fileURLToPath(csv));
    await expect(page.locator("#coordinate-selection-status")).toContainText("no coordinate changes");
    expect(edits).toHaveLength(1);

    await page.reload();
    await openCog(page);
    await page.getByRole("button", { name: "Manage locations" }).click();
    await expect(page.locator("#locations-heading")).toBeFocused();
    await expect(page.locator("#mapping-list")).toContainText("28.12345, -17.54321");
    if (width === 390) await page.locator("#field-locations-dialog").screenshot({ path: info.outputPath("saved-locations.png") });
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Remove Blue Wall in Example Island, Test Region" }).click();
    await expect(page.locator("#mapping-status")).toContainText("Your dives are unchanged");
    await expect(page.locator("#field-notice")).toContainText("No mapped sites");
    await expect(page.locator(".field-pin")).toHaveCount(0);
    expect(edits[1]).toEqual(["PATCH", "/api/library/mappings", {
      upsert: [], remove: [backup.data.mappings.find(row => row.site === "Blue Wall").key],
    }]);
    await expect(page.locator("#mapping-search")).toBeFocused();
    await expect(page.locator("#mapping-list li")).toHaveCount(1);
    await expect(page.locator("#mapping-list")).toContainText("Second Site");
    await expect(page.locator("#dive-count")).toHaveText("1");
    const remaining = (await library.store.getLibrary(user.id)).backup.data;
    expect(remaining.mappings).toMatchObject([{ site: "Second Site" }]);
    expect(remaining.dives).toEqual(backup.data.dives);
    expect(remaining.profiles).toEqual(backup.data.profiles);
    expect(remaining.imports).toEqual(backup.data.imports);
    expect([...library.archives.values()]).toEqual([archive]);
    expect([...archive.values()]).toEqual([expect.objectContaining({ bytes })]);
    await page.keyboard.press("Escape");
    await expect(page.locator("#field-go-mappings")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#field-settings")).toBeFocused();

    const writes = library.writes.length;
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await context.setOffline(true);
    await expect(page.locator("#coordinate-file")).toBeDisabled();
    await page.reload();
    await openCog(page);
    await expect(page.locator("#field-import-availability")).toContainText("Offline");
    await page.getByRole("button", { name: "Manage locations" }).click();
    await expect(page.locator("#add-locations")).toBeDisabled();
    await expect(page.locator("#mapping-list button")).toBeDisabled();
    await expect(page.locator("#mapping-list")).toContainText("Second Site");
    expect(library.writes).toHaveLength(writes);
  });
});

test("Settings explains unavailable or revoked access before choosing either file", async ({ page, library }) => {
  await library.store.setAccess(user.id, "denied");
  for (const [ownerId, reason] of [["fixture-owner", "revoked"], ["", "cannot be verified"]]) {
    library.access.ownerId = ownerId;
    await page.goto(library.origin);
    await openCog(page);
    await expect(page.locator("#field-import-availability")).toContainText(reason);
    await page.getByRole("button", { name: "Manage locations" }).click();
    await expect(page.locator("#add-locations")).toBeDisabled();
    await expect(page.locator("#locations-heading")).toBeFocused();
    await expect(page.locator("#import-availability")).toContainText(reason);
    await expect(page.locator("#dive-files")).toBeDisabled();
    await expect(page.locator("#coordinate-file")).toBeDisabled();
  }
  expect(library.writes).toEqual([]);
});

test("dropped originals show real transfer progress and deduplicate within and across batches", async ({ page, context, library }, info) => {
  await page.goto(`${library.origin}/#data-workspace`);
  const choosers = [];
  page.on("filechooser", chooser => choosers.push(chooser));
  await settingsTool(page, "upload");
  await expect(page.locator("#upload-heading")).toBeFocused();
  expect(choosers).toHaveLength(0);
  await expect(page.locator("#data-workspace, #settings-workspace, [data-workspace=data], [data-workspace=settings]")).toHaveCount(0);

  const cdp = await context.newCDPSession(page);
  const limitUpload = throughput => cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: throughput,
  });
  const original = await readFile(uddf);
  const padded = Buffer.concat([original, Buffer.from(`<!--${"x".repeat(2 * 1024 * 1024)}-->`)]);
  const file = (name, buffer) => ({ name, buffer, mimeType: "application/xml" });
  const source = file("blue-wall.uddf", padded);
  await limitUpload(256 * 1024);
  try {
    await page.locator("#dive-drop-zone").drop({ files: [source, source, file("re-export.uddf", original)] });
    await page.waitForFunction(size => {
      const bar = document.getElementById("dive-import-progress");
      return !bar.hidden && bar.max === size && bar.value > size / 4 && bar.value < size;
    }, padded.length);
    await expect(page.locator("#dive-count")).toHaveText("0");
    await expect(page.locator("#dive-import-results")).toBeEmpty();
    await page.locator("#field-upload-dialog").screenshot({ path: info.outputPath("upload-progress.png") });
  } finally {
    await limitUpload(-1);
  }
  const results = page.locator("#dive-import-results");
  await expect(results).toContainText("3 file(s) processed", { timeout: 30000 });
  await expect(results).toContainText("1 normalized duplicate(s) skipped");
  await expect(results.locator("li").filter({ hasText: "Duplicate:" })).toHaveCount(2);
  await expect(page.locator("#dive-count")).toHaveText("1");
  const [archive] = library.archives.values();
  expect([...archive.values()].map(item => item.bytes)).toEqual([padded, original]);
  await page.reload();
  await settingsTool(page, "upload");
  await page.locator("#dive-drop-zone").drop({ files: [file("blue-wall.uddf", padded), file("changed-export.uddf", Buffer.concat([original, Buffer.from("\n")]))] });
  await expect(results.locator("li").filter({ hasText: "Duplicate:" })).toHaveCount(2);
  expect((await library.store.getLibrary(user.id)).backup.data.dives).toHaveLength(1);
  await expect(page.locator("#dive-count")).toHaveText("1");
});

test("a CSV without valid coordinates reports its row error, not a successful upload", async ({ page, library }) => {
  await page.goto(library.origin);
  await chooseFromCog(page, "Import coordinate CSV", {
    name: "invalid.csv", mimeType: "text/csv", buffer: Buffer.from("Location,Site,Latitude,Longitude\nIsland,Reef,200,30\n"),
  });
  await expect(page.locator("#coordinate-selection-status")).toContainText("No valid coordinates");
  await expect(page.locator("#coordinate-import-results")).toContainText("Latitude must be between");
  await expect(page.locator("#cloud-status")).not.toContainText("Saved");
  expect(library.writes).toEqual([]);
  expect(await library.store.getLibrary(user.id)).toBeNull();
});

test("a rejected removal leaves the matching coordinates in the list and in storage", async ({ page, library }) => {
  await page.goto(library.origin);
  await chooseFromCog(page, "Import coordinate CSV", { name: "sites.csv", mimeType: "text/csv", buffer: await readFile(csv) });
  await expect(page.locator("#mapping-list li")).toHaveCount(2);
  library.store.putLibrary = async () => { throw new Error("Fixture storage write failed"); };
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Remove Blue Wall in Example Island, Test Region" }).click();
  await expect(page.locator("#mapping-status")).toContainText("Removal not confirmed");
  await expect(page.locator("#mapping-list")).toContainText("Blue Wall");
  await expect(page.locator("#mapping-count")).toHaveText("2");
  expect((await library.store.getLibrary(user.id)).backup.data.mappings).toHaveLength(2);
});

test("progress is not a save confirmation when storage rejects the library write", async ({ page, library }) => {
  const file = (name, buffer) => ({ name, buffer, mimeType: "application/octet-stream" });
  for (const [action, input, status, results, progress] of [
    ["Import UDDF files", file("failed.uddf", await readFile(uddf)), "dive-import-status", "dive-import-results", "saving to cloud"],
    ["Import coordinate CSV", file("failed.csv", await readFile(csv)), "coordinate-selection-status", "coordinate-import-results", "Saving coordinate import"],
  ]) {
    const pending = Promise.withResolvers();
    library.store.putLibrary = async () => {
      await pending.promise;
      throw new Error("Fixture storage write failed");
    };
    await page.goto(library.origin);
    try {
      await chooseFromCog(page, action, input);
      await expect(page.locator(`#${status}`)).toContainText(progress);
      await expect(page.locator(`#${results}`)).toBeEmpty();
      await expect(page.locator("#dive-files")).toBeDisabled();
      await expect(page.locator("#coordinate-file")).toBeDisabled();
    } finally {
      pending.resolve();
    }
    await expect(page.locator(`#${status}`)).toContainText("not confirmed");
    await expect(page.locator(`#${results}`)).toContainText("not confirmed");
    if (action === "Import UDDF files") await expect(page.locator(`#${results}`)).toContainText("Original archived");
    await expect(page.locator("#import-availability")).toContainText("Refresh before trying again");
    await expect(page.locator("#coordinate-file")).toBeDisabled();
  }
  await page.reload();
  await openCog(page);
  const { backup } = await library.store.getLibrary(user.id);
  expect(backup.data.dives).toEqual([]);
  expect(backup.data.mappings).toEqual([]);
  await expect(page.locator("#dive-count")).toHaveText("0");
  await expect(page.locator("#mapping-count")).toHaveText("0");
});
