import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { WRECK_EDITION } from "../src/config.js";
import { validateWreckTile } from "../src/field-wreck-groups.js";

// Run from the revision being released. Never log locations or individual review cases.
const origin = new URL(process.argv[2] ?? "https://dive.miquelmartin.org").origin;
const review = process.argv[3] === "--review-wrecks";
if (review && new URL(origin).hostname !== "127.0.0.1") throw Error("Review packages are checked on loopback only");
const edition = review ? JSON.parse(await readFile(new URL("./evidence/visitor-products-edition.json",import.meta.url))).edition : WRECK_EDITION;
const root = `chart/wreck-dives/${edition}`;
const checked = async path => {
  const prefix = review && (path === "src/config.js" || path === "index.html") ? "../dist-functions-review/public/" : "../";
  const expected = (await readFile(new URL(prefix + path, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  const res = await fetch(new URL(path, `${origin}/`), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Error(`${path}: HTTP ${res.status}`);
  const actual = (await res.text()).replaceAll("\r\n", "\n");
  if (actual !== expected) throw Error(`${path}: differs from release checkout`);
  return actual;
};
assert.ok((await checked("index.html")).includes(`${root}/credits.html`));
assert.ok((await checked("src/config.js")).includes(`export const WRECK_EDITION = "${edition}";`));
for (const path of ["src/field-wreck-dives.js","sw.js",`${root}/credits.html`]) await checked(path);
const catalogue = await checked(`${root}/wrecks.json`);
const {sites} = JSON.parse(catalogue);
const {pins,records} = JSON.parse(await checked(`${root}/selection.json`));
const {cells} = JSON.parse(await checked(`${root}/index.json`));
// v11's immutable download included nonspatial catalogue records. Do not
// grandfather that format into the next edition.
const legacy = edition === "v11-20261213";
if (!legacy) {
  validateWreckTile(sites);
  assert.equal(records,pins);
  assert.ok(sites.every(s => s.locationRole && s.positionSource && s.sources.some(
    r => r.id === s.positionSource && r.featureRole === s.locationRole)));
}
const expected = new Map(sites.filter(s=>s.position).map(s=>[s.id,s]));
assert.equal(sites.length,records);
assert.equal(expected.size,pins);
const tiles = [
  ...cells.points.map(cell=>({path:`points/${cell}`,z:0})),
  ...[2,4,6,8].flatMap(z=>cells[z<=4 ? "overview" : "regional"].map(cell=>({path:`groups-v1/z${z}/${cell}`,z}))),
];
const detail = new Set(), groups = {2:0,4:0,6:0,8:0}, fleet = [];
for (let i=0;i<tiles.length;i+=6) {
  await Promise.all(tiles.slice(i,i+6).map(async ({path,z}) => {
    const rows = JSON.parse(await checked(`${root}/${path}.json`));
    validateWreckTile(rows);
    for (const r of rows) {
      const source = expected.get(r.id);
      if (!source || r.position.some((value,axis) => value !== source.position[axis]))
        throw Error("Tile position does not match a published wreck");
      if (z) groups[z] += r.count ?? 1;
      else {
        if (detail.has(r.id)) throw Error("Duplicate detail member");
        detail.add(r.id);
        assert.deepEqual(r,source);
        if (legacy && r.accessReference) fleet.push(r.name);
      }
    }
  }));
}
assert.equal(detail.size,pins);
assert.ok(Object.values(groups).every(n=>n===pins));
if (legacy) assert.deepEqual(fleet.sort(),["SMS Brummer","SMS Cöln","SMS Dresden","SMS Karlsruhe","SMS Kronprinz Wilhelm","SMS König","SMS Markgraf"].sort());
console.log(JSON.stringify({origin,edition,records,pins,detailTiles:cells.points.length,groups,fleet,
  catalogueSha256:createHash("sha256").update(catalogue).digest("hex")},null,2));
