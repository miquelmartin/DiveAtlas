import { createHash } from "node:crypto";
import { HttpError } from "./library.js";

const userKey = (id) => createHash("sha256").update(id).digest("hex");
const isMissing = (error) => error.statusCode === 404;
const isPrecondition = (error) => error.statusCode === 409 || error.statusCode === 412;

export class BlobStore {
  constructor(container) {
    this.container = container;
  }

  async read(name) {
    try {
      const response = await this.container.getBlobClient(name).download();
      const chunks = [];
      for await (const chunk of response.readableStreamBody) chunks.push(Buffer.from(chunk));
      return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")), revision: response.etag };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async write(name, value, revision) {
    const body = Buffer.from(JSON.stringify(value));
    try {
      const response = await this.container.getBlockBlobClient(name).uploadData(body, {
        conditions: revision === "0" ? { ifNoneMatch: "*" } : { ifMatch: revision },
        blobHTTPHeaders: { blobContentType: "application/json; charset=utf-8", blobCacheControl: "no-store" },
      });
      return response.etag;
    } catch (error) {
      if (isPrecondition(error)) {
        throw new HttpError(412, "stale_revision", "Another device changed this library; reload before making changes");
      }
      throw error;
    }
  }

  async getLibrary(id) {
    const result = await this.read(`libraries/${userKey(id)}.json`);
    return result ? { backup: result.value, revision: result.revision } : null;
  }

  putLibrary(id, backup, revision) {
    return this.write(`libraries/${userKey(id)}.json`, backup, revision);
  }

  async access() {
    return (await this.read("access/state.json")) ??
      { value: { users: {}, invitations: {} }, revision: "0" };
  }

  async updateAccess(change) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { value, revision } = await this.access();
      const result = change(value);
      try {
        await this.write("access/state.json", value, revision);
        return result;
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 412) throw error;
      }
    }
    throw new HttpError(503, "access_busy", "Access management is busy; try again shortly");
  }

  async getUser(id) {
    return (await this.access()).value.users[userKey(id)];
  }

  async listAccess() {
    const { value } = await this.access();
    return { users: Object.values(value.users), invitations: Object.values(value.invitations) };
  }

  setAccess(id, status) {
    return this.updateAccess((state) => {
      const user = state.users[userKey(id)];
      if (!user) throw new HttpError(404, "user_not_found", "The user has not accepted an invitation");
      user.status = status;
      user.updatedAt = new Date().toISOString();
    });
  }

  createInvitation(invitation) {
    return this.updateAccess((state) => {
      const now = new Date().toISOString();
      for (const [id, record] of Object.entries(state.invitations)) {
        if (record.expiresAt <= now) delete state.invitations[id];
      }
      if (Object.keys(state.invitations).length >= 100) {
        throw new HttpError(409, "invitations_full", "There are already 100 unexpired invitations");
      }
      state.invitations[invitation.id] = invitation;
    });
  }

  redeemInvitation(id, user) {
    return this.updateAccess((state) => {
      const invitation = state.invitations[id];
      if (!invitation || invitation.usedAt || invitation.expiresAt <= new Date().toISOString()) {
        throw new HttpError(400, "invalid_invitation", "Invitation is invalid or expired");
      }
      if (!state.users[userKey(user.id)] && Object.keys(state.users).length >= 1000) {
        throw new HttpError(503, "accounts_full", "The account registry is full; contact the owner");
      }
      invitation.usedAt = new Date().toISOString();
      invitation.usedBy = user.id;
      state.users[userKey(user.id)] = {
        ...user,
        status: "approved",
        approvedAt: invitation.usedAt,
      };
      return state.users[userKey(user.id)].status;
    });
  }
}
