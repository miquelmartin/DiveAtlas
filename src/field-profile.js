const seriesStyles = [
  { color: "var(--field-accent)", dash: "none", legend: "solid" },
  { color: "#277879", dash: "7 4", legend: "dashed" },
  { color: "#795b98", dash: "2 3", legend: "dotted" },
];

function svg(tag, attributes, parent, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  parent?.append(node);
  return node;
}

// Interpolate only inside a recorded profile, never beyond its ends.
function depthAt(samples, t) {
  if (t < samples[0].time || t > samples.at(-1).time) return null;
  let a = 0,
    b = samples.length - 1;
  while (a + 1 < b) {
    const mid = Math.floor((a + b) / 2);
    if (samples[mid].time > t) b = mid;
    else a = mid;
  }
  const p = samples[a],
    q = samples[b];
  return p.time === q.time
    ? q.depth
    : p.depth + ((q.depth - p.depth) * (t - p.time)) / (q.time - p.time);
}

function inspectProfile(parent, graph, series, x, y, maxTime) {
  const point = svg("circle", { r: 4, fill: "var(--field-accent)", stroke: "white", hidden: "" }, graph);
  const tooltip = document.createElement("output");
  tooltip.className = "chart-tooltip";
  tooltip.hidden = true;
  parent.append(tooltip);
  let line = 0, index = 0;
  function show() {
    const { dive, points } = series[line], sample = points[index];
    point.setAttribute("cx", x(sample.time));
    point.setAttribute("cy", y(sample.depth));
    point.removeAttribute("hidden");
    tooltip.textContent = `Dive ${dive.number ?? "—"} · ${dive.location || "Unknown location"} · ${dive.site || "Unknown site"} · ${sample.depth.toFixed(1)} m · ${(sample.time / 60).toFixed(1)} min`;
    tooltip.hidden = false;
    tooltip.style.top = y(sample.depth) > 85 ? "0" : `${graph.clientHeight - tooltip.offsetHeight}px`;
  }
  function hide() {
    point.setAttribute("hidden", "");
    tooltip.hidden = true;
  }
  function inspect(event) {
    const rect = graph.getBoundingClientRect();
    const px = (event.clientX - rect.left) * 420 / rect.width;
    const py = (event.clientY - rect.top) * 192 / rect.height;
    const time = (px - 30) * maxTime / 376;
    let best = Infinity;
    series.forEach(({ points }, i) => {
      let lo = 0, hi = points.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].time < time) lo = mid + 1;
        else hi = mid;
      }
      // A sample farther away in time may still be closer in screen space.
      for (const step of [-1, 1]) {
        for (let j = step < 0 ? lo - 1 : lo; points[j]; j += step) {
          const dx2 = (x(points[j].time) - px) ** 2;
          if (dx2 > best) break;
          const distance = dx2 + (y(points[j].depth) - py) ** 2;
          if (distance < best) {
            best = distance;
            line = i;
            index = j;
          }
        }
      }
    });
    show();
  }
  graph.setAttribute("tabindex", "0");
  graph.setAttribute("aria-description", "Left and right step through samples. Up and down change dives.");
  graph.addEventListener("focus", show);
  graph.addEventListener("blur", hide);
  graph.addEventListener("keydown", event => {
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    if (event.key === "ArrowUp") line = Math.max(0, line - 1);
    if (event.key === "ArrowDown") line = Math.min(series.length - 1, line + 1);
    if (event.key === "ArrowLeft") index--;
    if (event.key === "ArrowRight") index++;
    index = Math.max(0, Math.min(index, series[line].points.length - 1));
    show();
  });
  graph.addEventListener("pointermove", inspect);
  graph.addEventListener("pointerdown", inspect);
  graph.addEventListener("pointerleave", event => {
    if (event.pointerType !== "touch") hide();
  });
}

