import { FERRY_EDITION } from "./config.js";
import { sharedCache } from "./field-bathymetry.js";
import { loadChartJson, visibleTiles } from "./field-chart-tiles.js";

const root = new URL(`../chart/ferry-routes/${FERRY_EDITION}/`, import.meta.url);
const id = "ferry-routes", minzoom = 6;

export function ferryLayer(map, ready, reportFailure) {
  const toggle = document.getElementById("field-ferries"), hint = document.getElementById("field-ferries-hint");
  const memory = sharedCache(24);
  const load = (key, signal) => loadChartJson(memory, new URL(`${key}.json`, root).href, signal);
  let index, request, signature;

  function draw(lines) {
    const data = { type: "FeatureCollection", features: Array.from(lines, ([id, coordinates]) => ({
      type: "Feature", id, properties: {}, geometry: { type: "LineString", coordinates },
    })) };
    if (map.getSource(id)) return map.getSource(id).setData(data);
    if (!lines.size) return;
    map.addSource(id, { type: "geojson", data, maxzoom: 16 });
    const layer = { source: id, type: "line", minzoom, layout: { "line-join": "round" } };
    map.addLayer({ ...layer, id: "ferry-halo", paint: {
      "line-color": "#fff8e6", "line-opacity": .74, "line-width": 3, "line-dasharray": [3, 1.5],
    } }, "osm-places");
    map.addLayer({ ...layer, id, paint: {
      "line-color": "#84355e", "line-width": 1.5, "line-dasharray": [6, 3],
    } }, "osm-places");
  }

  async function refresh() {
    hint.hidden = !toggle.checked || map.getZoom() >= minzoom;
    if (!ready() || !toggle.checked || map.getZoom() < minzoom || document.hidden) {
      request?.abort();
      signature = undefined;
      if (map.getSource(id)) {
        map.removeLayer(id);
        map.removeLayer("ferry-halo");
        map.removeSource(id);
      }
      reportFailure(false);
      return;
    }
    const visible = () => visibleTiles(map.getBounds(), index.span, "", index.keys);
    if (index && signature === visible().join(",")) return;
    request?.abort();
    const { signal } = request = new AbortController();
    try {
      if (!index) {
        const { span, cells } = await load("index", signal);
        if (signal.aborted) return;
        index = { span, keys: new Set(cells) };
      }
      const keys = visible();
      signature = keys.join(",");
      const results = await Promise.allSettled(keys.map(key => load(key, signal)));
      if (signal.aborted) return;
      const lines = new Map();
      let failed = false;
      for (const result of results) {
        if (result.status === "fulfilled") {
          for (const [key, line] of result.value) lines.set(key, line);
        } else {
          console.warn("Ferry routes:", result.reason.message);
          failed = true;
        }
      }
      if (failed) signature = undefined;
      draw(lines);
      reportFailure(failed);
    } catch (error) {
      if (signal.aborted) return;
      signature = undefined;
      console.warn("Ferry routes:", error.message);
      reportFailure(true);
    }
  }
  toggle.addEventListener("change", refresh);
  document.addEventListener("visibilitychange", refresh);
  map.once("remove", () => {
    request?.abort();
    memory.clear();
    toggle.removeEventListener("change", refresh);
    document.removeEventListener("visibilitychange", refresh);
  });
  return refresh;
}
