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
    const [binding, library] = await Promise.all([result(store.get("binding")), result(store.get("library"))]);
    return binding?.token && binding.userId && binding.userId === library?.user?.id ? library : undefined;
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

  async write(entry, token) {
    const db = await this.connection;
    const transaction = db.transaction("cache", "readwrite");
    const done = completed(transaction);
    const store = transaction.objectStore("cache");
    const binding = await result(store.get("binding"));
    const valid = binding?.userId === entry.user.id && binding.token === token;
    if (valid) store.put(entry, "library");
    await done;
    if (!valid) throw new Error("Account changed in another tab. Refresh and sign in again.");
  }

  async clear() {
    const db = await this.connection;
    const transaction = db.transaction("cache", "readwrite");
    const done = completed(transaction);
    transaction.objectStore("cache").clear();
    await done;
  }
}
