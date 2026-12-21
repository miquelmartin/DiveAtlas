import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudCache } from "../src/cloud-cache.js";
import { CloudLibrary } from "../src/cloud-library.js";
import { applyMappings } from "../src/db.js";
import { profileFingerprint } from "../src/utils.js";
import { APP_VERSION, BACKUP_FORMAT, BACKUP_VERSION } from "../src/config.js";

const opened = [];
const empty = () => ({
  format: BACKUP_FORMAT, version: BACKUP_VERSION, appVersion: APP_VERSION,
  createdAt: "2026-01-01T00:00:00.000Z",
  data: { dives: [], profiles: [], mappings: [], imports: [], settings: [] },
});
const mapping = { key: "place|site", location: "Place", site: "Site", latitude: 1, longitude: 2, confidence: "Exact" };
const account = (id = "a", status = "approved") => ({ status, user: { id, name: `User ${id}` }, csrfToken: "csrf" });
const response = (payload, status = 200) => ({ ok: status < 400, status, json: async () => payload });

function client(handler) {
  const name = `cloud-test-${crypto.randomUUID()}`;
  const cache = new CloudCache(indexedDB, name);
  const fetcher = vi.fn(handler);
  const cloud = new CloudLibrary({ cache, fetcher });
  opened.push({ name, cache, cloud });
  return { cloud, cache, fetcher };
}

afterEach(async () => {
  for (const { name, cache, cloud } of opened.splice(0)) {
    cloud.channel?.close();
    (await cache.connection).close();
    indexedDB.deleteDatabase(name);
  }
});

