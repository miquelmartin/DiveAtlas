import {
  Map as GLMap,
  LngLat,
  Marker,
  ScaleControl,
  addProtocol,
  removeProtocol,
} from "../vendor/maplibre-gl.mjs";
import { Pbf } from "../vendor/field-vector.js";
import {
  elevationAt,
  frame,
  gridBounds,
  nativeLayer,
  nativeZoom,
  regionalFeatures,
} from "./field-region.js";
import { createBathymetryProvider } from "./field-bathymetry.js";

const sea = "#b0d1c9",
  land = "#eee6cd";
const empty = { type: "FeatureCollection", features: [] };
export const latitudeLimit = 85.0511287798066;
export const diagonalMetres = ([sw, ne]) =>
  LngLat.convert(sw).distanceTo(LngLat.convert(ne));
const wrap = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;
const near = (lng, anchor) => lng + 360 * Math.round((anchor - lng) / 360);

// Use the shortest longitude interval, not a nearly world-wide box for neighbours across 180°.
export function siteBounds(points) {
  const lngs = points.map(([lng]) => wrap(lng)).sort((a, b) => a - b);
  let gap = -1,
    start = lngs[0],
    south = 90,
    north = -90;
  for (let i = 0; i < lngs.length; i++) {
    const next =
      lngs[(i + 1) % lngs.length] + (i === lngs.length - 1 ? 360 : 0);
    if (next - lngs[i] > gap) {
      gap = next - lngs[i];
      start = wrap(next);
    }
  }
  for (const [, lat] of points) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [
    [start, south],
    [start + 360 - gap, north],
  ];
}
export function inViewport(bounds, [lng, lat]) {
  const x = near(lng, (bounds.getWest() + bounds.getEast()) / 2);
  return (
    x >= bounds.getWest() &&
    x <= bounds.getEast() &&
    lat >= bounds.getSouth() &&
    lat <= bounds.getNorth()
  );
}
const within = (box, lng, lat) =>
  wrap(lng) >= box[0] && wrap(lng) < box[2] && lat >= box[1] && lat < box[3];
function intersection(bounds, box) {
  const w = near(box[0], bounds.getCenter().lng);
  return (
    bounds.getEast() >= w &&
    bounds.getWest() <= w + box[2] - box[0] &&
    bounds.getNorth() >= box[1] &&
    bounds.getSouth() <= box[3]
  );
}

// Shortbread describes water over a land-coloured paper tile. Attach that paper to each
// *successful* vector response: a missing tile must not turn a whole patch of ocean into land.
function paperLayer() {
  const p = new Pbf();
  p.writeMessage(3, (_, l) => {
    l.writeVarintField(15, 2);
    l.writeStringField(1, "atlas_paper");
    l.writeVarintField(5, 4096);
    l.writeMessage(2, (_, f) => {
      f.writeVarintField(3, 3);
      f.writePackedVarint(4, [9, 0, 0, 26, 8192, 0, 0, 8192, 8191, 0, 15]);
    });
  });
  return p.finish();
}
const paper = paperLayer();
let nextChart = 0;

