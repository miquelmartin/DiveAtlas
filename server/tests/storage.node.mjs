import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { BlobStore } from "../storage.js";
import { emptyBackup } from "../library.js";

let store;
let blobs;
let sequence;
let names;
let archives;

beforeEach(() => {
  blobs = new Map();
  sequence = 0;
  names = [];
  archives = new Map();
  const missing = () => Object.assign(new Error("Missing"), { statusCode: 404 });
  store = new BlobStore({
    getBlobClient: (name) => ({
      getProperties: async () => {
        const blob = blobs.get(name);
        if (!blob) throw missing();
        return { etag: blob.etag, metadata: blob.metadata };
      },
      setMetadata: async (metadata, { conditions }) => {
        const blob = blobs.get(name);
        if (blob?.etag !== conditions.ifMatch) throw Object.assign(new Error("stale"), { statusCode: 412 });
        blob.metadata = metadata;
        blob.etag = `"revision-${++sequence}"`;
        return { etag: blob.etag };
      },
      download: async () => {
        names.push(name);
        const blob = blobs.get(name);
        if (!blob) throw Object.assign(new Error("Missing"), { statusCode: 404 });
        return {
          etag: blob.etag,
          metadata: blob.metadata,
          readableStreamBody: (async function* () { yield Buffer.from(blob.text); })(),
        };
      },
    }),
    getBlockBlobClient: (name) => ({
      uploadData: async (bytes, { conditions, metadata }) => {
        names.push(name);
        const previous = blobs.get(name);
        if ((conditions.ifNoneMatch === "*" && previous) ||
            (conditions.ifMatch && conditions.ifMatch !== previous?.etag)) {
          throw Object.assign(new Error("Precondition"), { statusCode: 412 });
        }
        const etag = `"revision-${++sequence}"`;
        blobs.set(name, { etag, text: bytes.toString("utf8"), metadata });
        return { etag };
      },
    }),
  }, {
    getContainerClient: (name) => ({
      create: async () => archives.set(name, new Map()),
      deleteIfExists: async () => archives.delete(name),
      getBlockBlobClient: (key) => ({
        uploadData: async (data, options) => {
          const archive = archives.get(name);
          if (!archive) throw missing();
          if (archive.has(key) && options.conditions.ifNoneMatch === "*") {
            throw Object.assign(new Error("Exists"), { code: "BlobAlreadyExists" });
          }
          archive.set(key, { bytes: Buffer.from(data), metadata: options.metadata });
        },
        setMetadata: async (metadata) => {
          const blob = archives.get(name)?.get(key);
          if (!blob) throw missing();
          blob.metadata = metadata;
        },
      }),
    }),
  });
});

test("original bytes and parse receipts are private, immutable, deduplicated and absent from library fetches", async () => {
  const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x3c, 0xff, 0, 0x0d, 0x0a]);
  const revision = await store.beginArchive("alice", "0");
  assert.equal(await store.beginArchive("alice", revision), revision);
  const filename = "île.uddf";
  const sourceHash = await store.archiveOriginal("alice", revision, filename, bytes);
  const archive = [...archives.values()][0];
  const [original] = archive.values();
  assert.deepEqual(original.bytes, bytes);
  assert.equal(Buffer.from(original.metadata.filename, "base64url").toString(), filename);
  assert.equal(original.metadata.parsestatus, "not_processed");
  await store.recordParse("alice", revision, { sourceHash, filename, status: "processing_failed", importVersion: 3 });
  await store.archiveOriginal("alice", revision, filename, bytes);
  assert.equal(archive.size, 1);
  assert.equal(original.metadata.parsestatus, "processing_failed");
  assert.deepEqual(original.bytes, bytes);
  assert.equal(JSON.stringify(await store.getLibrary("alice")).includes(sourceHash), false);
  const bobRevision = await store.beginArchive("bob", "0");
  await assert.rejects(store.recordParse("bob", bobRevision, { sourceHash, filename, status: "parsed", importVersion: 3 }), { statusCode: 404 });
  await store.archiveOriginal("bob", bobRevision, filename, bytes);
  const next = await store.putLibrary("alice", emptyBackup(), revision);
  assert.equal(archives.size, 2, "ordinary normalized replace must not discard uploaded files");
  await assert.rejects(store.putLibrary("alice", emptyBackup(), revision, true), { status: 412 });
  const cleared = await store.putLibrary("alice", emptyBackup(), next, true);
  assert.equal(archives.size, 1, "clear removes Alice's originals but not Bob's");
  await assert.rejects(store.archiveOriginal("alice", revision, filename, bytes), { status: 412 });
  await store.beginArchive("alice", cleared);
  assert.equal([...archives.values()].at(-1).size, 0);
});

