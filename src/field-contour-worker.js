import { contourGeometry } from "./field-contours.js";

const tiles = new Map();
self.onmessage = ({ data: { drop, inputs, keys, z } }) => {
  if (drop !== undefined) { tiles.delete(drop); return; }
  for (const tile of inputs) tiles.set(tile.generation,tile);
  const result = contourGeometry(keys.map(key => tiles.get(key)),z);
  self.postMessage(result,[result.segments.buffer]);
};
