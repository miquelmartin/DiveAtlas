import { expect, it } from "vitest";
import { bathymetryGrids } from "../src/field-bathymetry.js";
import { traceContours } from "../src/field-contours.js";

const monterey = bathymetryGrids.findIndex(g => g.name === "monterey_ca_mhw") + 1;
function patch() {
  const samples = new Float32Array(2*256*256), sources = new Uint8Array(256*256);
  const gridIds = new Set([monterey, 1]);
  function set(x,y,depth,id=monterey,coverage=1) {
    const i = y*256+x;
    sources[i] = id; samples[2*i] = depth; samples[2*i+1] = coverage;
  }
  return { samples,sources,gridIds,set };
}
function segments(tile,z,east) {
  const neighbours = Array(9), lines = [];
  neighbours[4] = tile; neighbours[5] = east;
  traceContours(neighbours,z,(...line) => lines.push(line));
  return lines;
}

it("interpolates metre crossings at cell centres, including across a loaded tile seam", () => {
  const west = patch(), east = patch();
  for (const y of [5,6]) { west.set(255,y,10); east.set(0,y,50); }
  expect(segments(west,14)).toEqual([]);
  expect(segments(west,14,east)).toEqual([
    [255.75,5.5,255.75,6.5,20,20],
    [256.25,5.5,256.25,6.5,40,20],
  ]);
  for (const [id,coverage] of [[1,1],[monterey,.85],[0,0]]) {
    east.set(0,6,50,id,coverage);
    expect(segments(west,14,east)).toEqual([]);
  }
});

it("uses native centres and rejects even a one-pixel ocean-mask hole between overzoomed samples", () => {
  const tile = patch();
  for (let y=0;y<8;y++) for (let x=0;x<8;x++) tile.set(x,y,x<4 ? 10 : 50);
  expect(segments(tile,16)).toEqual([[3,2,3,6,20,20],[5,2,5,6,40,20]]);
  tile.set(4,4,50,monterey,0);
  expect(segments(tile,16)).toEqual([]);
});
