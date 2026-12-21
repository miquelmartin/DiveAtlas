import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const limit = 85.0511287798066;

// Label positions for the overview, not centroids or poles of rotation.
const anchors = {
  PA:[-151,5], NA:[-102,46], SA:[-51,-16], AF:[10,10], EU:[78,53],
  AN:[0,-72], AU:[132,-27], IN:[77,7], NZ:[-92,-17], SO:[53,-15],
  CA:[-74,15], CO:[-96,8], AR:[46,22], PS:[134,19], SU:[110,5],
  SC:[-45,-57], JF:[-128,46], OK:[151,56], CL:[146,5], AM:[124,46],
  YA:[109,29], AT:[34,39],
};

// Use the original directed endpoints: several GeoJSON records are split
// (one incompletely) at the date line, with the same SEQNUM on both halves.
export function pieces(x, y, u, v) {
  if (Math.min(y,v) > limit || Math.max(y,v) < -limit) return [];
  if (Math.abs(u-x) > 180) {
    const edge = x > 0 ? 180 : -180;
    const lat = y + (v-y)*(edge-x)/(u+2*edge-x);
    return [...pieces(x,y,edge,lat), ...pieces(-edge,lat,u,v)];
  }
  if (Math.abs(y) > limit) {
    const lat = Math.sign(y)*limit;
    x += (u-x)*(lat-y)/(v-y);
    y = lat;
  }
  if (Math.abs(v) > limit) {
    const lat = Math.sign(v)*limit;
    u += (x-u)*(lat-v)/(y-v);
    v = lat;
  }
  return [[x,y,u,v]];
}

function boundaries(plates, steps) {
  const names = Object.fromEntries(plates.features.map(({properties:p}) => [p.Code,p.PlateName]));
  const rows = [], seen = new Set();
  for (const {properties:p} of steps.features) {
    if (seen.has(p.SEQNUM)) continue;
    seen.add(p.SEQNUM);
    const pair = p.PLATEBOUND;
    const coords = [p.STARTLONG,p.STARTLAT,p.FINALLONG,p.FINALLAT];
    if (!names[pair.slice(0,2)] || !names[pair.slice(3)] || !["/","\\","-"].includes(pair[2]) ||
        !["OTF","CTF","OSR","CRB","OCB","CCB","SUB"].includes(p.STEPCLASS) ||
        ![...coords,p.VELOCITYLE,p.VELOCITYAZ,p.AZIMUTHCEN].every(Number.isFinite))
      throw Error(`Invalid PB2002 step ${p.SEQNUM}`);
    for (const part of pieces(...coords))
      rows.push([...part,pair,p.STEPCLASS,p.VELOCITYLE,p.VELOCITYAZ,p.AZIMUTHCEN]);
  }
  if (seen.size !== 5819 || Object.keys(names).length !== 52) throw Error("Incomplete PB2002 model");
  return {
    source:"Peter Bird (2003), PB2002, doi:10.1029/2001GC000252; Hugo Ahlenius, Nordpil",
    data:"https://github.com/fraxen/tectonicplates/tree/339b0c56563c118307b1f4542703047f5f698fae",
    licence:"https://opendatacommons.org/licenses/by/1-0/",
    names, anchors, rows,
  };
}

function volcanoes(catalogue) {
  const seen = new Set();
  const rows = catalogue.features.map(({properties:p}) => {
    const { Volcano_Number:id, Volcano_Name:name, Longitude:x, Latitude:y,
      Elevation:height, Primary_Volcano_Type:type, Last_Eruption_Year:year } = p;
    if (seen.has(id) || !Number.isInteger(id) || !name || p.Geologic_Epoch !== "Holocene" ||
        ![x,y].every(Number.isFinite) || Math.abs(x)>180 || Math.abs(y)>90 ||
        (height !== null && !Number.isFinite(height)) || (year !== null && !Number.isInteger(year)))
      throw Error(`Invalid GVP volcano ${id}`);
    seen.add(id);
    // The WFS has no marine flag. Dallol and Salton Buttes lie in inland
    // depressions. Classify by the catalogued summit, not the map grid.
    const submarine = height < 0 && id !== 221041 && id !== 323200;
    return [x,y,id,name,type ?? p.Volcanic_Landform,height,year,submarine];
  });
  if (rows.length !== 1209 || rows.length !== catalogue.numberMatched) throw Error("Check GVP edition and coverage");
  return {
    source:"Global Volcanism Program, 2026. Volcanoes of the World v5.4.1, Smithsonian Institution, compiled by E. Venzke",
    data:"https://doi.org/10.5479/si.GVP.VOTW5-2026.5.4", snapshot:catalogue.timeStamp.slice(0,10),
    licence:"https://volcano.si.edu/gvp_termsofuse.cfm",
    rows:rows.sort((a,b) => a[2]-b[2]),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  const load = async name => JSON.parse(await readFile(join(input,`${name}.json`),"utf8"));
  const plates = boundaries(await load("plates"),await load("steps"));
  const vents = volcanoes(await load("gvp"));
  await mkdir(output);
  for (const [id,data] of [["plates",plates],["volcanoes",vents]]) {
    await writeFile(join(output,`${id}.json`), JSON.stringify(data)+"\n");
    console.log(`${id}: ${data.rows.length} rows`);
  }
}
