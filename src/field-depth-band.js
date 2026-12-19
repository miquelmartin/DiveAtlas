import { depthColours, terrainStops } from "./field-bathymetry.js";

// Round up, keeping about twenty divisions of headroom precision (635 -> 650).
function ceiling(depth) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, depth) / 12));
  const step = Math.max(.1, magnitude * [1, 2, 5, 10].find(n => n * magnitude >= Math.max(1, depth) / 24));
  const limit = Math.ceil(depth / step) * step;
  return Math.max(1, limit > 10 ? Math.ceil(limit) : Number(limit.toFixed(1)));
}

const by = id => document.getElementById(`field-${id}`);
const normal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const precise = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });

function colourScale(id, title, names, subject, repaint, signal) {
  const root = by(`${id}-scale`), fit = root.querySelector("input[type=checkbox]");
  const fragment = by("colour-scale").content.cloneNode(true);
  fragment.querySelector("strong").textContent = title;
  const output = fragment.querySelector("span"), track = fragment.querySelector(".field-band");
  output.id = `field-${id}-window`;
  track.id = `field-${id}-band`;
  const [low, high] = track.children;
  const land = id === "terrain";
  let domain = land ? terrainStops.at(-1)[0] : 12000, range = [0, domain];
  let visible, last, pending = false;
  const colours = (land ? terrainStops.map(stop => stop.slice(1)) : depthColours).map(rgb => `rgb(${rgb.join(" ")})`);
  track.style.setProperty("--first", colours[0]);
  track.style.setProperty("--last", colours.at(-1));
  // The original terrain ramp gives more space to low elevations. Fitting
  // uses even steps and unlocking retains that mapping and the exact limits.
  const fixed = land && colours.map((c,i) => `${c} ${100*terrainStops[i][0]/domain}%`).join(",");
  function show() {
    const [lo, hi] = range, fitted = fit.checked;
    const format = (lo > 0 && normal.format(lo) === normal.format(0)) ||
      (lo !== hi && normal.format(lo) === normal.format(hi)) ? precise : normal;
    const metres = lo === hi ? `${format.format(lo)} m` : `${format.format(lo)} – ${format.format(hi)} m`;
    const unknown = fitted && !visible;
    let label = metres;
    if (unknown) label = pending ? (last ? `Last: ${metres}` : `Loading ${subject}…`) : `No visible ${subject}`;
    for (const [slider, v] of [[low,lo],[high,hi]]) {
      slider.disabled = fitted || root.hidden;
      slider.max = fitted ? 1 : domain;
      slider.value = fitted ? Number(slider === high) : v;
      slider.setAttribute("aria-valuetext", unknown ? label : `${format.format(v)} metres`);
    }
    low.setAttribute("aria-valuemax", fitted ? 1 : hi);
    high.setAttribute("aria-valuemin", fitted ? 0 : lo);
    const position = v => `${100 * v / domain}%`;
    track.style.setProperty("--shallow", position(fitted ? 0 : lo));
    track.style.setProperty("--deep", position(fitted ? domain : hi));
    track.style.setProperty("--palette", fixed && !linear ? fixed : colours.join(","));
    output.textContent = label;
  }
  let linear = !land;
  function sync() {
    if (fit.checked && last && !root.hidden) {
      linear = true;
      range = last;
      domain = ceiling(range[1]);
    }
    show();
  }
  const increment = () => domain <= 10 ? .1 : 1;
  function move(slider, value) {
    if (slider.disabled) return;
    const step = increment();
    value = Number((Math.round(value / step) * step).toFixed(1));
    range = slider === low
      ? [Math.max(0, Math.min(value, range[1])), range[1]]
      : [range[0], Math.min(domain, Math.max(value, range[0]))];
    show();
    repaint();
  }
  function arrow(e) {
    // step="any" retains exact Float32 endpoints on unlock.
    const dir = { ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1 }[e.key];
    if (!dir || e.currentTarget.disabled) return;
    e.preventDefault();
    move(e.currentTarget, e.currentTarget.valueAsNumber + dir * increment());
  }
  for (const [i,slider] of [low, high].entries()) {
    if (id === "depth") slider.id = i ? "field-deep" : "field-shallow";
    slider.setAttribute("aria-label", `${names[i]} colour limit`);
    slider.setAttribute("aria-describedby", fit.getAttribute("aria-describedby"));
    slider.addEventListener("input", () => move(slider, slider.valueAsNumber), {signal});
    slider.addEventListener("keydown", arrow, {signal});
  }
  fit.addEventListener("change", () => { sync(); repaint(); }, {signal});
  root.prepend(fragment);
  return {
    get range() { return range; },
    get linear() { return linear; },
    get fitting() { return fit.checked && !root.hidden; },
    enable(enabled) {
      root.hidden = fit.disabled = !enabled;
      sync();
    },
    observe(lo, hi, loading) {
      const valid = Number.isFinite(lo) && Number.isFinite(hi);
      if (valid ? visible?.[0] === lo && visible[1] === hi : !visible && pending === loading) return;
      visible = valid ? [lo,hi] : null;
      if (valid) last = visible;
      pending = loading;
      if (this.fitting) sync();
    },
    remove() { track.previousElementSibling.remove(); track.remove(); },
  };
}

export function depthBand(repaint) {
  const events = new AbortController(), { signal } = events;
  const terrain = by("terrain"), sea = by("sea-colours"), contours = by("contours");
  const depth = colourScale("depth", "Depth colours", ["Shallow","Deep"], "depths", repaint, signal);
  const land = colourScale("terrain", "Land colours", ["Low land","High land"], "elevations", repaint, signal);
  const shared = colourScale("shared", "Land & sea", ["Lower shared","Upper shared"], "samples", repaint, signal);
  const joined = () => terrain.checked && sea.checked;
  function update() {
    by("terrain-options").hidden = !terrain.checked;
    depth.enable(!joined());
    land.enable(terrain.checked && !joined());
    shared.enable(joined());
  }
  update();
  for (const input of [terrain, sea]) input.addEventListener("change", () => { update(); repaint(); }, {signal});
  contours.addEventListener("change", repaint, {signal});
  return {
    get range() { return joined() ? shared.range : depth.range; },
    get following() { return depth.fitting || shared.fitting; },
    get contours() { return contours.checked; },
    get terrain() { return terrain.checked; },
    get shared() { return joined(); },
    get fittingLand() { return land.fitting || shared.fitting; },
    get landRange() { return land.range; },
    get linearLand() { return land.linear; },
    observe([lo, hi, bottom, top], loading) {
      depth.observe(lo, hi, loading);
      if (bottom !== undefined) {
        land.observe(bottom, top, loading);
        shared.observe(0, Math.max(hi, top), loading);
      }
    },
    destroy() {
      events.abort();
      for (const scale of [depth, land, shared]) scale.remove();
    },
  };
}
