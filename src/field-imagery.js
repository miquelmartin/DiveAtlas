import { addProtocol, removeProtocol } from "../vendor/maplibre-gl.mjs";
import { parentTile, sharedCache, tileAt } from "./field-bathymetry.js";

const service = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer";
const id = "field-imagery";
const by = name => document.getElementById(`field-${name}`);
const tileSize = 256, maxLevel = 23;
const compact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 2 });
const detail = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const magnification = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, useGrouping: false });

function imageryTiles(request, served) {
  const coverage = sharedCache(64), images = sharedCache(32);
  // A single small Tilemap response covers many neighbouring requests, even
  // when the camera is several levels beyond the last available photograph.
  async function available({ z, x, y }, signal) {
    const size = 32, left = x - x % size, top = y - y % size;
    const path = `/tilemap/${z}/${top}/${left}/${size}/${size}?f=json`;
    const { data, location } = await coverage.get(path, signal, async s => {
      const result = await (await request(path, s)).json();
      if (result.error || !result.valid || !result.location || !Array.isArray(result.data))
        throw Error("Invalid imagery coverage");
      return { ...result, until: Infinity };
    });
    const col = x - location.left, row = y - location.top;
    const value = data[row * location.width + col];
    if (col < 0 || row < 0 || col >= location.width || row >= location.height || (value !== 0 && value !== 1))
      throw Error("Missing imagery coverage");
    return value === 1;
  }

  async function image(tile, signal) {
    // Probe levels in parallel, not a waterfall of missing image downloads.
    // Offshore even z18 can be absent. Overview levels use the tile directly.
    for (let high = tile.z; high >= 0;) {
      const low = high >= 18 ? 18 : high >= 13 ? 13 : high;
      const parents = Array.from({ length: high - low + 1 }, (_, i) => parentTile(tile, high - i));
      const hits = await Promise.all(parents.map(p => p.z < 13 || available(p, signal)));
      for (const [i, parent] of parents.entries()) {
        if (!hits[i]) continue;
        const { z, x, y, scale, dx, dy } = parent;
        const path = `/tile/${z}/${y}/${x}?blankTile=false`;
        const { bitmap } = await images.get(path, signal, async s => {
          const response = await request(path, s, true);
          if (response.status === 404 || response.status === 204)
            return { bitmap: null, until: Infinity };
          if (!response.headers.get("Content-Type")?.startsWith("image/"))
            throw Error("Invalid imagery response");
          const bitmap = await createImageBitmap(await response.blob());
          if (bitmap.width !== tileSize || bitmap.height !== tileSize) throw Error("Invalid imagery size");
          return { bitmap, until: Infinity };
        });
        if (!bitmap) continue;
        if (scale === 1) return { data: await createImageBitmap(bitmap), z };
        // Draw from the full parent so filtering includes neighbouring pixels
        // at crop edges, including when a child spans less than one pixel.
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = tileSize;
        canvas.getContext("2d").drawImage(bitmap, -dx * tileSize, -dy * tileSize, scale * tileSize, scale * tileSize);
        return { data: await createImageBitmap(canvas), z };
      }
      high = low - 1;
    }
    throw Error("No imagery available");
  }

  return async ({ url }, { signal }) => {
    const match = /^\/tile\/(\d+)\/(\d+)\/(\d+)$/.exec(new URL(url).pathname);
    if (!match) throw Error("Invalid imagery tile");
    const [z, y, x] = match.slice(1).map(Number);
    if (z > maxLevel || x >= 2 ** z || y >= 2 ** z) throw Error("Invalid imagery tile");
    const key = `${z}/${x}/${y}`;
    served(key, undefined);
    const result = await image({ z, x, y }, signal);
    signal.throwIfAborted();
    served(key, result.z);
    return { data: result.data };
  };
}

