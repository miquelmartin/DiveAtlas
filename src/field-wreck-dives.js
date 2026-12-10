import { Popup } from "../vendor/maplibre-gl.mjs";
import { sharedCache } from "./field-bathymetry.js";
import { chartLifetime, publicChartCache } from "./public-chart-cache.js";

const root = new URL("../chart/wreck-dives/v3-20261210/", import.meta.url);
const id = "wreck-dives";
const layers = ["wreck-dive-pin", "wreck-dive-name"];
const collection = (features = []) => ({ type: "FeatureCollection", features });
const decoder = new TextDecoder();
const symbols = [
  { id: "dive-hull", types: ["wreck"], path: "M5 3.2 Q7 4.3 9 3.2 T13 3.2 M2 7.7 L7.8 9 L7 12 L4.2 11 Z M10 9.3 L16.4 8.5 L13.7 12.7 L9.1 12.4 Z M11.1 9.2 L11.8 6.2" },
  { id: "dive-pier", types: ["pier", "artificial_reef", "quarry", "pool"], path: "M2 5 H16 V7 H2 Z M5.2 7 V13 M12.8 7 V13" },
  { id: "dive-ridge", types: ["reef", "wall", "cave", "cavern", "cenote", "blue_hole", "lake", "river", "spring", "muck", "kelp_forest"], path: "M1.5 12.5 L5.3 8.4 L7.2 9.4 L11.5 3.4 L12.4 9.2 L16.5 12.5 Z" },
];

export function diveSiteIcon(types) {
  return symbols.find(symbol => symbol.types.some(type => types.includes(type)))?.id;
}

function addSymbols(map) {
  for (const { id, path } of symbols) {
    if (map.hasImage(id)) continue;
    const canvas = document.createElement("canvas");
    canvas.width = 54; canvas.height = 48;
    const ctx = canvas.getContext("2d");
    ctx.scale(3, 3);
    ctx.lineJoin = ctx.lineCap = "round";
    const shape = new Path2D(path);
    ctx.strokeStyle = "#e9f1e7"; ctx.lineWidth = 3.1; ctx.stroke(shape);
    ctx.fillStyle = ctx.strokeStyle = "#6b453a"; ctx.lineWidth = 1.15;
    ctx.fill(shape); ctx.stroke(shape);
    map.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 3 });
  }
}

function visibleTiles(bounds, span, group, keys) {
  const width = 360 / span;
  const first = Math.floor((bounds.getWest() + 180) / span);
  const east = bounds.getEast() < bounds.getWest() ? bounds.getEast() + 360 : bounds.getEast();
  const last = Math.min(first + width - 1, Math.floor((east + 180) / span));
  const south = Math.max(0, Math.floor((bounds.getSouth() + 90) / span));
  const north = Math.min(180 / span - 1, Math.floor((bounds.getNorth() + 90) / span));
  const result = [];
  for (let x = first; x <= last; x++) {
    for (let y = south; y <= north; y++) {
      const key = `${group}/${((x % width) + width) % width}_${y}`;
      if (keys.has(key)) result.push(key);
    }
  }
  return result.sort();
}

function addLayers(map, font) {
  addSymbols(map);
  map.addSource(id, { type: "geojson", data: collection(), maxzoom: 17 });
  map.addLayer({ id: layers[0], source: id, type: "symbol",
    layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true } }, "osm-places");
  map.addLayer({ id: layers[1], source: id, type: "symbol",
    layout: { "text-field": ["get", "name"], "text-size": 10, "text-font": font, "text-padding": 5,
      "text-max-width": 17, "text-anchor": "left", "text-offset": [1.1, 0] },
    paint: { "text-color": "#6b453a", "text-halo-color": "#e9f1e7", "text-halo-width": 1.2 } }, "osm-places");
}

function inspect(map, popup, sites, event) {
  if (!map.getSource(id) || event.originalEvent.target !== map.getCanvas()) return;
  const hit = map.queryRenderedFeatures(event.point, { layers })[0];
  const p = sites.get(hit?.properties.id);
  if (!p) return;
  const node = document.createElement("div"), heading = document.createElement("strong");
  node.className = "field-wreck-details";
  heading.textContent = p.name;
  node.append(heading);
  const note = document.createElement("div");
  note.textContent = "Approximate wreck dive site. Not a surveyed hull or entry point; check local access.";
  if (p.sources.some(s => s.lineage === "osm" && p.sources.some(r => r.catalog === "scubaGuide" && r.url === s.url)))
    note.append(" Both catalogues reference the same OpenStreetMap object.");
  const classification = document.createElement("div");
  classification.textContent = `Type: ${p.types.map(t => t.replaceAll("_", " ")).join(", ")}`;
  node.append(note, classification);
  for (const ref of p.sources) {
    const line = document.createElement("div"), publisher = ref.catalog === "scubaGuide" ? "Scuba Guide" : "Submersion";
    line.textContent = `${publisher} · ${ref.id}${ref.id === p.positionSource ? " (plotted position)" : ""} `;
    for (const [href, label] of [[ref.url, "Source"], [ref.guide, "Researched guide"],
      [ref.listing, "Dive listing"], [ref.website, "Dive reference"]]) {
      if (!href?.startsWith("https://")) continue;
      const a = document.createElement("a");
      a.href = href; a.textContent = label; a.rel = "noreferrer"; a.target = "_blank";
      line.append(a, " ");
    }
    if (ref.guideOffsetKm > 1.5) line.append(`Guide marker differs by ${ref.guideOffsetKm} km; not used for this pin.`);
    node.append(line);
  }
  popup.setLngLat(event.lngLat).setDOMContent(node).addTo(map);
}

