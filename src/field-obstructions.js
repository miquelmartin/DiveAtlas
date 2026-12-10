import { Popup } from "../vendor/maplibre-gl.mjs";
import { sharedCache } from "./field-bathymetry.js";
import { chartLifetime, publicChartCache } from "./public-chart-cache.js";

const root = new URL("../chart/obstructions/v1-20261210/", import.meta.url);
const id = "obstructions";
const layers = ["report-area", "report-outline", "report-count", "reported-position", "reported-name"];
const collection = (features = []) => ({ type: "FeatureCollection", features });
const feature = (type, coordinates, properties) => ({ type: "Feature", geometry: { type, coordinates }, properties });
const number = new Intl.NumberFormat();
const decoder = new TextDecoder();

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

function makeFeatures(chunks, step, showPoints, sources) {
  const cells = new Map(), features = [];
  for (const [key, partitions] of chunks) {
    for (const [src, rows] of Object.entries(partitions)) {
      if (key.startsWith("points/")) {
        for (const [x, y, kind, name, ref, quality, status, date, evidence, details] of rows) {
          const type = details?.point_role === "wreck_structure" ? "wreck structure" :
            details?.point_role === "wreck_site_representative" ? "wreck site" : kind;
          const label = name ? `${name} · ${type}` : type[0].toUpperCase() + type.slice(1);
          features.push(feature("Point", [x, y], {
            ...details, role: "position", kind, label, name, source: sources[src], ref, quality, status, date, evidence,
          }));
        }
      } else {
        for (const [w, s, wreck, other, unknown, pw = 0, po = 0, pu = 0] of rows) {
          const a = wreck + (showPoints ? 0 : pw), b = other + (showPoints ? 0 : po),
            c = unknown + (showPoints ? 0 : pu), n = a + b + c;
          if (!n) continue;
          const k = `${w}:${s}`;
          if (!cells.has(k)) cells.set(k, { w, s, wreck: 0, other: 0, unknown: 0, credits: [] });
          const cell = cells.get(k);
          cell.wreck += a; cell.other += b; cell.unknown += c;
          cell.credits.push(`${sources[src]}: ${number.format(n)}`);
        }
      }
    }
  }
  for (const { w, s, wreck, other, unknown, credits } of cells.values()) {
    const n = wreck + other + unknown;
    const kind = n === wreck ? "wreck" : n === other ? "artificial feature" :
      n === unknown ? "unclassified" : "marine feature";
    const label = `${number.format(n)} ${kind} report${n === 1 ? "" : "s"} in this area`;
    const bounds = [[w, s], [w + step, s], [w + step, s + step], [w, s + step], [w, s]];
    const properties = { label, count: n, step, wreck, other, unknown, credits: credits.join("; ") };
    features.push(feature("Polygon", [bounds], { ...properties, role: "area" }),
      feature("Point", [w + step / 2, s + step / 2], { ...properties, role: "count" }));
  }
  return collection(features);
}

function addLayers(map, font) {
  map.addSource(id, { type: "geojson", data: collection(), maxzoom: 17 });
  const add = (i, type, role, paint, layout = {}, options = {}) => {
    const filter = ["==", ["get", "role"], role];
    map.addLayer({ id: layers[i], source: id, type, paint, layout, ...options,
      filter: role === "position" ? filter : ["all", filter, ["==", ["get", "step"],
        ["step", ["zoom"], 15, 3, 5, 5, 1]]],
    }, "osm-places");
  };
  add(0, "fill", "area", { "fill-color": "#6a806c", "fill-opacity": 0.045 }, {}, { minzoom: 5 });
  add(1, "line", "area", { "line-color": "#49645d", "line-opacity": 0.68,
    "line-width": 1, "line-dasharray": [3, 3] }, {}, { minzoom: 5 });
  const text = { "text-color": "#355657", "text-halo-color": "#e9f1e7", "text-halo-width": 1.2 };
  const layout = { "text-field": ["get", "label"], "text-size": 10, "text-font": font, "text-padding": 5 };
  add(2, "symbol", "count", text, { ...layout, "text-max-width": 11,
    "symbol-sort-key": ["-", 0, ["get", "count"]] });
  const ink = ["match", ["get", "kind"], "wreck", "#6b453a", "#345c5a"];
  add(3, "circle", "position", { "circle-color": ink, "circle-radius": 3.2,
    "circle-stroke-width": 1.2, "circle-stroke-color": "#e9f1e7" }, {}, { minzoom: 8 });
  add(4, "symbol", "position", { ...text, "text-color": ink },
    { ...layout, "text-max-width": 17, "text-anchor": "left", "text-offset": [0.7, 0],
      "symbol-sort-key": ["match", ["get", "kind"], "reef deployment", 1, 0] }, { minzoom: 8 });
}

