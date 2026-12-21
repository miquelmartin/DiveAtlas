import { addProtocol, removeProtocol } from "../vendor/maplibre-gl.mjs";

const service = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer";
const id = "field-imagery";
const by = name => document.getElementById(`field-${name}`);

export function fieldImagery(map, scheme, inkLayer, changed) {
  const toggle = by("imagery"), slider = by("opacity");
  const credits = by("imagery-credits"), value = by("opacity-value");
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let activation, installed = false, message = "";
  toggle.checked = false;
  slider.value = slider.defaultValue;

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
    credits.hidden = true;
    credits.open = false;
    credits.querySelector("span").textContent = "";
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
      async function request(path, ...signals) {
        const response = await fetch(service + path, {
          credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error",
          signal: AbortSignal.any([signal, ...signals, AbortSignal.timeout(15000)]),
        });
        if (!response.ok) throw Error("Imagery unavailable");
        return response;
      }
      const metadata = await (await request("?f=json")).json();
      signal.throwIfAborted();
      if (metadata.error || typeof metadata.copyrightText !== "string" || !metadata.copyrightText.trim())
        throw Error("Missing imagery attribution");
      credits.querySelector("span").textContent = metadata.copyrightText;
      credits.hidden = false;

      addProtocol(scheme, async ({ url }, tile) => {
        const path = new URL(url).pathname;
        if (!/^\/tile\/\d+\/\d+\/\d+$/.test(path)) throw Error("Invalid imagery tile");
        const response = await request(`${path}?blankTile=false`, tile.signal);
        if (!response.headers.get("Content-Type")?.startsWith("image/"))
          throw Error("Invalid imagery response");
        return { data: await createImageBitmap(await response.blob()) };
      });
      map.addSource(id, {
        type: "raster", tileSize: 256, maxzoom: 18,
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
