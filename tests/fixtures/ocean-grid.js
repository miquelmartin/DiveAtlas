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
  let x=0, y=0;
  const commands=[], zigzag=v=>v<0 ? -2*v-1 : 2*v;
  for (const ring of rings) {
    ring.forEach(([px,py],i)=>{
      if (i===0) commands.push(9);
      if (i===1) commands.push((ring.length-1)*8+2);
      commands.push(zigzag(px-x),zigzag(py-y));
      x=px; y=py;
    });
    commands.push(15);
  }
  const v = new Pbf();
  v.writeMessage(3, (_, l) => {
    l.writeStringField(1, layer);
    l.writeVarintField(5, 4096);
    l.writeVarintField(15, 2);
    l.writeMessage(2, (_, f) => {
      f.writeVarintField(3, 3);
      f.writePackedVarint(4, commands);
    }, null);
  }, null);
  return v.finish();
}