describe("cloud-authoritative libraries", () => {
  it("recovers only matching archived samples after a 304 and retains stop evidence offline without a cloud save", async () => {
    const backup = empty(), sourceHash = "a".repeat(64);
    const samples = [{ time: 0, depth: 0 }, { time: 60, depth: 18, nodeco: 0 }];
    for (const id of ["match", "different", "ambiguous"]) {
      backup.data.dives.push({ id, number: id === "ambiguous" ? 5 : 4, location: "Island", site: "Reef", contentHash: id,
        computer: {}, decompression: {}, decoDive: false });
      backup.data.profiles.push({ diveId: id, samples: id === "different" ? samples.slice(0, 1) : samples });
    }
    backup.data.imports.push({ recordId: `source:${sourceHash}`, sourceHash, status: "complete", diveIds: ["match", "different", "ambiguous"] });
    const fingerprint = await profileFingerprint(4, samples);
    const ambiguous = await profileFingerprint(5, samples);
    const { cloud, cache, fetcher } = client((path, options) => {
      if (path === "/api/session") return response(account());
      if (path === "/api/library") return response(null, 304);
      expect(path).toBe("/api/sources/stops");
      expect(options.headers).toMatchObject({ "If-Match": "r1", "X-DiveAtlas-Account": "a" });
      return response({ sources: { [sourceHash]: [
        { fingerprint, decoStops: { 1: 6 } },
        { fingerprint: ambiguous, decoStops: {} },
        { fingerprint: ambiguous, decoStops: { 1: 3 } },
      ] } });
    });
    await cache.write({ user: account().user, revision: "r1", backup }, await cache.bind("a"));
    await cloud.refresh({ fromDevice: true });
    await vi.waitFor(() => expect(cloud.backup.data.dives[0].decoDive).toBe(true));
    const cached = await cache.read();
    expect(cached.backup.data.profiles[0]).toMatchObject({ samples, decoStops: { 1: 6 } });
    expect(cached.backup.data.profiles[1].decoStops).toBeUndefined();
    expect(cached.backup.data.profiles[2].decoStops).toBeUndefined();
    expect(fetcher.mock.calls.some(([, o]) => o.method === "PUT")).toBe(false);
    expect(cached.revision).toBe("r1");
  });

  it("does not let late stop recovery replace newer cached locations or an account binding", async () => {
    const { cache } = client(vi.fn());
    const entry = { user: account().user, revision: "r1", backup: empty() };
    const token = await cache.bind("a");
    await cache.write(entry, token);
    await cache.writeMappings("a", token, "r1", "r2", [mapping]);
    await expect(cache.write(entry, token, { sameRevision: true })).rejects.toThrow("Cached library changed");
    expect((await cache.read()).backup.data.mappings).toEqual([mapping]);
    await cache.bind("b");
    await expect(cache.write(entry, token, { sameRevision: true })).rejects.toThrow("Account changed");
    expect(await cache.read()).toBeUndefined();
  });

  it("persists consecutive mapping changes without rewriting the cached base, then replaces them on refresh", async () => {
    let revision = "r0";
    const { cloud, cache, fetcher } = client((path, options) => {
      if (path === "/api/session") return response(account());
      if (options.method === "PATCH") revision += "x";
      return response({ backup: empty(), revision });
    });
    await cloud.refresh();
    const profiles = cloud.backup.data.profiles;
    const fullWrite = vi.spyOn(cache, "write");
    const edit = { upsert: [mapping], remove: [] };
    await cloud.changeMappings(() => edit);
    expect(fetcher).toHaveBeenLastCalledWith("/api/library/mappings", expect.objectContaining({
      method: "PATCH", body: JSON.stringify(edit),
      headers: expect.objectContaining({ "If-Match": "r0", "X-CSRF-Token": "csrf", "X-DiveAtlas-Account": "a" }),
    }));
    expect((await cache.read()).backup.data.mappings).toEqual([mapping]);
    await cloud.changeMappings(() => ({ upsert: [], remove: [mapping.key] }));
    expect(cloud.backup.data.profiles).toBe(profiles);
    expect(await cache.read()).toMatchObject({ revision: "r0xx", backup: { data: { mappings: [] } } });
    expect(fullWrite).not.toHaveBeenCalled();
    await cloud.changeMappings(() => edit);
    revision = "remote";
    await cloud.refresh();
    expect(await cache.read()).toMatchObject({ revision, backup: { data: { mappings: [] } } });
  });

  it("upgrades an existing bound cache after a 304 and never overlays another revision", async () => {
    const { cloud, cache, fetcher } = client(path => path === "/api/session" ? response(account())
      : path === "/api/library" ? response(null, 304) : response({ revision: "edited" }));
    const db = await cache.connection;
    const legacy = { user: account().user, backup: empty(), revision: "base" };
    const tx = db.transaction("cache", "readwrite");
    tx.objectStore("cache").put({ userId: "a", token: "legacy" }, "binding");
    tx.objectStore("cache").put(legacy, "library");
    await cloud.refresh({ fromDevice: true });
    expect(fetcher.mock.calls.at(-1)[1].headers["If-None-Match"]).toBe("base");
    await cloud.changeMappings(() => ({ upsert: [mapping], remove: [] }));
    expect(await cache.read()).toMatchObject({ revision: "edited", backup: { data: { mappings: [mapping] } } });
    // An older tab only writes the single legacy record.
    db.transaction("cache", "readwrite").objectStore("cache").put({ ...legacy, revision: "other" }, "library");
    expect(await cache.read()).toMatchObject({ revision: "other", backup: { data: { mappings: [] } } });
    await cache.writeMappings("a", "legacy", "other", "updated", [mapping]);
    expect(await cache.read()).toMatchObject({ revision: "updated", backup: { data: { mappings: [mapping] } } });
    await expect(cache.writeMappings("a", "legacy", "other", "late", [])).rejects.toThrow("Cached library changed");
    expect((await cache.read()).revision).toBe("updated");
  });

  it.each(["stale", "rebound"])("rejects a %s mapping save without changing the displayed or offline library", async failure => {
    const { cloud, cache, fetcher } = client(async (path, options) => {
      if (path === "/api/session") return response(account());
      if (options.method === "GET") return response({ backup: empty(), revision: "r0" });
      if (failure === "stale") return response({ error: { message: "Stale" } }, 412);
      await cache.bind("b");
      return response({ revision: "r1" });
    });
    await cloud.refresh();
    await expect(cloud.changeMappings(() => ({ upsert: [mapping], remove: [] })))
      .rejects.toThrow(failure === "stale" ? "Another device" : "Account changed");
    expect(cloud.backup.data.mappings).toEqual([]);
    expect(cloud.writable).toBe(false);
    expect((await cache.read())?.revision).toBe(failure === "stale" ? "r0" : undefined);
    expect(fetcher.mock.calls.filter(([, options]) => options.method === "PATCH")).toHaveLength(1);
  });

  it("stages existing operations and updates cache only after a CSRF-protected revision save", async () => {
    let release;
    const saved = new Promise((resolve) => { release = resolve; });
    const { cloud, cache, fetcher } = client((path, options) => {
      if (path === "/api/session") return response(account());
      if (options.method === "GET") return response({ backup: empty(), revision: "0" });
      return saved;
    });
    await cloud.refresh();
    const changing = cloud.mutate((db) => applyMappings([mapping], "merge", db));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/library", expect.objectContaining({ method: "PUT" })));
    expect((await cache.read()).backup.data.mappings).toEqual([]);
    const request = fetcher.mock.calls.at(-1)[1];
    expect(request).toMatchObject({ credentials: "same-origin", cache: "no-store", headers: { "If-Match": "0", "X-CSRF-Token": "csrf" } });
    expect(JSON.parse(request.body).backup.data.mappings).toEqual([mapping]);
    release(response({ revision: "next" }));
    await changing;
    expect(cloud.backup.data.mappings).toEqual([mapping]);
    expect((await cache.read()).revision).toBe("next");
  });

  it("does not overwrite or retry a concurrent revision conflict", async () => {
    const { cloud, cache, fetcher } = client((path, options) => path === "/api/session"
      ? response(account()) : options.method === "GET"
        ? response({ backup: empty(), revision: "r1" })
        : response({ error: { code: "REVISION_CONFLICT", message: "Stale" } }, 412));
    await cloud.refresh();
    await expect(cloud.mutate((db) => applyMappings([mapping], "merge", db))).rejects.toThrow("Another device");
    expect((await cache.read()).backup.data.mappings).toEqual([]);
    expect(fetcher.mock.calls.filter(([, options]) => options.method === "PUT")).toHaveLength(1);
    expect(cloud.writable).toBe(false);
  });

  it("allows cached viewing after offline reload without claiming authentication or accepting writes", async () => {
    const { cloud, cache, fetcher } = client((path) => response(path === "/api/session" ? account() : { backup: empty(), revision: "r1" }));
    await cloud.refresh();
    fetcher.mockRejectedValue(new TypeError("Network unavailable"));
    cloud.reset("Reload");
    await cloud.refresh();
    expect(cloud.session.status).toBe("unverified");
    expect(cloud.message).toContain("Identity is not verified offline");
    expect(cloud.revision).toBe("r1");
    await expect(cloud.mutate(() => {})).rejects.toThrow("Connect");
    expect(await cache.read()).toBeDefined();
  });

  it("never shows one account's cache to another verified account even when its library fetch fails", async () => {
    let user = "a";
    const { cloud, cache } = client((path) => {
      if (path === "/api/session") return response(account(user));
      if (user === "b") throw new TypeError("Unavailable");
      return response({ backup: empty(), revision: "a1" });
    });

    await cloud.refresh();
    user = "b";
    await cloud.refresh();
    expect(cloud.session.user.id).toBe("b");
    expect(cloud.revision).toBeNull();
    expect(await cache.read()).toBeUndefined();
  });

  it("does not mistake a failed or malformed session response for offline permission or a verified login", async () => {
    const { cloud, fetcher } = client(path => response(path === "/api/session" ? account() : { backup: empty(), revision: "r1" }));
    await cloud.refresh();
    for (const invalid of [response({error:{message:"Session verification failed"}},503), response({...account(),status:"unauthenticated"})]) {
      fetcher.mockResolvedValueOnce(invalid);
      await cloud.refresh();
      expect(cloud.session.user).toBeNull();
      expect(cloud.revision).toBeNull();
      expect(cloud.writable).toBe(false);
    }
    fetcher.mockResolvedValueOnce(response(account())).mockResolvedValueOnce(response({error:{message:"Storage unavailable"}},503));
    await cloud.refresh();
    expect(cloud.session.user.id).toBe("a");
    expect(cloud.revision).toBeNull();
    expect(cloud.writable).toBe(false);
  });

  it("clears cached data on revocation and on offline sign-out", async () => {
    let revoked = false;
    const { cloud, cache, fetcher } = client((path) => path === "/api/session" ? response(account())
      : revoked ? response({ error: { message: "Revoked" } }, 403)
        : response({ backup: empty(), revision: "r1" }));
    await cloud.refresh();
    revoked = true;
    await cloud.refresh();
    expect(await cache.read()).toBeUndefined();
    expect(cloud.revision).toBeNull();
    revoked = false;
    await cloud.refresh();
    fetcher.mockRejectedValue(new TypeError("Offline"));
    await expect(cloud.signOut()).rejects.toThrow("server sign-out is unconfirmed");
    expect(await cache.read()).toBeUndefined();
    expect(cloud.session.user).toBeNull();
  });

  it("blocks an old tab cache write after sign-out or account rebinding", async () => {
    const { cache } = client(() => {});
    const token = await cache.bind("a");
    await cache.clear();
    await expect(cache.write({ user: account().user, backup: empty(), revision: "old" }, token)).rejects.toThrow("Account changed");
    await cache.bind("b");
    await expect(cache.write({ user: account().user, backup: empty(), revision: "old" }, token)).rejects.toThrow("Account changed");
    expect(await cache.read()).toBeUndefined();
  });

  it("requires invite redemption for an uninvited account and never reads its library", async () => {
    const { cloud, cache, fetcher } = client(() => response(account("a", "uninvited")));
    await cloud.refresh();
    expect(cloud.message).toContain("invitation from the owner");
    expect(cloud.writable).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await cache.read()).toBeUndefined();
  });

  it("never hydrates a cached snapshot belonging to a different device binding", async () => {
    const { cloud, cache, fetcher } = client(() => {});
    await cache.bind("b");
    const tx = (await cache.connection).transaction("cache", "readwrite");
    tx.objectStore("cache").put({ user: account("a").user, backup: empty(), revision: "a1" }, "library");
    await new Promise(resolve => { tx.oncomplete = resolve; });
    const waiting = Promise.withResolvers();
    fetcher.mockReturnValue(waiting.promise);
    const refreshing = cloud.refresh({ fromDevice: true });
    expect(await cache.read()).toBeUndefined();
    expect(cloud.revision).toBeNull();
    waiting.resolve(response(account("b", "uninvited")));
    await refreshing;
    expect(cloud.revision).toBeNull();
  });

  it.each(["denied", "unauthenticated", "new-account"])("removes cached rows immediately on verified %s", async status => {
    const { cloud, cache, fetcher } = client(() => {});
    await cache.write({ user: account().user, backup: empty(), revision: "private-a" }, await cache.bind("a"));
    const verifying = Promise.withResolvers(), downloading = Promise.withResolvers();
    fetcher.mockReturnValueOnce(verifying.promise).mockReturnValueOnce(downloading.promise);
    const refresh = cloud.refresh({ fromDevice: true });
    await vi.waitFor(() => expect(cloud.revision).toBe("private-a"));
    expect(cloud.session.user).toBeNull();
    expect(cloud.writable).toBe(false);
    verifying.resolve(response(status === "new-account" ? account("b") : status === "denied" ? account("a", status)
      : { status, user: null, csrfToken: null }));
    await vi.waitFor(() => expect(cloud.revision).toBeNull());
    expect(await cache.read()).toBeUndefined();
    if (status === "new-account") {
      expect(fetcher.mock.calls.at(-1)[1].headers["If-None-Match"]).toBeUndefined();
      downloading.resolve(response({ backup: empty(), revision: "private-b" }));
    } else expect(fetcher).toHaveBeenCalledTimes(1);
    await refresh;
  });

  it("does not restore cached rows or authority when invalidated during a delayed library response", async () => {
    const { cloud, cache, fetcher } = client(() => {});
    await cache.write({ user: account().user, backup: empty(), revision: "r1" }, await cache.bind("a"));
    const downloading = Promise.withResolvers();
    fetcher.mockResolvedValueOnce(response(account())).mockReturnValueOnce(downloading.promise);
    const refresh = cloud.refresh({ fromDevice: true });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await cloud.forget("Signed out");
    downloading.resolve(response({ backup: empty(), revision: "r2" }));
    await refresh;
    expect(cloud.revision).toBeNull();
    expect(cloud.writable).toBe(false);
    expect(await cache.read()).toBeUndefined();
  });
});
