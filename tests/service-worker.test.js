import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it("intercepts only exact public shell URLs, never APIs, auth, query variants or protected routes", async () => {
  const handlers = {};
  const source = await readFile(join(process.cwd(), "sw.js"), "utf8");
  runInNewContext(source, {
    URL,
    self: { location: { href: "https://dive.miquelmartin.org/sw.js", origin: "https://dive.miquelmartin.org" }, addEventListener: (type, handler) => { handlers[type] = handler; } },
    caches: { match: async () => "shell" },
  });
  for (const path of ["/api/session", "/api/library", "/api/auth/login", "/private", "/index.html?account=a", "/vendor/maplibre-gl-worker.mjs?v=unlisted"]) {
    const respondWith = vi.fn();
    handlers.fetch({ request: { method: "GET", url: `https://dive.miquelmartin.org${path}` }, respondWith });
    expect(respondWith).not.toHaveBeenCalled();
  }
  const respondWith = vi.fn();
  handlers.fetch({ request: { method: "GET", url: "https://dive.miquelmartin.org/index.html" }, respondWith });
  expect(respondWith).toHaveBeenCalledTimes(1);
});