test("blob CAS protects initial creation and updates, with isolated hashed user paths", async () => {
  assert.equal(await store.getLibrary("alice"), null);
  const initial = await store.putLibrary("alice", emptyBackup(), "0");
  await assert.rejects(store.putLibrary("alice", emptyBackup(), "0"), { status: 412 });
  assert.equal(await store.getLibrary("bob"), null);
  const next = await store.putLibrary("alice", emptyBackup(), initial);
  assert.notEqual(initial, next);
  await assert.rejects(store.putLibrary("alice", emptyBackup(), initial), { status: 412 });
  assert.equal((await store.getLibrary("alice")).revision, next);
  assert.equal(names.some((name) => name.includes("alice") || name.includes("bob")), false);
});

test("an interrupted full clear is recovered before showing an empty library", async () => {
  const revision = await store.beginArchive("alice", "0");
  await store.archiveOriginal("alice", revision, "unparsed.uddf", Buffer.from("not xml"));
  const purge = store.purgeArchive.bind(store);
  store.purgeArchive = async () => { throw new Error("storage unavailable"); };
  await assert.rejects(store.putLibrary("alice", emptyBackup(), revision, true), /storage unavailable/);
  await assert.rejects(store.getLibrary("alice"), /storage unavailable/);
  store.purgeArchive = purge;
  assert.deepEqual((await store.getLibrary("alice")).backup.data.dives, []);
  assert.equal(archives.size, 0);
});

test("concurrent invitation redemptions approve exactly one user atomically", async () => {
  await store.createInvitation({ id: "token-hash", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  const outcomes = await Promise.allSettled([
    store.redeemInvitation("token-hash", { id: "alice", name: "Alice" }),
    store.redeemInvitation("token-hash", { id: "bob", name: "Bob" }),
  ]);
  assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
  const state = await store.listAccess();
  assert.equal(state.users.length, 1);
  assert.equal(state.users[0].status, "approved");
  assert.equal(state.invitations[0].usedBy, state.users[0].id);
});

test("revoked users stay revoked unless they receive a new valid owner invitation", async () => {
  const user = { id: "alice", name: "Alice" };
  await store.createInvitation({ id: "first", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(await store.redeemInvitation("first", user), "approved");
  await store.setAccess(user.id, "denied");
  assert.equal((await store.getUser(user.id)).status, "denied");
  await store.createInvitation({ id: "expired", expiresAt: "2000-01-01T00:00:00.000Z" });
  await assert.rejects(store.redeemInvitation("expired", user), { status: 400 });
  assert.equal((await store.getUser(user.id)).status, "denied");
  await store.createInvitation({ id: "new", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await store.redeemInvitation("new", user);
  assert.equal((await store.getUser(user.id)).status, "approved");
});

test("simultaneous invitation writes are retried without losing other accounts", async () => {
  await Promise.all(["a", "b", "c"].map((id) => store.createInvitation({ id, expiresAt: new Date(Date.now() + 60_000).toISOString() })));
  await Promise.all(["a", "b", "c"].map((id) => store.redeemInvitation(id, { id })));
  assert.equal((await store.listAccess()).users.length, 3);
});
