import { contourGeometry } from "./field-contours.js";

const tiles = new Map();
self.onmessage = ({ data: { drop, inputs, keys, z, surfaces } }) => {
  if (drop !== undefined) { tiles.delete(drop); return; }
  for (const tile of inputs) tiles.set(tile.generation,tile);
  const neighbours = keys.map(key => tiles.get(key)), result = {};
  // An open depth-only tab can start this worker after a shell upgrade.
  if (surfaces === undefined) {
    const sea = contourGeometry(neighbours,z);
    self.postMessage(sea,[sea.segments.buffer]);
    return;
  }
  for (const surface of surfaces)
    result[surface] = contourGeometry(neighbours,z,surface === "land");
  self.postMessage(result,surfaces.map(surface => result[surface].segments.buffer));
};
