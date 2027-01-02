import {
  Map as GLMap,
  LngLat,
  Marker,
  ScaleControl,
  addProtocol,
  removeProtocol,
} from "../vendor/maplibre-gl.mjs";
import { Pbf } from "../vendor/field-vector.js";
import { createBathymetryProvider } from "./field-bathymetry.js";
import { viewportDepthLayer } from "./field-depth-layer.js";
import { fieldImagery } from "./field-imagery.js";
import { fieldSST } from "./field-sst.js";
import { depthBand } from "./field-depth-band.js";
import { wreckDiveLayer } from "./field-wreck-dives.js";
import { geologyLayers } from "./field-geology.js";
import { ferryLayer, mountainLayer, mountainTiles, summitLabels } from "./field-regional.js";
import { near } from "./field-chart-tiles.js";
import { extremeMarkers } from "./field-extrema.js";
import { publicChartCache } from "./public-chart-cache.js";

const sea = "#b0d1c9",
  land = "#eee6cd";
const labelFont = ["Segoe UI", "Arial", "sans-serif"];
export const latitudeLimit = 85.0511287798066;
export const diagonalMetres = ([sw, ne]) =>
  LngLat.convert(sw).distanceTo(LngLat.convert(ne));
const wrap = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;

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

// Raster XYZs round camera zoom, just like the depth layer (vector sources
// floor it). Paint the same ocean rings over paper without waiting for NOAA.
function coastPaper(shore, density) {
  const width = Math.min(2, Math.ceil(density)) * 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = typeof shore === "boolean" ? 1 : width;
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = shore === true ? sea : land;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (typeof shore !== "boolean") {
    ctx.scale(width / 256, width / 256);
    ctx.fillStyle = sea;
    ctx.fill(shore);
  }
  return createImageBitmap(canvas);
}

const resizingBuffer = new WeakSet();
// Resize before the next gesture, not halfway through one: MapLibre's public
// setPixelRatio resizes the map and can stop an in-flight camera animation.
function adaptZoomDensity(map) {
  let probe = 0,
    reduced = false,
    slowUntil = 0,
    unused;
  const activeBurstMs = 10000;
  const ratio = (value) => {
    resizingBuffer.add(map);
    try {
      map.setPixelRatio(value);
    } finally {
      resizingBuffer.delete(map);
    }
  };
  const restore = () => {
    cancelAnimationFrame(probe);
    clearTimeout(unused);
    probe = 0;
    if (reduced) {
      reduced = false;
      ratio(null);
    }
  };
  map.on("wheel", ({ originalEvent, defaultPrevented }) => {
    if (
      defaultPrevented ||
      !originalEvent.deltaY ||
      !map.scrollZoom.isEnabled() ||
      map.isMoving() ||
      reduced ||
      map.getPixelRatio() < 1.5 ||
      performance.now() >= slowUntil
    )
      return;
    const zoom = map.getZoom();
    if (
      originalEvent.deltaY > 0
        ? zoom <= map.getMinZoom()
        : zoom >= map.getMaxZoom()
    )
      return;
    reduced = true;
    slowUntil = performance.now() + activeBurstMs;
    ratio(1);
    // A cancelled or constrained input need not produce a zoomend.
    unused = setTimeout(restore, 300);
  });
  map.on("zoomstart", () => {
    clearTimeout(unused);
    if (map.getPixelRatio() < 1.5 || reduced || probe) return;
    let previous,
      slow = 0;
    function frame(now) {
      slow = now - previous >= 48 ? slow + 1 : 0;
      previous = now;
      if (slow >= 2) {
        probe = 0;
        slowUntil = performance.now() + activeBurstMs;
      } else probe = requestAnimationFrame(frame);
    }
    probe = requestAnimationFrame(frame);
  });
  map.on("zoomend", restore);
  map.on("webglcontextlost", restore);
  map.once("remove", () => {
    cancelAnimationFrame(probe);
    clearTimeout(unused);
  });
}

