import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { validateWreckTile } from "../src/field-wreck-groups.js";

// Only point tiles in a new catalogue candidate are inputs.
if (!process.argv[2]) throw Error("Usage: node scripts/build-wreck-groups.mjs <candidate-directory>");
const root = pathToFileURL(resolve(process.argv[2]) + sep);
const read = async key => JSON.parse(await readFile(new URL(`${key}.json`, root)));
const {cells} = await read("index");
const pins = (await Promise.all(cells.points.map(cell => read(`points/${cell}`)))).flat();
validateWreckTile(pins);
pins.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
if (new Set(pins.map(s => s.id)).size !== pins.length) throw Error("Duplicate mapped wreck ID");

await mkdir(new URL("groups-v1/",root)); // Never rewrite a published summary URL.
for (const upperZoom of [2, 4, 6, 8]) {
  const span = upperZoom <= 4 ? 60 : 10, byTile = new Map();
  // Each summary cell is at most 16 CSS pixels wide AND tall at the
  // tier's upper zoom. Group across cell/tile edges using actual screen ink.
  const n = 2 ** (upperZoom + 5);
  for (const site of pins) {
    const [lon,lat] = site.position;
    const tile = `${Math.floor((lon+180)/span)}_${Math.floor((lat+90)/span)}`;
    const cell = `${Math.floor((lon+180)/360*n)}_${Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n)}`;
    if (!byTile.has(tile)) byTile.set(tile,new Map());
    const cells = byTile.get(tile), previous = cells.get(cell);
    if (!previous) cells.set(cell,site);
    else cells.set(cell,{id:previous.id,position:previous.position,count:(previous.count ?? 1)+1});
  }
  const dir = new URL(`groups-v1/z${upperZoom}/`,root);
  await mkdir(dir,{recursive:true});
  for (const [tile,cells] of byTile) {
    await writeFile(new URL(`${tile}.json`,dir),JSON.stringify([...cells.values()])+"\n");
  }
}
