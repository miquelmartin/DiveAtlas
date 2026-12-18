import { depthColours, terrainStops } from "./field-bathymetry.js";

// Round up, keeping about twenty divisions of headroom precision (635 -> 650).
function ceiling(depth) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, depth) / 12));
  const step = Math.max(.1, magnitude * [1, 2, 5, 10].find(n => n * magnitude >= Math.max(1, depth) / 24));
  const limit = Math.ceil(depth / step) * step;
  return Math.max(1, limit > 10 ? Math.ceil(limit) : Number(limit.toFixed(1)));
}

export function depthBand(repaint) {
  const low = document.getElementById("field-shallow"), high = document.getElementById("field-deep"),
    track = document.getElementById("field-depth-band"), output = document.getElementById("field-depth-window"),
    fit = document.getElementById("field-fit-depths"), contours = document.getElementById("field-contours"),
    terrain = document.getElementById("field-terrain"), key = document.getElementById("field-terrain-key");
  const normal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const precise = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });
  let domain = 12000, range = [0, domain], visible = null, lastWet = null, pending = false;
  const colours = depthColours.map(rgb => `rgb(${rgb.join(" ")})`);
  track.style.setProperty("--palette", colours.join(","));
  key.style.setProperty("--palette", terrainStops.map(([, ...rgb]) => `rgb(${rgb.join(" ")})`).join(","));
  key.replaceChildren(...terrainStops.map(([height], i) => {
    const tick = document.createElement("span");
    tick.textContent = normal.format(height) + (i === 0 ? " m" : i === terrainStops.length-1 ? "+" : "");
    return tick;
  }));
  key.hidden = !terrain.checked;
  function terrainChanged() {
    key.hidden = !terrain.checked;
    repaint();
  }
  function show() {
    const [lo, hi] = range, fitted = fit.checked;
    const format = (lo > 0 && normal.format(lo) === normal.format(0)) ||
      (lo !== hi && normal.format(lo) === normal.format(hi)) ? precise : normal;
    const metres = lo === hi ? `${format.format(lo)} m` : `${format.format(lo)} – ${format.format(hi)} m`;
    const unknown = fitted && !visible;
    let label = metres;
    if (unknown) label = pending ? (lastWet ? `Last: ${metres}` : "Loading depths…") : "No visible depths";
    for (const [slider, v] of [[low,lo],[high,hi]]) {
      slider.disabled = fitted;
      // The locked rail shows the full fitted palette, even for a single uniform depth.
      slider.max = fitted ? 1 : domain;
      slider.value = fitted ? Number(slider === high) : v;
      slider.setAttribute("aria-valuetext", unknown ? label : `${format.format(v)} metres`);
    }
    low.setAttribute("aria-valuemax", fitted ? 1 : hi);
    high.setAttribute("aria-valuemin", fitted ? 0 : lo);
    const position = (v) => `${100 * v / domain}%`;
    track.style.setProperty("--shallow", position(fitted ? 0 : lo));
    track.style.setProperty("--deep", position(fitted ? domain : hi));
    output.textContent = label;
  }
  function sync() {
    if (fit.checked && lastWet) {
      range = lastWet;
      domain = ceiling(range[1]); // Rail headroom, never the measured deep endpoint.
    }
    show();
  }
  const increment = () => domain <= 10 ? .1 : 1;
  function move(slider, value) {
    if (fit.checked) return;
    const step = increment();
    value = Number((Math.round(value / step) * step).toFixed(1));
    range = slider === low
      ? [Math.max(0, Math.min(value, range[1])), range[1]]
      : [range[0], Math.min(domain, Math.max(value, range[0]))];
    show();
    repaint();
  }
  const input = e => move(e.currentTarget, e.currentTarget.valueAsNumber);
  function arrow(e) {
    // step="any" retains exact Float32 endpoints on unlock; arrow keys still
    // take predictable metre steps instead of a browser-dependent % of the rail.
    const dir = { ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1 }[e.key];
    if (!dir || fit.checked) return;
    e.preventDefault();
    move(e.currentTarget, e.currentTarget.valueAsNumber + dir * increment());
  }
  function modeChanged() { sync(); repaint(); }
  for (const slider of [low, high]) {
    slider.addEventListener("input", input);
    slider.addEventListener("keydown", arrow);
  }
  fit.addEventListener("change", modeChanged);
  contours.addEventListener("change", repaint);
  terrain.addEventListener("change", terrainChanged);
  show();
  return {
    get range() { return range; },
    get following() { return fit.checked; },
    get contours() { return contours.checked; },
    get terrain() { return terrain.checked; },
    observe(lo, hi, loading) {
      const wet = Number.isFinite(lo);
      if (wet ? visible?.[0] === lo && visible[1] === hi : !visible && pending === loading) return;
      visible = wet ? [lo, hi] : null;
      if (wet) lastWet = visible;
      pending = loading;
      if (fit.checked) sync();
    },
    destroy() {
      for (const slider of [low, high]) {
        slider.removeEventListener("input", input);
        slider.removeEventListener("keydown", arrow);
      }
      fit.removeEventListener("change", modeChanged);
      contours.removeEventListener("change", repaint);
      terrain.removeEventListener("change", terrainChanged);
    },
  };
}
