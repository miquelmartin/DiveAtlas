import { Popup } from "../vendor/maplibre-gl.mjs";
import { sharedCache } from "./field-bathymetry.js";
import { chartLifetime, publicChartCache } from "./public-chart-cache.js";
import { groupWrecks, wreckSymbolWidth } from "./field-wreck-groups.js";

const root = new URL("../chart/wreck-dives/v4-20261211/", import.meta.url);
const id = "wreck-dives";
const layers = ["wreck-dive-pin", "wreck-dive-name", "wreck-group-count"];
const collection = (features = []) => ({ type: "FeatureCollection", features });
const decoder = new TextDecoder();
const ink = "#6b453a", halo = "#e9f1e7";

function silhouette(ctx, vector, haloWidth = 2.1) {
  const shape = new Path2D(vector);
  ctx.strokeStyle = halo; ctx.lineWidth = haloWidth; ctx.stroke(shape);
  ctx.fillStyle = ink; ctx.fill(shape);
  return shape;
}

function drawLiner(ctx) {
  // Clip the tilted liner at the water's surface; the sea line stays level.
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 18, 11.3); ctx.clip();
  ctx.translate(9, 8.5); ctx.rotate(26 * Math.PI / 180); ctx.translate(-9, -8);
  silhouette(ctx, "M0.9 7.5 H3.8 V6.45 H5 V3.35 H7.3 V6.45 H9.5 V3.35 H11.8 V6.45 H13.4 L14 7.55 H17.75 L15.75 10.6 H4.15 L1.55 9.25 Z");
  ctx.restore();
  const sea = new Path2D("M1.1 12.15 H16.9");
  ctx.strokeStyle = halo; ctx.lineWidth = 2.8; ctx.stroke(sea);
  ctx.strokeStyle = ink; ctx.lineWidth = 1.25; ctx.stroke(sea);
}

const symbols = [
  { id: "dive-liner", types: ["wreck"], draw: drawLiner },
  { id: "dive-bridge", types: ["pier", "artificial_reef", "quarry", "pool"],
    draw: ctx => silhouette(ctx, "M1.1 13.35 V5.55 H3 V4 H15 V5.55 H16.9 V13.35 H13 V11.9 A4 4 0 0 0 5 11.9 V13.35 Z") },
  { id: "dive-ridge", types: ["reef", "wall", "cave", "cavern", "cenote", "blue_hole", "lake", "river", "spring", "muck", "kelp_forest"],
    draw(ctx) {
      const ridge = silhouette(ctx, "M1.5 12.5 L5.3 8.4 L7.2 9.4 L11.5 3.4 L12.4 9.2 L16.5 12.5 Z", 3.1);
      ctx.strokeStyle = ink; ctx.lineWidth = 1.15; ctx.stroke(ridge);
    } },
];

export function diveSiteIcon(types) {
  return symbols.find(symbol => symbol.types.some(type => types.includes(type)))?.id;
}

function addSymbols(map) {
  for (const { id, draw } of symbols) {
    if (map.hasImage(id)) continue;
    const canvas = document.createElement("canvas");
    canvas.width = 54; canvas.height = 48;
    const ctx = canvas.getContext("2d");
    ctx.scale(3, 3);
    ctx.lineJoin = ctx.lineCap = "round";
    draw(ctx);
    map.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 3 });
  }
}

function countIcon(map, count) {
  const key = `dive-liner-${count}`;
  if (map.hasImage(key)) return key;
  const canvas = document.createElement("canvas"), width = wreckSymbolWidth(count);
  canvas.width = width * 3; canvas.height = 54;
  const ctx = canvas.getContext("2d");
  ctx.scale(3,3);
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.save(); ctx.translate(0,1); drawLiner(ctx); ctx.restore();
  ctx.beginPath(); ctx.roundRect(17,1,width-18,16,5);
  ctx.strokeStyle = halo; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = ink; ctx.fill();
  ctx.fillStyle = "#fff8e9"; ctx.font = "bold 12px Arial, sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(String(count),(width+16)/2,9.5);
  map.addImage(key,ctx.getImageData(0,0,canvas.width,canvas.height),{pixelRatio:3});
  return key;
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
    filter: ["==", ["get", "count"], 1],
    layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true } }, "osm-places");
  map.addLayer({ id: layers[1], source: id, type: "symbol",
    filter: ["==", ["get", "count"], 1],
    layout: { "text-field": ["get", "name"], "text-size": 10, "text-font": font, "text-padding": 5,
      "text-max-width": 17, "text-anchor": "left", "text-offset": [1.1, 0] },
    paint: { "text-color": "#6b453a", "text-halo-color": "#e9f1e7", "text-halo-width": 1.2 } }, "osm-places");
  // Place labels may yield to a badge, but must never paint over its digits.
  map.addLayer({ id: layers[2], source: id, type: "symbol", filter: [">", ["get","count"], 1],
    layout: { "icon-image": ["get","icon"], "icon-allow-overlap": true, "icon-padding": 1 } });
}

