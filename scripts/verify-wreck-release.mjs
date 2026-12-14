import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { WRECK_EDITION } from "../src/config.js";

// Run from the revision being released. Never log locations or individual review cases.
const origin = process.argv[2] ? new URL(process.argv[2]).origin : null;
const root = `chart/wreck-dives/${WRECK_EDITION}`;
const checked = async path => {
  const expected = (await readFile(new URL(`../${path}`, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  if (!origin) return expected;
  const res = await fetch(new URL(path, `${origin}/`), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Error(`${path}: HTTP ${res.status}`);
  const actual = (await res.text()).replaceAll("\r\n", "\n");
  if (actual !== expected) throw Error(`${path}: differs from release checkout`);
  return actual;
};
for (const path of ["index.html","src/config.js","src/field-wreck-dives.js","sw.js",`${root}/credits.html`]) await checked(path);
const {pins,records,components,products,duplicates} = JSON.parse(await checked(`${root}/selection.json`));
const sum = values => values.reduce((a,b)=>a+b,0);
let publicRows = 0;
for (const {counts} of Object.values(products)) {
  const {rows,...outcomes} = counts;
  assert.equal(rows,sum(Object.values(outcomes)));
  assert.equal(counts.unprocessed,0);
  publicRows += counts.public;
}
assert.equal(publicRows-sum(Object.values(duplicates)),pins);
assert.equal(records,pins);
const digest = createHash("sha256"), detail = new Set(), groups = {2:0,4:0,6:0,8:0};
let detailTiles = 0;
const tile = ([x,y],span) => `${Math.floor((x+180)/span)}_${Math.floor((y+90)/span)}`;
function bucket([x,y],z) {
  const n = 2 ** (z+5);
  return `${tile([x,y],z<=4 ? 60 : 10)}:${Math.floor((x+180)/360*n)},${Math.floor((1-Math.asinh(Math.tan(y*Math.PI/180))/Math.PI)/2*n)}`;
}
for (const [component,path] of [["open",root],["mass",`${root}/mass`]]) {
  const catalogue = await checked(`${path}/wrecks.json`);
  digest.update(catalogue);
  const {sites} = JSON.parse(catalogue);
  const {cells} = JSON.parse(await checked(`${path}/index.json`));
  const byId = new Map(sites.map(s=>[s.id,s]));
  assert.equal(sites.length,components[component]);
  assert.equal(byId.size,sites.length);
  detailTiles += cells.points.length;
  for (const z of [0,2,4,6,8]) {
    const expected = new Map();
    if (z) for (const site of sites) {
      const key = bucket(site.position,z);
      expected.set(key,(expected.get(key) ?? 0)+1);
    }
    const keys = cells[z===0 ? "points" : z<=4 ? "overview" : "regional"];
    const folder = z ? `groups-v1/z${z}` : "points";
    for (let i=0; i<keys.length; i+=6) {
      await Promise.all(keys.slice(i,i+6).map(async key => {
        const rows = JSON.parse(await checked(`${path}/${folder}/${key}.json`));
        assert.ok(rows.length);
        for (const row of rows) {
          const site = byId.get(row.id);
          assert.ok(site && tile(site.position,!z ? 1 : z<=4 ? 60 : 10)===key);
          assert.deepEqual(row.position,site.position);
          if (!row.count) assert.deepEqual(row,site);
          if (z) {
            const cell = bucket(row.position,z);
            assert.equal(expected.get(cell),row.count ?? 1);
            expected.delete(cell);
            groups[z] += row.count ?? 1;
          } else {
            assert.ok(!row.count && !detail.has(row.id) && site.name && site.role);
            assert.equal(site.positionSource,site.sources[0].id);
            assert.ok(site.sources.every(ref => (ref.catalog==="mass") === (component==="mass")));
            detail.add(row.id);
          }
        }
      }));
    }
    assert.equal(expected.size,0);
  }
}
assert.equal(detail.size,pins);
assert.ok(Object.values(groups).every(n=>n===pins));
console.log(JSON.stringify({origin,edition:WRECK_EDITION,records,pins,detailTiles,groups,
  catalogueSha256:digest.digest("hex")},null,2));
