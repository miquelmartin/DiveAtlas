import { createHash, randomUUID } from "node:crypto";
import { emptyBackup, HttpError } from "./library.js";
import { recordedStops } from "./recorded-stops.js";

const userKey = (id) => createHash("sha256").update(id).digest("hex");
const isMissing = (error) => error.statusCode === 404;
const isPrecondition = (error) => error.statusCode === 409 || error.statusCode === 412;
const stale = () => new HttpError(412, "stale_revision", "Another device changed this library; reload before making changes");
const libraryPath = (id) => `libraries/${userKey(id)}.json`;
const originalPath = (sourceHash, filename) => `${sourceHash}/${userKey(filename)}.uddf`;

export class BlobStore {
  constructor(container, service) {
    this.container = container;
    this.service = service;
  }

  readRange(name, offset, length) {
    return this.container.getBlobClient(name).downloadToBuffer(offset, length);
  }

  async putImmutable(name, data) {
    const blob = this.container.getBlockBlobClient(name);
    const hash = createHash("sha256").update(data).digest("hex");
    try {
      await blob.uploadData(data, {conditions:{ifNoneMatch:"*"},metadata:{hash},
        blobHTTPHeaders:{blobContentMD5:createHash("md5").update(data).digest()}});
    } catch (error) {
      if (!isPrecondition(error)) throw error;
      const saved = await blob.getProperties();
      if (saved.metadata?.hash !== hash || saved.contentLength !== data.length)
        throw Error(`Conflicting immutable data: ${name}`);
    }
  }

  async read(name) {
    try {
      const response = await this.container.getBlobClient(name).download();
      const chunks = [];
      for await (const chunk of response.readableStreamBody) chunks.push(Buffer.from(chunk));
      return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")), revision: response.etag, metadata: response.metadata };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async write(name, value, revision, metadata, maxBytes) {
    const body = Buffer.from(JSON.stringify(value));
    if (maxBytes && body.length > maxBytes) {
      throw new HttpError(413, "too_large", "Library exceeds the 64 MiB limit");
    }
    try {
      const response = await this.container.getBlockBlobClient(name).uploadData(body, {
        conditions: revision === "0" ? { ifNoneMatch: "*" } : { ifMatch: revision },
        metadata,
        blobHTTPHeaders: { blobContentType: "application/json; charset=utf-8", blobCacheControl: "no-store" },
      });
      return response.etag;
    } catch (error) {
      if (isPrecondition(error)) {
        throw stale();
      }
      throw error;
    }
  }

  createSession(key, record) {
    return this.write(`sessions/${key}.json`, record, "0");
  }

  async getSession(key) {
    return (await this.read(`sessions/${key}.json`))?.value;
  }

  deleteSession(key) {
    return this.container.getBlobClient(`sessions/${key}.json`).deleteIfExists();
  }

  async getLibrary(id, knownRevision) {
    if (knownRevision) {
      let properties;
      try {
        properties = await this.container.getBlobClient(libraryPath(id)).getProperties();
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      if ((properties?.etag ?? "0") === knownRevision) {
        if (properties?.metadata?.purge) await this.purgeArchive(properties.metadata.purge);
        return { revision: knownRevision };
      }
    }
    const result = await this.read(libraryPath(id));
    if (result?.metadata?.purge) await this.purgeArchive(result.metadata.purge);
    return result ? { backup: result.value, revision: result.revision } : null;
  }

  async archiveContext(id, revision) {
    let properties;
    try {
      properties = await this.container.getBlobClient(libraryPath(id)).getProperties();
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if ((properties?.etag ?? "0") !== revision) throw stale();
    const { archive, purge } = properties?.metadata ?? {};
    if (purge) await this.purgeArchive(purge);
    return archive;
  }

  async purgeArchive(name) {
    try {
      await this.service.getContainerClient(name).deleteIfExists();
    } catch (error) {
      if (error.code !== "ContainerBeingDeleted") throw error;
    }
  }

  async putLibrary(id, backup, revision, clearSources = false, maxBytes) {
    const archive = await this.archiveContext(id, revision);
    // Retire this generation before deleting it. A concurrent upload can never
    // recreate it. The purge marker survives a service interruption for retry.
    const metadata = archive ? (clearSources ? { purge: archive } : { archive }) : {};
    const next = await this.write(libraryPath(id), backup, revision, metadata, maxBytes);
    if (clearSources && archive) await this.purgeArchive(archive);
    return next;
  }

  async beginArchive(id, revision) {
    if (await this.archiveContext(id, revision)) return revision;
    const archive = `uddf-${randomUUID()}`;
    const container = this.service.getContainerClient(archive);
    await container.create();
    // Only the container pointer committed by CAS may receive any private bytes.
    // Do not clean up on an ambiguous network error: the commit may have succeeded.
    try {
      if (revision === "0") return await this.write(libraryPath(id), emptyBackup(), revision, { archive });
      const result = await this.container.getBlobClient(libraryPath(id)).setMetadata({ archive }, { conditions: { ifMatch: revision } });
      return result.etag;
    } catch (error) {
      if (!isPrecondition(error) && error.status !== 412) throw error;
      await container.deleteIfExists();
      throw stale();
    }
  }

  async original(id, revision, sourceHash, filename) {
    const archive = await this.archiveContext(id, revision);
    if (!archive) throw new HttpError(409, "archive_not_started", "Start a new import before uploading originals");
    return this.service.getContainerClient(archive).getBlockBlobClient(originalPath(sourceHash, filename));
  }

  async archiveOriginal(id, revision, filename, bytes) {
    const sourceHash = userKey(bytes);
    const blob = await this.original(id, revision, sourceHash, filename);
    try {
      await blob.uploadData(bytes, {
        conditions: { ifNoneMatch: "*" },
        metadata: { filename: Buffer.from(filename).toString("base64url"), sourcehash: sourceHash, parsestatus: "not_processed" },
        blobHTTPHeaders: { blobContentType: "application/octet-stream", blobCacheControl: "no-store" },
      });
    } catch (error) {
      if (!["BlobAlreadyExists", "ConditionNotMet"].includes(error.code)) throw error;
    }
    return sourceHash;
  }

  async recordParse(id, revision, { sourceHash, filename, status, importVersion }) {
    const blob = await this.original(id, revision, sourceHash, filename);
    await blob.setMetadata({
      filename: Buffer.from(filename).toString("base64url"), sourcehash: sourceHash,
      parsestatus: status, importversion: String(importVersion),
    });
  }

  async readStops(id, revision, hashes) {
    const archive = await this.archiveContext(id, revision);
    if (!archive) return {};
    const container = this.service.getContainerClient(archive);
    const sources = {};
    for (const hash of hashes) {
      // The same bytes may have been archived under a different filename.
      for await (const blob of container.listBlobsFlat({ prefix: `${hash}/` })) {
        const bytes = await container.getBlockBlobClient(blob.name).downloadToBuffer();
        if (userKey(bytes) !== hash) throw new HttpError(409, "source_mismatch", "Archived source hash mismatch");
        sources[hash] = await recordedStops(bytes);
        break;
      }
    }
    return sources;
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
