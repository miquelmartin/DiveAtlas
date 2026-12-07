import { createHash, randomBytes } from "node:crypto";
import { emptyBackup, HttpError, normalizeBackup } from "./library.js";

export const MAX_BODY_BYTES = 64 * 1024 * 1024;
const hash = (value) => createHash("sha256").update(value).digest("hex");

export function createApi({ store, auth, origin, ownerId, log = console.error }) {
  if (!origin || new URL(origin).origin !== origin || !ownerId) {
    throw new Error("An exact application origin and explicit owner subject are required");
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
      let access;
      if (session) {
        access = session.user.id === ownerId
          ? { status: "owner", ...session.user }
          : (await store.getUser(session.user.id)) ?? { ...session.user, status: "uninvited" };
      }
      if (path === "/api/session" && method === "GET") {
        return respond(200, {
          status: access?.status ?? "unauthenticated",
          user: session?.user ?? null,
          csrfToken: session?.csrfToken ?? null,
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
      if (path === "/api/library" && method === "GET") {
        const library = (await store.getLibrary(session.user.id)) ?? { backup: emptyBackup(), revision: "0" };
        return respond(200, library, { ETag: library.revision });
      }
      if (path === "/api/library" && method === "PUT") {
        const revision = request.headers.get("if-match");
        if (!revision) throw new HttpError(428, "revision_required", "Load the library before making changes");
        if (revision.length > 200 || /[*,\s]/.test(revision)) {
          throw new HttpError(400, "invalid_revision", "Use the exact library revision, not a wildcard or list");
        }
        const { backup } = await readBody();
        const normalized = normalizeBackup(backup);
        const nextRevision = await store.putLibrary(session.user.id, normalized, revision);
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