export function chartMap(container) {
  const map = new GLMap({
    container,
    center: [0, 18],
    zoom: 1,
    minZoom: 0,
    maxZoom: 17,
    maxPitch: 0,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    style: {
      version: 8,
      sources: {},
      layers: [
        { id: "sea", type: "background", paint: { "background-color": sea } },
      ],
    },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.scrollZoom.setZoomRate(1 / 65);
  map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
  return map;
}

export function siteMarker(map, coords, element) {
  return new Marker({ element, subpixelPositioning: true })
    .setLngLat(coords)
    .addTo(map);
}
const textLayout = (size, field = ["get", "name"]) => ({
  "text-field": field,
  "text-size": size,
  "text-font": ["Segoe UI", "Arial", "sans-serif"],
  "text-max-width": 26,
});
const labelPaint = {
  "text-color": "#314f48",
  "text-halo-color": "#eee6cd",
  "text-halo-width": 1.2,
};

function installBase(map, scheme) {
  map.addSource("world", {
    type: "geojson",
    data: new URL("../chart/world-land.json", import.meta.url).href,
  });
  map.addLayer({
    id: "world-land",
    type: "fill",
    source: "world",
    paint: { "fill-color": land, "fill-outline-color": "#739788" },
  });
  map.addSource("osm", {
    type: "vector",
    tiles: [`${scheme}://tile/{z}/{x}/{y}`],
    maxzoom: 14,
  });
  const osm = (id, sourceLayer, type, paint, layout = {}, minzoom = 4) =>
    map.addLayer({
      id: `osm-${id}`,
      source: "osm",
      "source-layer": sourceLayer,
      type,
      minzoom,
      paint,
      layout,
    });
  osm("paper", "atlas_paper", "fill", {
    "fill-color": land,
    "fill-antialias": false,
  });
  osm("land", "land", "fill", {
    "fill-color": [
      "match",
      ["get", "kind"],
      ["sand", "beach"],
      "#f5eace",
      ["wood", "forest", "park", "scrub", "grass", "meadow"],
      "#d5ddbc",
      ["residential", "industrial", "commercial"],
      "#d6cdb7",
      land,
    ],
  });
  for (const layer of ["ocean", "water_polygons"])
    osm(layer, layer, "fill", { "fill-color": sea, "fill-antialias": false });
  osm("streams", "water_lines", "line", {
    "line-color": "#8ab8b2",
    "line-width": 0.8,
  });
  osm("buildings", "buildings", "fill", { "fill-color": "#d6cdb7" }, {}, 12);
  const major = [
    "in",
    ["get", "kind"],
    ["literal", ["motorway", "trunk", "primary", "secondary"]],
  ];
  osm("roads", "streets", "line", {
    "line-color": ["case", major, "#bead8a", "#d6c6a9"],
    "line-width": ["case", major, 1.65, 0.65],
  });
  osm("places", "place_labels", "symbol", labelPaint, textLayout(11));
}

function installRegion(map) {
  map.addSource("region", {
    type: "geojson",
    data: empty,
    maxzoom: 15,
    buffer: 48,
  });
  const layer = (
    id,
    kind,
    type,
    paint,
    layout = {},
    minzoom = 8,
    maxzoom = 24,
  ) =>
    map.addLayer({
      id: `region-${id}`,
      type,
      source: "region",
      filter: ["==", ["get", "kind"], kind],
      layout,
      minzoom,
      maxzoom,
      paint,
    });
  layer("sea", "paper", "fill", { "fill-color": sea, "fill-antialias": false });
  layer(
    "contours",
    "contour",
    "line",
    { "line-color": "#7daea6", "line-width": 1.1 },
    {},
    8,
    nativeZoom,
  );
  for (const [kind, color] of [
    ["land", land],
    ["green", "#d5ddbc"],
    ["sand", "#f5eace"],
    ["town", "#d6cdb7"],
  ]) {
    layer(kind, kind, "fill", {
      "fill-color": color,
      ...(kind === "land" ? { "fill-outline-color": "#739788" } : {}),
    });
    if (kind === "land")
      layer("coast", "land", "line", {
        "line-color": "#739788",
        "line-width": 1.1,
      });
  }
  for (const [kind, color, width] of [
    ["smallroad", "#d6c6a9", 0.65],
    ["road", "#bead8a", 1.65],
    ["lattice", "#6e9388", 0.65],
  ]) {
    layer(
      kind,
      kind,
      "line",
      {
        "line-color": color,
        "line-width": width,
        "line-opacity": kind === "lattice" ? 0.38 : 1,
      },
      {},
      8,
      kind === "lattice" ? nativeZoom : 24,
    );
  }
  layer(
    "labels",
    "place",
    "symbol",
    labelPaint,
    {
      ...textLayout(["case", ["get", "geographic"], 10, 12], ["get", "label"]),
      "text-letter-spacing": ["case", ["get", "geographic"], 0.16, 0],
      "text-allow-overlap": true,
    },
    10,
  );
  layer(
    "soundings",
    "contour",
    "symbol",
    { ...labelPaint, "text-color": "#4b7771" },
    {
      ...textLayout(10, ["get", "label"]),
      "symbol-placement": "line",
      "symbol-spacing": 410,
    },
    9,
    nativeZoom,
  );
}

export function attachChart(map, status) {
  let view,
    regionStarted = false,
    failedRegion = false,
    failedWorld = false,
    lost = false,
    ready = false;
  let detailVisible,
    oceanVisible,
    reading,
    readout = "",
    readoutAt = "";
  const ocean = createBathymetryProvider({ addProtocol, removeProtocol });
  const osmScheme = `field-osm${++nextChart}`;
  addProtocol(osmScheme, async ({ url }, { signal }) => {
    const path = new URL(url).pathname.slice(1);
    const tile = new Uint8Array(await ocean.vectorTile(path, signal));
    const bytes = new Uint8Array(tile.length + paper.length);
    bytes.set(tile);
    bytes.set(paper, tile.length);
    return { data: bytes.buffer };
  });
  const detailFailures = new Map(),
    oceanFailures = new Map();
  const key = status.parentElement,
    inspect = document.getElementById("field-inspect"),
    reticle = document.getElementById("field-reticle");
  function regionalCentre({ lng, lat }, zoom) {
    return (
      !failedRegion &&
      zoom >= 8 &&
      within(zoom >= nativeZoom ? gridBounds : frame, lng, lat)
    );
  }
  function updateStatus() {
    if (!ready) return;
    const { lat, lng } = map.getCenter(),
      zoom = map.getZoom(),
      covered = regionalCentre({ lng, lat }, zoom);
    const native = !lost && covered && view && zoom >= nativeZoom;
    const warnings = [];
    if (lost)
      warnings.push(
        "WebGL chart interrupted · Find and Settings still available",
      );
    if (failedWorld) warnings.push("World overview unavailable");
    if (failedRegion && intersection(map.getBounds(), gridBounds))
      warnings.push("Regional chart data unavailable");
    if (!navigator.onLine)
      warnings.push("Offline · only bundled chart data available");
    if (
      detailVisible &&
      [...detailFailures.values()].some((t) => tileVisible(map, t))
    )
      warnings.push("Detailed basemap tiles unavailable");
    if (native) {
      const z = elevationAt(view, lat, wrap(lng));
      warnings.push(
        `0–200+ m depth · ${Number.isFinite(z) && z <= 0 ? `${z.toFixed(1)} m LAT at centre` : "no value at centre"} · 102 × 116 m cells`,
      );
    } else if (!covered) {
      if (
        oceanVisible &&
        [...oceanFailures.values()].some((t) =>
          tileVisible(map, t, ocean.sources[ocean.layers[0].source].maxzoom),
        )
      )
        warnings.push("Some bathymetry tiles unavailable");
      warnings.push(readout);
    }
    if (Math.abs(lat) > 84) warnings.push("Mercator chart ends at 85.05° N/S");
    status.textContent = warnings.filter(Boolean).join(" · ");
    status.hidden = !status.textContent;
    key.hidden = !covered && status.hidden;
    document.getElementById("field-depth-title").textContent = covered
      ? native
        ? "Native bathymetry"
        : "Overview contours"
      : "World bathymetry";
    key.querySelector("small").hidden = !covered;
    inspect.hidden = !covered || !view || lost;
    inspect.textContent = native ? "Show contours" : "Inspect native grid";
    reticle.hidden =
      lost || (!native && !(oceanVisible && !covered && readoutAt === "depth"));
    key.querySelector(".field-ramp").hidden = !native;
  }
  const osmLayers = () =>
    map.getStyle().layers.filter((l) => l.source === "osm");
  function update() {
    if (!ready || lost) return;
    const b = map.getBounds(),
      z = map.getZoom();
    const localOnly =
      !failedRegion &&
      z >= 8 &&
      b.getEast() - b.getWest() < frame[2] - frame[0] &&
      [b.getSouthWest(), b.getNorthEast()].every(({ lng, lat }) =>
        within(frame, lng, lat),
      );
    const visible = navigator.onLine && !localOnly && z >= 4;
    if (visible !== detailVisible) {
      detailVisible = visible;
      for (const { id } of osmLayers())
        map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
    const showOcean = !localOnly && navigator.onLine;
    if (showOcean !== oceanVisible) {
      oceanVisible = showOcean;
      for (const { id } of ocean.layers)
        map.setLayoutProperty(id, "visibility", showOcean ? "visible" : "none");
    }
    reading?.abort();
    const center = map.getCenter();
    readoutAt = "";
    readout = "";
    if (showOcean && !regionalCentre(center, z)) {
      const request = (reading = new AbortController());
      readout = "Loading ocean grid…";
      ocean.sample(center, z, { signal: request.signal }).then((result) => {
        if (request.signal.aborted) return;
        readoutAt = result.state;
        switch (result.state) {
          case "depth":
            readout = `${result.depth < 1 ? "<1" : Math.round(result.depth).toLocaleString()} m below ${result.datum} at centre · ${result.source} · ${result.resolution}`;
            if (z < result.nativeZoom - 1) {
              const metres = Number(result.sampleSpacingM.toPrecision(2));
              readout += ` · sampled every ≈${metres >= 1000 ? `${metres / 1000} km` : `${metres} m`} here`;
            }
            if (result.beyondDisplay) readout += " · beyond mapped detail";
            break;
          case "no-data":
            readout = "No submerged grid value at centre";
            break;
          case "not-ocean":
            readout = "Centre outside ocean mask";
            break;
          default:
            readout = "Ocean bathymetry unavailable";
        }
        updateStatus();
      });
    }
    if (!regionStarted && z >= 7 && intersection(b, gridBounds)) {
      regionStarted = true;
      (async () => {
        const get = async (name) => {
          const r = await fetch(
            new URL(`../chart/fuerteventura.${name}`, import.meta.url),
          );
          if (!r.ok) throw Error(`Missing regional ${name}`);
          return r;
        };
        const [geo, buf] = await Promise.all([
          get("json").then((r) => r.json()),
          get("f32").then((r) => r.arrayBuffer()),
        ]);
        const features = regionalFeatures(geo);
        map.getSource("region").setData(features);
        map.addLayer(nativeLayer(buf), "region-land");
        view = new DataView(buf);
        update();
      })().catch((error) => {
        failedRegion = true;
        console.warn("Regional chart unavailable", error);
        update();
      });
    }
    updateStatus();
  }
  map.on("error", (event) => {
    const tile = event.tile?.tileID?.canonical;
    if (["osm", ocean.layers[0].source].includes(event.sourceId) && tile) {
      const failures =
        event.sourceId === "osm" ? detailFailures : oceanFailures;
      failures.set(`${tile.z}/${tile.x}/${tile.y}`, tile);
      if (failures.size > 96) failures.delete(failures.keys().next().value);
    } else if (event.sourceId === "world") failedWorld = true;
    else console.warn("Field chart:", event.error?.message);
    updateStatus();
  });
  map.on("sourcedata", (event) => {
    const t = event.tile?.tileID?.canonical;
    const failures =
      event.sourceId === "osm"
        ? detailFailures
        : event.sourceId === ocean.layers[0].source
          ? oceanFailures
          : null;
    if (failures && t && failures.delete(`${t.z}/${t.x}/${t.y}`))
      updateStatus();
  });
  map.once("style.load", () => {
    installBase(map, osmScheme);
    for (const [id, source] of Object.entries(ocean.sources))
      map.addSource(id, source);
    for (const layer of ocean.layers) map.addLayer(layer, "osm-streams");
    installRegion(map);
    ready = true;
    update();
  });
  map.on("moveend", update);
  map.on("movestart", () => {
    reading?.abort();
    readout = readoutAt = "";
    reticle.hidden = true;
    status.hidden = true;
  });
  map.on("webglcontextlost", () => {
    lost = true;
    updateStatus();
  });
  map.on("webglcontextrestored", () => {
    const restore = () => {
      if (view && !map.getLayer("region-native"))
        map.addLayer(nativeLayer(view.buffer), "region-land");
      lost = false;
      update();
    };
    if (map.isStyleLoaded()) restore();
    else map.once("style.load", restore);
  });
  window.addEventListener("offline", update);
  window.addEventListener("online", update);
  map.once("remove", () => {
    reading?.abort();
    window.removeEventListener("offline", update);
    window.removeEventListener("online", update);
    removeProtocol(osmScheme);
    ocean.destroy();
  });
  inspect.onclick = () =>
    map.easeTo({ zoom: map.getZoom() >= nativeZoom ? 11 : 13, duration: 200 });
}

function tileVisible(map, { x, y, z }, maxZoom = 14) {
  const size = 2 ** z,
    lat = (row) =>
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / size))) * 180) / Math.PI;
  return (
    Math.abs(Math.min(map.getZoom(), maxZoom) - z) < 2 &&
    intersection(map.getBounds(), [
      (x / size) * 360 - 180,
      lat(y + 1),
      ((x + 1) / size) * 360 - 180,
      lat(y),
    ])
  );
}
