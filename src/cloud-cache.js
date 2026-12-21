const CACHE_DATABASE = "diveatlas-cloud-cache";

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function completed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("Cache transaction aborted"));
  });
}

export class CloudCache {
  constructor(factory = globalThis.indexedDB, name = CACHE_DATABASE) {
    this.connection = new Promise((resolve, reject) => {
      const request = factory.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("cache");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Close other DiveAtlas tabs to open the cache"));
    });
  }

  async read() {
    const db = await this.connection;
    const store = db.transaction("cache").objectStore("cache");
    const [binding, library, locations] = await Promise.all([
      result(store.get("binding")), result(store.get("library")), result(store.get("locations")),
    ]);
    if (!binding?.token || !binding.userId || binding.userId !== library?.user?.id) return;
    // A full save (including one from an older tab) supersedes the mapping overlay.
    if (locations?.baseRevision === library.revision && locations?.token === binding.token) {
      library.backup.data.mappings = locations.mappings;
      library.revision = locations.revision;
      library.cachedAt = locations.cachedAt;
    }
    return library;
  }

  async stillBound(userId, token) {
    const db = await this.connection;
    const binding = await result(db.transaction("cache").objectStore("cache").get("binding"));
    return binding?.userId === userId && binding.token === token;
  }

  async bind(userId) {
    const db = await this.connection;
    const transaction = db.transaction("cache", "readwrite");
    const done = completed(transaction);
    const store = transaction.objectStore("cache");
    let binding = await result(store.get("binding"));
    if (binding?.userId !== userId) {
      store.clear();
      binding = { userId, token: crypto.randomUUID() };
      store.put(binding, "binding");
    }
    await done;
    return binding.token;
  }

  async write(entry, token, { sameRevision = false } = {}) {
    const db = await this.connection;
    const transaction = db.transaction("cache", "readwrite");
    const done = completed(transaction);
    const store = transaction.objectStore("cache");
    const binding = await result(store.get("binding"));
    const valid = binding?.userId === entry.user.id && binding.token === token;
    if (valid && sameRevision) {
      const base = await result(store.get("library"));
      const overlay = await result(store.get("locations"));
      const revision = overlay?.token === token && overlay.baseRevision === base?.revision
        ? overlay.revision : base?.revision;
      if (revision !== entry.revision) throw new Error("Cached library changed during stop recovery.");
    }
    if (valid) {
      store.put(entry, "library");
      store.delete("locations");
      store.put({ ...binding, baseRevision: entry.revision, revision: entry.revision }, "binding");
    }
    await done;
    if (!valid) throw new Error("Account changed in another tab. Refresh and sign in again.");
  }

  async writeMappings(userId, token, previous, revision, mappings) {
    const db = await this.connection;
    const transaction = db.transaction("cache", "readwrite");
    const done = completed(transaction);
    const store = transaction.objectStore("cache");
    const binding = await result(store.get("binding"));
    if (binding?.userId !== userId || binding.token !== token) {
      throw new Error("Account changed in another tab. Refresh and sign in again.");
    }
    if (binding.revision === revision) return done;
    let baseRevision = binding.baseRevision;
    if (binding.revision !== previous) {
      // An older shell writes only "library", without updating the binding.
      const library = await result(store.get("library"));
      if (library?.revision !== previous || baseRevision === previous) {
        throw new Error("Cached library changed in another tab. Refresh the library.");
      }
      baseRevision = previous;
    }
    store.put({ token, baseRevision, revision, mappings, cachedAt: new Date().toISOString() }, "locations");
    store.put({ ...binding, baseRevision, revision }, "binding");
    await done;
  }

  async clear() {
    const db = await this.connection;
    const transaction = db.transaction("cache", "readwrite");
    const done = completed(transaction);
    transaction.objectStore("cache").clear();
    await done;
  }
}
