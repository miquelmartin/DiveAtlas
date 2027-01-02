import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../api.js";
import { emptyBackup, HttpError, normalizeBackup } from "../library.js";

const origin = "https://dive.example.test";
let handler;
let libraries;
let users;
let invites;

beforeEach(() => {
  libraries = new Map();
  users = new Map([
    ["alice", { id: "alice", name: "Alice", status: "approved" }],
    ["bob", { id: "bob", name: "Bob", status: "approved" }],
  ]);
  invites = new Map();
  const store = {
    readStops: async (id, revision, hashes) => {
      assert.equal(id, "alice");
      assert.equal(revision, "r1");
      assert.deepEqual(hashes, ["a".repeat(64)]);
      return {};
    },
    archiveOriginal: async (id, revision, filename, bytes) => {
      assert.equal(id, "alice");
      assert.equal(revision, "0");
      assert.equal(filename, "île.uddf");
      assert.deepEqual(bytes, Buffer.from([0xff, 0, 0xef, 0xbb, 0xbf]));
      return "a".repeat(64);
    },
    getUser: async (id) => users.get(id),
    getLibrary: async (id) => libraries.get(id),
    putLibrary: async (id, backup, revision) => {
      if ((libraries.get(id)?.revision ?? "0") !== revision) throw new HttpError(412, "stale_revision", "Reload");
      const next = String(Number(revision) + 1);
      libraries.set(id, { backup, revision: next });
      return next;
    },
    listAccess: async () => ({ users: [...users.values()], invitations: [...invites.values()] }),
    setAccess: async (id, status) => {
      if (!users.has(id)) throw new HttpError(404, "not_found", "User not found");
      users.set(id, { ...users.get(id), status });
    },
    createInvitation: async (invitation) => invites.set(invitation.id, invitation),
    redeemInvitation: async (id, user) => {
      const invitation = invites.get(id);
      if (!invitation || invitation.usedAt || invitation.expiresAt <= new Date().toISOString()) {
        throw new HttpError(400, "invalid_invitation", "Invalid invitation");
      }
      invitation.usedAt = new Date().toISOString();
      users.set(user.id, { ...user, status: "approved" });
      return "approved";
    },
  };
  const auth = {
    session: async (request) => {
      const id = request.headers.get("x-test-user");
      return id ? { user: { id, name: id }, csrfToken: `csrf-${id}` } : null;
    },
    validCsrf: (session, token) => session.csrfToken === token,
  };
  handler = createApi({ loadAccess: () => ({ store, ownerId: "owner" }), auth, origin, log: () => {} });
});

test("owner bootstrap and access-store outages preserve verified identity but grant no access", async () => {
  const signedIn = { user: { id: "caller", name: "Diver" }, csrfToken: "logout-token" };
  const fail = () => { throw new Error("Access unavailable"); };
  for (const loadAccess of [fail, () => ({ ownerId: "owner", store: { getUser: fail } })]) {
    const handle = createApi({ origin, auth: { session: async r => r.headers.has("x-test-user") ? signedIn : null }, loadAccess, log: () => {} });
    const request = (path, user = false, method = "GET") => handle(new Request(`${origin}/api/${path}`, { method, headers: user ? { "x-test-user": "caller" } : {} }));
    assert.deepEqual((await request("session")).jsonBody, { status: "unauthenticated", user: null, csrfToken: null });
    const response = await request("session", true);
    assert.equal(response.status, 200);
    assert.deepEqual(response.jsonBody, { status: "access_unavailable", ...signedIn });
    for (const [path, method] of [["library","GET"],["admin/access","GET"],["sources","PUT"],["access/redeem","POST"],["admin/invitations","POST"]]) {
      assert.equal((await request(path, true, method)).status, 503);
    }
  }
});

