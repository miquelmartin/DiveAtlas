import { APP_VERSION, BACKUP_FORMAT, BACKUP_VERSION } from "./config.js";
import { createBackup, validateBackup } from "./backup.js";
import { openDatabase, replaceLibrary } from "./db.js";
import { CloudCache } from "./cloud-cache.js";
import { deriveDecoDive, normalizedDivePayload, patchMappings, profileFingerprint, sha256Text, stableStringify } from "./utils.js";

function emptyBackup() {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: APP_VERSION,
    createdAt: new Date().toISOString(),
    data: { dives: [], profiles: [], mappings: [], imports: [], settings: [] },
  };
}

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

class NetworkError extends Error {}
const NOT_MODIFIED = Symbol("not modified");

// Fetch doesn't expose upload progress. Send the original File as the request
// body and keep the same response, CSRF and revision checks as other writes.
function uploadOriginal(path, headers, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", path);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = event => onProgress(file, event.loaded);
    xhr.onerror = () => reject(new NetworkError("Connection lost while uploading the original"));
    xhr.onabort = () => reject(new NetworkError("Original upload interrupted"));
    xhr.onload = () => resolve(new Response(xhr.responseText, { status: xhr.status }));
    xhr.send(file);
  });
}

export class CloudLibrary {
  constructor({ fetcher = globalThis.fetch.bind(globalThis), cache = new CloudCache(), onChange = () => {} } = {}) {
    this.fetcher = fetcher;
    this.cache = cache;
    this.onChange = onChange;
    this.session = { status: "unverified", user: null, csrfToken: null };
    this.backup = emptyBackup();
    this.revision = null;
    this.online = false;
    this.offlineSnapshot = false;
    this.verifiedPreview = false;
    this.signingOut = false;
    this.busy = false;
    this.snapshotUserId = null;
    this.message = "";
    this.epoch = 0;
    this.channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("diveatlas-account");
    this.channel?.addEventListener("message", () => {
      this.reset("Account changed in another tab. Refresh to verify your identity.");
      this.onChange();
    });
  }

  get writable() {
    return this.online && !this.busy && ["approved", "owner"].includes(this.session.status);
  }

  get mapAccountId() {
    if ((this.online || this.verifiedPreview) && ["approved", "owner"].includes(this.session.status) &&
        this.session.user.id === this.snapshotUserId) return this.snapshotUserId;
    // A speculative device preview or an unreachable API on a connected browser
    // is not offline admission. Only a bound snapshot recovered after network loss is.
    return this.offlineSnapshot && navigator.onLine === false ? this.snapshotUserId : null;
  }

  reset(message) {
    this.epoch += 1;
    this.session = { status: "unverified", user: null, csrfToken: null };
    this.backup = emptyBackup();
    this.revision = null;
    this.snapshotUserId = null;
    this.online = false;
    this.offlineSnapshot = false;
    this.verifiedPreview = false;
    this.message = message;
  }

  async forget(message = "Signed out. This device's cloud cache has been removed.") {
    this.reset(message);
    this.onChange();
    await this.cache.clear();
    this.channel?.postMessage("invalidate");
  }