export function drawFieldProfile(parent, dives, profiles, overlay = false) {
  const series = dives
    .map((d) => ({
      dive: d,
      points: (profiles.get(d.id) || [])
        .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.depth))
        .sort((a, b) => a.time - b.time),
    }))
    .filter((d) => d.points.length);
  function note(text) {
    const p = document.createElement("p");
    p.className = "field-note";
    p.textContent = text;
    parent.append(p);
  }
  if (!series.length) {
    note("No recorded profile samples for this selection.");
    return;
  }
  const maxDepth = Math.max(
    10,
    Math.ceil(
      series.reduce(
        (v, s) => s.points.reduce((m, p) => Math.max(m, p.depth), v),
        0,
      ) / 10,
    ) * 10,
  );
  const maxTime = Math.max(
    900,
    Math.ceil(Math.max(...series.map((s) => s.points.at(-1).time)) / 900) * 900,
  );
  const graph = svg(
    "svg",
    {
      viewBox: "0 0 420 192",
      role: "img",
      "aria-label": "Recorded depth in metres against elapsed minutes",
    },
    parent,
  );
  const x = (t) => 30 + (376 * t) / maxTime,
    y = (d) => 18 + (133 * d) / maxDepth,
    xy = (t, d) => `${x(t).toFixed(2)},${y(d).toFixed(2)}`;
  const depthStep = Math.max(10, Math.ceil(maxDepth / 5 / 10) * 10);
  for (let d = 0; d <= maxDepth; d += depthStep) {
    svg("path", { d: `M30 ${y(d)}H406`, stroke: "#ccd8c9" }, graph);
    svg("text", { x: 23, y: y(d) + 3, "text-anchor": "end" }, graph, d);
  }
  const timeStep = Math.max(900, Math.ceil(maxTime / 5 / 900) * 900);
  for (let t = 0; t <= maxTime; t += timeStep)
    svg("text", { x: x(t), y: 171, "text-anchor": "middle" }, graph, t / 60);
  svg("text", { x: 30, y: 10 }, graph, "m");
  svg(
    "text",
    { x: 217, y: 188, "text-anchor": "middle" },
    graph,
    "Elapsed time (min)",
  );
  if (dives.length > 3) {
    const toggle = document.createElement("button");
    toggle.className = "field-link";
    toggle.textContent = overlay ? "Show range and median" : "Overlay individual profiles";
    toggle.onclick = () => {
      parent.replaceChildren();
      drawFieldProfile(parent, dives, profiles, !overlay);
      parent.querySelector("button").focus();
    };
    parent.append(toggle);
  }
  if (dives.length <= 3 || overlay) {
    series.forEach(({ points, dive }, i) => {
      const { color, dash, legend } = seriesStyles[i % seriesStyles.length];
      const pointsText = points.map((p) => xy(p.time, p.depth)).join(" ");
      if (points.length === 1)
        svg(
          "circle",
          {
            cx: x(points[0].time),
            cy: y(points[0].depth),
            r: 3,
            fill: color,
          },
          graph,
        );
      else
        svg(
          "polyline",
          {
            points: pointsText,
            fill: "none",
            stroke: color,
            "stroke-width": 2.5,
            "stroke-dasharray": dash,
          },
          graph,
        );
      if (overlay) return;
      const label = document.createElement("span");
      label.className = "field-series";
      label.style.setProperty("--series", color);
      label.style.setProperty("--series-style", legend);
      label.textContent = dive.site || dive.location || "Unnamed dive";
      parent.append(label);
    });
    inspectProfile(parent, graph, series, x, y, maxTime);
  } else {
    // Include each start/end so even short profiles are represented in the band.
    const times = new Set(
      series.flatMap((s) => [s.points[0].time, s.points.at(-1).time]),
    );
    for (let i = 0; i <= 240; i++) times.add((maxTime * i) / 240);
    let low = [],
      high = [],
      median = [];
    function finish() {
      if (!median.length) return;
      svg(
        "polygon",
        {
          points: [...low, ...high.reverse()].join(" "),
          fill: "var(--field-accent-tint)",
        },
        graph,
      );
      svg(
        "polyline",
        {
          points: median.join(" "),
          stroke: "#245653",
          "stroke-width": 2.5,
          fill: "none",
        },
        graph,
      );
      low = [];
      high = [];
      median = [];
    }
    for (const t of [...times].sort((a, b) => a - b)) {
      const values = series
        .map((s) => depthAt(s.points, t))
        .filter((v) => v !== null)
        .sort((a, b) => a - b);
      if (!values.length) {
        finish();
        continue;
      }
      const m = (values.length - 1) / 2;
      low.push(xy(t, values[0]));
      high.push(xy(t, values.at(-1)));
      median.push(xy(t, (values[Math.floor(m)] + values[Math.ceil(m)]) / 2));
    }
    finish();
    note("Band: range of active profiles · Line: median");
  }
  if (series.length < dives.length)
    note(
      `${dives.length - series.length} selected dive(s) have no recorded profile.`,
    );
}
