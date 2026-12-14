// This database contains only public chart source bytes. Never put it in the shell or library DB.
export const chartLifetime = 365 * 24 * 60 * 60 * 1000;
const limit = 128 * 1024 * 1024;
const database = "diveatlas-public-chart";
const request = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const checksum = async (bytes) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0")).join("");

export class PublicChartCache {
  constructor({ indexedDB, maxBytes = limit, now = Date.now } = {}) {
    this.factory = indexedDB;
    this.maxBytes = maxBytes;
    this.now = now;
  }

  open() {
    if (!this.connection) {
      this.connection = new Promise((resolve, reject) => {
        const r = (this.factory ?? globalThis.indexedDB).open(database, 1);
        let blocked = false;
        r.onupgradeneeded = () => {
          r.result.createObjectStore("bytes");
          const meta = r.result.createObjectStore("tiles", { keyPath: "key" });
          meta.createIndex("used", "used");
          meta.createIndex("fetched", "fetched");
          r.result.createObjectStore("state");
        };
        r.onblocked = () => { blocked = true; reject(Error("Public chart storage upgrade blocked")); };
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          if (blocked) { db.close(); return; }
          db.onclose = () => { this.connection = null; };
          db.onversionchange = () => { db.close(); this.connection = null; };
          resolve(db);
        };
      });
    }
    return this.connection;
  }

  async transaction(work) {
    const tx = (await this.open()).transaction(["tiles", "bytes", "state"], "readwrite");
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error ?? Error("Public chart cache transaction aborted"));
    });
    const [result] = await Promise.all([
      work(tx.objectStore("tiles"), tx.objectStore("bytes"), tx.objectStore("state")).catch(error => {
        try { tx.abort(); } catch (e) { if (e.name !== "InvalidStateError") throw e; }
        throw error;
      }), done,
    ]);
    return result;
  }

  warn(error) {
    if (!this.warned) console.warn("Public chart cache unavailable; using live tiles.", error.name);
    this.warned = true;
  }

  async read(key, decode) {
    let epoch;
    try {
      const hit = await this.transaction(async (tiles, bodies, state) => {
        const [row, generation] = await Promise.all([request(tiles.get(key)), request(state.get("epoch"))]);
        epoch = generation ?? 0;
        if (!row) return;
        const now = this.now();
        if (!(row.fetched <= now && now < row.fetched + chartLifetime)) {
          tiles.delete(key);
          bodies.delete(key);
          state.put((await request(state.get("size"))) - row.size, "size");
          return;
        }
        tiles.put({ ...row, used: now });
        return { row, bytes: await request(bodies.get(key)) };
      });
      if (hit && await checksum(hit.bytes) === hit.row.hash) {
        try {
          return { epoch, value: decode(hit.bytes), until: hit.row.fetched + chartLifetime };
        } catch (error) {
          // Don't evict a valid replacement saved by another tab while decoding.
          await this.transaction(async (tiles, bodies, state) => {
            const [current, generation] = await Promise.all([request(tiles.get(key)), request(state.get("epoch"))]);
            if ((generation ?? 0) !== epoch || !current || current.hash !== hit.row.hash) return;
            tiles.delete(key); bodies.delete(key);
            state.put((await request(state.get("size"))) - current.size, "size");
          });
          throw error;
        }
      }
    } catch (error) {
      this.warn(error);
    }
    return { epoch };
  }

  async write(key, bytes, epoch, fetched) {
    if (epoch === undefined) return; // Cannot write across an unknown clear boundary.
    const size = bytes.byteLength + key.length * 2 + 256;
    if (size > this.maxBytes) return;
    try {
      const [hash, estimate] = await Promise.all([
        checksum(bytes), globalThis.navigator?.storage?.estimate?.(),
      ]);
      await this.transaction(async (tiles, bodies, state) => {
        const [generation, total, old] = await Promise.all([
          request(state.get("epoch")), request(state.get("size")), request(tiles.get(key)),
        ]);
        if ((generation ?? 0) !== epoch) return;
        let used = total ?? 0;
        // Leave headroom for the private library. Quota estimates can be missing or approximate.
        const budget = Number.isFinite(estimate?.quota - estimate?.usage)
          ? Math.min(this.maxBytes, Math.max(0, used + estimate.quota - estimate.usage - 32 * 1024 * 1024))
          : this.maxBytes;
        const remove = (row) => {
          used -= row.size;
          tiles.delete(row.key);
          bodies.delete(row.key);
        };
        if (old) remove(old);
        const now = this.now();
        for (const row of await request(tiles.index("fetched").getAll(IDBKeyRange.upperBound(now - chartLifetime))))
          remove(row);
        let count = await request(tiles.count());
        if (used + size > budget || count >= 4096) {
          // Reclaim in batches to amortize LRU scans; metadata is separate from the bulky payloads.
          for (const row of await request(tiles.index("used").getAll())) {
            if (used + size <= budget * 0.9 && count < 4096) break;
            remove(row);
            count--;
          }
        }
        if (used + size <= budget && now < fetched + chartLifetime) {
          bodies.put(bytes, key);
          tiles.put({ key, hash, size, fetched, used: now });
          used += size;
        }
        state.put(used, "size");
      });
    } catch (error) {
      // Quota/permission failures roll back the cache transaction, not the live chart.
      this.warn(error);
    }
  }

  async clear() {
    await this.transaction(async (tiles, bodies, state) => {
      const epoch = (await request(state.get("epoch"))) ?? 0;
      tiles.clear();
      bodies.clear();
      state.put(0, "size");
      state.put(epoch + 1, "epoch");
    });
  }
}

export const publicChartCache = new PublicChartCache();
