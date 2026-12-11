import { mkdir, readFile, writeFile } from "node:fs/promises";

// Add new immutable URLs; do not rewrite the v4 index or detail tiles that
// installed clients already have. Only published point tiles are inputs.
const root = new URL("../chart/wreck-dives/v4-20261211/", import.meta.url);
const read = async key => JSON.parse(await readFile(new URL(`${key}.json`, root)));
const {tiles} = await read("index");
const pins = (await Promise.all(tiles.filter(k => k.startsWith("points/")).map(read))).flat();
pins.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
if (new Set(pins.map(s => s.id)).size !== pins.length) throw Error("Duplicate mapped wreck ID");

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
