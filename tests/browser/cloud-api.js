import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { patchMappings } from "../../src/utils.js";

// Chromium's intercepted request omits file-backed XHR bodies. Use a buffer
// for these mocks; the local HTTP integration test also picks an on-disk file.
export async function mockedUpload(path) {
  return { name: basename(path), mimeType: "application/octet-stream", buffer: await readFile(path) };
}

export function emptyBackup() {
  return {
    format: "diveatlas-backup", version: 1, appVersion: "1.1.0",
    createdAt: "2026-01-01T00:00:00.000Z",
    data: { dives: [], profiles: [], mappings: [], imports: [], settings: [] },
  };
}

export async function mockCloud(page, {liveChart=false}={}) {
  if(!liveChart) {
    // Keep deterministic fixture logbooks off real map services. Empty MVT is valid and has no ocean.
    await page.context().route("https://tiles.versatiles.org/**",route=>route.fulfill({
      contentType:"application/vnd.mapbox-vector-tile",headers:{"Access-Control-Allow-Origin":"*"},body:Buffer.alloc(0),
    }));
    await page.context().route("https://gis.ngdc.noaa.gov/**",route=>route.fulfill({
      contentType:"application/json",headers:{"Access-Control-Allow-Origin":"*"},body:JSON.stringify({features:[]}),
    }));
  }
  const state = {
    session: { status: "approved", user: { id: "test-account", name: "Test Diver" }, csrfToken: "test-csrf" },
    backup: emptyBackup(), revision: "0", conflict: false, offline: false, writes: 0, originals: new Map(),
    users: [{ id: "owner", name: "Owner", status: "owner" }, { id: "invited", name: "Invited Diver", status: "approved" }],
  };
  await page.route("**/api/**", async (route) => {
    if (state.offline) return route.abort("internetdisconnected");
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let payload;
    let status = 200;
    if (path === "/api/session") payload = state.session;
    else if (path === "/api/auth/logout") {
      state.session = { status: "unauthenticated", user: null, csrfToken: null };
      payload = { status: "unauthenticated" };
    } else if (path === "/api/access/redeem") {
      state.session.status = "approved";
      payload = { status: "approved" };
    } else if (path === "/api/admin/access") {
      if (request.method() === "POST") {
        const change = request.postDataJSON();
        state.users.find((user) => user.id === change.userId).status = change.status;
      }
      payload = { users: state.users, invitations: [] };
    }
    else if (path === "/api/admin/invitations") payload = { token: "owner-token", expiresAt: "2027-01-01" };
    else if (path === "/api/sources/begin") payload = { revision: state.revision };
    else if (path === "/api/sources") {
      const filename = decodeURIComponent(request.headers()["x-source-name"]);
      if (filename === state.rejectUpload) {
        status = 503;
        payload = { error: { message: "Archive unavailable" } };
      } else {
        const bytes = request.postDataBuffer() ?? Buffer.alloc(0);
        const sourceHash = createHash("sha256").update(bytes).digest("hex");
        state.originals.set(filename, { sourceHash, bytes });
        payload = { sourceHash };
      }
    } else if (path === "/api/sources/result") {
      const { filename, status: result } = request.postDataJSON();
      state.originals.get(filename).status = result;
      payload = { status: result };
    } else if (path === "/api/library" || path === "/api/library/mappings") {
      if (!["approved", "owner"].includes(state.session.status)) {
        status = 403;
        payload = { error: { message: "Invitation required" } };
      } else if (request.method() === "PUT" || request.method() === "PATCH") {
        state.writes += 1;
        if (state.conflict || request.headers()["if-match"] !== state.revision) {
          status = 412;
          payload = { error: { message: "Revision changed" } };
        } else if (request.headers()["x-csrf-token"] !== state.session.csrfToken) {
          status = 403;
          payload = { error: { message: "Invalid CSRF" } };
        } else {
          if (request.method() === "PATCH") {
            state.backup.data.mappings = patchMappings(state.backup.data.mappings, request.postDataJSON());
          } else state.backup = request.postDataJSON().backup;
          if (request.postDataJSON().clearSources) state.originals.clear();
          state.revision = String(Number(state.revision) + 1);
          payload = { revision: state.revision };
        }
      } else payload = { backup: state.backup, revision: state.revision };
    } else {
      status = 404;
      payload = { error: { message: "Not found" } };
    }
    await route.fulfill({ status, contentType: "application/json", headers: { "Cache-Control": "no-store" }, body: JSON.stringify(payload) });
  });
  return state;
}
