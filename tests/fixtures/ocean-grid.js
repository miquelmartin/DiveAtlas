import { Pbf } from "../../vendor/field-vector.js";

export function numeric(value, mask = 255) {
  const n = 256 * 256, bytes = new ArrayBuffer(n * 4 + n / 8);
  new Float32Array(bytes, 0, n).fill(value);
  new Uint8Array(bytes, n * 4).fill(mask);
  return bytes;
}

export function oceanTile(east = 4096) {
  return oceanPolygon([[[0,0],[east,0],[east,4096],[0,4096]]]);
}

export function oceanPolygon(rings, layer = "ocean") {
  return vectorLayer(layer, [{rings}]);
}

export function summitTile(names) {
  const v = new Pbf();
  v.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, "mountain_peaks");
    layer.writeVarintField(5, 4096);
    layer.writeVarintField(15, 2);
    for (const [key,name] of Object.entries(names)) {
      layer.writeStringField(3, key);
      layer.writeMessage(4, (_, value) => value.writeStringField(1,name), null);
    }
    layer.writeMessage(2, (_, f) => {
      f.writePackedVarint(2, Object.keys(names).flatMap((_,i) => [i,i]));
      f.writeVarintField(3, 1);
      f.writePackedVarint(4, [9,4096,4096]);
    }, null);
  }, null);
  return v.finish();
}

function geometry(rings, polygon) {
  let x=0, y=0;
  const commands=[], zigzag=v=>v<0 ? -2*v-1 : 2*v;
  for (const ring of rings) {
    ring.forEach(([px,py],i)=>{
      if (i===0) commands.push(9);
      if (i===1) commands.push((ring.length-1)*8+2);
      commands.push(zigzag(px-x),zigzag(py-y));
      x=px; y=py;
    });
    if (polygon) commands.push(15);
  }
  return commands;
}

export function vectorLayer(layer, features) {
  const v = new Pbf();
  v.writeMessage(3, (_, l) => {
    l.writeStringField(1, layer);
    l.writeVarintField(5, 4096);
    l.writeVarintField(15, 2);
    const kinds = [...new Set(features.map(f => f.kind).filter(Boolean))];
    if (kinds.length) l.writeStringField(3, "kind");
    for (const kind of kinds) l.writeMessage(4, (_, value) => value.writeStringField(1,kind), null);
    for (const {id, kind, rings, line} of features) {
      l.writeMessage(2, (_, f) => {
        if (id !== undefined) f.writeVarintField(1, id);
        if (kind) f.writePackedVarint(2, [0,kinds.indexOf(kind)]);
        f.writeVarintField(3, line ? 2 : 3);
        f.writePackedVarint(4, geometry(line ? [line] : rings, !line));
      }, null);
    }
  }, null);
  return v.finish();
}