function wreckDetails(p, standalone = true) {
  const node = document.createElement("div");
  if (standalone) {
    node.className = "field-wreck-details";
    const heading = document.createElement("strong");
    heading.textContent = p.name;
    node.append(heading);
  }
  const note = document.createElement("div");
  note.textContent = "Approximate published wreck position. Not an entry point or evidence of access or dive suitability.";
  if (p.sources.some(s => s.lineage === "osm" && p.sources.some(r => r.catalog === "scubaGuide" && r.url === s.url)))
    note.append(" Both catalogues reference the same OpenStreetMap object.");
  const classification = document.createElement("div");
  classification.textContent = `Type: ${p.types.map(t => t.replaceAll("_", " ")).join(", ")}`;
  node.append(note, classification);
  if (p.sourceAccess?.length) {
    const access = document.createElement("div");
    access.textContent = `Source access tags (not current permission): ${p.sourceAccess.join(", ")}.`;
    node.append(access);
  }
  for (const ref of p.sources) {
    const line = document.createElement("div"), publisher = ref.catalog === "scubaGuide" ? "Scuba Guide" : "Submersion";
    line.textContent = `${publisher} · ${ref.id}${ref.kind === "register" ? " · register" : ""}${ref.id === p.positionSource ? " (plotted position)" : ""} `;
    if (ref.decision === "excluded") line.append(`Not listed as a dive: ${ref.decisionReason || "publisher decision"}. `);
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
  return node;
}

function inspect(map, popup, groups, event) {
  if (!map.getSource(id) || event.originalEvent.target !== map.getCanvas()) return;
  const hits = map.queryRenderedFeatures(event.point, { layers });
  const hit = hits.find(f => f.layer.id !== layers[1]) ?? hits[0];
  const group = groups.get(hit?.properties.id);
  if (!group || hit.properties.count !== group.count) return;
  if (group.count === 1) {
    popup.setLngLat(event.lngLat).setDOMContent(wreckDetails(group.parts[0])).addTo(map);
    return;
  }
  const body = document.createElement("div"), heading = document.createElement("strong");
  body.className = "field-wreck-details";
  heading.textContent = `${group.count} mapped wrecks`;
  body.append(heading);
  if (map.getZoom() < map.getMaxZoom()) {
    const zoom = document.createElement("button");
    zoom.type = "button"; zoom.textContent = "Zoom in";
    zoom.onclick = () => {
      const [lon,lat] = group.parts[0].position;
      popup.remove();
      map.easeTo({center:[lon+360*Math.round((event.lngLat.lng-lon)/360),lat],
        zoom:Math.min(map.getMaxZoom(),map.getZoom()+2)});
    };
    body.append(zoom);
  }
  if (group.parts.some(site => site.count > 1)) {
    const note = document.createElement("p");
    note.textContent = "Zoom in to see individual wrecks and their sources.";
    body.append(note);
  } else {
    for (const site of [...group.parts].sort((a,b) => a.name.localeCompare(b.name))) {
      const details = document.createElement("details"), label = document.createElement("summary");
      label.textContent = site.name;
      details.append(label);
      details.addEventListener("toggle", () => {
        if (details.open && details.childElementCount === 1) details.append(wreckDetails(site, false));
      });
      body.append(details);
    }
  }
  popup.setLngLat(event.lngLat).setDOMContent(body).addTo(map);
}

export function wreckDiveLayer(map, font, ready, reportFailure) {
  const toggle = document.getElementById("field-wreck-dives");
  const popup = new Popup({ maxWidth: "295px" }), memory = sharedCache(36);
  const active = new Map(), sites = new Map(), groups = new Map();
  let drawnZoom;
  let visible = false, index, available, loadingIndex, generation = 0, signature, failed = false;
  const decode = bytes => JSON.parse(decoder.decode(bytes));
  async function load(key, signal) {
    const url = new URL(`${key}.json`, root).href;
    const entry = await memory.get(url, signal, async s => {
      const saved = await publicChartCache.read(url, decode);
      if (saved.value) return saved;
      s.throwIfAborted();
      if (!navigator.onLine) throw Error("No saved wreck tile");
      const response = await fetch(url, { signal: s, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) throw Error(`Wreck tile unavailable (${response.status})`);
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
    active.clear(); sites.clear(); groups.clear(); signature = drawnZoom = undefined;
    popup.remove();
    if (map.getSource(id)) {
      for (const layer of [...layers].reverse()) map.removeLayer(layer);
      map.removeSource(id);
    }
    failure(false);
  }
  function draw() {
    drawnZoom = map.getZoom();
    groups.clear();
    const features = groupWrecks(sites.values(), drawnZoom).map(group => {
      const site = group.parts[0], count = group.count;
      groups.set(site.id,group);
      return {type:"Feature",geometry:{type:"Point",coordinates:site.position},
        properties:{id:site.id,count,name:count===1 ? site.name : `${count} mapped wrecks`,
          icon:count===1 ? diveSiteIcon(site.types) : countIcon(map,count)}};
    });
    map.getSource(id).setData(collection(features));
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
    const upper = zoom < 2 ? 2 : zoom < 4 ? 4 : zoom < 6 ? 6 : 8;
    const keys = zoom >= 8 ? visibleTiles(bounds, 1, "points", available) :
      visibleTiles(bounds, upper <= 4 ? 60 : 10, upper <= 4 ? "overview" : "regional", available)
        .map(key => `groups-v1/z${upper}/${key.split("/")[1]}`);
    const next = keys.join(",");
    if (signature === next) {
      if (drawnZoom !== zoom && sites.size) draw();
      return;
    }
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
    draw();
    failure(missing);
  }
  const click = event => inspect(map, popup, groups, event);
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
