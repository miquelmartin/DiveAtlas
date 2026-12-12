import { Marker, Popup } from "../vendor/maplibre-gl.mjs";
import { sharedCache } from "./field-bathymetry.js";
import { loadChartJson, visibleTiles } from "./field-chart-tiles.js";

const root = new URL("../chart/dive-facilities/v1-20261212/", import.meta.url);
const kinds = { centre: "Dive centre", shore: "Shore entry", boat: "Boat departure / launch" };

function details(record) {
  const body = document.createElement("article");
  body.className = "field-facility-details";
  const type = document.createElement("small"), name = document.createElement("h3");
  type.textContent = kinds[record.kind];
  name.textContent = record.name;
  body.append(type, name);
  for (const [label, value] of Object.entries(record.details)) {
    const p = document.createElement("p"), b = document.createElement("b");
    b.textContent = `${label}: `;
    p.append(b, value);
    body.append(p);
  }
  const links = document.createElement("footer");
  for (const [label, url] of [[record.source, record.url], ["Listed website", record.website]]) {
    if (!/^https?:\/\//i.test(url ?? "")) continue;
    const a = document.createElement("a");
    a.href = url; a.rel = "noreferrer"; a.target = "_blank"; a.textContent = label;
    links.append(a);
  }
  body.append(links);
  return body;
}

// These DOM markers never become MapLibre style sources or delay its tile/depth readiness.
export function facilityLayers(map, ready, inViewport, reportFailure) {
  const memory = sharedCache(32), popup = new Popup({ className: "field-facility-popup", maxWidth: "290px", offset: 13 });
  const template = document.getElementById("field-facility-template");
  let visible = false, selected, removed = false;
  function markerFor(record) {
    const button = template.content.firstElementChild.cloneNode(true);
    button.dataset.kind = record.kind;
    button.querySelector("use").setAttribute("href", `#field-symbol-${record.kind}`);
    button.setAttribute("aria-label", `${kinds[record.kind]}: ${record.name}`);
    button.querySelector("span").textContent = record.name;
    const marker = new Marker({ element: button, subpixelPositioning: true }).setLngLat(record.position).addTo(map);
    button.addEventListener("click", e => {
      e.stopPropagation();
      popup.remove();
      selected = marker;
      popup.setLngLat(marker.getLngLat()).setDOMContent(details(record)).addTo(map);
    });
    return marker;
  }
  popup.on("close", () => { selected = undefined; });
  const layers = ["centres", "access"].map(id => {
    const toggle = document.getElementById(`field-${id}`);
    const jobs = new Map(), markers = new Map();
    let index, indexRequest, failed = false;
    const load = (key, signal) => loadChartJson(memory, new URL(`${id}/${key}.json`, root).href, signal);
    function failure(value) {
      if (value !== failed) { failed = value; reportFailure(id, value); }
    }
    function draw() {
      const wanted = new Set(), bounds = map.getBounds();
      for (const { rows } of jobs.values()) {
        for (const r of rows ?? []) {
          if (!inViewport(bounds, r.position)) continue;
          wanted.add(r.url);
          if (!markers.has(r.url)) markers.set(r.url, markerFor(r));
        }
      }
      for (const [key, marker] of markers) {
        if (wanted.has(key)) continue;
        if (marker === selected) popup.remove();
        marker.remove();
        markers.delete(key);
      }
    }
    function stop() {
      indexRequest?.abort(); indexRequest = undefined;
      for (const job of jobs.values()) job.controller.abort();
      jobs.clear();
      for (const marker of markers.values()) {
        if (marker === selected) popup.remove();
        marker.remove();
      }
      markers.clear();
      failure(false);
    }
    function refresh() {
      if (removed || !toggle.checked || !visible || document.hidden || !ready() || map.getZoom() < 8) {
        if (jobs.size || indexRequest || failed) stop();
        return;
      }
      if (!index) {
        if (indexRequest) return;
        const controller = indexRequest = new AbortController();
        load("index", controller.signal).then(keys => {
          if (controller.signal.aborted) return;
          indexRequest = undefined; index = new Set(keys);
          failure(false); refresh();
        }, error => {
          if (controller.signal.aborted) return;
          indexRequest = undefined;
          console.warn(`Field ${id} index:`, error.message); failure(true);
        });
        return;
      }
      const keys = visibleTiles(map.getBounds(), 2, "", index);
      for (const [key, job] of jobs) {
        if (!keys.includes(key)) { job.controller.abort(); jobs.delete(key); }
      }
      for (const key of keys) {
        if (jobs.has(key)) continue;
        const job = { controller: new AbortController() };
        jobs.set(key, job);
        load(key, job.controller.signal).then(rows => {
          if (job.controller.signal.aborted) return;
          job.rows = rows; draw();
        }, error => {
          if (job.controller.signal.aborted) return;
          job.failed = true;
          console.warn(`Field ${id} tile:`, error.message); failure(true);
        });
      }
      failure([...jobs.values()].some(job => job.failed));
      draw();
    }
    toggle.addEventListener("change", refresh);
    return { refresh, destroy() { toggle.removeEventListener("change", refresh); stop(); } };
  });
  const refresh = () => layers.forEach(layer => layer.refresh());
  const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; refresh(); });
  observer.observe(map.getContainer());
  document.addEventListener("visibilitychange", refresh);
  map.once("remove", () => {
    removed = true;
    observer.disconnect(); document.removeEventListener("visibilitychange", refresh);
    layers.forEach(layer => layer.destroy());
    memory.clear(); popup.remove();
  });
  return refresh;
}
