import { depthColours, seaLevelLimits, terrainStops } from "./field-bathymetry.js";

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
const seaKey = depthColours.map(rgb).join(",");
const summit = terrainStops.at(-1)[0];

// Ease from today's lowland detail to even steps across a drained world.
// The key and the shader use the same stop positions, including after a fit.
function terrainRamp(weight) {
  const stops = terrainStops.map(([height, ...colour], i) =>
    [height * (1 - weight) + summit * weight * i / (terrainStops.length - 1), ...colour]);
  return {
    weight, key: stops.map(([h, ...colour]) => `${rgb(colour)} ${100*h/summit}%`).join(","),
    values: new Float32Array(stops.flatMap(([h,r,g,b]) => [h,r/255,g/255,b/255])),
  };
}
const lowlands = terrainRamp(0), linear = terrainRamp(1);

function colourScale(id, title, names, subject, repaint, signal) {
  const root = by(`${id}-scale`), fit = root.querySelector("input[type=checkbox]");
  const fragment = by("colour-scale").content.cloneNode(true);
  fragment.querySelector("strong").textContent = title;
  const output = fragment.querySelector("span"), track = fragment.querySelector(".field-band");
  output.id = `field-${id}-window`;
  track.id = `field-${id}-band`;
  const [low, high] = track.children;
  const land = id === "terrain", minimum = 0;
  let maximum = land ? summit : -seaLevelLimits.min;
  let range = [minimum, maximum];
  let visible, last, today, pending = false;
  let ramp = lowlands;
  const colours = land ? terrainStops.map(stop => stop.slice(1)) : depthColours;
  track.style.setProperty("--first", rgb(colours[0]));
  track.style.setProperty("--last", rgb(colours.at(-1)));
  function show() {
    const [lo, hi] = range, fitted = fit.checked;
    const format = (lo !== 0 && Math.abs(lo) < .005) || (hi !== 0 && Math.abs(hi) < .005) ||
      (lo !== hi && normal.format(lo) === normal.format(hi)) ? precise : normal;
    const value = v => format.format(v);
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
    track.style.setProperty("--palette", land ? ramp.key : seaKey);
    output.textContent = label;
  }
  function sync() {
    if (fit.checked && last && !root.hidden) {
      ramp = linear;
      range = last;
      maximum = ceiling(range[1]);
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
  root.hidden = fit.disabled = false;
  sync();
  return {
    get range() { return range; },
    get ramp() { return ramp; },
    get fitting() { return fit.checked && !root.hidden; },
    setExtent(extent, palette = lowlands) {
      // Keep today's exact manual limits and fit preference across a simulation.
      // A new waterline changes the origin of both simulated scales.
      if (extent === undefined) {
        ({ range, maximum, ramp } = today);
        fit.checked = today.fitting;
        today = undefined;
      } else {
        today ??= { range, maximum, ramp, fitting: fit.checked };
        maximum = Math.max(1, extent);
        range = [0, maximum];
        ramp = palette;
      }
      root.hidden = fit.disabled = extent === 0;
      visible = last = undefined;
      pending = true;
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

export function depthBand(repaint, levelChanged) {
  const events = new AbortController(), { signal } = events;
  const hillshading = by("hillshading");
  const toggle = by("level-toggle"), controls = by("level-controls");
  const slider = by("sea-level"), entry = by("level-metres"), contours = by("contours");
  const state = by("level-state"), reset = by("level-reset");
  const depth = colourScale("depth", "Depth colours", ["Shallow","Deep"], "depths", repaint, signal);
  const land = colourScale("terrain", "Land colours", ["Low land","High land"], "elevations", repaint, signal);
  let level = 0, revision = 0;
  const { min, max } = seaLevelLimits;
  entry.min = slider.min = min;
  entry.max = slider.max = max;
  slider.parentElement.style.setProperty("--today", `${100 * -min / (max - min)}%`);
  function setLevel(value) {
    slider.value = value;
    if (entry.valueAsNumber !== value) entry.value = value;
    reset.disabled = !value;
    state.textContent = !value ? "Today" : value === min ? "All land" : value === max ? "All water" : "Simulated";
    slider.setAttribute("aria-valuetext", `${normal.format(value)} metres, ${state.textContent}`);
    if (level === value) return;
    const changedMode = (level === 0) !== (value === 0);
    level = value;
    revision++;
    depth.setExtent(level ? level - min : undefined);
    land.setExtent(level ? max - level : undefined, level < 0 ? terrainRamp(level / min) : lowlands);
    levelChanged(changedMode);
  }
  function toggleLevel() {
    controls.hidden = state.hidden = !toggle.checked;
    if (!toggle.checked) setLevel(0);
  }
  toggle.checked = false;
  toggleLevel();
  toggle.addEventListener("change", toggleLevel, {signal});
  slider.addEventListener("input", () => setLevel(slider.valueAsNumber), {signal});
  entry.addEventListener("input", () => {
    if (entry.validity.valid) setLevel(entry.valueAsNumber);
  }, {signal});
  entry.addEventListener("blur", () => { entry.value = level; }, {signal});
  entry.addEventListener("keydown", event => {
    if (event.key === "Enter" && entry.reportValidity()) entry.blur();
  }, {signal});
  reset.addEventListener("click", () => { setLevel(0); slider.focus(); }, {signal});
  contours.addEventListener("change", repaint, {signal});
  hillshading.addEventListener("change", repaint, {signal});
  return {
    get level() { return level; },
    get revision() { return revision; },
    get range() { return depth.range; },
    get following() { return depth.fitting; },
    get contours() { return contours.checked; },
    get hillshading() { return hillshading.checked; },
    get fittingLand() { return land.fitting; },
    get landRange() { return land.range; },
    get landRamp() { return land.ramp; },
    observe([lo, hi, bottom, top], loading) {
      depth.observe(lo, hi, loading);
      if (bottom !== undefined) land.observe(bottom, top, loading);
    },
    destroy() {
      events.abort();
      for (const scale of [depth, land]) scale.remove();
    },
  };
}
