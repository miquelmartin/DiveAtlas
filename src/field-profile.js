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

export function drawFieldProfile(parent, dives, profiles) {
  const series = dives
    .map((d) => ({
      name: d.site || d.location || "Unnamed dive",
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
  if (dives.length <= 3) {
    series.forEach(({ points, name }, i) => {
      const { color, dash, legend } = seriesStyles[i];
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
      const label = document.createElement("span");
      label.className = "field-series";
      label.style.setProperty("--series", color);
      label.style.setProperty("--series-style", legend);
      label.textContent = name;
      parent.append(label);
    });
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
