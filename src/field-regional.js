import { FERRY_EDITION, MOUNTAIN_EDITION } from "./config.js";
import { sharedCache } from "./field-bathymetry.js";
import { loadChartJson, visibleTiles } from "./field-chart-tiles.js";

export function ferryLayer(map, ready, reportFailure) {
  const line = { type: "line", layout: { "line-join": "round" } };
  return regionalLayer(map, ready, reportFailure, {
    toggle: document.getElementById("field-ferries"),
    id: "ferry-routes", minzoom: 3, overviewBelow: 6,
    load: regionalTiles(map, "ferry-routes", FERRY_EDITION),
    features: rows => Array.from(new Map(rows), ([id, coordinates]) => ({
      type: "Feature", id, properties: {}, geometry: { type: "LineString", coordinates },
    })),
    layers: [
      { ...line, id: "ferry-halo", paint: {
        "line-color": "#fff8e6", "line-opacity": .74, "line-width": 3, "line-dasharray": [3, 1.5],
      } },
      { ...line, id: "ferry-routes", paint: {
        "line-color": "#84355e", "line-width": 1.5, "line-dasharray": [6, 3],
      } },
    ],
  });
}

export function summitLabels(font, name) {
  const metres = ["to-number", ["get","ele"], 0];
  return {
    type: "symbol",
    layout: {
      "text-field": ["concat", "▲\n", name,
        ["case", ["all", [">=",metres,.5], ["<=",metres,9000]],
          ["concat", ["case", ["==", ["get","estimated"], true], "\n≈+", "\n+"],
            ["to-string", ["round",metres]], " m"], ""]],
      "text-font": font, "text-size": 11, "text-line-height": 1.05, "text-max-width": 13,
      "text-anchor": "top", "text-offset": [0,-.5],
      "text-padding": ["interpolate", ["linear"], ["zoom"], 10, 21, 13, 8],
      "symbol-sort-key": ["-", 0, metres],
    },
    paint: { "text-color": "#623e2a", "text-halo-color": "#fcf6e2", "text-halo-width": 1.4 },
  };
}

export function mountainTiles(map) {
  return regionalTiles(map, "mountain-names", MOUNTAIN_EDITION);
}

// Use the gazetteer coordinates and name to identify a survey correction,
// never proximity to a rendered label. See chart/BATHYMETRY.md.
export const surveyedSummits = [
  [86.92529, 27.98791, "Mount Everest", 8848.86], // Nepal–China, 2020
];

export function mountainLayer(map, load, ready, font, reportFailure) {
  return regionalLayer(map, ready, reportFailure, {
    toggle: document.getElementById("field-mountains"),
    id: "mountain-names", load, maxzoom: 10,
    features: rows => rows.map(([x,y,name,ele,z,estimate]) => {
      const survey = surveyedSummits.find(([lng,lat,title]) => x === lng && y === lat && name === title);
      return {
        type: "Feature", properties: { name, z, ele:survey?.[3] ?? ele, estimated:!survey && !!estimate },
        geometry: { type: "Point", coordinates: [x,y] },
      };
    }),
    layers: [{ ...summitLabels(font, ["get","name"]), id: "mountain-names",
      filter: ["<=", ["get","z"], ["zoom"]] }],
  });
}

function regionalTiles(map, id, edition) {
  const root = new URL(`../chart/${id}/${edition}/`, import.meta.url);
  const memory = sharedCache(24);
  map.once("remove", () => memory.clear());
  return (key, signal) => loadChartJson(memory, new URL(`${key}.json`, root).href, signal);
}

function regionalLayer(map, ready, reportFailure, {
  toggle, id, load, features, layers, minzoom = 6, maxzoom = 24, overviewBelow = 0,
}) {
  let index, request, signature;

  function draw(rows) {
    const data = { type: "FeatureCollection", features: features(rows) };
    if (map.getSource(id)) return map.getSource(id).setData(data);
    if (!rows.length) return;
    map.addSource(id, { type: "geojson", data, maxzoom: Math.min(16,maxzoom) });
    for (const layer of layers) map.addLayer({ source:id, minzoom, maxzoom, ...layer }, "osm-places");
  }

  async function refresh() {
    if (!ready() || !toggle.checked || map.getZoom() < minzoom || map.getZoom() >= maxzoom || document.hidden) {
      request?.abort();
      signature = undefined;
      if (map.getSource(id)) {
        for (const layer of layers) map.removeLayer(layer.id);
        map.removeSource(id);
      }
      reportFailure(false);
      return;
    }
    const group = map.getZoom() < overviewBelow ? "overview" : "";
    const visible = () => visibleTiles(map.getBounds(), index.span, group, index.keys);
    if (index?.group === group && signature === visible().join(",")) return;
    request?.abort();
    const { signal } = request = new AbortController();
    try {
      if (index?.group !== group) {
        signature = undefined;
        const { span, cells } = await load(group ? `${group}/index` : "index", signal);
        if (signal.aborted) return;
        index = { group, span, keys: new Set(cells) };
      }
      const keys = visible();
      signature = keys.join(",");
      const results = await Promise.allSettled(keys.map(key => load(key, signal)));
      if (signal.aborted) return;
      const rows = [];
      let failed = false;
      for (const result of results) {
        if (result.status === "fulfilled") {
          rows.push(...result.value);
        } else {
          console.warn(id, result.reason.message);
          failed = true;
        }
      }
      if (failed) signature = undefined;
      draw(rows);
      reportFailure(failed);
    } catch (error) {
      if (signal.aborted) return;
      signature = undefined;
      if (index && index.group !== group) draw([]);
      console.warn(id, error.message);
      reportFailure(true);
    }
  }
  toggle.addEventListener("change", refresh);
  document.addEventListener("visibilitychange", refresh);
  map.once("remove", () => {
    request?.abort();
    toggle.removeEventListener("change", refresh);
    document.removeEventListener("visibilitychange", refresh);
  });
  return refresh;
}
