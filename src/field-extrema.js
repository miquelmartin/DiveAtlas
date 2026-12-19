import { near, visibleTiles } from "./field-chart-tiles.js";
import { surveyedSummits } from "./field-regional.js";

const metres = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 0 });
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));

// Survey positions, not gazetteer label anchors. See chart/BATHYMETRY.md
// for references, uncertainties and the two unnamed trench deeps.
const deeps = [
  [142 + 35.6/60, 11 + 22.4/60, "Challenger Deep", -10935], // Greenaway et al.
  // Bongiovanni et al., Table 1, EM 124 soundings.
  [-174.740, -23.270, "Horizon Deep", -10816],
  [-67.311, 19.712, "Brownson Deep", -8378],
  [-26.173, -55.230, "Meteor Deep", -8265],
  [-25.542, -60.479, "South Sandwich Trench", -7432],
  [114.942, -11.129, "Java Trench", -7187],
  [101.356, -33.631, "Dordrecht Deep", -7019],
  [2.706, 79.194, "Molloy Hole", -5551],
];

function recordProjector(map, bounds) {
  const anchor = map.getCenter().lng;
  const { clientWidth, clientHeight } = map.getCanvas();
  return ([lng, lat, name, value]) => {
    const position = [near(lng, anchor), lat];
    if (!bounds.contains(position)) return;
    const { x, y } = map.project(position);
    if (x >= 0 && x < clientWidth && y >= 0 && y < clientHeight)
      return { x, y, name, value };
  };
}

async function highestSummit(bounds, project, load, peak, signal) {
  const { span, maxima } = await load("recorded", signal);
  signal.throwIfAborted();
  const keys = visibleTiles(bounds, span, "", new Set(Object.keys(maxima)));
  // Only a clipped cell whose winner is off screen can need a detail file.
  // Compare all the visible winners first so the world needs no such files.
  const clipped = [];
  for (const key of keys) {
    const winner = maxima[key];
    if (peak && winner[3] <= peak.value) continue;
    const candidate = project(winner);
    if (candidate) peak = candidate;
    else clipped.push(key);
  }
  const needed = clipped.filter(key => !peak || maxima[key][3] > peak.value);
  const results = await Promise.allSettled(needed.map(key => load(key, signal)));
  signal.throwIfAborted();
  let failed = false;
  for (const result of results) {
    if (result.status === "rejected") {
      console.warn("Summit records:", result.reason.message);
      failed = true;
      continue;
    }
    for (const row of result.value) {
      if (peak && row[3] <= peak.value) break; // descending height
      if (row[5]) continue; // GeoNames DEM estimate
      const candidate = project(row);
      if (candidate) { peak = candidate; break; }
    }
  }
  return { peak, failed };
}

// Move only the cards, never the measured points. Prefer short diagonal
// leaders, then search the free space around the map controls on small screens.
function place({ x, y }, low, w, h, width, height, obstacles) {
  let best, score = Infinity;
  function tryAt(left, top, cost) {
    left = Math.round(clamp(left, 6, w-width-6));
    top = Math.round(clamp(top, 6, h-height-6));
    const right = left+width, bottom = top+height;
    for (const r of obstacles) {
      const dx = Math.min(right,r.right+5) - Math.max(left,r.left-5);
      const dy = Math.min(bottom,r.bottom+5) - Math.max(top,r.top-5);
      if (dx > 0 && dy > 0) cost += 10000 + dx*dy;
    }
    if (cost < score) {
      best = { left, top, right, bottom };
      score = cost;
    }
  }
  const gap = w < 600 ? 12 : 30;
  for (const dy of [low ? -1 : 1, low ? 1 : -1]) {
    const top = y + dy*(height/2+14) - height/2;
    for (const left of [x-width-gap, x+gap, x-width/2]) {
      if (left >= 6 && left+width <= w-6 && top >= 6 && top+height <= h-6) {
        tryAt(left, top, 0);
        if (!score) return best;
      }
    }
  }
  for (let top = 6; top < h; top += height/2)
    for (const left of [6, x-width/2, w-width-6])
      tryAt(left, top, Math.hypot(left+width/2-x,top+height/2-y));
  return best;
}

