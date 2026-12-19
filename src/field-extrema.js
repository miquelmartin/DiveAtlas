const metres = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 0 });
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));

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
  const gap = w < 600 ? 24 : 61;
  for (const dy of [low ? -1 : 1, low ? 1 : -1]) {
    const top = y + dy*(height/2+27) - height/2;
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

export function extremeMarkers(map) {
  const toggle = document.getElementById("field-extrema"), hint = document.getElementById("field-extrema-hint");
  const container = map.getContainer();
  const controls = document.querySelectorAll(".field-brand, .field-actions, .field-utilities, .field-maptools, " +
    ".field-scale-row, #field-notice, #field-explore, #field-layers, #field-layer-options, #field-chart-warning");
  const markers = [false, true].map(low => {
    const node = document.getElementById("field-extreme-template").content.firstElementChild.cloneNode(true);
    node.classList.toggle("low", low);
    node.hidden = true;
    container.append(node);
    return { node, card: node.lastElementChild, tip: node.querySelector("g"), lines: node.querySelectorAll("svg > path") };
  });
  let points = [];
  function layout() {
    if (!points.length) return;
    const { width: w, height: h, left, top } = container.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = markers[0].card;
    const obstacles = points.map(({x,y}) => ({ left:x-10, right:x+10, top:y-10, bottom:y+10 }));
    for (const control of controls) {
      const r = control.getBoundingClientRect();
      if (r.width && r.height) obstacles.push({left:r.left-left, right:r.right-left, top:r.top-top, bottom:r.bottom-top});
    }
    points.forEach(({ x, y }, i) => {
      const { card, lines, tip } = markers[i];
      const box = place({x,y}, i, w, h, width, height, obstacles);
      obstacles.push(box);
      card.style.left = `${box.left}px`;
      card.style.top = `${box.top}px`;
      const end = clamp(x, box.left, box.right), mid = box.top + height/2;
      const elbow = end + Math.sign(x-end)*Math.min(16, Math.abs(x-end)/2);
      for (const line of lines) line.setAttribute("d", `M${x} ${y} L${elbow} ${mid} H${end}`);
      tip.setAttribute("transform", `translate(${x} ${y}) scale(1 ${i ? -1 : 1})`);
    });
  }
  const observer = new ResizeObserver(layout);
  function show(samples, pending) {
    if (!points.length && samples.length) for (const control of controls) observer.observe(control);
    if (!samples.length) observer.disconnect();
    points = samples;
    hint.hidden = !toggle.checked || !!points.length || map.isMoving();
    hint.textContent = points.length ? "Visible land and seabed samples, in metres." :
      pending ? "Loading grid samples…" : "No visible grid samples at this zoom.";
    markers.forEach(({ node, card }, i) => {
      const point = points[i];
      node.hidden = !point;
      if (!point) return;
      card.firstElementChild.textContent = points.length === 1 ? "High & low" : i ? "Lowest" : "Highest";
      card.lastElementChild.textContent = metres.format(point.value).replace("-", "−");
    });
    layout();
  }
  const changed = () => map.triggerRepaint();
  toggle.addEventListener("change", changed);
  map.once("remove", () => {
    observer.disconnect();
    toggle.removeEventListener("change", changed);
    for (const {node} of markers) node.remove();
  });
  return { get enabled() { return toggle.checked; }, show };
}
