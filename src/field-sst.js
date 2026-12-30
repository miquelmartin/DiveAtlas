import { addProtocol, removeProtocol } from "../vendor/maplibre-gl.mjs";
import { parentTile, sharedCache, tileAt } from "./field-bathymetry.js";
import { colourKey, daysInMonth, historicalSST, normalReading, paintNormals } from "./field-sst-normals.js";

const id = "field-sst", size = 256, nativeZoom = 7, maskZoom = 14;
const gibs = "https://gibs.earthdata.nasa.gov";
const layer = `${gibs}/wmts/epsg3857/best/GHRSST_L4_MUR_Sea_Surface_Temperature/default`;
const by = name => document.getElementById(`field-sst${name}`);
const dateLabel = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];

async function request(url, signal) {
  const response = await fetch(url, {
    credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw Error(`GIBS unavailable (${response.status})`);
  return response;
}

async function image(day, path, signal) {
  const response = await request(`${layer}/${day}/GoogleMapsCompatible_Level7/${path}.png`, signal);
  // GIBS can substitute another day even for an explicitly dated request.
  const actual = response.headers.get("Layer-Time-Actual")?.split("T")[0];
  const age = Date.now() - Date.parse(actual);
  if (!/^\d{4}-\d\d-\d\d$/.test(actual) || !(age >= 0 && age < 7 * 86400000) ||
      (day !== "default" && actual !== day) || !response.headers.get("Content-Type")?.startsWith("image/png"))
    throw Error("No matching recent MUR analysis");
  const bitmap = await createImageBitmap(await response.blob());
  if (bitmap.width !== size || bitmap.height !== size) throw Error("Invalid MUR tile");
  return { bitmap, actual, until: Infinity };
}

export function fieldSST(map, scheme, rasters, ocean, band, changed) {
  const toggle = by(""), key = by("-key"), value = by("-value"), date = by("-date");
  const month = by("-month"), day = by("-day"), modes = [...by("-modes").children];
  const listeners = new AbortController(), options = { signal: listeners.signal };
  const images = sharedCache(48), normals = historicalSST();
  let activation, sampling, refresh, installed = false, message = "", mode = 0, palette;
  toggle.checked = false;
  month.value = new Date().getUTCMonth() + 1;
  day.value = new Date().getUTCDate();

  function clearReading() {
    sampling?.abort();
    value.textContent = "…";
  }

  function stop() {
    clearTimeout(refresh);
    if (!activation) return;
    activation.abort();
    activation = null;
    clearReading();
    images.clear();
    key.hidden = true;
    if (installed) {
      rasters.remove(id);
      removeProtocol(scheme);
      installed = false;
    }
  }

  function disable() {
    stop();
    toggle.checked = false;
    by("-controls").hidden = true;
    message = "";
    changed();
  }

  function unavailable() {
    stop();
    message = "Sea surface temperature unavailable · choose another period or retry";
    changed();
  }
  async function start(selection) {
    activation = new AbortController();
    const { signal } = activation;
    try {
      const [data, colours] = await Promise.all([
        mode ? normals(month.valueAsNumber, mode === 2 ? day.valueAsNumber : 0, signal) :
          images.get("0/0/0", signal, s => image("default", "0/0/0", s)),
        palette ?? colourKey(signal),
      ]);
      signal.throwIfAborted();
      palette = colours;
      const grid = mode ? data : null;
      // Crop the same native pixel grid at close zooms, but keep clipping
      // against the chart's detailed ocean mask, not the coarse SST coast.
      async function draw(tile, interest) {
        const shore = await ocean.marineFootprintFor(tile, interest);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!shore) return ctx;
        if (grid) {
          paintNormals(ctx, grid, colours.colours, tile);
        } else {
          const { z, x, y, dx, dy, scale } = parentTile(tile, nativeZoom);
          const path = `${z}/${y}/${x}`;
          const { bitmap } = await images.get(path, interest, s => image(data.actual, path, s));
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(bitmap, -dx * size, -dy * size, scale * size, scale * size);
        }
        if (shore !== true) {
          ctx.globalCompositeOperation = "destination-in";
          ctx.fill(shore);
        }
        return ctx;
      }
      async function sample() {
        clearReading();
        sampling = new AbortController();
        const interest = sampling.signal;
        const { lng, lat } = map.getCenter();
        const tile = tileAt(lng, lat, Math.min(maskZoom, Math.max(nativeZoom, Math.round(map.getZoom()))));
        try {
          if (grid) {
            const shore = await ocean.marineFootprintFor(tile, interest);
            interest.throwIfAborted();
            const atSea = shore === true || shore && document.createElement("canvas").getContext("2d")
              .isPointInPath(shore, tile.u * size, tile.v * size);
            value.textContent = atSea ? normalReading(grid, tile) : "No data";
            return;
          }
          const ctx = await draw(tile, interest);
          interest.throwIfAborted();
          const [r,g,b,a] = ctx.getImageData(Math.floor(tile.u * size), Math.floor(tile.v * size), 1, 1).data;
          value.textContent = a === 255 ? colours.values.get(`${r},${g},${b}`) ?? "No data" : "No data";
        } catch {
          if (!interest.aborted) value.textContent = "Unavailable";
        }
      }
      addProtocol(scheme, async ({ url }, controller) => {
        const match = /^\/(\d+)\/(\d+)\/(\d+)$/.exec(new URL(url).pathname);
        if (!match) throw Error("Invalid SST tile");
        const [z,x,y] = match.slice(1).map(Number);
        if (z > maskZoom || x >= 2 ** z || y >= 2 ** z) throw Error("Invalid SST tile");
        const interest = AbortSignal.any([signal, controller.signal]);
        const ctx = await draw({z,x,y}, interest);
        interest.throwIfAborted();
        return { data: await createImageBitmap(ctx.canvas) };
      });
      map.addSource(id, { type: "raster", tileSize: 512, maxzoom: maskZoom, tiles: [`${scheme}://sst/{z}/{x}/{y}`] });
      rasters.add({ id, source: id, type: "raster", paint: {
        "raster-opacity": 0.8, "raster-fade-duration": 0, "raster-resampling": "nearest",
      } });
      installed = true;
      by("-period").textContent = grid ? `${selection} avg` : "Latest";
      date.textContent = grid ? "1991–2020" : dateLabel.format(Date.parse(data.actual));
      by("-source").textContent = grid ? "NOAA OISST · 0.25° ≈28 km" : "NASA JPL MUR · ≈1 km";
      by("-ramp").style.background = colours.gradient;
      key.hidden = false;
      message = "";
      map.on("movestart", clearReading);
      map.on("moveend", sample);
      signal.addEventListener("abort", () => {
        map.off("movestart", clearReading);
        map.off("moveend", sample);
      }, { once: true });
      sample();
      if (!grid) refresh = setTimeout(update, 3600000);
      changed();
    } catch {
      if (!signal.aborted) unavailable();
    }
  }

  function update(event) {
    stop();
    toggle.disabled = !navigator.onLine || !!band.level;
    day.max = daysInMonth(month.valueAsNumber);
    const name = months[month.valueAsNumber - 1];
    const selection = mode === 2 ? `${day.value} ${name}` : name;
    month.setAttribute("aria-valuetext", name);
    day.setAttribute("aria-valuetext", `${day.value} ${name}`);
    by("-selection").textContent = selection;
    modes.forEach((button,i) => button.setAttribute("aria-pressed", String(i === mode)));
    by("-history").hidden = !mode;
    by("-day-row").hidden = mode !== 2;
    message = "";
    if (!navigator.onLine || map.getContainer().inert) toggle.checked = false;
    by("-controls").hidden = !toggle.checked || toggle.disabled;
    by("-hint").textContent = band.level ? "Reset sea level to see today’s ocean." :
      mode && toggle.checked ? "Historical averages, not forecasts." : "Daily estimate, not live or at dive depth.";
    if (toggle.checked && !toggle.disabled && !document.hidden) {
      message = "Loading sea surface temperature…";
      if (event?.type === "input") refresh = setTimeout(() => start(selection), 120);
      else start(selection);
    }
    changed();
  }
  toggle.addEventListener("change", update, options);
  modes.forEach((button,i) => button.addEventListener("click", () => { mode = i; update(); }, options));
  month.addEventListener("input", update, options);
  day.addEventListener("input", update, options);
  document.addEventListener("visibilitychange", update, options);
  window.addEventListener("online", update, options);
  window.addEventListener("offline", update, options);
  map.on("webglcontextlost", () => disable());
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
  update();
  return {
    get active() { return installed; },
    get message() { return message; },
    update,
  };
}
