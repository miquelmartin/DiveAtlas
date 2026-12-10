import { Pbf } from "../../vendor/field-vector.js";

export function numeric(value, mask = 255) {
  const n = 256 * 256, bytes = new ArrayBuffer(n * 4 + n / 8);
  new Float32Array(bytes, 0, n).fill(value);
  new Uint8Array(bytes, n * 4).fill(mask);
  return bytes;
}

export function oceanTile(east = 4096) {
  const v = new Pbf();
  v.writeMessage(3, (_, l) => {
    l.writeStringField(1, "ocean");
    l.writeVarintField(5, 4096);
    l.writeVarintField(15, 2);
    l.writeMessage(2, (_, f) => {
      f.writeVarintField(3, 3);
      f.writePackedVarint(4, [9, 0, 0, 26, east * 2, 0, 0, 8192, east * 2 - 1, 0, 15]);
    }, null);
  }, null);
  return v.finish();
}
