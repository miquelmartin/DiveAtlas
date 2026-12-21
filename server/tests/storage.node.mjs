import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { memoryBlobStore } from "../../tests/fixtures/memory-blob-store.js";
import { emptyBackup } from "../library.js";
import { profileFingerprint } from "../../src/utils.js";

let store;
let names;
let archives;

beforeEach(() => {
  ({ store, archives, names } = memoryBlobStore());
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

test("stop recovery reads only the account's current archive and returns sparse per-dive records", async () => {
  const revision = await store.beginArchive("alice", "0");
  const bytes = Buffer.from(`<u:uddf xmlns:u="http://www.streit.cc/uddf/3.2/"><u:profiledata><u:repetitiongroup>
    <u:dive><u:informationbeforedive><u:divenumber>2</u:divenumber></u:informationbeforedive><u:samples>
      <u:waypoint><u:divetime>0</u:divetime><u:depth>0</u:depth></u:waypoint>
      <u:waypoint><u:divetime>60</u:divetime><u:depth>20</u:depth><u:decostop kind="mandatory" decodepth="6" duration="0"/>
        <u:decostop kind="mandatory" decodepth="3" duration="180"/></u:waypoint>
    </u:samples></u:dive>
    <u:dive><u:samples><u:waypoint><u:divetime>0</u:divetime><u:depth>5</u:depth>
      <u:decostop kind="safety" decodepth="5" duration="180"/></u:waypoint></u:samples></u:dive>
    </u:repetitiongroup></u:profiledata></u:uddf>`);
  const hash = await store.archiveOriginal("alice", revision, "original.uddf", bytes);
  assert.deepEqual(await store.readStops("bob", "0", [hash]), {});
  await assert.rejects(store.readStops("alice", "0", [hash]), { status: 412 });
  assert.deepEqual(await store.readStops("alice", revision, [hash]), { [hash]: [
    { fingerprint: await profileFingerprint(2, [{time:0,depth:0},{time:60,depth:20}]), decoStops: { 1: 6 } },
    { fingerprint: await profileFingerprint(null, [{time:0,depth:5}]), decoStops: {} },
  ] });
  assert.deepEqual([...archives.values()][0].values().next().value.bytes, bytes);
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

test("a small edit cannot grow the stored snapshot beyond its size limit", async () => {
  const backup = emptyBackup();
  const revision = await store.putLibrary("alice", backup, "0");
  const limit = Buffer.byteLength(JSON.stringify(backup));
  backup.data.mappings.push({ key: "more" });
  await assert.rejects(store.putLibrary("alice", backup, revision, false, limit), { status: 413 });
  assert.equal((await store.getLibrary("alice")).revision, revision);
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

test("a matching library revision reads only blob properties, not the snapshot", async () => {
  const backup = emptyBackup();
  const revision = await store.putLibrary("alice", backup, "0");
  names.length = 0;
  assert.deepEqual(await store.getLibrary("alice", revision), { revision });
  assert.deepEqual(names, []);
  assert.deepEqual(await store.getLibrary("alice", "0"), { backup, revision });
  assert.equal(names.length, 1);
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