const gridMetres = new Intl.NumberFormat(undefined, {
  style: "unit", unit: "meter", maximumSignificantDigits: 2,
});

function addChartScale(map, viewportPending) {
  const scale = new ScaleControl({ unit: "metric" });
  const row = document.createElement("div");
  row.className = "field-scale-row";
  const grid = document.createElement("span");
  grid.className = "field-grid-spacing";
  grid.setAttribute("role", "note");
  const pixels = document.createElement("span");
  pixels.className = "field-imagery-spacing";
  pixels.setAttribute("role", "note");
  const status = document.createElement("div");
  status.className = "field-tile-status";
  status.setAttribute("role", "status");
  // The label can receive a native tooltip without swallowing wheel, drag or
  // touch: map gestures bubble to the canvas container, unlike the controls pane.
  const readings = document.createElement("div");
  readings.className = "field-scale-readings";
  readings.append(grid, pixels);
  row.append(scale.onAdd(map), readings, status);
  map.getCanvasContainer().append(row);
  const message = document.getElementById("field-tile-loading-template").content.firstElementChild.cloneNode(true);
  let visible = false, lost = false, frame = 0, timer = 0;
  const loading = () => visible && !document.hidden && !lost && (viewportPending() || !map.areTilesLoaded());
  function update() {
    if (!loading()) {
      clearTimeout(timer);
      timer = 0;
      message.remove();
    } else if (!timer && !message.parentNode) {
      timer = setTimeout(() => {
        timer = 0;
        if (loading()) status.append(message);
      }, 250);
    }
  }
  // Source events arrive in batches as MapLibre adds and drops viewport tiles.
  // Check its final in-view set once, not every tile, request or animation frame.
  function tileChanged({ tile }) {
    if (!tile || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; update(); });
  }
  const events = ["sourcedataloading", "sourcedata", "sourcedataabort", "error"];
  for (const event of events) map.on(event, tileChanged);
  const interrupted = () => { lost = true; update(); };
  const restored = () => { lost = false; update(); };
  map.on("webglcontextlost", interrupted);
  map.on("webglcontextrestored", restored);
  map.on("idle", update);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });
  observer.observe(map.getContainer());
  document.addEventListener("visibilitychange", update);
  map.once("remove", () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", update);
    for (const event of events) map.off(event, tileChanged);
    map.off("webglcontextlost", interrupted);
    map.off("webglcontextrestored", restored);
    map.off("idle", update);
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    scale.onRemove();
    row.remove();
  });
  return { grid, pixels, updateLoading: update };
}

