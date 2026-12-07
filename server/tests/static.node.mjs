import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { serveStatic } from "../static.js";

const root = await mkdtemp(resolve(".static-server-test-"));
await writeFile(resolve(root, "index.html"), "<h1>DiveAtlas</h1>");
await writeFile(resolve(root, "sw.js"), "// worker");
await mkdir(resolve(root, ".private"));
await writeFile(resolve(root, ".private", "secret"), "secret");
after(() => rm(root, { recursive: true, force: true }));

test("serves packaged app shell and correctly scoped service worker without caching private data", async () => {
  const index = await serveStatic(new Request("https://dive.example.test/"), root);
  assert.equal(index.status, 200);
  assert.equal(index.body.toString(), "<h1>DiveAtlas</h1>");
  assert.equal(index.headers["Cache-Control"], "no-cache");
  const worker = await serveStatic(new Request("https://dive.example.test/sw.js"), root);
  assert.equal(worker.headers["Service-Worker-Allowed"], "/");
  assert.equal(worker.headers["Content-Type"], "text/javascript; charset=utf-8");
  assert.equal((await serveStatic(new Request("https://dive.example.test/", { method: "POST" }), root)).status, 405);
});

test("static handler does not expose dotfiles, encoded separators or outside paths", async () => {
  for (const path of ["/.private/secret", "/%2eprivate/secret", "/%5c..%5cpackage.json", "/%00", "/server/auth.js"]) {
    assert.equal((await serveStatic(new Request(`https://dive.example.test${path}`), root)).status, 404);
  }
  assert.equal((await serveStatic(new Request("https://dive.example.test/%ZZ"), root)).status, 400);
});
