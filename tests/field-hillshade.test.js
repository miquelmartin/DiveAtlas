import { expect, it } from "vitest";
import { hillshadeTile } from "../src/field-hillshade.js";

function grid(height) {
  const sources = new Uint8Array(256*256).fill(1), samples = new Float32Array(sources.length*2);
  for (let i=0;i<sources.length;i++) {
    const value = height(i%256,Math.floor(i/256));
    samples[2*i] = value < 0 ? -value : -1-value;
    samples[2*i+1] = 1;
  }
  return {samples,sources};
}

function shade(centre, {west,east,z=9,simulated=false} = {}) {
  const tiles = Array(9);
  tiles[3]=west; tiles[4]=centre; tiles[5]=east;
  const pixels = hillshadeTile(tiles,z,2**(z-1),simulated);
  const width = Math.sqrt(pixels.length), pad = (width-256)/2;
  return (x,y=100) => pixels[(y+pad)*width+x+pad];
}

it("lights continuous raw slopes across today's water mask only during simulation", () => {
  const tile = grid(x => (x-100)*20);
  tile.elevations = Float32Array.from(tile.sources, (_,i) => (i%256-100)*20);
  tile.elevationSources = tile.sources.slice();
  tile.sources[100*256+100] = 0;
  tile.sources[100*256+101] = 2;
  tile.samples[2*(100*256+100)+1] = 0;
  tile.elevations[100*256+120] = NaN;
  expect(shade(tile)(100)).toBe(128);
  const relief = shade(tile,{simulated:true});
  for (const x of [99,100,101]) expect(relief(x)).toBeGreaterThan(128);
  expect(relief(119)).toBe(128);
});

it("lights northwest-facing slopes continuously through both tile gutters", () => {
  const west = grid((x,y)=>10*(x+y)), east = grid((x,y)=>10*(256+x+y));
  const a = shade(west,{east}), b = shade(east,{west});
  expect(a(250)).toBeGreaterThan(128);
  for (let x=255;x<=256;x++) {
    expect(a(x)).toBe(b(x-256));
    expect(a(x)).toBe(a(250));
  }
  expect(shade(west)(255)).toBe(128);
});

it("does not invent relief at holes, source boundaries, shorelines or overzoom steps", () => {
  const flat = grid(()=>-50);
  for (const x of [20,40,60,80]) {
    const i = 100*256+x;
    flat.samples[2*i]=9000;
    if (x===20) flat.samples[2*i+1]=0;
    if (x===40) flat.sources[i]=2;
    if (x===60) flat.samples[2*i]=-500;
    if (x===80) flat.samples[2*i]=0;
  }
  const light = shade(flat);
  for (let x=10;x<90;x++) expect(light(x)).toBe(128);
  const slope = shade(grid(x=>-10-30*Math.floor(x/4)),{z:11});
  expect(slope(100)).toBeLessThan(128);
  for (let x=101;x<110;x++) expect(slope(x)).toBe(slope(100));
});
