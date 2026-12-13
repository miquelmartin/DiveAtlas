import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { serveStatic } from "../server/static.js";
import { groupWrecks } from "../src/field-wreck-groups.js";

const root = "chart/wreck-dives/v11-20261213";
const json = async name => JSON.parse(await readFile(`${root}/${name}.json`, "utf8"));
const tileKeys = async () => Object.entries((await json("index")).cells)
  .flatMap(([level,cells]) => cells.map(cell => `${level}/${cell}`));
const { sites } = await json("wrecks");

it.each([
  ["Hilma Hooker", "node/635881808", [-68.290118, 12.103752], "bonaire-hilma-hooker"],
  ["Um El Faroud", "node/663869707", [14.449558, 35.81758], "malta-um-el-faroud"],
  ["Carnatic", "node/663869809", [33.92695, 27.579267], "hurghada-carnatic"],
])("%s uses one published OSM position and retains both references", (name, oid, position, slug) => {
  const hits = sites.filter(s => s.name === name || s.sources.some(r => r.url?.endsWith(`/${oid}`)));
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ name, position, positionSource: oid, types: ["wreck"],
    typeSource: `osm_${oid.replace("/", "_")}` });
  expect(hits[0].sources).toEqual(expect.arrayContaining([
    expect.objectContaining({ catalog: "submersion", lineage: "osm", url: `https://www.openstreetmap.org/${oid}` }),
    expect.objectContaining({ catalog: "scubaGuide", id: oid, decision: "duplicate", guide: `https://scuba.guide/site/${slug}` }),
  ]));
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
  expect(sites.find(s => s.name === "St. Michael")).toMatchObject({ types: ["wreck"], typeSource: "ukho_38020" });
  const disputed = sites.filter(s => /cedar pride|chester a\. congdon|king cruiser/i.test(s.name) && s.position);
  expect(disputed).toHaveLength(3);
  expect(disputed.every(s => s.positionSource && s.positionNote)).toBe(true);
});

it("includes register-only wrecks and keeps catalogue-only records nonspatial", () => {
  expect(sites.find(s => s.id === "ie_W09908")).toMatchObject({ name: "Noranya", positionStatus: "approximate",
    sources: [expect.objectContaining({ lineage: "nms_ie", kind: "register" })] });
  const fleet = sites.filter(s => s.accessReference);
  expect(fleet.map(s => s.name).sort()).toEqual(
    ["SMS Dresden","SMS Cöln","SMS Karlsruhe","SMS Brummer","SMS Kronprinz Wilhelm","SMS Markgraf","SMS König"].sort());
  expect(fleet.every(s => s.position && s.positionStatus === "approximate")).toBe(true);
  expect(fleet.find(s=>s.name==="SMS Karlsruhe")).toMatchObject({positionSource:"node/663869619"});
  expect(fleet.find(s=>s.name==="SMS Markgraf").identityNote).toContain("1919");
  expect(new Set(fleet.map(s=>s.position.join(","))).size).toBe(7);
  const allowed = new Set(["id","name","country","types","positionStatus","typeSource","sources",
    "sourceAccess","reportedLossYears","history","accessReference","accessNote","publicationHolds","siteConcernEvidence"]);
  const refKeys = new Set(["catalog","lineage","trust","kind","decision","decisionReason","statusMentions"]);
  for (const s of sites.filter(s => !s.position)) {
    if (!/^record-\d+$/.test(s.id) || !Object.keys(s).every(k => allowed.has(k)) ||
        !s.sources.every(r => Object.keys(r).every(k => refKeys.has(k)))) throw Error("Unexpected nonspatial record schema");
  }
});

