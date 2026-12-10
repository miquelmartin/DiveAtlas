import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { serveStatic } from "../server/static.js";

const root = "chart/wreck-dives/v3-20261210";
const json = async name => JSON.parse(await readFile(`${root}/${name}.json`, "utf8"));
const { sites } = await json("wreck-dives");

it.each([
  ["Hilma Hooker", "node/635881808", [-68.290118, 12.103752], "bonaire-hilma-hooker"],
  ["Um El Faroud", "node/663869707", [14.449558, 35.81758], "malta-um-el-faroud"],
  ["Carnatic", "node/663869809", [33.92695, 27.579267], "hurghada-carnatic"],
  ["MS King Cruiser", "node/340378903", [98.642907, 7.801344], "phuket-king-cruiser-wreck"],
])("%s uses one published OSM position and retains both references", (name, oid, position, slug) => {
  const hits = sites.filter(s => s.name === name || s.sources.some(r => r.url.endsWith(`/${oid}`)));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ name, position, positionSource: oid, types: ["wreck"],
    typeSource: `osm_${oid.replace("/", "_")}` });
  expect(hits[0].sources).toEqual(expect.arrayContaining([
    expect.objectContaining({ catalog: "submersion", lineage: "osm", url: `https://www.openstreetmap.org/${oid}` }),
    expect.objectContaining({ catalog: "scubaGuide", id: oid, decision: "duplicate", guide: `https://scuba.guide/site/${slug}` }),
  ]));
  if (name === "MS King Cruiser") expect(hits[0].sources.find(r => r.guide).guideOffsetKm).toBe(28.7);
});

it("reconciles an explicit cross-ID listing without folding nearby different wrecks together", () => {
  const lina = sites.filter(site => site.sources.some(r =>
    ["osm_node_495589635", "node/663870764"].includes(r.id)));
  expect(lina).toHaveLength(1);
  expect(lina[0].sources).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "osm_node_495589635" }),
    expect.objectContaining({ id: "node/663870764", listing: "https://scuba.guide/spot/lina-wreck" }),
  ]));
  for (const names of [["Tug Boat 10", "St. Michael"], ["MV Karwela", "MV Xlendi", "MV Cominoland"]]) {
    const matches = sites.filter(s => names.includes(s.name));
    expect(new Set(matches.map(s => s.id)).size).toBe(names.length);
    expect(new Set(matches.map(s => s.position.join(","))).size).toBe(names.length);
  }
  expect(sites.find(s => s.name === "St. Michael")).toMatchObject({ types: ["wreck"], typeSource: "node/13614878294" });
  // The competing published positions are kilometres apart, not alternative spellings to average.
  expect(sites.filter(s => /cedar pride|chester a\. congdon/i.test(s.name))).toEqual([]);
});

it("ships the full ODbL adaptation only as a download; detail tiles partition it exactly", async () => {
  const { tiles } = await json("index");
  const detail = [], overview = [];
  for (const tile of tiles) {
    const part = await json(tile), [group, cell] = tile.split("/");
    const span = group === "overview" ? 60 : 5;
    for (const site of part) {
      const [x, y] = site.position;
      expect(cell).toBe(`${Math.floor((x + 180) / span)}_${Math.floor((y + 90) / span)}`);
      expect(site.sources.some(r => r.id === site.positionSource)).toBe(true);
    }
    (group === "overview" ? overview : detail).push(...part);
  }
  expect(detail.sort((a, b) => a.id < b.id ? -1 : 1)).toEqual(sites);
  expect(new Set(detail.map(r => r.id)).size).toBe(detail.length);
  const byId = new Map(detail.map(s => [s.id, s]));
  for (const s of overview) expect(s).toEqual(byId.get(s.id));
  expect(overview.length).toBeLessThan(detail.length / 2);
  const req = path => serveStatic({ method: "GET", url: `http://localhost/${path}` }, process.cwd());
  expect((await req(`${root}/index.json`)).headers["Cache-Control"]).toContain("immutable");
  expect((await req("chart/obstructions/v1-20261210/index.json")).status).toBe(404);
  const credits = await req(`${root}/credits.html`);
  expect(credits.body.toString()).toContain('href="wreck-dives.json"');
  expect((await json("wreck-dives")).licenceUrl).toBe("https://opendatacommons.org/licenses/odbl/1-0/");
});
