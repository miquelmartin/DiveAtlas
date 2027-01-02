import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { FERRY_EDITION, GEOLOGY_EDITION, MOUNTAIN_EDITION, SST_EDITION, WRECK_EDITION } from "../src/config.js";

const output = resolve("dist-functions");
await mkdir(output, { recursive: false });
for (const name of ["host.json", "package.json", "package-lock.json"]) {
  await cp(name, resolve(output, name));
}
await mkdir(resolve(output, "server"));
for (const file of await readdir("server")) {
  if (file.endsWith(".js")) await cp(resolve("server", file), resolve(output, "server", file));
}
await mkdir(resolve(output, "src"));
for (const file of ["backup.js", "config.js", "db.js", "utils.js", "field-sst-calendar.js"]) {
  await cp(resolve("src", file), resolve(output, "src", file));
}
await mkdir(resolve(output, "public"));
for (const name of [
  "index.html", "styles.css", "field-atlas.css", "sw.js", "manifest.webmanifest", "PRIVACY.md", "src",
  "chart/world-land.json", "chart/undersea-landmarks.json", `chart/wreck-dives/${WRECK_EDITION}`,
  `chart/ferry-routes/${FERRY_EDITION}`, `chart/mountain-names/${MOUNTAIN_EDITION}`,
  `chart/geology/${GEOLOGY_EDITION}`, `chart/sst/${SST_EDITION}`,
  "chart/README.md", "chart/BATHYMETRY.md", "vendor", "icons", "samples",
]) {
  await cp(name, resolve(output, "public", name), { recursive: true });
}
const manifestPath = resolve(output, "package.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
delete manifest.devDependencies;
delete manifest.scripts;
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log("Prepared dist-functions (run npm ci --omit=dev inside it before deploying)");