it("keeps access, service and wartime loss separate from site evidence worldwide", () => {
  const mapped = sites.filter(s=>s.position);
  expect(mapped.find(s=>s.name==="SS Yongala")).toMatchObject({country:"AU",sourceAccess:["permit"]});
  expect(mapped.find(s=>s.name==="Rosalie Moller")).toMatchObject({country:"EG",reportedLossYears:[1941]});
  expect(mapped.find(s=>s.name==="Spiegel Grove")).toMatchObject({country:"US"});
  expect(mapped.find(s=>s.name==="P29 - Patrol Boat")).toMatchObject({country:"MT"});
  const lake = mapped.find(s=>s.name==="General Butler" && s.country==="US");
  expect(lake.sources.find(q=>q.id===lake.positionSource)).toMatchObject({
    lineage:"osm",evidence:expect.stringContaining("oldid=")});
  const america = mapped.filter(s=>s.sources.some(q=>["node/2171748489","node/6563011236"].includes(q.id)));
  expect(america).toHaveLength(1);
  expect(america[0]).toMatchObject({positionSource:"node/6563011236",positionNote:expect.stringContaining("40 km")});
  const zenobia = sites.filter(s=>/zenobia/i.test(s.name));
  expect(zenobia).toHaveLength(1);
  expect(zenobia[0]).toMatchObject({country:"CY",positionSource:"node/5021578905",reportedLossYears:[1980],
    positionStatus:"approximate",positionNote:expect.stringContaining("1.1 km"),
    sources:expect.arrayContaining([expect.objectContaining({id:"wikidata_Q2603065"}),
      expect.objectContaining({id:"node/5021578905",evidence:expect.stringContaining("visitcyprus.com")})])});
  const clan = sites.filter(s=>/^((SS )?Clan St(uart|ewart))$/i.test(s.name));
  expect(clan).toHaveLength(1);
  expect(clan[0]).toMatchObject({country:"ZA", positionSource:"wikidata_Q14213880",
    sources:expect.arrayContaining([expect.objectContaining({id:"relation/5555966",featureRole:"not a wreck-site point"}),
      expect.objectContaining({id:"wikidata_Q14213880",statement:expect.any(String)})])});
  for (const [name,country] of [["Le Serpent","NL"],["Ambassador","CL"],["M/V Willaurie","BS"]])
    expect(mapped.filter(s=>s.name===name && s.country===country)).toEqual([expect.objectContaining({positionNote:expect.any(String)})]);
  expect(sites.filter(s=>/thistlegorm/i.test(s.name)).map(s=>[s.country,s.positionStatus]).sort())
    .toEqual([["EG","not published"],["GB","source point is not a wreck site"]]);
  expect(sites.find(s=>s.name==="Ferry Sewol")).toMatchObject({positionStatus:"position not established"});
  for (const s of mapped.filter(s=>s.positionSource.startsWith("ukho_"))) {
    const ref = s.sources.find(r=>r.id===s.positionSource);
    if (!ref.surveyEvidence || !ref.positionMethod) throw Error(`Missing hull observation for ${s.id}`);
  }
});

it("keeps a false name match, a documented concern, and a pending assessment distinct", () => {
  const record = name => sites.find(s=>s.name===name);
  for (const name of ["Radiation","British Commerce","Corinthia (stern section)"])
    expect(sites.filter(s=>s.name===name && s.position)).toHaveLength(1);
  expect(record("Radiation")).not.toHaveProperty("publicationHolds");
  expect(record("Nordvard")).toMatchObject({publicationHolds:["site-specific hazard under review"]});
  expect(record("Helmet Wreck").siteConcernEvidence).toEqual([expect.stringContaining("hazardous residue")]);
  for (const name of ["UC-30","Kursk"]) {
    expect(record(name).publicationHolds).toEqual(["DiveAtlas safety screen","publisher position withholding"]);
    expect(record(name)).not.toHaveProperty("position");
  }
});

