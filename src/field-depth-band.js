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
const rgb = values => `rgb(${values.join(" ")})`;
const seaKey = depthColours.map(rgb), landKey = terrainStops.map(stop => rgb(stop.slice(1)));
const sharedSeaKey = seaKey.toReversed();

function colourScale(id, title, names, subject, repaint, signal) {
  const root = by(`${id}-scale`), fit = root.querySelector("input[type=checkbox]");
  const fragment = by("colour-scale").content.cloneNode(true);
  fragment.querySelector("strong").textContent = title;
  const output = fragment.querySelector("span"), track = fragment.querySelector(".field-band");
  output.id = `field-${id}-window`;
  track.id = `field-${id}-band`;
  const [low, high] = track.children;
  const land = id === "terrain", shared = id === "shared";
  const minimum = shared ? -12000 : 0;
  const initialMax = land ? terrainStops.at(-1)[0] : shared ? 9000 : 12000;
  let maximum = initialMax;
  let range = [minimum, maximum];
  let visible, last, pending = false;
  // The original terrain ramp gives more space to low elevations. Fitting
  // uses even steps and unlocking retains that mapping and the exact limits.
  const fixed = land && landKey.map((c,i) => `${c} ${100*terrainStops[i][0]/maximum}%`).join(",");
  function show() {
    const [lo, hi] = range, fitted = fit.checked;
    const format = (lo !== 0 && Math.abs(lo) < .005) || (hi !== 0 && Math.abs(hi) < .005) ||
      (lo !== hi && normal.format(lo) === normal.format(hi)) ? precise : normal;
    const value = v => shared && v !== 0 ? `${v < 0 ? "−" : "+"}${format.format(Math.abs(v))}` : format.format(v);
    const metres = lo === hi ? `${value(lo)} m` : `${value(lo)} – ${value(hi)} m`;
    const unknown = fitted && !visible;
    let label = metres;
    if (unknown) label = pending ? (last ? `Last: ${metres}` : `Loading ${subject}…`) : `No visible ${subject}`;
    for (const [slider, v] of [[low,lo],[high,hi]]) {
      slider.disabled = fitted || root.hidden;
      slider.min = fitted ? 0 : minimum;
      slider.max = fitted ? 1 : maximum;
      slider.value = fitted ? Number(slider === high) : v;
      slider.setAttribute("aria-valuetext", unknown ? label : `${value(v)} metres`);
    }
    low.setAttribute("aria-valuemax", fitted ? 1 : hi);
    high.setAttribute("aria-valuemin", fitted ? 0 : lo);
    const position = v => `${100 * (v - minimum) / (maximum - minimum)}%`;
    track.style.setProperty("--shallow", position(fitted ? minimum : lo));
    track.style.setProperty("--deep", position(fitted ? maximum : hi));
    const colours = shared ? (by("land-colours").checked ? landKey : sharedSeaKey) : land ? landKey : seaKey;
    track.style.setProperty("--first", colours[0]);
    track.style.setProperty("--last", colours.at(-1));
    const palette = fixed && !linear ? fixed : colours.join(",");
    const flat = shared && fitted && visible && lo === hi;
    track.style.setProperty("--palette", flat ? "var(--last),var(--last)" : palette);
    track.classList.toggle("field-band-key", shared && !unknown);
    output.textContent = label;
  }
  let linear = !land;
  function sync() {
    if (fit.checked && last && !root.hidden) {
      linear = true;
      range = last;
      maximum = shared ? Math.max(initialMax, range[1]) : ceiling(range[1]);
    }
    show();
  }
  const increment = () => maximum - minimum <= 10 ? .1 : 1;
  function move(slider, value) {
    if (slider.disabled) return;
    const step = increment();
    value = Number((Math.round(value / step) * step).toFixed(1));
    range = slider === low
      ? [Math.max(minimum, Math.min(value, range[1])), range[1]]
      : [range[0], Math.min(maximum, Math.max(value, range[0]))];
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
  const terrain = by("terrain"), sea = by("sea-colours"), ground = by("land-colours"), contours = by("contours");
  const depth = colourScale("depth", "Depth colours", ["Shallow","Deep"], "depths", repaint, signal);
  const land = colourScale("terrain", "Land colours", ["Low land","High land"], "elevations", repaint, signal);
  const shared = colourScale("shared", "Land & sea", ["Lower shared","Upper shared"], "samples", repaint, signal);
  const joined = () => terrain.checked && (sea.checked || ground.checked);
  function update() {
    by("terrain-options").hidden = !terrain.checked;
    depth.enable(!joined());
    land.enable(terrain.checked && !joined());
    shared.enable(joined());
  }
  update();
  for (const input of [terrain, sea, ground]) input.addEventListener("change", () => { update(); repaint(); }, {signal});
  contours.addEventListener("change", repaint, {signal});
  return {
    get range() { return joined() ? shared.range : depth.range; },
    get following() { return depth.fitting || shared.fitting; },
    get contours() { return contours.checked; },
    get terrain() { return terrain.checked; },
    get shared() { return joined(); },
    get sharedLand() { return terrain.checked && ground.checked; },
    get fittingLand() { return land.fitting || shared.fitting; },
    get landRange() { return land.range; },
    get linearLand() { return land.linear; },
    observe([lo, hi, bottom, top], loading) {
      depth.observe(lo, hi, loading);
      if (bottom !== undefined) {
        land.observe(bottom, top, loading);
        shared.observe(Math.min(-hi, bottom), Math.max(-lo, top), loading);
      }
    },
    destroy() {
      events.abort();
      for (const scale of [depth, land, shared]) scale.remove();
    },
  };
}
