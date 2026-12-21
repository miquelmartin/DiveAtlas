import { contourGeometry } from "./field-contours.js";
import { hillshadeTile } from "./field-hillshade.js";

const tiles = new Map();
self.onmessage = ({ data: { drop, inputs, keys, z, surfaces, relief, simulated } }) => {
  if (drop !== undefined) { tiles.delete(drop); return; }
  for (const tile of inputs) tiles.set(tile.generation,tile);
  if (relief) {
    const images = relief.map(({keys,y}) => hillshadeTile(keys.map(key => tiles.get(key)),z,y,simulated));
    self.postMessage({relief:images},images.map(image => image.buffer));
    return;
  }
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