  async request(path, { method = "GET", body, revision, ifUnchanged, expectedUser, file, onUploadProgress } = {}) {
    const epoch = this.epoch;
    const headers = { Accept: "application/json" };
    if (method !== "GET") {
      headers["Content-Type"] = file ? "application/octet-stream" : "application/json";
      headers["X-CSRF-Token"] = this.session.csrfToken ?? "";
    }
    if (file) headers["X-Source-Name"] = encodeURIComponent(file.name);
    if (revision !== undefined) headers["If-Match"] = revision;
    if (ifUnchanged != null) headers["If-None-Match"] = ifUnchanged;
    if (expectedUser) headers["X-DiveAtlas-Account"] = expectedUser;
    let response;
    try {
      response = file ? await uploadOriginal(path, headers, file, onUploadProgress) : await this.fetcher(path, {
        method, headers, credentials: "same-origin", cache: "no-store",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      if (error instanceof TypeError) throw new NetworkError(error.message, { cause: error });
      throw error;
    }
    if (epoch === this.epoch && (response.status === 401 || response.status === 403)) {
      await this.forget("Sign-in or access is no longer valid. Cached data has been removed.");
    }
    if (response.status === 304 && ifUnchanged != null) return NOT_MODIFIED;
    const payload = await response.json();
    if (!response.ok) {
      throw new ApiError(payload.error?.message ?? `Request failed (${response.status})`, response.status, payload.error?.code);
    }
    return payload;
  }

  async verifySession() {
    const previousStatus = this.session.status;
    let epoch = this.epoch;
    const session = await this.request("/api/session");
    if (this.epoch !== epoch) throw new Error("Account changed while verifying. Refresh to sign in again.");
    if (!["unauthenticated", "uninvited", "approved", "owner", "denied", "access_unavailable"].includes(session.status) ||
        (session.status === "unauthenticated" ? session.user !== null || session.csrfToken !== null
          : !session.user?.id || typeof session.user.id !== "string" || typeof session.csrfToken !== "string")) {
      throw new Error("Invalid session response");
    }
    const previousId = this.session.user?.id ?? this.snapshotUserId;
    if (previousId && previousId !== session.user?.id) {
      epoch += 1;
      await this.forget("Microsoft account changed.");
      if (this.epoch !== epoch) throw new Error("Account changed while verifying. Refresh to sign in again.");
    }
    this.session = session;
    if (!["approved", "owner"].includes(session.status)) {
      if (this.snapshotUserId || ["approved", "owner"].includes(previousStatus)) this.epoch += 1;
      this.backup = emptyBackup();
      this.revision = null;
      this.snapshotUserId = null;
      this.onChange();
      epoch = this.epoch;
      await this.cache.clear();
      if (this.epoch !== epoch) throw new Error("Account changed while verifying. Refresh to sign in again.");
      this.channel?.postMessage("invalidate");
    }
    return session;
  }

  async refresh({ fromDevice = false } = {}) {
    if (this.busy || this.signingOut) throw new Error("Wait for the current library change to finish.");
    this.busy = true;
    this.online = false;
    this.offlineSnapshot = false;
    this.message = "";
    this.onChange();
    const bootEpoch = this.epoch;
    let epoch = bootEpoch;
    let verified = false, preview = fromDevice;
    const cacheRead = this.cache.read().then(entry => {
      if (!entry || !preview || this.epoch !== bootEpoch || this.revision !== null) return entry;
      const { status, user } = this.session;
      if (status !== "unverified" && !(["approved", "owner"].includes(status) && user.id === entry.user.id)) return entry;
      if (!entry.revision || typeof entry.revision !== "string") return;
      try {
        validateBackup(entry.backup);
      } catch (error) {
        console.warn("Ignoring invalid DiveAtlas device cache:", error.message);
        return;
      }
      this.backup = entry.backup;
      this.revision = entry.revision;
      this.snapshotUserId = entry.user.id;
      this.message = "Viewing the saved library on this device. Read only.";
      this.onChange();
      return entry;
    });
    try {
      const [session, previousCache] = await Promise.all([
        this.verifySession().then(result => { verified = true; epoch = this.epoch; return result; }),
        cacheRead,
      ]);
      if (this.epoch !== epoch) return;
      if (!["approved", "owner"].includes(session.status)) {
        this.message = session.status === "access_unavailable" ? "Signed in with Microsoft. Library access cannot be verified yet. Refresh once setup or service is available."
          : session.status === "uninvited" ? "An invitation from the owner is required. Redeem your token in Account."
          : session.status === "denied" ? "Access has been revoked. A new owner-issued invitation is required."
            : "Sign in with Microsoft to access your private library.";
        return;
      }
      if (previousCache && previousCache.user.id !== session.user.id) this.channel?.postMessage("invalidate");
      const token = await this.cache.bind(session.user.id);
      if (this.epoch !== epoch) return;
      const ifUnchanged = this.snapshotUserId === session.user.id && previousCache?.user.id === session.user.id &&
        previousCache.revision === this.revision ? this.revision : null;
      const fetching = this.request("/api/library", { ifUnchanged, expectedUser: session.user.id });
      if (ifUnchanged !== null) {
        // The server approved this identity and the device supplied its bound,
        // validated viewport. Draw it while reconciling; writes still wait.
        this.verifiedPreview = true;
        this.onChange();
      }
      const library = await fetching;
      if (this.session.user?.id !== session.user.id || this.epoch !== epoch) {
        throw new Error("Account changed while loading. Refresh to verify your identity.");
      }
      if (library !== NOT_MODIFIED) {
        validateBackup(library.backup);
        if (typeof library.revision !== "string") throw new Error("Invalid library revision");
        const entry = { ...library, user: session.user, cachedAt: new Date().toISOString() };
        await this.cache.write(entry, token);
        if (this.epoch !== epoch) return;
        this.backup = library.backup;
        this.revision = library.revision;
        this.snapshotUserId = session.user.id;
      } else if (!await this.cache.stillBound(session.user.id, token)) {
        throw new Error("Account changed in another tab. Refresh to verify your identity.");
      }
      if (this.epoch !== epoch) return;
      this.cacheToken = token;
      this.online = true;
      this.message = "Cloud library up to date. Changes require a connection.";
    } catch (error) {
      preview = false;
      if (this.epoch !== epoch) return;
      this.online = false;
      if (!verified) {
        this.session = { status: "unverified", user: null, csrfToken: null };
      }
      const cached = error instanceof NetworkError ? await cacheRead : undefined;
      if (this.epoch !== epoch) return;
      if (cached &&
          ["unverified", "approved", "owner"].includes(this.session.status) &&
          (!this.session.user || this.session.user.id === cached.user.id)) {
        validateBackup(cached.backup);
        if (this.revision !== cached.revision || this.snapshotUserId !== cached.user.id) this.backup = cached.backup;
        this.revision = cached.revision;
        this.snapshotUserId = cached.user.id;
        this.offlineSnapshot = navigator.onLine === false && typeof cached.revision === "string" && !!cached.revision;
        this.message = `Offline/stale cached library for ${cached.user.name}. Identity is not verified offline. Last saved ${cached.cachedAt}. ${error.message}`;
      } else {
        this.backup = emptyBackup();
        this.revision = null;
        this.snapshotUserId = null;
        this.message = `Cloud library unavailable: ${error.message}`;
      }
    } finally {
      this.verifiedPreview = false;
      this.busy = false;
      this.onChange();
      if (this.writable) void this.recoverRecordedStops();
    }
  }

  async recoverRecordedStops() {
    const { backup, revision, epoch, cacheToken } = this;
    const user = this.session.user;
    const current = () => this.writable && this.backup === backup && this.epoch === epoch &&
      this.revision === revision && this.session.user?.id === user.id;
    const { profiles, dives, imports } = backup.data;
    const pending = new Map(profiles.filter(p => !p.decoStops).map(p => [p.diveId, p]));
    if (!pending.size) return;
    const records = imports.filter(r => /^[a-f0-9]{64}$/.test(r.sourceHash) &&
      r.diveIds.some(id => pending.has(id)));
    const byId = new Map(dives.map(d => [d.id, d]));
    const matches = new Map();
    try {
      for (let i = 0; i < records.length; i += 8) {
        if (!current()) return;
        const batch = records.slice(i, i + 8);
        const { sources } = await this.request("/api/sources/stops", {
          method: "POST", revision, expectedUser: user.id, body: { hashes: batch.map(r => r.sourceHash) },
        });
        if (!current()) return;
        for (const record of batch) {
          const source = sources[record.sourceHash];
          if (!source) continue;
          for (const id of record.diveIds) {
            const profile = pending.get(id), dive = byId.get(id);
            if (!profile || (record.status === "conflict" && record.sourceName !== dive.sourceName)) continue;
            const key = await profileFingerprint(dive.number, profile.samples);
            for (const { fingerprint, decoStops, unplacedStopDepth, stopBreaks } of source) {
              if (fingerprint !== key) continue;
              const evidence = { decoStops };
              if (unplacedStopDepth) evidence.unplacedStopDepth = unplacedStopDepth;
              if (stopBreaks) evidence.stopBreaks = stopBreaks;
              // Older imports could deduplicate sources that differed only in discarded stop tags.
              if (matches.has(id) && stableStringify(matches.get(id)) !== stableStringify(evidence)) {
                matches.delete(id);
                pending.delete(id);
                break;
              }
              matches.set(id, evidence);
            }
          }
        }
      }
      const recovered = new Map();
      for (const [id, evidence] of matches) {
        if (!current()) return;
        const dive = byId.get(id), profile = { ...pending.get(id), ...evidence };
        const contentHash = await sha256Text(stableStringify(normalizedDivePayload(dive, profile)));
        recovered.set(id, { profile, dive: { ...dive, contentHash, decoDive: deriveDecoDive(profile) } });
      }
      if (!recovered.size || !current()) return;
      const updated = { ...backup, data: { ...backup.data,
        dives: dives.map(d => recovered.get(d.id)?.dive ?? d),
        profiles: profiles.map(p => recovered.get(p.diveId)?.profile ?? p),
      } };
      validateBackup(updated);
      await this.cache.write({ backup: updated, revision, user, cachedAt: new Date().toISOString() },
        cacheToken, { sameRevision: true });
      if (!current()) return;
      this.backup = updated;
      this.onChange();
    } catch (error) {
      if (!current()) return;
      this.message = `Recorded stops unavailable. Refresh to retry. ${error.message}`;
      this.onChange();
    }
  }

  changeMappings(prepare) {
    return this.mutate(prepare, { mappingsOnly: true });
  }

  async mutate(operation, { archiveSources = false, clearSources = false, onUploadProgress = () => {}, mappingsOnly = false } = {}) {
    if (!this.writable) throw new Error("Connect, sign in, and refresh your approved library before making changes.");
    const userId = this.session.user.id;
    let revision = this.revision;
    const epoch = this.epoch;
    this.busy = true;
    this.onChange();
    const name = `diveatlas-staging-${crypto.randomUUID()}`;
    let database;
    try {
      await this.verifySession();
      if (this.session.user?.id !== userId || !["approved", "owner"].includes(this.session.status) || this.epoch !== epoch) {
        throw new Error("Account or approval changed. Refresh before trying again.");
      }
      const checkAccount = () => {
        if (this.epoch !== epoch || this.session.user?.id !== userId) throw new Error("Account changed during import");
      };
      if (mappingsOnly) {
        const { data } = this.backup;
        const { upsert, remove, result } = await operation(data.mappings);
        checkAccount();
        if (!upsert.length && !remove.length) {
          this.message = "No library changes submitted.";
          return { result, changed: false };
        }
        if (!await this.cache.stillBound(userId, this.cacheToken)) throw new Error("Account changed in another tab.");
        checkAccount();
        const body = { upsert, remove };
        const saved = await this.request("/api/library/mappings", { method: "PATCH", body, revision, expectedUser: userId });
        checkAccount();
        if (!saved?.revision || typeof saved.revision !== "string" || saved.revision === revision) {
          throw new Error("Invalid saved library revision");
        }
        const mappings = patchMappings(data.mappings, body);
        await this.cache.writeMappings(userId, this.cacheToken, revision, saved.revision, mappings);
        checkAccount();
        this.backup = { ...this.backup, data: { ...data, mappings } };
        this.revision = saved.revision;
        this.message = "Saved to your private cloud library.";
        return { result, changed: true };
      }
      const token = await this.cache.bind(userId);
      database = openDatabase(globalThis.indexedDB, name);
      await replaceLibrary(this.backup.data, database);
      let archive;
      if (archiveSources) {
        checkAccount();
        const started = await this.request("/api/sources/begin", { method: "POST", revision });
        if (typeof started.revision !== "string") throw new Error("Source archive was not confirmed");
        revision = started.revision;
        archive = {
          upload: async (file) => {
            checkAccount();
            const result = await this.request("/api/sources", { method: "PUT", revision, file, onUploadProgress });
            if (typeof result.sourceHash !== "string" || !/^[0-9a-f]{64}$/.test(result.sourceHash)) {
              throw new Error("Server did not confirm the original file hash");
            }
            return result.sourceHash;
          },
          record: (body) => {
            checkAccount();
            return this.request("/api/sources/result", { method: "POST", revision, body });
          },
        };
      }
      const outcome = await operation(database, archive);
      const backup = await createBackup(database);
      validateBackup(backup);
      if (this.epoch !== epoch) throw new Error("Account changed. No library changes were submitted.");
      const saved = await this.request("/api/library", { method: "PUT", body: { backup, ...(clearSources ? { clearSources } : {}) }, revision });
      if (typeof saved.revision !== "string") throw new Error("Invalid saved library revision; refresh before trying again.");
      if (this.epoch !== epoch) throw new Error("Account changed while saving. Refresh to check the cloud library.");
      await this.cache.write({ backup, revision: saved.revision, user: this.session.user, cachedAt: new Date().toISOString() }, token);
      if (this.epoch !== epoch) throw new Error("Account changed while saving. Refresh to check the cloud library.");
      this.backup = backup;
      this.cacheToken = token;
      this.revision = saved.revision;
      this.message = "Saved to your private cloud library.";
      return outcome;
    } catch (error) {
      this.online = false;
      this.message = error.status === 412
        ? "Another device changed the library. Refresh, review its changes, then repeat your import or change. Nothing was overwritten."
        : `Change not confirmed: ${error.message} Refresh before trying again.`;
      throw new Error(this.message);
    } finally {
      try {
        if (database) {
          (await database).close();
          await new Promise((resolve, reject) => {
            const request = indexedDB.deleteDatabase(name);
            request.onsuccess = resolve;
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error("Temporary import storage could not be removed"));
          });
        }
      } finally {
        this.busy = false;
        this.onChange();
        if (this.writable) void this.recoverRecordedStops();
      }
    }
  }

  async access(path, body) {
    if (!this.online && !["uninvited", "denied", "owner"].includes(this.session.status)) {
      throw new Error("Connect and verify your Microsoft account first.");
    }
    const epoch = this.epoch;
    const userId = this.session.user?.id;
    await this.verifySession();
    if (this.epoch !== epoch || this.session.user?.id !== userId) {
      throw new Error("Account changed. Refresh before managing access.");
    }
    const response = await this.request(path, { method: "POST", body });
    if (this.epoch !== epoch) throw new Error("Account changed while managing access. Refresh to check the result.");
    return response;
  }

  async signOut() {
    this.signingOut = true;
    try {
      // Capture the CSRF token for logout, but lock the map and invalidate the
      // device binding now, rather than waiting for the server to respond.
      const logout = this.request("/api/auth/logout", { method: "POST", body: {} })
        .then(() => null, error => error.status === 401 ? null : error);
      await this.forget();
      const failure = await logout;
      if (failure) throw new Error("Local cache removed, but server sign-out is unconfirmed. Reconnect and sign out again.", { cause: failure });
      this.session = { status: "unauthenticated", user: null, csrfToken: null };
    } finally {
      this.signingOut = false;
      this.onChange();
    }
  }
}
