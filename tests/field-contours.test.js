import { expect, it } from "vitest";
import { bathymetryGrids } from "../src/field-bathymetry.js";
import { contourGeometry, mayHaveContours, traceContours } from "../src/field-contours.js";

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
  traceContours(neighbours,z,(...line) => lines.push(line.slice(0,6)));
  return lines;
}

it("skips empty native contour bands but admits seam crossings and finer grids", () => {
  const tiles = Array(9);
  const centre = tiles[4] = { depthRange: [201,249], gridIds: new Set([1]) };
  expect(mayHaveContours(tiles,11)).toBe(false); // ETOPO is overzoomed: still a 250 m interval.
  tiles[5] = { depthRange: [250,250] };
  expect(mayHaveContours(tiles,11)).toBe(true);
  centre.depthRange = [250,265];
  expect(mayHaveContours(tiles,11)).toBe(false); // No sample below the 250 m level.
  centre.depthRange = [199,201];
  tiles[5] = undefined;
  centre.gridIds.add(monterey);
  expect(mayHaveContours(tiles,11)).toBe(true); // The finer grid may cross 200 m.
});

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

it("reconstructs the same rounded crossings on either side of a tile seam and stops at holes", () => {
  const west=patch(),east=patch(),left=Array(9),right=Array(9);
  left[4]=right[3]=west; left[5]=right[4]=east;
  for (let y=80;y<116;y++) for (let x=233;x<278;x++)
    (x<256?west:east).set(x%256,y,96+1.6*(y-98)+4.8*Math.sin((x-254)*.49));
  function crossings(tiles, x) {
    const {segments}=contourGeometry(tiles,14), result=[];
    for (let i=0;i<segments.length;i+=8) {
      const [a,b,c,d,shallow,width,source,diameter]=segments.subarray(i,i+8);
      expect(diameter).toBe(0);
      if ((a<x)===(c<x)) continue;
      result.push({y:b+(d-b)*(x-a)/(c-a),shallow,width,source});
    }
    return result.sort((a,b)=>a.y-b.y);
  }
  function seam() {
    const w=crossings(left,256),e=crossings(right,0);
    expect(w.length).toBe(e.length);
    w.forEach((v,i)=>{
      expect(v.y).toBeCloseTo(e[i].y,4);
      expect([v.shallow,v.width,v.source]).toEqual([e[i].shallow,e[i].width,monterey]);
    });
    return w;
  }
  const full=seam(), index=full.find(v=>v.width===1.5);
  expect(index.shallow).toBeLessThan(100);
  expect(full.some(v=>v.width===.625)).toBe(true);
  const y=Math.floor(index.y);
  for (let j=y-2;j<=y+2;j++) {
    west.set(255,j,99,monterey,0);
    east.set(0,j,99,1);
  }
  const clipped=seam();
  expect(clipped.length).toBe(full.length-1);
  expect(clipped.some(v=>Math.abs(v.y-y)<3)).toBe(false);
});

it("uses native centres and rejects even a one-pixel ocean-mask hole between overzoomed samples", () => {
  const tile = patch();
  for (let y=0;y<8;y++) for (let x=0;x<8;x++) tile.set(x,y,x<4 ? 10 : 50);
  expect(segments(tile,16)).toEqual([[3,2,3,6,20,20],[5,2,5,6,40,20]]);
  tile.set(4,4,50,monterey,0);
  expect(segments(tile,16)).toEqual([]);
});

it("keeps elevation crossings separate from equal depths, invalid cells and inland water", () => {
  const tile = patch(), tiles = Array(9);
  tiles[4] = tile;
  tile.gridIds.add(-monterey);
  tile.depthRange = [40,40];
  tile.landRange = [0,40];
  expect(mayHaveContours(tiles,14)).toBe(false);
  expect(mayHaveContours(tiles,14,true)).toBe(true);
  for (const y of [71,72]) {
    tile.set(69,y,-1); // valid zero elevation
    tile.set(70,y,-41);
    tile.set(71,y,10); // an ocean cell must not form a second contour quad
  }
  expect(contourGeometry(tiles,14).segments).toHaveLength(0);
  const {segments,labels} = contourGeometry(tiles,14,true);
  expect(segments).toHaveLength(16);
  expect(segments[6]).toBe(-monterey);
  expect(labels[0]).toMatchObject({ land:true, level:20 });
  for (const [value,coverage] of [[0,1],[-41,0],[-41,.9],[40,1]]) {
    tile.set(70,72,value,monterey,coverage);
    expect(contourGeometry(tiles,14,true).segments).toHaveLength(0);
  }
});

it("attaches screen-size fading only to compact wet rings and their own labels", () => {
  const tile=patch(), tiles=Array(9);
  tiles[4]=tile;
  for (let y=65;y<=188;y++) for (let x=63;x<=188;x++) tile.set(x,y,109);
  tile.set(70,72,91);
  // The second 100 m contour is just as narrow, but much longer.
  for (let x=164;x<=181;x++) tile.set(x,180,91);
  function read() {
    const {segments,labels}=contourGeometry(tiles,14), diameters=new Set();
    for (let i=0;i<segments.length;i+=8)
      diameters.add(segments[i+7]);
    return {diameters,labels};
  }
  const {diameters,labels}=read();
  expect(labels).toHaveLength(2);
  expect(labels[0].diameter).toBeCloseTo(Math.SQRT2);
  expect(labels[0].width).toBe(1.5);
  expect(labels[1].diameter).toBe(0);
  expect(diameters).toEqual(new Set([Math.fround(labels[0].diameter),0]));
  // This hole borders the tiny ring but doesn't cut its marching squares.
  tile.set(72,73,109,monterey,0);
  const coastal=read();
  expect(coastal.labels).toHaveLength(2);
  expect(coastal.diameters).toEqual(new Set([0]));
  expect(coastal.labels.every(label=>label.diameter===0)).toBe(true);
});

it("keeps closely spaced, closed 100 m contours separate around two shallow peaks", () => {
  const tile=patch(), tiles=Array(9);
  tiles[4]=tile;
  for (let y=80;y<100;y++) for (let x=80;x<100;x++) {
    const r=Math.min(Math.hypot(x-86,y-89),Math.hypot(x-93,y-90));
    tile.set(x,y,Math.min(109,94.25+2*r));
  }
  const {segments:mesh}=contourGeometry(tiles,14),nodes=new Map(),edges=[];
  for (let i=0;i<mesh.length;i+=8) {
    const a=mesh.slice(i,i+2),b=mesh.slice(i+2,i+4);
    expect(mesh[i+5]).toBe(1.5);
    for (const [p,q] of [[a,b],[b,a]]) {
      const key=p.toString();
      if (!nodes.has(key)) nodes.set(key,[]);
      nodes.get(key).push(q.toString());
    }
    edges.push([a,b]);
  }
  const det=(a,b,p)=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
  for (const [a,b] of edges) for (const [c,d] of edges)
    if (det(a,b,c)*det(a,b,d)<0 && det(c,d,a)*det(c,d,b)<0) throw Error("Rounded contours cross");
  let rings=0;
  while (nodes.size) {
    const first=nodes.keys().next().value;
    let prev,here=first;
    do {
      const next=nodes.get(here);
      expect(next).toHaveLength(2);
      nodes.delete(here);
      [prev,here]=[here,next.find(k=>k!==prev)];
    } while (here!==first);
    rings++;
  }
  expect(rings).toBe(2);
});
