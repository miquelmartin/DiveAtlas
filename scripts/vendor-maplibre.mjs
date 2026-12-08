import { copyFile } from "node:fs/promises";

// Keep the ES module worker on our origin: no CDN, blob worker or unsafe-eval CSP exception.
for (const name of [
  "dist/maplibre-gl.mjs",
  "dist/maplibre-gl-worker.mjs",
  "dist/maplibre-gl.css",
  "LICENSE.txt",
]) {
  const filename = name.split("/").at(-1);
  await copyFile(
    `node_modules/maplibre-gl/${name}`,
    `vendor/${filename === "LICENSE.txt" ? "maplibre-LICENSE.txt" : filename}`,
  );
}