it("preserves every unique pin in its geographic summary cell at every tier", async () => {
  const tiles = await tileKeys(), mapped = sites.filter(s => s.position);
  for (const z of [2,4,6,8]) {
    const span = z <= 4 ? 60 : 10, n = 2 ** (z+5), cells = new Map(), expectedTiles = new Set();
    const cell = ([lon,lat]) => [Math.floor((lon+180)/360*n),Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2)].join(",");
    for (const s of mapped) {
      const [x,y] = s.position, tile = `${Math.floor((x+180)/span)}_${Math.floor((y+90)/span)}`;
      expectedTiles.add(tile);
      const key = `${tile}:${cell(s.position)}`;
      if (!cells.has(key)) cells.set(key,[]);
      cells.get(key).push(s);
    }
    const listed = tiles.filter(k => k.startsWith(z<=4 ? "overview/" : "regional/")).map(k => k.split("/")[1]);
    expect(new Set(listed)).toEqual(expectedTiles);
    for (const tile of listed) for (const part of await json(`groups-v1/z${z}/${tile}`)) {
      const key = `${tile}:${cell(part.position)}`, members = cells.get(key);
      expect(members).toHaveLength(part.count ?? 1);
      expect(members.some(s => s.id===part.id && s.position.join()===part.position.join())).toBe(true);
      if (!part.count) expect(part).toEqual(members[0]);
      cells.delete(key);
    }
    expect(cells.size).toBe(0);
  }
});

it("groups across the date line once, splits on zoom and keeps coincident members inspectable", () => {
  const a={id:"a",position:[179.99,0]}, b={id:"b",position:[-179.99,0]}, c={id:"c",position:[179.99,0]};
  const groups = groupWrecks([a,b,c,a],8);
  expect(groups.map(g => g.count)).toEqual([3]);
  const split = groupWrecks([a,b,c],17);
  expect(split.map(g => g.parts.map(s => s.id))).toEqual([["a","c"],["b"]]);
  expect(groupWrecks([{...a,count:21},b,b],8).map(g=>g.count)).toEqual([22]);
});

it("ships the full ODbL adaptation only as a download; detail tiles partition it exactly", async () => {
  const tiles = await tileKeys();
  const detail = [], overview = [];
  for (const tile of tiles) {
    const part = await json(tile), [group, cell] = tile.split("/");
    const span = {overview:60, regional:10, points:1}[group];
    for (const site of part) {
      const [x, y] = site.position;
      expect(cell).toBe(`${Math.floor((x + 180) / span)}_${Math.floor((y + 90) / span)}`);
      expect(site.sources.some(r => r.id === site.positionSource)).toBe(true);
    }
    (group === "points" ? detail : overview).push(...part);
  }
  expect(detail.sort((a, b) => a.id < b.id ? -1 : 1)).toEqual(sites.filter(s => s.position));
  expect(new Set(detail.map(r => r.id)).size).toBe(detail.length);
  const byId = new Map(detail.map(s => [s.id, s]));
  for (const s of overview) expect(s).toEqual(byId.get(s.id));
  expect(overview.length).toBeLessThan(detail.length / 2);
  const req = path => serveStatic({ method: "GET", url: `http://localhost/${path}` }, process.cwd());
  expect((await req(`${root}/index.json`)).headers["Cache-Control"]).toContain("immutable");
  expect((await req("chart/obstructions/v1-20261210/index.json")).status).toBe(404);
  expect((await req("chart/wreck-dives/v3-20261210/wreck-dives.json")).status).toBe(404);
  const credits = await req(`${root}/credits.html`);
  expect(credits.body.toString()).toContain('href="wrecks.json"');
  expect((await json("wrecks")).licenceUrl).toBe("https://opendatacommons.org/licenses/odbl/1-0/");
  const stats = await json("selection");
  expect(stats.records).toBe(sites.length);
  expect(stats.pins).toBe(detail.length);
  const nonspatial = sites.filter(s=>!s.position);
  expect(stats.unplottedReasons).toEqual(nonspatial.reduce((counts,s)=>{
    const reason = s.publicationHolds?.join(" + ") || s.positionStatus;
    counts[reason] = (counts[reason] || 0) + 1;
    return counts;
  },{}));
  expect(stats.records + stats.mergedSourceRows + Object.values(stats.excludedRows).reduce((a,b) => a+b,0))
    .toBe(Object.values(stats.inputWreckRows).reduce((a,b) => a+b,0));
});