export function chartMap(container) {
  const map = new GLMap({
    container,
    center: [0, 18],
    zoom: 1,
    minZoom: 0,
    maxZoom: 22,
    maxPitch: 0,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    style: {
      version: 8,
      sources: {},
      layers: [
        { id: "sea", type: "background", paint: {
          "background-color": sea, "background-color-transition": { duration: 0 },
        } },
      ],
    },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.scrollZoom.setZoomRate(1 / 65);
  map.scrollZoom.setWheelZoomRate(1 / 210);
  adaptZoomDensity(map);
  return map;
}

export function siteMarker(map, coords, element) {
  return new Marker({ element, subpixelPositioning: true })
    .setLngLat(coords)
    .addTo(map);
}

function placeLabel() {
  const tags = new Set();
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    if (!tag) continue;
    let locale;
    try {
      locale = new Intl.Locale(tag);
    } catch (error) {
      if (error instanceof RangeError) continue; // Not a locale Intl can match.
      throw error;
    }
    tags.add(locale.baseName);
    // Shortbread has script fields (e.g. name_zh-Hant), even for a browser using zh-TW.
    const script = locale.script || (locale.region && locale.maximize().script);
    if (script) tags.add(`${locale.language}-${script}`);
    tags.add(locale.language);
  }
  const fallback = ["get", "name"];
  if (!tags.size) return fallback;
  const choices = [];
  for (const tag of tags) {
    const name = ["get", `name_${tag}`];
    choices.push(["!=", ["coalesce", name, ""], ""], name);
  }
  return ["case", ...choices, fallback];
}

function installBase(map, scheme) {
  map.addSource("world", {
    type: "geojson",
    data: `${scheme}://world`,
  });
  map.addLayer({
    id: "world-land",
    type: "fill",
    source: "world",
    paint: { "fill-color": land, "fill-outline-color": "#739788" },
  });
  map.addSource("regional-coast", {
    type: "raster", tiles: [`${scheme}://coast/{z}/{x}/{y}`],
    tileSize: 512, minzoom: 2, maxzoom: 4,
  });
  map.addLayer({
    id: "regional-coast", source: "regional-coast", type: "raster", minzoom: 2, maxzoom: 4,
    layout: { visibility: "none" }, paint: { "raster-fade-duration": 0 },
  });
  map.addSource("osm", {
    type: "vector",
    tiles: [`${scheme}://tile/{z}/{x}/{y}`],
    maxzoom: 14,
  });
  const osm = (id, sourceLayer, type, paint, options = {}) =>
    map.addLayer({
      id: `osm-${id}`,
      source: "osm",
      "source-layer": sourceLayer,
      type,
      minzoom: 4,
      paint,
      ...options,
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
  const water = { "fill-color": sea, "fill-antialias": false };
  osm("ocean", "ocean", "fill", water);
  const river = ["==", ["get", "kind"], "river"];
  osm("water_polygons", "water_polygons", "fill", water, { filter: ["!", river] });
  // Footprints sit above terrain but below satellite imagery and its overlay ink.
  osm("buildings", "buildings", "fill", { "fill-color": "#d6cdb7" }, { minzoom: 12 });
  // Wide rivers can be present several zooms before water_lines. Only
  // filter the visible ink; the elevation mask still uses all water.
  osm("rivers", "water_polygons", "fill", {
    "fill-color": "#82babe", "fill-outline-color": "#237784",
  }, { filter: river });
  osm("streams", "water_lines", "line", {
    "line-color": ["case", river, "#237784", "#5499a2"],
    "line-width": ["case", river, 1.65, 1],
  }, { minzoom: 9 });
  const major = [
    "in",
    ["get", "kind"],
    ["literal", ["motorway", "trunk", "primary", "secondary"]],
  ];
  osm("roads", "streets", "line", {
    "line-color": ["case", major, "#775858", "#9d7867"],
    "line-width": ["case", major, 1.65, 0.65],
  });
  // Place labels take collision priority over both regional and local summits.
  map.addLayer({
    ...summitLabels(labelFont, placeLabel()),
    id: "osm-mountains", source: "osm", "source-layer": "mountain_peaks", minzoom: 10,
    filter: ["!=", ["coalesce", placeLabel(), ""], ""],
  });
  osm(
    "places", "place_labels", "symbol",
    {
      "text-color": "#314f48",
      "text-halo-color": "#eee6cd",
      "text-halo-width": 1.2,
    },
    { layout: {
      "text-field": placeLabel(),
      "text-size": 11,
      "text-font": labelFont,
      "text-max-width": 26,
    } },
  );
}

export function attachChart(map, status, { deferDetail = false, onInitialView } = {}) {
  let relativePending = false, relativeFailed = false;
  const { grid, pixels, updateLoading } = addChartScale(map, () => relativePending);
  let failedWorld = false,
    lost = false,
    ready = false;
  let detailVisible,
    oceanVisible,
    reading,
    panTimer,
    pauseTimer,
    nextPanSample = 0,
    panning = false,
    lastSample = false,
    centreLabel = "",
    readout = "",
    readoutAt = "";
  const ocean = createBathymetryProvider({ addProtocol, removeProtocol });
  const band = depthBand(() => map.triggerRepaint(), changedMode => {
    if (changedMode) {
      updateBasemap();
      sst.update();
    }
    updateStatus();
    map.triggerRepaint();
  });
  const summits = mountainTiles(map);
  let extremaFailed = false;
  const markers = extremeMarkers(map, summits, failed => {
    if (failed === extremaFailed) return;
    extremaFailed = failed;
    updateStatus();
  });
  const relative = viewportDepthLayer(map, ocean, band, markers, (pending, failed) => {
    if (pending !== relativePending) {
      relativePending = pending;
      updateLoading();
    }
    if (failed !== relativeFailed) {
      relativeFailed = failed;
      updateStatus();
    }
  }, state => {
    if (!onInitialView) return true;
    if (state === "no-depth") {
      // Outside a grid's display scale no depth request is necessary. A blank
      // background (notably on an uncached offline site) is still not a chart.
      if (!band.level && detailVisible && !map.queryRenderedFeatures({ layers: ["osm-paper"] }).length) {
        state = [...detailFailures.values()].some(({ source, tile }) => source === "osm" && tileVisible(map, tile)) ? "failed" : "loading";
      } else if (!band.level && !detailVisible && (!map.isSourceLoaded("world") || failedWorld)) {
        state = failedWorld ? "failed" : "loading";
      }
    }
    if (state === "loading") return false;
    onInitialView(state);
    if (state !== "failed") onInitialView = null;
    return !onInitialView;
  });
  function updateDepthLayers() {
    if (!ready || lost) return;
    if (oceanVisible && !map.getLayer(relative.id)) map.addLayer(relative, "osm-buildings");
    else if (!oceanVisible && map.getLayer(relative.id)) map.removeLayer(relative.id);
    updateStatus();
  }
  const osmScheme = `field-osm${++nextChart}`;
  // Both rasters sit below the same contour and relief pass, in either activation order.
  const rasters = {
    add(layer) {
      const ink = relative.inkLayer;
      if (!map.getLayer(ink.id)) map.addLayer(ink, "osm-rivers");
      map.addLayer(layer, map.getLayer("field-sst") ? "field-sst" : ink.id);
    },
    remove(id) {
      map.removeLayer(id);
      map.removeSource(id);
      if (!map.getLayer("field-imagery") && !map.getLayer("field-sst")) map.removeLayer(relative.inkLayer.id);
    },
  };
  const imagery = fieldImagery(map, `field-imagery${nextChart}`, rasters, pixels, updateStatus);
  const sst = fieldSST(map, `field-sst${nextChart}`, rasters, ocean, band, updateStatus);
  addProtocol(osmScheme, async ({ url }, { signal }) => {
    const { hostname, pathname } = new URL(url), path = pathname.slice(1);
    if (hostname === "world") {
      const source = new URL("../chart/world-land.json", import.meta.url);
      const key = `natural-earth-land-v1:${source.href}`;
      const decode = bytes => {
        const collection = JSON.parse(new TextDecoder().decode(bytes));
        if (collection?.type !== "FeatureCollection" || !collection.features?.length) throw Error("Invalid world overview");
        return collection;
      };
      const saved = await publicChartCache.read(key, decode);
      signal.throwIfAborted();
      if (saved.value) return { data: saved.value };
      if (!navigator.onLine) throw Error("No saved world overview");
      const response = await fetch(source, { signal, credentials: "omit" });
      if (!response.ok) throw Error(`World overview unavailable (${response.status})`);
      const bytes = await response.arrayBuffer(), data = decode(bytes);
      if (!signal.aborted) await publicChartCache.write(key, bytes, saved.epoch, Date.now());
      return { data };
    }
    if (hostname === "coast") {
      const match = /^([234])\/(\d+)\/(\d+)$/.exec(path);
      if (!match) throw new Error("Invalid regional coastline tile");
      const [z, x, y] = match.slice(1).map(Number);
      if (x >= 2 ** z || y >= 2 ** z) throw new Error("Invalid regional coastline tile");
      const shore = await ocean.footprintFor({ z, x, y }, signal);
      signal.throwIfAborted();
      return { data: await coastPaper(shore, window.devicePixelRatio) };
    }
    const tile = new Uint8Array(await ocean.vectorTile(path, signal));
    const bytes = new Uint8Array(tile.length + paper.length);
    bytes.set(tile);
    bytes.set(paper, tile.length);
    return { data: bytes.buffer };
  });
  const detailFailures = new Map();
  const warning = document.getElementById("field-chart-warning"),
    reticle = document.getElementById("field-reticle"),
    sounding = document.getElementById("field-sounding");
  const landmarks = document.getElementById("field-landmarks");
  const detailReady = () => ready && !lost && !deferDetail;
  let wreckDivesFailed = false, ferriesFailed = false, mountainsFailed = false;
  const updateMountains = mountainLayer(map, summits, detailReady, labelFont, value => {
    mountainsFailed = value;
    updateStatus();
  });
  const updateFerries = ferryLayer(map, detailReady, value => {
    ferriesFailed = value;
    updateStatus();
  });
  const updateWreckDives = wreckDiveLayer(map, labelFont, detailReady, value => {
    wreckDivesFailed = value;
    updateStatus();
  });
  const geologyWarnings = new Map();
  const updateGeology = geologyLayers(map, labelFont, detailReady, (id, message) => {
    if (geologyWarnings.get(id) === (message || undefined)) return;
    if (message) geologyWarnings.set(id,message);
    else geologyWarnings.delete(id);
    updateStatus();
  });
  let landmarksFailed = false, landmarkKey, depthLabels = "";
  async function labelLandmarkDepths() {
    if (!landmarks?.checked || lost || landmarksFailed || !oceanVisible || map.isMoving()) return;
    const source = map.getSource("landmarks");
    if (!source || !map.isSourceLoaded("landmarks")) return;
    const zoom = map.getZoom(), bounds = map.getBounds();
    const key = `${zoom}:${bounds.toArray()}:${relative.getCoverage().keys.size}`;
    if (key === landmarkKey) return;
    // Use the original Gazetteer coordinates, not quantized vector-tile
    // positions. A cold or masked cell stays unnamed by depth, never fetched.
    const {features} = await source.getData();
    if (lost || map.getSource("landmarks") !== source || map.isMoving() || zoom !== map.getZoom()) return;
    const labels = [], anchor = map.getCenter().lng;
    for (const {id, properties, geometry} of features) {
      if (properties.z > zoom) continue;
      const [lng,lat] = geometry.coordinates;
      if (Math.abs(lat) > latitudeLimit || !bounds.contains([near(lng,anchor),lat])) continue;
      const depth = relative.depthAt(lng,lat);
      if (depth >= .5) labels.push(id, `\n≈−${Math.round(depth)} m`);
    }
    const next = labels.join(",");
    if (next !== depthLabels) {
      depthLabels = next;
      map.setLayoutProperty("landmarks", "text-field", labels.length
        ? ["concat", ["get","name"], ["match",["id"],...labels,""]] : ["get","name"]);
    }
    if (!relativePending) landmarkKey = key;
  }
  map.on("idle", labelLandmarkDepths);
  function updateLandmarks() {
    if (!ready || lost || !landmarks) return;
    if (landmarks.checked && navigator.onLine && !map.getSource("landmarks")) {
      landmarksFailed = false;
      map.addSource("landmarks", {
        type: "geojson", data: new URL("../chart/undersea-landmarks.json", import.meta.url).href,
      });
      map.addLayer({
        id: "landmarks", type: "symbol", source: "landmarks",
        filter: ["<=", ["get", "z"], ["zoom"]],
        layout: {
          "text-field": ["get", "name"],
          "text-font": labelFont,
          "text-size": ["case", ["<=", ["get", "z"], 2], 10.5, 10],
          "text-max-width": 13, "text-padding": 7,
          "symbol-sort-key": ["coalesce", ["get", "rank"], ["get", "z"]],
        },
        paint: { "text-color": "#355657", "text-halo-color": "#e9f1e7", "text-halo-width": 1.2 },
      }, "osm-places");
    } else if (!landmarks.checked && map.getSource("landmarks")) {
      landmarkKey = undefined;
      depthLabels = "";
      map.removeLayer("landmarks");
      map.removeSource("landmarks");
      landmarksFailed = false;
    }
    updateStatus();
  }
  landmarks?.addEventListener("change", updateLandmarks);
  function updateStatus() {
    if (!ready) return;
    const { lat } = map.getCenter();
    const warnings = [];
    if (band.level) warnings.push(`Simulated sea level ${band.level > 0 ? "+" : "−"}${Math.abs(band.level).toLocaleString()} m`);
    if (band.level && imagery.active) warnings.push("Photos show present-day geography");
    if (imagery.message) warnings.push(imagery.message);
    if (sst.message) warnings.push(sst.message);
    if (lost)
      warnings.push(
        "WebGL chart interrupted · Find and Settings still available",
      );
    if (failedWorld) warnings.push("World overview unavailable");
    if (!navigator.onLine) warnings.push("Offline · saved map tiles only");
    if (wreckDivesFailed) warnings.push("Some wrecks unavailable · switch off and on to retry");
    if (ferriesFailed) warnings.push("Some ferry routes unavailable · switch off and on to retry");
    if (mountainsFailed) warnings.push("Some mountain names unavailable · switch off and on to retry");
    warnings.push(...geologyWarnings.values());
    if (extremaFailed) warnings.push("Some summit records unavailable · switch Highest & lowest off and on to retry");
    if (landmarksFailed && landmarks?.checked)
      warnings.push("Undersea landmarks unavailable · switch off and on to retry");
    if (
      [...detailFailures.values()].some(({ source, tile }) =>
        (source === "osm" ? detailVisible : oceanVisible && map.getZoom() >= 2 && map.getZoom() < 4)
        && tileVisible(map, tile))
    )
      warnings.push("Detailed basemap tiles unavailable");
    if (oceanVisible && relativeFailed) warnings.push("Some depth or elevation tiles unavailable");
    if (!lost && oceanVisible && readoutAt === "unavailable") warnings.push(readout);
    if (Math.abs(lat) > 84) warnings.push("Mercator chart ends at 85.05° N/S");
    const message = warnings.join(" · ");
    if (warning.textContent !== message) warning.textContent = message;
    warning.hidden = !message;
    const sample = lastSample && readoutAt ? `Last pan sample: ${readout}` : readout;
    const details = (band.level ? "Simulation affects colours only. " : "") +
      (sample || message || "No centre reading yet.") +
      (sst.reading ? ` · Weekly sea surface average ${sst.reading}` : "");
    if (status.textContent !== details) status.textContent = details;
    const label = centreLabel ? `${band.level ? "Actual: " : ""}${lastSample ? "Last: " : ""}${centreLabel}` : panning ? "—" : "";
    if (sounding.textContent !== label) sounding.textContent = label;
    reticle.hidden = lost || !oceanVisible || (!panning && !centreLabel && !sst.active);
  }
  const roads = document.getElementById("field-roads"), rivers = document.getElementById("field-rivers");
  const overlays = new Map([["osm-roads", roads], ["osm-rivers", rivers], ["osm-streams", rivers],
    ["osm-mountains", document.getElementById("field-mountains")]]);
  function updateBasemap() {
    if (!ready || lost) return;
    const today = !band.level;
    const visibility = (id, show) => map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
    // No present-day coastline or water colour behind a gap in the DEM.
    map.setPaintProperty("sea", "background-color", today ? sea : "#d5d5d2");
    visibility("world-land", today);
    visibility("regional-coast", today && oceanVisible);
    for (const id of ["osm-paper", "osm-land", "osm-ocean", "osm-water_polygons", "osm-buildings"])
      visibility(id, today && detailVisible);
    visibility("osm-places", detailVisible);
    rivers.disabled = !today;
    for (const [id, control] of overlays)
      visibility(id, detailVisible && control.checked && !control.disabled);
  }
  const baseControls = new Set(overlays.values());
  for (const control of baseControls) control.addEventListener("change", updateBasemap);
  function clearGrid() {
    grid.textContent = "";
    grid.removeAttribute("title");
    grid.removeAttribute("aria-description");
  }
  function cancelReading() {
    reading?.abort();
    clearTimeout(panTimer);
    clearTimeout(pauseTimer);
    panTimer = undefined;
  }
  function clearReading() {
    centreLabel = readout = readoutAt = "";
    lastSample = false;
    clearGrid();
  }
  async function sampleCentre(memoryOnly = false) {
    reading?.abort();
    const request = (reading = new AbortController());
    const center = map.getCenter(), z = map.getZoom();
    const result = await ocean.sample(center, z, { signal: request.signal, memoryOnly, includeLand: true });
    if (request.signal.aborted) return;
    const now = map.getCenter();
    if (center.lng !== now.lng || center.lat !== now.lat ||
        z !== map.getZoom() || (!panning && map.isMoving())) return;
    if (result.state === "pending") {
      // Only a pause over a cold centre may start I/O while the pointer is down.
      pauseTimer = setTimeout(() => sampleCentre(), 250);
      return;
    }
    readoutAt = result.state;
    lastSample = panning;
    centreLabel = "";
    switch (result.state) {
      case "depth":
      case "elevation": {
        const below = result.state === "depth";
        const value = below ? result.depth : result.elevation;
        const subMetre = value > 0 && value < 1;
        const metres = `${subMetre ? "<1" : Math.round(Math.abs(value)).toLocaleString()} m`;
        const sign = value === 0 ? "" : below ? "−" : "+";
        centreLabel = `${subMetre ? "" : "≈"}${sign}${metres}${result.beyondDisplay ? " · coarse" : ""}`;
        const direction = value === 0 ? "relative to" : below ? "below" : "above";
        readout = `${metres} ${direction} ${result.datum}${panning ? "" : " at centre"} · ${result.source} · ${result.resolution}`;
        if (result.bedElevation !== undefined)
          readout += ` · lake bed ${Math.round(result.bedElevation).toLocaleString()} m EGM2008`;
        let description = `${result.source} · ${result.resolution}. Approximate north–south source-cell spacing at map centre only; not water depth, survey accuracy or screen pixel size.`;
        if (result.sampleSpacingM > result.nativeSpacingM)
          description += ` This overview is sampled more coarsely, about ${gridMetres.format(result.sampleSpacingM)} apart here.`;
        if (z < result.nativeZoom - 1) {
          const metres = Number(result.sampleSpacingM.toPrecision(2));
          readout += ` · sampled every ≈${metres >= 1000 ? `${metres / 1000} km` : `${metres} m`} here`;
        }
        if (result.beyondDisplay) {
          readout += " · beyond mapped detail";
          description += " Beyond mapped detail; the native centre cell is still available.";
        }
        if (!panning) {
          grid.textContent = `Topo grid ≈${gridMetres.format(result.nativeSpacingM)}`;
          grid.title = description;
          grid.setAttribute("aria-description", `${metres} ${direction} ${result.datum} at centre. ${description}`);
        }
        break;
      }
      case "no-data":
        readout = "No matching grid value at centre";
        break;
      case "inland-water":
        readout = "No centre reading over inland water";
        break;
      default:
        readout = "Centre grid unavailable";
    }
    updateStatus();
  }
  function update(keepPanReading = false) {
    if (!ready || lost) return;
    updateWreckDives();
    updateGeology();
    updateFerries();
    updateMountains();
    const showOcean = !deferDetail;
    const visible = showOcean && map.getZoom() >= 4;
    if (visible !== detailVisible || showOcean !== oceanVisible) {
      detailVisible = visible;
      oceanVisible = showOcean;
      updateBasemap();
      updateDepthLayers();
    }
    cancelReading();
    if (!showOcean || keepPanReading !== true) clearReading();
    if (showOcean) {
      if (!readout) readout = "Loading centre grid…";
      sampleCentre();
    }
    updateStatus();
  }
  map.on("error", (event) => {
    const tile = event.tile?.tileID?.canonical;
    if ((event.sourceId === "osm" || event.sourceId === "regional-coast") && tile) {
      detailFailures.set(`${event.sourceId}/${tile.z}/${tile.x}/${tile.y}`, { source: event.sourceId, tile });
      if (detailFailures.size > 96) detailFailures.delete(detailFailures.keys().next().value);
    } else if (event.sourceId === "field-imagery" || event.sourceId === "field-sst") return;
    else if (event.sourceId === "world") failedWorld = true;
    else if (event.sourceId === "landmarks") landmarksFailed = true;
    else console.warn("Field chart:", event.error?.message);
    updateStatus();
  });
  map.on("sourcedata", (event) => {
    const t = event.tile?.tileID?.canonical;
    if (t && detailFailures.delete(`${event.sourceId}/${t.z}/${t.x}/${t.y}`))
      updateStatus();
  });
  map.once("style.load", () => {
    installBase(map, osmScheme);
    ready = true;
    updateLandmarks();
    update();
  });
  map.on("moveend", () => {
    if (resizingBuffer.has(map)) return;
    const wasPanning = panning;
    panning = false;
    update(wasPanning);
  });
  map.on("movestart", () => {
    if (resizingBuffer.has(map)) return;
    cancelReading();
    panning = ready && !lost && oceanVisible && map.dragPan.isActive();
    if (panning) {
      nextPanSample = 0;
      lastSample = true;
      clearGrid();
      if (!readoutAt) readout = "Sampling map centre…";
    } else clearReading();
    updateStatus();
  });
  map.on("move", () => {
    if (!panning || !oceanVisible || lost || resizingBuffer.has(map)) return;
    clearTimeout(pauseTimer);
    if (panTimer !== undefined) return;
    panTimer = setTimeout(() => {
      panTimer = undefined;
      nextPanSample = performance.now() + 100;
      sampleCentre(true);
    }, Math.max(0, nextPanSample - performance.now()));
  });
  map.on("webglcontextlost", () => {
    landmarkKey = undefined;
    if (map.getLayer(relative.id)) map.removeLayer(relative.id);
    lost = true;
    updateWreckDives();
    updateGeology();
    updateFerries();
    updateMountains();
    panning = false;
    cancelReading();
    clearReading();
    updateStatus();
  });
  map.on("webglcontextrestored", () => {
    const restore = () => {
      lost = false;
      updateLandmarks();
      updateBasemap();
      updateDepthLayers();
      update();
    };
    if (map.isStyleLoaded()) restore();
    else map.once("style.load", restore);
  });
  window.addEventListener("offline", update);
  window.addEventListener("online", update);
  map.once("remove", () => {
    cancelReading();
    band.destroy();
    for (const control of baseControls) control.removeEventListener("change", updateBasemap);
    landmarks?.removeEventListener("change", updateLandmarks);
    window.removeEventListener("offline", update);
    window.removeEventListener("online", update);
    removeProtocol(osmScheme);
    ocean.destroy();
  });
  return {
    imagery,
    enableDetail() {
      if (!deferDetail) return;
      deferDetail = false;
      update();
    },
  };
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
