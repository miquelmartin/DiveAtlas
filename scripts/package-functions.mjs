import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { WRECK_EDITION } from "../src/config.js";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const review = args.length === 1 && args[0] === "--review-wrecks";
if (args.length && !review) throw Error("Usage: node scripts/package-functions.mjs [--review-wrecks]");
let edition = WRECK_EDITION;
if (review) {
  const spec = JSON.parse(await readFile(new URL("./evidence/visitor-products-edition.json",import.meta.url)));
  if (!/^v\d+-\d{8}$/.test(spec.edition)) throw Error("Invalid review edition");
  const catalogue = (await readFile(`chart/wreck-dives/${spec.edition}/wrecks.json`,"utf8")).replaceAll("\r\n","\n");
  if (createHash("sha256").update(catalogue).digest("hex") !== spec.catalogueSha256)
    throw Error("Review catalogue differs from the verified edition");
  edition = spec.edition;
}
const output = resolve(review ? "dist-functions-review" : "dist-functions");
await mkdir(output, { recursive: false });
for (const name of ["host.json", "package.json", "package-lock.json"]) {
  await cp(name, resolve(output, name));
}
await mkdir(resolve(output, "server"));
for (const file of await readdir("server")) {
  if (file.endsWith(".js")) await cp(resolve("server", file), resolve(output, "server", file));
}
await mkdir(resolve(output, "src"));
for (const file of ["backup.js", "config.js", "db.js", "utils.js"]) {
  await cp(resolve("src", file), resolve(output, "src", file));
}
await mkdir(resolve(output, "public"));
const wrecks = "chart/wreck-dives";
const evidence = edition === "v11-20261213" ? [
  ...["ukho-site-evidence", "survey-attributes", "osm-wreck-histories"].map(name => `${wrecks}/sources/${name}-${edition}.json`),
  `${wrecks}/sources/ukho-register-review-v11-counts-20261213.json`,
] : [];
for (const name of ["index.html", "styles.css", "field-atlas.css", "sw.js", "manifest.webmanifest", "PRIVACY.md", "src", "chart/world-land.json", "chart/undersea-landmarks.json", `${wrecks}/${edition}`, ...evidence, "chart/dive-facilities", ...(review ? [] : ["chart/README.md"]), "chart/BATHYMETRY.md", "vendor", "icons", "images", "samples"]) {
  await cp(name, resolve(output, "public", name), { recursive: true });
}
if (review) {
  for (const name of ["src/config.js","public/src/config.js","public/index.html"]) {
    const path = resolve(output,name), content = await readFile(path,"utf8");
    const old = name.endsWith(".html") ? `chart/wreck-dives/${WRECK_EDITION}/credits.html` : `export const WRECK_EDITION = "${WRECK_EDITION}";`;
    if (!content.includes(old)) throw Error(`Missing active edition in ${name}`);
    await writeFile(path,content.replaceAll(old,old.replace(WRECK_EDITION,edition)));
  }
}
const manifestPath = resolve(output, "package.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
delete manifest.devDependencies;
delete manifest.scripts;
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(review ? "Prepared dist-functions-review (local candidate; not the deployment package)" :
  "Prepared dist-functions (run npm ci --omit=dev inside it before deploying)");