export function extremeMarkers(map, load, reportFailure) {
  const toggle = document.getElementById("field-extrema");
  const container = map.getContainer();
  const layers = document.getElementById("field-layers");
  const controls = document.querySelectorAll(".field-brand, .field-actions, .field-utilities, .field-maptools, " +
    ".field-scale-row, #field-notice, #field-explore, #field-layers, #field-chart-warning, " +
    "#field-reticle, #field-sounding");
  const markers = [0, 1].map(() => {
    const node = document.getElementById("field-extreme-template").content.firstElementChild.cloneNode(true);
    node.hidden = true;
    container.append(node);
    return { node, card: node.lastElementChild, tip: node.querySelector("g"), lines: node.querySelectorAll("svg > path") };
  });
  let points = [];
  function layout() {
    if (!points.length) return;
    const { width: w, height: h, left, top } = container.getBoundingClientRect();
    const obstacles = points.map(({x,y}) => ({ left:x-5, right:x+5, top:y-5, bottom:y+5 }));
    for (const control of controls) {
      const r = control.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // Layers overlays the chart. Reserve the warning's closed position
      // even when the panel above the button temporarily lifts it.
      const shift = control.id === "field-chart-warning" && control.nextElementSibling === layers.parentElement
        ? layers.offsetTop : 0;
      obstacles.push({left:r.left-left, right:r.right-left, top:r.top-top+shift, bottom:r.bottom-top+shift});
    }
    points.forEach(({ x, y, low }, i) => {
      const { card, lines, tip } = markers[i];
      const { offsetWidth: width, offsetHeight: height } = card;
      const box = place({x,y}, low, w, h, width, height, obstacles);
      obstacles.push(box);
      card.style.left = `${box.left}px`;
      card.style.top = `${box.top}px`;
      const end = clamp(x, box.left, box.right), mid = box.top + height/2;
      const elbow = end + Math.sign(x-end)*Math.min(8, Math.abs(x-end)/2);
      for (const line of lines) line.setAttribute("d", `M${x} ${y} L${elbow} ${mid} H${end}`);
      tip.setAttribute("transform", `translate(${x} ${y}) scale(1 ${low ? -1 : 1})`);
    });
  }
  const observer = new ResizeObserver(layout);
  let view, request, peak, deep, grid = [];
  function draw() {
    const [high, low = high] = grid;
    const highest = peak && (!high || peak.value >= high.value) ? peak : high;
    const lowest = deep && (!low || deep.value <= low.value) ? deep : low;
    const flat = highest && lowest && highest.value === lowest.value;
    const next = [];
    if (highest) next.push(flat && lowest.name ? lowest : highest);
    if (lowest && !flat) next.push({ ...lowest, low: true });
    if (!points.length && next.length) for (const control of controls) observer.observe(control);
    if (!next.length) observer.disconnect();
    points = next;
    markers.forEach(({ node, card }, i) => {
      const point = points[i];
      node.hidden = !point;
      if (!point) return;
      node.classList.toggle("low", !!point.low);
      const label = flat ? "High & low" : point.low ? "Lowest" : "Highest";
      const value = metres.format(point.value).replace("-", "−");
      card.firstElementChild.textContent = point.name || label;
      card.lastElementChild.textContent = point.name ? value : `≈${value}`;
      card.setAttribute("aria-label", `${label}: ${point.name ? point.name + ", " : "approximately "}${value} metres`);
    });
    layout();
  }
  function show(samples, key = null) {
    grid = samples;
    if (key !== view) {
      request?.abort();
      view = key;
      peak = deep = undefined;
      reportFailure(false);
      if (key) {
        const bounds = map.getBounds(), project = recordProjector(map, bounds);
        for (const row of surveyedSummits) {
          const point = project(row);
          if (point && (!peak || point.value > peak.value)) peak = point;
        }
        for (const row of deeps) {
          const point = project(row);
          if (point && (!deep || point.value < deep.value)) deep = point;
        }
        const { signal } = request = new AbortController();
        highestSummit(bounds, project, load, peak, signal).then(result => {
          if (signal.aborted) return;
          peak = result.peak;
          reportFailure(result.failed);
          draw();
        }, error => {
          if (signal.aborted) return;
          console.warn("Summit index:", error.message);
          reportFailure(true);
        });
      }
    }
    draw();
  }
  const changed = () => map.triggerRepaint();
  toggle.addEventListener("change", changed);
  map.once("remove", () => {
    request?.abort();
    observer.disconnect();
    toggle.removeEventListener("change", changed);
    for (const {node} of markers) node.remove();
  });
  return { get enabled() { return toggle.checked; }, show };
}