export function wreckDiveLayer(map, font, ready, reportFailure) {
  const toggle = document.getElementById("field-wreck-dives");
  const popup = new Popup({ maxWidth: "295px" }), memory = sharedCache(36);
  const active = new Map(), sites = new Map();
  let visible = false, index, available, loadingIndex, generation = 0, signature, failed = false;
  const decode = bytes => JSON.parse(decoder.decode(bytes));
  async function load(key, signal) {
    const url = new URL(`${key}.json`, root).href;
    const entry = await memory.get(url, signal, async s => {
      const saved = await publicChartCache.read(url, decode);
      if (saved.value) return saved;
      s.throwIfAborted();
      if (!navigator.onLine) throw Error("No saved wreck dive tile");
      const response = await fetch(url, { signal: s, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) throw Error(`Wreck dive tile unavailable (${response.status})`);
      const bytes = await response.arrayBuffer(), value = decode(bytes), fetched = Date.now();
      const storable = !/\b(private|no-store)\b/i.test(response.headers.get("cache-control") ?? "");
      if (storable && !s.aborted) await publicChartCache.write(url, bytes, saved.epoch, fetched);
      return { value, until: storable ? fetched + chartLifetime : 0 };
    });
    return entry.value;
  }
  function failure(value) {
    if (failed !== value) { failed = value; reportFailure(value); }
  }
  function reset() {
    generation++;
    loadingIndex?.abort(); loadingIndex = null;
    for (const job of active.values()) job.controller.abort();
    active.clear(); sites.clear(); signature = undefined;
    popup.remove();
    if (map.getSource(id)) {
      for (const layer of [...layers].reverse()) map.removeLayer(layer);
      map.removeSource(id);
    }
    failure(false);
  }
  async function refresh() {
    if (!ready() || !toggle.checked || !visible || document.hidden) { reset(); return; }
    if (!map.getSource(id)) addLayers(map, font);
    if (!index) {
      if (loadingIndex) return;
      const controller = loadingIndex = new AbortController();
      try {
        const data = await load("index", controller.signal);
        if (controller.signal.aborted) return;
        index = data; available = new Set(data.tiles);
      } catch (error) {
        if (!controller.signal.aborted) { console.warn("Wreck dive index:", error.message); failure(true); }
        return;
      } finally {
        if (loadingIndex === controller) loadingIndex = null;
      }
    }
    const zoom = map.getZoom(), bounds = map.getBounds();
    const keys = zoom < 5 ? visibleTiles(bounds, 60, "overview", available)
      : visibleTiles(bounds, 5, "points", available);
    const next = keys.join(",");
    if (signature === next) return;
    signature = next;
    const current = ++generation;
    for (const [key, job] of active) {
      if (!keys.includes(key)) { job.controller.abort(); active.delete(key); }
    }
    for (const key of keys) {
      if (!active.has(key)) {
        const controller = new AbortController();
        active.set(key, { controller, result: load(key, controller.signal) });
      }
    }
    const results = await Promise.allSettled(keys.map(key => active.get(key).result));
    if (current !== generation) return;
    sites.clear();
    let missing = false;
    results.forEach((v, i) => {
      if (v.status === "fulfilled") for (const site of v.value) sites.set(site.id, site);
      else { active.delete(keys[i]); missing = true; console.warn("Wreck dive tile:", v.reason.message); }
    });
    if (missing) signature = undefined;
    map.getSource(id).setData(collection(Array.from(sites.values(), ({ position, id, name, types }) => ({
      type: "Feature", geometry: { type: "Point", coordinates: position }, properties: { id, name, types, icon: diveSiteIcon(types) },
    }))));
    failure(missing);
  }
  const click = event => inspect(map, popup, sites, event);
  const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; refresh(); });
  observer.observe(map.getContainer());
  document.addEventListener("visibilitychange", refresh);
  toggle.addEventListener("change", refresh);
  map.on("click", click);
  map.once("remove", () => {
    observer.disconnect(); document.removeEventListener("visibilitychange", refresh);
    toggle.removeEventListener("change", refresh);
    generation++; loadingIndex?.abort(); memory.clear(); popup.remove();
  });
  return refresh;
}
