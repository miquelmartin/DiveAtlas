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

// Douglas-Peucker in Mercator degrees: less than 0.3 px of error even at zoom 6.
function overviewLine(line) {
  const points = line.map(([x,y]) => [x, Math.asinh(Math.tan(y*Math.PI/180))*180/Math.PI]);
  const result = [line[0]];
  function simplify(first, last) {
    const [x,y] = points[first], dx = points[last][0]-x, dy = points[last][1]-y;
    const length2 = dx*dx + dy*dy;
    let farthest = -1, error = .003 ** 2;
    for (let i=first+1; i<last; i++) {
      const u = points[i][0]-x, v = points[i][1]-y;
      const t = length2 ? Math.max(0, Math.min(1, (u*dx + v*dy)/length2)) : 0;
      const distance = (u-t*dx)**2 + (v-t*dy)**2;
      if (distance > error) { farthest = i; error = distance; }
    }
    if (farthest < 0) result.push(line[last]);
    else {
      simplify(first, farthest);
      simplify(farthest, last);
    }
  }
  simplify(0, line.length-1);
  if (result.length === 2 && result[0][0] === result[1][0] && result[0][1] === result[1][1]) return line;
  return result;
}

export function ferryOverview(cells) {
  const overview = new Map(), paths = new Map(), size = 30;
  for (const [key, rows] of cells) {
    const group = "overview/" + key.split("_").map(n => Math.floor(n*span/size)).join("_");
    if (!overview.has(group)) overview.set(group, new Map());
    for (const [id, line] of rows) {
      if (!paths.has(id)) paths.set(id, overviewLine(line));
      overview.get(group).set(id, paths.get(id));
    }
  }
  const index = { span: size, cells: [...overview.keys()].sort() };
  return { index, cells: overview };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  const { index, cells } = ferryTiles(JSON.parse(await readFile(input, "utf8")));
  await mkdir(output);
  for (const [key, rows] of cells) await writeFile(join(output, `${key}.json`), JSON.stringify(rows) + "\n");
  await writeFile(join(output, "index.json"), JSON.stringify(index) + "\n");
  const overview = ferryOverview(cells);
  await mkdir(join(output, "overview"));
  for (const [key, rows] of overview.cells)
    await writeFile(join(output, `${key}.json`), JSON.stringify([...rows].sort(([a],[b]) => a-b)) + "\n");
  await writeFile(join(output, "overview", "index.json"), JSON.stringify(overview.index) + "\n");
  console.log(`${index.ways} ways, ${index.segments} unique segments in ${cells.size} cells`);
}
