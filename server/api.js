import { createHash, randomBytes } from "node:crypto";
import { emptyBackup, HttpError, normalizeBackup } from "./library.js";
import { patchMappings } from "../src/utils.js";
import { temperatureService } from "./sst.js";

export const MAX_BODY_BYTES = 64 * 1024 * 1024;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const validFilename = (name) => typeof name === "string" && /\.uddf$/i.test(name) &&
  Buffer.byteLength(name) <= 1024 && !/[\u0000-\u001f\\/]/.test(name);

function requiredRevision(request) {
  const revision = request.headers.get("if-match");
  if (!revision) throw new HttpError(428, "revision_required", "Load the library before making changes");
  if (revision.length > 200 || /[*,\s]/.test(revision)) {
    throw new HttpError(400, "invalid_revision", "Use the exact library revision, not a wildcard or list");
  }
  return revision;
}

export function createApi({ loadAccess, auth, origin, log = console.error }) {
  const temperature = temperatureService();
  if (!origin || new URL(origin).origin !== origin || typeof loadAccess !== "function") {
    throw new Error("An exact application origin and access configuration are required");
  }

  return async function handle(request) {
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    };
    const respond = (status, body, extra = {}) => ({ status, headers: { ...headers, ...extra }, jsonBody: body });
    try {
      const path = new URL(request.url).pathname;
      const method = request.method.toUpperCase();
      const session = await auth.session(request);
      if (!session && path === "/api/session" && method === "GET") {
        return respond(200, { status: "unauthenticated", user: null, csrfToken: null });
      }
      let ownerId, store, access;
      try {
        ({ ownerId, store } = loadAccess());
        if (!ownerId || !store) throw new Error("Explicit owner and library storage are required");
        if (session) {
          access = session.user.id === ownerId
            ? { status: "owner", ...session.user }
            : (await store.getUser(session.user.id)) ?? { ...session.user, status: "uninvited" };
        }
      } catch (error) {
        if (!session || path !== "/api/session" || method !== "GET") throw error;
        log("Session verified but library access unavailable", { name: error.name, code: error.code });
        return respond(200, { status: "access_unavailable", user: session.user, csrfToken: session.csrfToken });
      }
      if (path === "/api/session" && method === "GET") {
        return respond(200, {
          status: access.status,
          user: session.user,
          csrfToken: session.csrfToken,
        });
      }
      if (!session) throw new HttpError(401, "unauthenticated", "Sign in with your Microsoft account");
      if (!["GET", "HEAD"].includes(method)) {
        if (request.headers.get("origin") !== origin ||
            !auth.validCsrf(session, request.headers.get("x-csrf-token"))) {
          throw new HttpError(403, "csrf", "Refresh this page before trying again");
        }
      }
      const readBody = async () => {
        const contentLength = request.headers.get("content-length");
        if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
          throw new HttpError(413, "too_large", "Library exceeds the 64 MiB request limit");
        }
        if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          throw new HttpError(400, "invalid_json", "Send an application/json body");
        }
        const text = await request.text();
        if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
          throw new HttpError(413, "too_large", "Library exceeds the 64 MiB request limit");
        }
        try {
          const value = JSON.parse(text);
          if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
          return value;
        } catch {
          throw new HttpError(400, "invalid_json", "Request body must be a JSON object");
        }
      };
      if (path === "/api/access/request") {
        throw new HttpError(404, "not_found", "Enrollment is by owner invitation only");
      }
      if (path === "/api/access/redeem" && method === "POST") {
        const { token } = await readBody();
        if (access.status === "owner") throw new HttpError(400, "owner_immutable", "Owner access cannot be changed");
        if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
          throw new HttpError(400, "invalid_invitation", "Invitation is invalid or expired");
        }
        const status = await store.redeemInvitation(hash(token), session.user);
        return respond(200, { status });
      }
      if (path.startsWith("/api/admin/")) {
        if (access.status !== "owner") throw new HttpError(403, "owner_required", "Only the owner can manage access");
        if (path === "/api/admin/access" && method === "GET") {
          return respond(200, await store.listAccess());
        }
        if (path === "/api/admin/access" && method === "POST") {
          const { userId, status } = await readBody();
          if (typeof userId !== "string" || !userId || status !== "denied") {
            throw new HttpError(400, "invalid_access", "Only revocation is supported; new access requires an invitation");
          }
          if (userId === ownerId) throw new HttpError(400, "owner_immutable", "Owner access cannot be changed");
          await store.setAccess(userId, status);
          return respond(200, { status });
        }
        if (path === "/api/admin/invitations" && method === "POST") {
          await readBody();
          const token = randomBytes(32).toString("hex");
          const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
          await store.createInvitation({ id: hash(token), expiresAt });
          return respond(201, { token, expiresAt });
        }
        throw new HttpError(404, "not_found", "Endpoint not found");
      }
      if (!["approved", "owner"].includes(access.status)) {
        throw new HttpError(403, "invitation_required", "An invitation from the owner is required to use the library");
      }
      if (method === "GET" && path.startsWith("/api/sst/")) return await temperature(path, store);
      if (path === "/api/sources/begin" && method === "POST") {
        return respond(200, { revision: await store.beginArchive(session.user.id, requiredRevision(request)) });
      }
      if (path === "/api/sources/stops" && method === "POST") {
        if (request.headers.get("x-diveatlas-account") !== session.user.id) {
          throw new HttpError(403, "account_changed", "Account changed; refresh the library");
        }
        const revision = requiredRevision(request);
        const { hashes } = await readBody();
        if (!Array.isArray(hashes) || !hashes.length || hashes.length > 8 ||
            hashes.some(hash => typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) {
          throw new HttpError(400, "invalid_sources", "Supply up to eight UDDF source hashes");
        }
        return respond(200, { sources: await store.readStops(session.user.id, revision, hashes) });
      }
      if (path === "/api/sources" && method === "PUT") {
        const revision = requiredRevision(request);
        if (request.headers.get("content-type") !== "application/octet-stream") {
          throw new HttpError(415, "invalid_source", "Upload the original UDDF file bytes");
        }
        let filename;
        try { filename = decodeURIComponent(request.headers.get("x-source-name") ?? ""); }
        catch { throw new HttpError(400, "invalid_filename", "Invalid encoded filename"); }
        if (!validFilename(filename)) throw new HttpError(400, "invalid_filename", "A UDDF filename is required");
        const tooLarge = () => new HttpError(413, "too_large", "Original exceeds the 64 MiB per-file limit");
        if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw tooLarge();
        const bytes = Buffer.from(await request.arrayBuffer());
        if (bytes.length > MAX_BODY_BYTES) throw tooLarge();
        return respond(200, { sourceHash: await store.archiveOriginal(session.user.id, revision, filename, bytes) });
      }
      if (path === "/api/sources/result" && method === "POST") {
        const revision = requiredRevision(request);
        const { filename, sourceHash, status, importVersion } = await readBody();
        if (!validFilename(filename) || typeof sourceHash !== "string" || !/^[0-9a-f]{64}$/.test(sourceHash) ||
            !["parsed", "duplicate", "conflict", "no_dives", "processing_failed"].includes(status) ||
            !Number.isSafeInteger(importVersion) || importVersion < 1) {
          throw new HttpError(400, "invalid_result", "Invalid UDDF processing result");
        }
        await store.recordParse(session.user.id, revision, { filename, sourceHash, status, importVersion });
        return respond(200, { status });
      }
      if (path === "/api/library" && method === "GET") {
        const account = request.headers.get("x-diveatlas-account");
        if (account && account !== session.user.id) throw new HttpError(403, "account_changed", "Account changed; refresh the library");
        const known = request.headers.get("if-none-match");
        const library = (await store.getLibrary(session.user.id, known)) ?? { backup: emptyBackup(), revision: "0" };
        if (known === library.revision) return { status: 304, headers: { ...headers, ETag: library.revision } };
        return respond(200, library, { ETag: library.revision });
      }
      if (path === "/api/library/mappings" && method === "PATCH") {
        if (request.headers.get("x-diveatlas-account") !== session.user.id) {
          throw new HttpError(403, "account_changed", "Account changed; refresh the library");
        }
        const revision = requiredRevision(request);
        const changes = await readBody();
        const { upsert, remove } = changes;
        if (!Array.isArray(upsert) || !Array.isArray(remove) || (!upsert.length && !remove.length) ||
            upsert.some(row => !row?.key) ||
            Object.keys(changes).length !== 2 || remove.some(key => typeof key !== "string" || !key) ||
            new Set([...remove, ...upsert.map(row => row?.key)]).size !== remove.length + upsert.length) {
          throw new HttpError(400, "invalid_mappings", "Supply distinct mapping rows and removal keys");
        }
        const library = await store.getLibrary(session.user.id);
        if ((library?.revision ?? "0") !== revision) {
          throw new HttpError(412, "stale_revision", "Another device changed this library; reload before making changes");
        }
        const backup = library?.backup ?? emptyBackup();
        const mappings = patchMappings(backup.data.mappings, changes);
        const next = { ...backup, data: { ...backup.data, mappings } };
        normalizeBackup(next);
        const nextRevision = await store.putLibrary(session.user.id, next, revision, false, MAX_BODY_BYTES);
        return respond(200, { revision: nextRevision }, { ETag: nextRevision });
      }
      if (path === "/api/library" && method === "PUT") {
        const revision = requiredRevision(request);
        const { backup, clearSources = false } = await readBody();
        const normalized = normalizeBackup(backup);
        if (typeof clearSources !== "boolean" || (clearSources &&
            ["dives", "profiles", "imports", "mappings", "settings"].some((key) => normalized.data[key]?.length))) {
          throw new HttpError(400, "invalid_clear", "Clear originals only when clearing the entire library");
        }
        const nextRevision = await store.putLibrary(session.user.id, normalized, revision, clearSources);
        return respond(200, { revision: nextRevision }, { ETag: nextRevision });
      }
      throw new HttpError(404, "not_found", "Endpoint not found");
    } catch (error) {
      if (error instanceof HttpError) return respond(error.status, { error: { code: error.code, message: error.message } });
      log("DiveAtlas API failed", { name: error.name, code: error.code });
      return respond(503, { error: { code: "service_unavailable", message: "The service is unavailable; your changes were not confirmed. Reload before retrying." } });
    }
  };
}
