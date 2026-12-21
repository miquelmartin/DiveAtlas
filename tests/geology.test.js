import { expect, test } from "vitest";
import { pieces } from "../scripts/build-geology.mjs";
import { earthquakeArea, earthquakeCutoff, earthquakeRows } from "../src/field-earthquakes.js";

test("PB2002 steps retain travel direction and the short arc on both sides of the date line", () => {
  expect(pieces(179,10,-179,12)).toEqual([[179,10,180,11],[-180,11,-179,12]]);
  expect(pieces(-179,12,179,10)).toEqual([[-179,12,-180,11],[180,11,179,10]]);
});

test("polar boundaries end at the chart edge rather than flattening along it", () => {
  expect(pieces(12,86,13,87)).toEqual([]);
  const [[x,y,u,v]] = pieces(12,86,13,85);
  expect(x).toBeCloseTo(12.949);
  expect(y).toBeCloseTo(85.051);
  expect([u,v]).toEqual([13,85]);
});

test("USGS queries round outwards and span the date line in one region", () => {
  const area = {west:178.34,east:-177.04,south:-22.73,north:-20.16};
  expect(earthquakeArea(area)).toEqual({
    minlongitude:178.3,maxlongitude:183,minlatitude:-22.8,maxlatitude:-20.1,
  });
  expect(earthquakeArea({...area,west:-181.66})).toEqual(earthquakeArea(area));
  expect(earthquakeArea({...area,west:120,east:410})).toEqual({
    minlongitude:-240,maxlongitude:50,minlatitude:-23,maxlatitude:-20,
  });
});

test("the overflow magnitude excludes the whole tie and accounts for repeated worlds", () => {
  const view = {west:-180,east:180,south:-85,north:85};
  const rows = Array.from({length:301},(_,i)=>[1,1,i<150 ? 8.02 : i<280 ? 7.7 : 7.69]);
  expect(earthquakeCutoff(rows,view)).toBe(7.7);
  expect(earthquakeCutoff(rows.slice(0,300),view)).toBeNull();
  expect(earthquakeCutoff(rows,{...view,east:540})).toBe(7.8);
  expect(earthquakeCutoff(rows.map(()=>[0,0,4.5]),view)).toBe(4.6);
});

test("USGS rows preserve unknown depths, quoted places and unique event IDs", () => {
  const event = '1900-01-05T19:00:00.000Z,-3,102,,7,ms,,,,,cent,cent1900,2025-04-18,"Sumatra, Indonesia",earthquake';
  const header = "time,latitude,longitude,depth,mag,magType,nst,gap,dmin,rms,net,id,updated,place,type";
  expect(earthquakeRows([header,event,event].join("\n"))).toEqual([
    [102,-3,7,"1900-01-05T19:00:00.000Z",null,"cent1900","Sumatra, Indonesia"],
  ]);
});
