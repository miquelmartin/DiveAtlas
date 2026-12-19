import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const span = 5;
export function ferryTiles({ elements, osm3s, remark }) {
  if (remark || !osm3s?.timestamp_osm_base || !elements?.length)
    throw Error(remark || "Incomplete Overpass ferry export");
  const edges = new Set(), cells = new Map();
  let paths = 0;
  for (const { type, id, geometry } of elements) {
    if (type !== "way" || !geometry || geometry.length < 2) throw Error(`Invalid ferry way ${id}`);
    let line = [], keys = new Set();
    // Keep complete runs across cell boundaries so the dash pattern is continuous.
    function flush() {
      if (!line.length) return;
      const row = [paths++, line];
      for (const key of keys) {
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(row);
      }
      line = [];
      keys.clear();
    }
    for (let i = 1; i < geometry.length; i++) {
      const { lon: x, lat: y } = geometry[i-1], { lon: u, lat: v } = geometry[i];
      if (![x,y,u,v].every(Number.isFinite) || Math.max(Math.abs(x),Math.abs(u)) > 180 ||
          Math.max(Math.abs(y),Math.abs(v)) > 85.05113 || Math.abs(x-u) > 180)
        throw Error(`Check coordinates or split date-line crossing in way ${id}`);
      if (x === u && y === v) continue;
      const edge = [`${x},${y}`,`${u},${v}`].sort().join("/");
      if (edges.has(edge)) { flush(); continue; }
      edges.add(edge);
      if (!line.length) line.push([x,y]);
      line.push([u,v]);
      const col = lon => Math.min(360/span-1, Math.floor((lon+180)/span));
      const row = lat => Math.floor((lat+90)/span);
      for (let a = col(Math.min(x,u)); a <= col(Math.max(x,u)); a++)
        for (let b = row(Math.min(y,v)); b <= row(Math.max(y,v)); b++) keys.add(`${a}_${b}`);
    }
    flush();
  }
  const index = {
    source: "© OpenStreetMap contributors, https://www.openstreetmap.org/copyright",
    licence: "ODbL 1.0, https://opendatacommons.org/licenses/odbl/1-0/",
    snapshot: osm3s.timestamp_osm_base, query: 'way["route"="ferry"];out skel geom;',
    ways: elements.length, segments: edges.size, paths, span, cells: [...cells.keys()].sort(),
  };
  return { index, cells };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  const { index, cells } = ferryTiles(JSON.parse(await readFile(input, "utf8")));
  await mkdir(output);
  for (const [key, rows] of cells) await writeFile(join(output, `${key}.json`), JSON.stringify(rows) + "\n");
  await writeFile(join(output, "index.json"), JSON.stringify(index) + "\n");
  console.log(`${index.ways} ways, ${index.segments} unique segments in ${cells.size} cells`);
}