export function fieldImagery(map, scheme, inkLayer, pixels, changed) {
  const toggle = by("imagery"), slider = by("opacity");
  const credits = by("imagery-credits"), value = by("opacity-value");
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const levels = new Map();
  let activation, installed = false, message = "", centreKey;
  toggle.checked = false;
  slider.value = slider.defaultValue;

  function updateScale() {
    if (!installed) return;
    const { lng, lat } = map.getCenter(), zoom = map.getZoom();
    // MapLibre rounds raster zoom, with 512 CSS pixels per world at z0.
    const { z, x, y } = tileAt(lng, lat, Math.min(maxLevel, Math.round(zoom + 1)));
    centreKey = `${z}/${x}/${y}`;
    const level = levels.get(centreKey);
    const width = 2 * Math.PI * 6378137 * Math.cos(lat * Math.PI / 180);
    const display = detail.format(width / (512 * 2 ** zoom));
    // Fractional camera zoom alone can stretch the nearest raster level.
    // Only a missing tile at that requested level is a coverage warning.
    const overzoom = level !== undefined && level < z;
    const factor = overzoom ? `x${magnification.format(2 ** (zoom + 1 - level))}` : "";
    const source = level === undefined ? "…" : `≈${compact.format(width / (tileSize * 2 ** level))} m/px`;
    const label = `Satellite ${source}` + (overzoom ? ` ${factor}` : "");
    const description = (level === undefined ? "Loading imagery. " :
      `Served tile level ${level}. ` + (overzoom ? `Magnified ${factor} because finer imagery is unavailable. ` : "")) +
      `Display at map centre: ≈${display} m per CSS pixel at zoom ${detail.format(zoom)}. ` +
      "Satellite spacing is per delivered tile pixel, not sensor resolution or positional accuracy.";
    pixels.classList.toggle("overzoom", overzoom);
    if (pixels.textContent !== label) pixels.textContent = label;
    if (pixels.title !== description) {
      pixels.title = description;
      pixels.setAttribute("aria-description", description);
    }
  }
  map.on("move", updateScale);

  function stop() {
    activation?.abort();
    activation = null;
    if (installed) {
      map.removeLayer(inkLayer.id);
      map.removeLayer(id);
      map.removeSource(id);
      removeProtocol(scheme);
      installed = false;
    }
    levels.clear();
    pixels.textContent = "";
    pixels.classList.remove("overzoom");
    pixels.removeAttribute("title");
    pixels.removeAttribute("aria-description");
    credits.textContent = "";
  }

  function disable(reason = "") {
    stop();
    toggle.checked = false;
    slider.disabled = true;
    message = reason;
    changed();
  }

  async function start() {
    activation = new AbortController();
    const { signal } = activation;
    try {
      async function request(path, tileSignal = signal, allowMissing = false) {
        const response = await fetch(service + path, {
          credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error",
          signal: AbortSignal.any([signal, tileSignal, AbortSignal.timeout(15000)]),
        });
        if (!response.ok && !(allowMissing && response.status === 404)) throw Error("Imagery unavailable");
        return response;
      }
      const metadata = await (await request("?f=json")).json();
      signal.throwIfAborted();
      if (metadata.error || typeof metadata.copyrightText !== "string" || !metadata.copyrightText.trim())
        throw Error("Missing imagery attribution");
      credits.textContent = metadata.copyrightText;

      addProtocol(scheme, imageryTiles(request, (key, level) => {
        if (signal.aborted) return;
        levels.delete(key);
        if (level !== undefined) levels.set(key, level);
        // Retain spacing for MapLibre's recently visited tiles, not a travel history.
        if (levels.size > 2048) levels.delete(levels.keys().next().value);
        if (key === centreKey) updateScale();
      }));
      map.addSource(id, {
        type: "raster", tileSize, maxzoom: maxLevel,
        tiles: [`${scheme}://world/tile/{z}/{y}/{x}`],
      });
      map.addLayer({
        id, source: id, type: "raster",
        paint: {
          "raster-opacity": slider.valueAsNumber / 100,
          "raster-opacity-transition": { duration: 0 }, "raster-fade-duration": 0,
        },
      }, "osm-rivers");
      map.addLayer(inkLayer, "osm-rivers");
      installed = true;
      updateScale();
      message = "";
      changed();
    } catch {
      if (!signal.aborted) disable("Satellite unavailable · switch on to retry");
    }
  }

  function update() {
    value.textContent = `${slider.value}%`;
    slider.setAttribute("aria-valuetext", value.textContent);
    slider.disabled = !toggle.checked;
    message = "";
    if (!toggle.checked || !slider.valueAsNumber || document.hidden) stop();
    else if (map.getContainer().inert || !navigator.onLine) return disable();
    else if (installed) map.setPaintProperty(id, "raster-opacity", slider.valueAsNumber / 100);
    else {
      message = "Loading satellite imagery…";
      if (!activation) start();
    }
    changed();
  }
  toggle.addEventListener("change", update, options);
  slider.addEventListener("input", update, options);
  document.addEventListener("visibilitychange", update, options);
  function connectionChanged() {
    toggle.disabled = !navigator.onLine;
    if (toggle.disabled) disable();
  }
  window.addEventListener("offline", connectionChanged, options);
  window.addEventListener("online", connectionChanged, options);
  map.on("webglcontextlost", () => disable());
  map.on("error", event => {
    if (installed && event.sourceId === id) disable("Satellite unavailable · switch on to retry");
  });
  map.once("remove", () => {
    listeners.abort();
    map.off("move", updateScale);
    if (installed) removeProtocol(scheme);
    installed = false;
    stop();
  });
  connectionChanged();
  update();
  return {
    get active() { return installed; },
    get message() { return message; },
    disable,
  };
}
