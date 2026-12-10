import { depthColours } from "./field-bathymetry.js";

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
    fit = document.getElementById("field-fit-depths"), contours = document.getElementById("field-contours");
  const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  let domain = 12000, range = [0, domain], visibleMax = 0, fixed = false;
  fit.disabled = true;
  const colours = depthColours.map(rgb => `rgb(${rgb.join(" ")})`);
  track.style.setProperty("--palette", colours.join(","));
  function show() {
    const [lo, hi] = range;
    for (const [slider, v] of [[low,lo],[high,hi]]) {
      slider.max = domain;
      slider.step = domain <= 10 ? ".1" : "1";
      slider.value = v;
      slider.setAttribute("aria-valuetext", `${format.format(v)} metres`);
    }
    low.setAttribute("aria-valuemax", Number((hi - Number(low.step)).toFixed(1)));
    high.setAttribute("aria-valuemin", Number((lo + Number(high.step)).toFixed(1)));
    // Two thumb widths are reserved, so even adjoining endpoints can be grabbed.
    const position = (v, offset) => `calc(${100*v/domain}% + ${offset-2*v/domain} * var(--thumb))`;
    track.style.setProperty("--shallow", position(lo,.5));
    track.style.setProperty("--deep", position(hi,1.5));
    output.textContent = `${format.format(lo)} – ${format.format(hi)} m`;
  }
  function autofit() {
    if (!visibleMax) return;
    domain = ceiling(visibleMax); range = [0,domain]; show();
  }
  function input(event) {
    fixed = true;
    const step = Number(low.step), round = n => Number(n.toFixed(1));
    range = event.target === low
      ? [Math.min(+low.value, round(range[1]-step)),range[1]]
      : [range[0],Math.max(+high.value, round(range[0]+step))];
    show(); repaint();
  }
  function reset() { fixed = false; autofit(); repaint(); }
  function lock() { fixed = true; }
  low.addEventListener("pointerdown",lock); high.addEventListener("pointerdown",lock);
  low.addEventListener("input",input); high.addEventListener("input",input);
  fit.addEventListener("click",reset); contours.addEventListener("change",repaint);
  show();
  return {
    get range() { return range; },
    get contours() { return contours.checked; },
    settled(max) {
      if (visibleMax === max) return;
      visibleMax = max;
      fit.disabled = !max;
      if (!fixed && max > 0 && ceiling(max) !== domain) autofit();
    },
    destroy() {
      low.removeEventListener("input",input); high.removeEventListener("input",input);
      low.removeEventListener("pointerdown",lock); high.removeEventListener("pointerdown",lock);
      fit.removeEventListener("click",reset); contours.removeEventListener("change",repaint);
    },
  };
}
