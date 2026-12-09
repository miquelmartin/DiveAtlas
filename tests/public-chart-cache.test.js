import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { chartLifetime, PublicChartCache } from "../src/public-chart-cache.js";
import { CloudCache } from "../src/cloud-cache.js";

const decode = bytes => new Uint8Array(bytes)[0];
const bytes = (n, size = 128) => new Uint8Array(size).fill(n).buffer;
afterEach(() => vi.restoreAllMocks());

it("expires from fetch (not last use), evicts the least recently used tile, and rejects corrupt bytes", async () => {
  let now = 1000;
  const cache = new PublicChartCache({ indexedDB: new IDBFactory(), maxBytes: 1100, now: () => now });
  await cache.write("A", bytes(1), 0, now++);
  await cache.write("B", bytes(2), 0, now++);
  now++;
  expect((await cache.read("A", decode)).value).toBe(1);
  await cache.write("C", bytes(3), 0, ++now);
  expect((await cache.read("B", decode)).value).toBeUndefined();
  now = 1000 + chartLifetime - 1;
  expect((await cache.read("A", decode)).value).toBe(1);
  now++;
  expect((await cache.read("A", decode)).value).toBeUndefined();
  expect((await cache.read("C", decode)).value).toBe(3);
  await cache.transaction(async (_, bodies) => { bodies.put(bytes(90), "C"); });
  expect((await cache.read("C", decode)).value).toBeUndefined();
});

it("clears only public bytes across tabs and prevents a download started before clear from saving afterward", async () => {
  const factory = new IDBFactory(), one = new PublicChartCache({ indexedDB: factory }),
    two = new PublicChartCache({ indexedDB: factory }), library = new CloudCache(factory);
  const user = { id: "fixture" }, entry = { user, revision: "untouched" };
  await library.write(entry, await library.bind(user.id));
  const { epoch } = await one.read("A", decode);
  await one.write("A", bytes(1), epoch, Date.now());
  await two.clear();
  await one.write("B", bytes(2), epoch, Date.now());
  expect((await two.read("A", decode)).value).toBeUndefined();
  expect((await two.read("B", decode)).value).toBeUndefined();
  expect(await library.read()).toEqual(entry);
});

it("reopens after the browser drops the public database", async () => {
  const factory = new IDBFactory(), cache = new PublicChartCache({ indexedDB: factory });
  await cache.write("A", bytes(42), 0, Date.now());
  const db = await cache.open();
  await new Promise((resolve, reject) => {
    const r = factory.deleteDatabase(db.name);
    r.onsuccess = resolve;
    r.onerror = () => reject(r.error);
  });
  const miss = await cache.read("A", decode);
  expect(miss.value).toBeUndefined();
  await cache.write("A", bytes(8), miss.epoch, Date.now());
  expect((await cache.read("A", decode)).value).toBe(8);
});

it("falls back on denied storage and rolls back an actual quota write failure without sacrificing other entries", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const unavailable = new PublicChartCache({ indexedDB: { open() { throw new DOMException("disabled", "SecurityError"); } } });
  expect(await unavailable.read("k", decode)).toEqual({ epoch: undefined });
  await expect(unavailable.clear()).rejects.toMatchObject({ name: "SecurityError" });
  const cache = new PublicChartCache({ indexedDB: new IDBFactory(), maxBytes: 700 });
  await cache.write("A", bytes(7), 0, Date.now());
  const put = IDBObjectStore.prototype.put;
  const failure = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (...args) {
    if (this.name === "bytes") throw new DOMException("full", "QuotaExceededError");
    return put.apply(this, args);
  });
  await cache.write("B", bytes(8), 0, Date.now());
  failure.mockRestore();
  expect((await cache.read("A", decode)).value).toBe(7);
  expect((await cache.read("B", decode)).value).toBeUndefined();
});
