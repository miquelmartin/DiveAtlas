import { XMLParser } from "fast-xml-parser";
import { profileFingerprint, recordWaypoint } from "../src/utils.js";

const parser = new XMLParser({
  removeNSPrefix: true, ignoreAttributes: false, processEntities: false, parseTagValue: false,
  isArray: name => ["dive", "waypoint", "decostop"].includes(name),
});

function numeric(value) {
  return typeof value === "string" && value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
}

// Originals can include equipment, owner details and unrelated dives. Return only
// sparse stop depths and a fingerprint of the corresponding normalized samples.
export async function recordedStops(bytes) {
  const xml = bytes.toString("utf8");
  if (xml.includes("<!DOCTYPE")) return [];
  const { uddf } = parser.parse(xml);
  if (!uddf) return [];
  const result = [];
  const pending = [uddf];
  while (pending.length) {
    const node = pending.pop();
    for (const [key, value] of Object.entries(node)) {
      if (key !== "dive") {
        if (value && typeof value === "object") pending.push(value);
        continue;
      }
      for (const dive of value) {
        const profile = { samples: [], decoStops: {} };
        for (const waypoint of dive.samples?.waypoint ?? []) {
          const time = numeric(waypoint.divetime), depth = numeric(waypoint.depth);
          recordWaypoint(profile, { time, depth }, (waypoint.decostop ?? []).map(tag => ({
            kind: tag["@_kind"], decodepth: tag["@_decodepth"],
          })));
        }
        const { samples, ...evidence } = profile;
        const number = numeric(dive.informationbeforedive?.divenumber);
        result.push({ fingerprint: await profileFingerprint(number, samples), ...evidence });
      }
    }
  }
  return result;
}