function inspect(map, popup, event) {
  if (!map.getSource(id) || event.originalEvent.target !== map.getCanvas()) return;
  const hit = map.queryRenderedFeatures(event.point, { layers });
  const p = (hit.find(f => f.properties.role === "position") ?? hit[0])?.properties;
  if (!p) return;
  const node = document.createElement("div"), heading = document.createElement("strong");
  node.className = "field-report-details";
  heading.textContent = p.label;
  node.append(heading);
  const lines = p.role === "position"
    ? [p.point_role === "wreck_site_representative" ? "Representative site position, not a hull or entry point." :
      p.point_role === "wreck_structure" ? "Position identifies part of the wreck, not an entry point." :
      "Published position; not clearance or access advice.", p.feature_evidence,
      `${p.attribution || p.source} · ${p.ref}`, p.aliases && `Also known as: ${p.aliases}`,
      p.quality, p.horizontal_datum, p.access_note, p.status && `Source status: ${p.status}`, p.date && `Source date: ${p.date}`]
    : [`${p.step}° area, not a site position. Reports may overlap or be historical.`,
      `${number.format(p.wreck)} wreck · ${number.format(p.other)} artificial · ${number.format(p.unknown)} unclassified`,
      p.credits];
  for (const text of lines.filter(Boolean)) {
    const line = document.createElement("div");
    line.textContent = text;
    node.append(line);
  }
  for (const [href, label] of [[p.source_url, "Source record"], [p.evidence, "Public reference"], [p.license_url, p.license]]) {
    if (href?.startsWith("https://")) {
      const link = document.createElement("a");
      link.href = href; link.textContent = label; link.rel = "noreferrer"; link.target = "_blank";
      node.append(link, " ");
    }
  }
  popup.setLngLat(event.lngLat).setDOMContent(node).addTo(map);
}

export function obstructionLayer(map, font, ready, reportFailure) {
  const toggle = document.getElementById("field-obstructions");
  const popup = new Popup({ maxWidth: "295px" }), memory = sharedCache(36);
  const active = new Map();
  let visible = false, index, available, loadingIndex, generation = 0, signature, failed = false;
  const decode = bytes => JSON.parse(decoder.decode(bytes));
  async function load(key, signal) {
    const url = new URL(`${key}.json`, root).href;
    const entry = await memory.get(url, signal, async s => {
      const saved = await publicChartCache.read(url, decode);
      if (saved.value) return saved;
      s.throwIfAborted();
      if (!navigator.onLine) throw Error("No saved obstruction tile");
      const response = await fetch(url, { signal: s, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) throw Error(`Obstruction tile unavailable (${response.status})`);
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
    active.clear(); signature = undefined;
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
        if (!controller.signal.aborted) { console.warn("Obstruction index:", error.message); failure(true); }
        return;
      } finally {
        if (loadingIndex === controller) loadingIndex = null;
      }
    }
    const zoom = map.getZoom(), bounds = map.getBounds();
    const step = zoom < 3 ? 15 : zoom < 5 ? 5 : 1, showPoints = zoom >= 8;
    const keys = visibleTiles(bounds, step === 15 ? 90 : step === 5 ? 30 : 10,
      step === 15 ? "overview" : step === 5 ? "regions" : "cells", available);
    if (showPoints) keys.push(...visibleTiles(bounds, 0.5, "points", available));
    const next = `${step}:${showPoints}:${keys.join(",")}`;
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
    const chunks = [];
    let missing = false;
    results.forEach((v, i) => {
      if (v.status === "fulfilled") chunks.push([keys[i], v.value]);
      else { active.delete(keys[i]); missing = true; console.warn("Obstruction tile:", v.reason.message); }
    });
    if (missing) signature = undefined;
    map.getSource(id).setData(makeFeatures(chunks, step, showPoints, index.sources));
    failure(missing);
  }
  const click = event => inspect(map, popup, event);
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
