import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test as base } from "@playwright/test";
import { createApi } from "../../server/api.js";
import { serveStatic } from "../../server/static.js";
import { memoryBlobStore } from "../fixtures/memory-blob-store.js";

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

async function chooseFromCog(page, action, file) {
  await openCog(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: action, exact: true }).click(),
  ]);
  await chooser.setFiles(file);
  await expect(page.locator("#settings-workspace")).toBeVisible();
}

const csv = new URL("../fixtures/mappings.csv", import.meta.url);
const uddf = new URL("../fixtures/representative.uddf", import.meta.url);

for (const width of [1280, 390]) {
  test(`Settings imports original bytes, dives and mappings at ${width}px`, async ({ page, context, library }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(library.origin);
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), await readFile(uddf)]);
    await chooseFromCog(page, "Import UDDF files", { name: "fixture.uddf", mimeType: "application/xml", buffer: bytes });
    await expect(page.locator("#dive-import-status")).toContainText("saved to your cloud library");
    const [archive] = library.archives.values();
    expect([...archive.values()]).toEqual([expect.objectContaining({ bytes,
      metadata: expect.objectContaining({ parsestatus: "parsed" }) })]);
    await page.reload();
    await chooseFromCog(page, "Import coordinate CSV", { name: "fixture.csv", mimeType: "text/csv", buffer: await readFile(csv) });
    await expect(page.locator("#coordinate-selection-status")).toContainText("saved to your cloud library");
    await expect(page.locator("#coordinate-import-results")).toContainText("2 mapping(s) added");
    const { backup } = await library.store.getLibrary(user.id);
    expect(backup.data.dives).toMatchObject([{ number: 42, site: "Blue Wall" }]);
    expect(backup.data.profiles[0].samples).toHaveLength(4);
    expect(backup.data.mappings).toHaveLength(2);
    expect(backup.data.mappings).toContainEqual(expect.objectContaining({ site: "Blue Wall", latitude: 28.12345 }));

    await page.reload();
    await openCog(page);
    await page.getByRole("button", { name: "Browse coordinate mappings" }).click();
    await expect(page.locator("#mapping-search")).toBeFocused();
    await expect(page.locator("#mapping-table-body")).toContainText("Blue Wall");
    await expect(page.locator("#dive-count")).toHaveText("1");
    await expect(page.locator("#mapped-count")).toHaveText("1");

    const writes = library.writes.length;
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await context.setOffline(true);
    await expect(page.locator("#coordinate-file")).toBeDisabled();
    await page.reload();
    await openCog(page);
    await expect(page.locator("#field-import-availability")).toContainText("Offline");
    await expect(page.locator("#field-go-upload")).toBeDisabled();
    await expect(page.locator("#field-go-coordinates")).toBeDisabled();
    await page.getByRole("button", { name: "Browse coordinate mappings" }).click();
    await expect(page.locator("#mapping-table-body")).toContainText("Blue Wall");
    expect(library.writes).toHaveLength(writes);
  });
}

test("Settings explains unavailable or revoked access before choosing either file", async ({ page, library }) => {
  await library.store.setAccess(user.id, "denied");
  for (const [ownerId, reason] of [["fixture-owner", "revoked"], ["", "cannot be verified"]]) {
    library.access.ownerId = ownerId;
    await page.goto(library.origin);
    await openCog(page);
    await expect(page.locator("#field-import-availability")).toContainText(reason);
    await expect(page.locator("#field-go-upload")).toBeDisabled();
    await expect(page.locator("#field-go-coordinates")).toBeDisabled();
    await page.getByRole("button", { name: "Browse coordinate mappings" }).click();
    await expect(page.locator("#mapping-search")).toBeFocused();
    await expect(page.locator("#import-availability")).toContainText(reason);
    await expect(page.locator("#dive-files")).toBeDisabled();
    await expect(page.locator("#coordinate-file")).toBeDisabled();
  }
  expect(library.writes).toEqual([]);
});

test("a CSV without valid coordinates reports its row error, not a successful upload", async ({ page, library }) => {
  await page.goto(library.origin);
  await chooseFromCog(page, "Import coordinate CSV", {
    name: "invalid.csv", mimeType: "text/csv", buffer: Buffer.from("Location,Site,Latitude,Longitude\nIsland,Reef,200,30\n"),
  });
  await expect(page.locator("#coordinate-selection-status")).toContainText("No valid coordinates");
  await expect(page.locator("#coordinate-import-results")).toContainText("Latitude must be between");
  await expect(page.locator("#cloud-status")).not.toContainText("Saved");
  expect((await library.store.getLibrary(user.id)).backup.data.mappings).toEqual([]);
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