function call(path, { user, method = "GET", body, headers = {} } = {}) {
  return handler(new Request(`${origin}/api/${path}`, {
    method,
    headers: {
      ...(user ? { "x-test-user": user } : {}),
      ...(method !== "GET" ? { origin, "x-csrf-token": `csrf-${user}`, "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}

test("weekly temperature and history require an approved account before any cache work", async () => {
  for (const path of ["sst/v3/latest", "sst/v3/history/10/516", "sst/v2/year/2025-07-14/3/0/5", "sst/v2/history/2025/10/516"]) {
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, { user:"guest" })).status, 403);
    assert.equal((await call(`${path}/extra`, { user:"alice" })).status, 400);
  }
});

test("archived stop recovery requires approval, current account, CSRF and an exact library revision", async () => {
  const headers = { "x-diveatlas-account": "alice", "if-match": "r1" };
  const read = (extra = {}, user = "alice") => call("sources/stops", {
    method: "POST", user, headers: { ...headers, ...extra }, body: { hashes: ["a".repeat(64)] },
  });
  assert.equal((await read({}, "unknown")).status, 403);
  assert.equal((await read({}, "bob")).status, 403);
  assert.equal((await read({ "x-csrf-token": "" })).status, 403);
  assert.equal((await read({ "if-match": "" })).status, 428);
  const response = await read();
  assert.equal(response.status, 200);
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.deepEqual(response.jsonBody, { sources: {} });
});

test("session distinguishes anonymous, uninvited, approved, denied and configured owner without enrolling accounts", async () => {
  assert.equal((await call("session")).jsonBody.status, "unauthenticated");
  assert.equal((await call("session", { user: "unknown" })).jsonBody.status, "uninvited");
  assert.equal(users.has("unknown"), false);
  assert.equal((await call("session", { user: "alice" })).jsonBody.status, "approved");
  assert.equal((await call("session", { user: "owner" })).jsonBody.status, "owner");
  users.set("alice", { id: "alice", status: "denied" });
  assert.equal((await call("session", { user: "alice" })).jsonBody.status, "denied");
});

test("every library read/write enforces current approval and account isolation", async () => {
  assert.equal((await call("library")).status, 401);
  assert.equal((await call("library", { user: "unknown" })).status, 403);
  assert.equal((await call("library", { user: "unknown", method: "PUT", body: { backup: emptyBackup() }, headers: { "if-match": "0" } })).status, 403);
  const backup = emptyBackup();
  backup.data.settings.push({ key: "private", value: "Alice only" });
  assert.equal((await call("library", { user: "alice", method: "PUT", body: { backup }, headers: { "if-match": "0" } })).status, 200);
  assert.deepEqual((await call("library", { user: "bob" })).jsonBody.backup.data.settings, []);
  assert.equal((await call("library", { user: "bob", method: "PUT", body: { backup: emptyBackup(), userId: "alice" }, headers: { "if-match": "0" } })).status, 200);
  assert.deepEqual((await call("library", { user: "alice" })).jsonBody.backup.data.settings, backup.data.settings);
  users.set("alice", { id: "alice", status: "denied" });
  assert.equal((await call("library", { user: "alice" })).status, 403);
  assert.equal((await call("library", { user: "alice", method: "PUT", body: { backup }, headers: { "if-match": "1" } })).status, 403);
});

test("requires revision and rejects concurrent stale writes without loss", async () => {
  const options = { user: "alice", method: "PUT", body: { backup: emptyBackup() } };
  assert.equal((await call("library", options)).status, 428);
  assert.equal((await call("library", { ...options, headers: { "if-match": "*" } })).status, 400);
  assert.equal((await call("library", { ...options, headers: { "if-match": '"revision1","revision2"' } })).status, 400);
  const results = await Promise.all([
    call("library", { ...options, headers: { "if-match": "0" } }),
    call("library", { ...options, headers: { "if-match": "0" } }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 412]);
  assert.equal((await call("library", { user: "alice" })).jsonBody.revision, "1");
});

test("mapping changes require the exact account and revision and cannot replace unrelated data", async () => {
  const row = { key: "a\u001fb", location: "A", site: "B", latitude: 10, longitude: 11, confidence: "Exact" };
  const backup = emptyBackup();
  backup.data.settings.push({ key: "retained", value: 1 });
  libraries.set("alice", { backup, revision: "1" });
  const patch = (body, headers = {}) => call("library/mappings", {
    method: "PATCH", user: "alice", body,
    headers: { "if-match": "1", "x-diveatlas-account": "alice", ...headers },
  });
  const change = { upsert: [row], remove: [] };
  assert.equal((await patch(change, { "x-diveatlas-account": "bob" })).status, 403);
  assert.equal((await patch(change, { "x-csrf-token": "invalid" })).status, 403);
  assert.equal((await patch(change, { "if-match": "" })).status, 428);
  for (const invalid of [{ ...change, clearSources: true }, { ...change, upsert: [null] },
    { ...change, upsert: [row, row] }, { ...change, remove: [row.key] },
    { ...change, upsert: [{ ...row, latitude: 100 }] }, { ...change, upsert: [{ ...row, key: "wrong" }] }]) {
    assert.equal((await patch(invalid)).status, 400);
  }
  const results = await Promise.all([patch(change), patch(change)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 412]);
  assert.equal(results.find(r => r.status === 200).headers.ETag, "2");
  const removal = { upsert: [], remove: [row.key] };
  assert.equal((await patch(removal)).status, 412);
  assert.deepEqual(libraries.get("alice").backup.data.mappings, [row]);
  assert.equal((await patch(removal, { "if-match": "2" })).status, 200);
  assert.deepEqual(libraries.get("alice").backup, backup);
  assert.equal(libraries.has("bob"), false);
});

test("conditional reads return no body only for the currently authorized matching library", async () => {
  const headers = { "if-none-match": "0", "x-diveatlas-account": "alice" };
  const cached = await call("library", { user: "alice", headers });
  assert.equal(cached.status, 304);
  assert.equal(cached.jsonBody, undefined);
  assert.equal(cached.headers.ETag, "0");
  assert.equal(cached.headers["Cache-Control"], "no-store");
  assert.equal((await call("library", { user: "bob", headers })).status, 403);
  assert.equal((await call("library", { headers })).status, 401);
  libraries.set("alice", { revision: '"new"', backup: emptyBackup() });
  const changed = await call("library", { user: "alice", headers });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.jsonBody, libraries.get("alice"));
  users.get("alice").status = "denied";
  assert.equal((await call("library", { user: "alice", headers: { ...headers, "if-none-match": '"new"' } })).status, 403);
});

test("binary original API takes the verified caller, validates metadata and never decodes the upload", async () => {
  const headers = { origin, "x-test-user": "alice", "x-csrf-token": "csrf-alice", "if-match": "0",
    "content-type": "application/octet-stream", "x-source-name": encodeURIComponent("île.uddf") };
  const send = (overrides = {}) => handler(new Request(`${origin}/api/sources?userId=bob`, {
    method: "PUT", headers: { ...headers, ...overrides }, body: Buffer.from([0xff, 0, 0xef, 0xbb, 0xbf]),
  }));
  assert.deepEqual((await send()).jsonBody, { sourceHash: "a".repeat(64) });
  assert.equal((await send({ "if-match": "" })).status, 428);
  assert.equal((await send({ "x-source-name": "oops.csv" })).status, 400);
  assert.equal((await send({ "content-type": "application/json" })).status, 415);
  for (const [path, method] of [["sources", "PUT"], ["sources/begin", "POST"], ["sources/result", "POST"]]) {
    assert.equal((await call(path, { method })).status, 401);
    assert.equal((await call(path, { user: "unknown", method })).status, 403);
    assert.equal((await call(path, { user: "alice", method, headers: { origin: "https://foreign.example" } })).status, 403);
    assert.equal((await call(path, { user: "alice", method, headers: { "x-csrf-token": "wrong" } })).status, 403);
  }
});

test("validates entire normalized snapshot before replacing any private data", async () => {
  const backup = emptyBackup();
  const dive = { id: "legacy", number: 1, contentHash: "hash", location: "Place", site: "Site", computer: {}, decompression: {} };
  backup.data.dives.push(dive);
  backup.data.profiles.push({ diveId: dive.id, samples: [{ time: 0, depth: 0 }] });
  backup.data.imports.push({ recordId: "source:hash", sourceHash: "hash", diveIds: [dive.id], status: "complete" });
  const first = await call("library", { user: "alice", method: "PUT", body: { backup }, headers: { "if-match": "0" } });
  assert.equal(first.status, 200);
  const stored = libraries.get("alice").backup;
  assert.equal(stored.data.dives[0].id, "meta|1||place|site");
  assert.equal(stored.data.profiles[0].diveId, stored.data.dives[0].id);
  assert.deepEqual(stored.data.imports[0].diveIds, [stored.data.dives[0].id]);
  backup.data.profiles = [];
  assert.equal((await call("library", { user: "alice", method: "PUT", body: { backup }, headers: { "if-match": "1" } })).status, 400);
  assert.equal(libraries.get("alice").backup, stored);
  const invalidMapping = emptyBackup();
  invalidMapping.data.mappings.push({ key: "wrong", location: "Place", site: "Site", latitude: 0, longitude: 0, confidence: "Exact" });
  assert.equal((await call("library", { user: "alice", method: "PUT", body: { backup: invalidMapping }, headers: { "if-match": "1" } })).status, 400);
});

test("owner can revoke access, but even owner cannot approve without invitation; no request queue exists", async () => {
  assert.equal((await call("admin/access", { user: "alice" })).status, 403);
  assert.equal((await call("admin/invitations", { user: "alice", method: "POST", body: {} })).status, 403);
  assert.equal((await call("access/request", { user: "new", method: "POST", body: {} })).status, 404);
  assert.equal(users.has("new"), false);
  assert.equal((await call("admin/access", { user: "owner", method: "POST", body: { userId: "new", status: "approved" } })).status, 400);
  assert.equal((await call("admin/access", { user: "owner", method: "POST", body: { userId: "alice", status: "denied" } })).status, 200);
  assert.equal((await call("library", { user: "alice" })).status, 403);
  assert.equal((await call("admin/access", { user: "owner", method: "POST", body: { userId: "owner", status: "denied" } })).status, 400);
});

test("repeated cloud saves preserve already-normalized conflict identities and migration history exactly", () => {
  const backup = emptyBackup();
  for (const [id, depth] of [["legacy-1", 1], ["legacy-2", 2]]) {
    backup.data.dives.push({ id, number: 7, location: "Place", site: "Site", computer: {}, decompression: {}, contentHash: id });
    backup.data.profiles.push({ diveId: id, samples: [{ time: 0, depth }] });
  }
  const migrated = normalizeBackup(backup);
  assert.equal(migrated.data.dives.length, 2);
  assert.equal(migrated.data.settings[0].value.length, 1);
  assert.deepEqual(normalizeBackup(migrated), migrated);
});

test("invitations are hashed and can only be redeemed once", async () => {
  const invitation = await call("admin/invitations", { user: "owner", method: "POST", body: {} });
  assert.equal(invitation.status, 201);
  const { token } = invitation.jsonBody;
  assert.equal([...invites.keys()].includes(token), false);
  assert.equal((await call("access/redeem", { user: "new", method: "POST", body: { token } })).status, 200);
  assert.equal((await call("access/redeem", { user: "other", method: "POST", body: { token } })).status, 400);
  assert.equal((await call("library", { user: "other" })).status, 403);
});

test("all cookie-authenticated mutations reject missing/wrong CSRF and foreign origins", async () => {
  for (const [path, user, method, body] of [
    ["library", "alice", "PUT", { backup: emptyBackup() }],
    ["access/request", "new", "POST", {}],
    ["access/redeem", "new", "POST", { token: "a".repeat(64) }],
    ["admin/access", "owner", "POST", { userId: "alice", status: "denied" }],
    ["admin/invitations", "owner", "POST", {}],
  ]) {
    assert.equal((await call(path, { user, method, body, headers: { "x-csrf-token": "" } })).status, 403);
    assert.equal((await call(path, { user, method, body, headers: { origin: "https://evil.example" } })).status, 403);
  }
});

test("response is not cacheable, rejects malformed JSON, and surfaces storage errors", async () => {
  assert.equal((await call("library", { user: "alice" })).headers["Cache-Control"], "no-store");
  assert.equal((await call("library", { user: "alice", method: "PUT", body: [], headers: { "if-match": "0" } })).status, 400);
  assert.equal((await call("library", { user: "alice", method: "PUT", body: {}, headers: { "if-match": "0", "content-length": String(65 * 1024 * 1024) } })).status, 413);
  libraries.get = () => { throw new Error("storage credentials"); };
  const failed = await call("library", { user: "alice" });
  assert.equal(failed.status, 503);
  assert.equal(JSON.stringify(failed).includes("storage credentials"), false);
});
