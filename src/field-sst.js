import { addProtocol, removeProtocol } from "../vendor/maplibre-gl.mjs";
import { tileAt } from "./field-bathymetry.js";
import { day, firstAnalysis, weekCalendar } from "./field-sst-calendar.js";
import { surfaceTiles, surfaceCell } from "./field-sst-normals.js";
import { temperatureHistory } from "./field-sst-history.js";

const id = "field-sst", size = 256, maskZoom = 14;
const by = name => document.getElementById(`field-sst${name}`);

export function fieldSST(map, scheme, rasters, ocean, band, changed) {
  const toggle = by(""), hint = by("-hint"), value = by("-value"), slider = by("-week");
  const year = by("-year"), typical = by("-typical");
  const listeners = new AbortController(), options = { signal: listeners.signal };
  const surface = surfaceTiles();
  const history = temperatureHistory(listeners.signal, ocean);
  let historyCell;
  by("-history").addEventListener("click", () => {
    const { lng, lat } = map.getCenter();
    historyCell = surfaceCell(tileAt(lng, lat, 7));
    history.open(historyCell, year.valueAsNumber, slider.valueAsNumber);
  }, options);
  document.getElementById("field-history").addEventListener("close", () => { historyCell = null; }, options);
  map.on("move", () => {
    if (!historyCell) return;
    const { lng, lat } = map.getCenter();
    const { col, r } = surfaceCell(tileAt(lng, lat, 7));
    if (col !== historyCell.col || r !== historyCell.r) history.close();
  });
  let useNormals = true, activation, sampling, timer, installed = false, message = "";
  toggle.checked = false;

  function today() {
    const now = new Date();
    year.max = now.getFullYear();
    year.value = year.max;
    const calendar = weekCalendar(now.getFullYear());
    slider.max = calendar.count;
    slider.value = calendar.current(now);
    useNormals = true;
    update();
  }

  function clearReading() {
    sampling?.abort();
    value.textContent = "";
    by("-history").disabled = true;
  }

  function stop() {
    clearTimeout(timer);
    activation?.abort();
    clearReading();
    if (installed) {
      rasters.remove(id);
      removeProtocol(scheme);
      installed = false;
    }
  }

  function unavailable() {
    stop();
    message = "Sea surface temperature unavailable · choose another week or retry";
    changed();
  }

  async function start(range) {
    activation = new AbortController();
    const { signal } = activation;
    message = "Loading sea surface temperature…";
    changed();
    try {
      const data = surface(range.start, useNormals);
      const centre = map.getCenter();
      const { preliminary, until } = await data.centre(tileAt(centre.lng, centre.lat, 7), signal);
      signal.throwIfAborted();
      if (preliminary) timer = setTimeout(update, Math.max(1000, until - Date.now()));
      async function sample() {
        clearReading();
        sampling = new AbortController();
        const interest = sampling.signal;
        const { lng, lat } = map.getCenter();
        const tile = tileAt(lng, lat, Math.min(maskZoom, Math.max(7, Math.round(map.getZoom()))));
        try {
          const shore = await ocean.marineFootprintFor(tile, interest);
          interest.throwIfAborted();
          const atSea = shore === true || shore && document.createElement("canvas").getContext("2d")
            .isPointInPath(shore, tile.u * size, tile.v * size);
          const reading = atSea ? (await data.centre(tile, interest)).reading : "";
          interest.throwIfAborted();
          by("-history").disabled = !atSea || !reading;
          message = "";
          value.textContent = reading;
          changed();
        } catch {
          if (!interest.aborted) {
            message = "Sea surface reading unavailable";
            changed();
          }
        }
      }
      addProtocol(scheme, async ({ url }, controller) => {
        const match = /^\/(\d+)\/(\d+)\/(\d+)$/.exec(new URL(url).pathname);
        if (!match) throw Error("Invalid SST tile");
        const [z,x,y] = match.slice(1).map(Number);
        if (z > maskZoom || x >= 2 ** z || y >= 2 ** z) throw Error("Invalid SST tile");
        const interest = AbortSignal.any([signal, controller.signal]);
        const tile = {z,x,y};
        const shore = await ocean.marineFootprintFor(tile, interest);
        interest.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        if (shore) {
          const ctx = canvas.getContext("2d");
          await data.paint(ctx, tile, interest);
          if (shore !== true) {
            ctx.globalCompositeOperation = "destination-in";
            ctx.fill(shore);
          }
        }
        return { data: await createImageBitmap(canvas) };
      });
      map.addSource(id, { type: "raster", tileSize: 512, maxzoom: maskZoom, tiles: [`${scheme}://sst/{z}/{x}/{y}`] });
      rasters.add({ id, source: id, type: "raster", paint: {
        "raster-opacity": 0.42, "raster-fade-duration": 0, "raster-resampling": "nearest",
      } });
      installed = true;
      if (!useNormals) hint.textContent = preliminary ? "NOAA OISST · Preliminary weekly mean" :
        "NOAA OISST · Weekly mean · ≈28 km";
      message = "";
      map.on("movestart", clearReading);
      map.on("moveend", sample);
      signal.addEventListener("abort", () => {
        map.off("movestart", clearReading);
        map.off("moveend", sample);
      }, { once: true });
      if (!map.isMoving()) sample();
      changed();
    } catch {
      if (!signal.aborted) unavailable();
    }
  }

  function update(event) {
    stop();
    toggle.disabled = !navigator.onLine || !!band.level;
    const calendar = weekCalendar(year.valueAsNumber);
    slider.max = calendar.count;
    const range = calendar.range(slider.valueAsNumber);
    by("-selected-year").textContent = year.value;
    typical.setAttribute("aria-pressed", String(useNormals));
    slider.setAttribute("aria-valuetext", range.title);
    by("-selection").textContent = range.title;
    message = "";
    if (!navigator.onLine || map.getContainer().inert) toggle.checked = false;
    by("-controls").hidden = !toggle.checked || toggle.disabled;
    by("-history").hidden = by("-controls").hidden;
    if (by("-controls").hidden) history.close();
    const tooEarly = !useNormals && range.start < firstAnalysis;
    const tooLate = !useNormals && +range.end + day > Date.now();
    hint.textContent = band.level ? "Reset sea level to see today’s ocean." :
      useNormals ? "NOAA OISST · Typical, not live · ≈28 km" :
      tooEarly ? "The first complete week starts 7 Sep 1981." :
      tooLate ? "Week not complete. Select a past week or Typical." :
      "NOAA OISST · Weekly analysis";
    if (toggle.checked && !toggle.disabled && !document.hidden) {
      if (tooEarly || tooLate) message = hint.textContent;
      else if (event?.type === "input") timer = setTimeout(() => start(range), useNormals ? 120 : 350);
      else start(range);
    }
    changed();
  }
  toggle.addEventListener("change", () => toggle.checked ? today() : update(), options);
  by("-today").addEventListener("click", today, options);
  typical.addEventListener("click", () => { useNormals = !useNormals; update(); }, options);
  year.addEventListener("input", event => { useNormals = false; update(event); }, options);
  slider.addEventListener("input", update, options);
  document.addEventListener("visibilitychange", update, options);
  window.addEventListener("online", update, options);
  window.addEventListener("offline", update, options);
  map.on("webglcontextlost", () => {
    toggle.checked = false;
    update();
  });
  map.on("error", event => {
    if (installed && event.sourceId === id) unavailable();
  });
  map.once("remove", () => {
    listeners.abort();
    if (installed) removeProtocol(scheme);
    installed = false;
    stop();
    toggle.checked = false;
  });
  today();
  return {
    get active() { return installed; },
    get reading() { return value.textContent; },
    get message() { return message; },
    update,
  };
}
