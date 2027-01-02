import { day, isoDate, weekCalendar } from "./field-sst-calendar.js";

const by = name => document.getElementById(`field-history${name}`);
const left = 33, right = 16, firstYear = 1981;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

async function annualSeries(year, cell, signal) {
  const path = `../api/sst/v2/history/${year}/${cell.col}/${cell.r}`;
  const response = await fetch(new URL(path, import.meta.url), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(200000)]),
    referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw Error(`History unavailable (${response.status})`);
  const { firstMonday, temperatures } = await response.json();
  const calendar = weekCalendar(year);
  if (firstMonday !== isoDate(calendar.range(1).start) || !Array.isArray(temperatures) ||
      temperatures.length !== calendar.count ||
      temperatures.some(t => t !== null && !(Number.isFinite(t) && t >= -3 && t <= 45)))
    throw Error("Invalid temperature history");
  return temperatures;
}

function draw(svg, series, year, week, count) {
  const width = svg.clientWidth, height = svg.clientHeight, bottom = height - 25;
  const years = [...series.keys()].sort((a,b) => a-b);
  const values = [...series.values()].flat().filter(Number.isFinite);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 32;
  const step = Math.max(1, Math.ceil((max-min) / 7));
  const lo = Math.floor(min / step) * step, hi = Math.max(lo + step, Math.ceil(max / step) * step);
  const x = n => left + (n-1) * (width-left-right) / (count-1);
  const y = t => bottom - (t-lo) * (bottom-26) / (hi-lo);
  let markup = '<g fill="#526e65" font-size="11"><text x="5" y="14" font-weight="700">°C</text>';
  for (let t = lo; t <= hi; t += step)
    markup += `<path d="M${left} ${y(t)}H${width-right}" stroke="#dce3d8"/><text x="24" y="${y(t)+4}" text-anchor="end">${t}</text>`;
  for (const n of [1,9,18,27,36,45,count])
    markup += `<text x="${x(n)}" y="${height-5}" text-anchor="middle">${n}</text>`;
  markup += "</g>";
  for (const a of [...years.filter(a => a !== year), year]) {
    const line = series.get(a);
    if (!line) continue;
    const opacity = .2 + .65 * (a-years[0]) / Math.max(1, years.at(-1)-years[0]);
    const d = line.map((v,i) => v === null ? "" :
      `${line[i-1] == null ? "M" : "L"}${x(i+1).toFixed(2)} ${y(v).toFixed(2)}`).join("");
    markup += `<path data-year="${a}" d="${d}" fill="none" stroke="${a === year ? "#bc471e" : "#155e56"}"
      stroke-linejoin="round" stroke-linecap="round" stroke-width="${a === year ? 3 : 1.4}" opacity="${a === year ? 1 : opacity}"/>`;
  }
  const t = series.get(year)?.[week-1], cx = x(week), label = clamp(cx, left+17, width-right-17);
  markup += `<path d="M${cx} 22V${bottom}" stroke="#193f3b" stroke-dasharray="4 3"/>
    <rect x="${label-17}" y="1" rx="4" width="34" height="19" fill="#193f3b"/>
    <text x="${label}" y="14.5" fill="white" font-size="11" text-anchor="middle">W${week}</text>`;
  if (t != null) markup += `<circle cx="${cx}" cy="${y(t)}" r="5.5" fill="#bc471e" stroke="#fcfbf2" stroke-width="2.5"/>`;
  svg.innerHTML = markup;
}

export function temperatureHistory(signal) {
  const dialog = by(""), svg = by("-chart"), picker = by("-year"), slider = by("-week");
  const prev = by("-prev"), next = by("-next"), retry = by("-retry");
  const close = () => dialog.close();
  by("-close").addEventListener("click", close, {signal});
  signal.addEventListener("abort", close, {once:true});

  function open(cell, selected, week) {
    const controller = new AbortController(), options = { signal: controller.signal };
    const lastYear = new Date().getFullYear();
    const series = new Map(), pending = new Set(), failed = new Set();
    const longitude = cell.col * .25 + .125, latitude = cell.r * .25 - 89.875;
    by("-location").textContent = `${latitude.toFixed(3)}°, ${(longitude > 180 ? longitude-360 : longitude).toFixed(3)}° · NOAA cell centre`;
    picker.replaceChildren();
    for (let a = lastYear; a >= firstYear; a--) picker.add(new Option(a,a));
    let year = selected, count = 53;
    if (+weekCalendar(year).range(week).end + day > Date.now()) year--;
    const queue = [year, year === firstYear ? year+1 : year-1, year < firstYear+2 ? firstYear+2 : year-2];
    const render = () => draw(svg, series, year, week, count);
    function update() {
      count = Math.max(weekCalendar(year).count, week, ...[...series.values()].map(line => line.length));
      const t = series.get(year)?.[week-1];
      const date = week <= weekCalendar(year).count ? `${weekCalendar(year).range(week).title} · ${year}` : `No week ${week} · ${year}`;
      const temp = t != null ? `${t.toFixed(2)} °C` : failed.has(year) ? "Unavailable" : series.has(year) ? "No data" : "Loading…";
      picker.value = year;
      slider.max = count;
      slider.value = week;
      prev.disabled = year === firstYear;
      next.disabled = year === lastYear;
      by("-number").textContent = week;
      by("-temperature").textContent = temp;
      by("-date").textContent = date;
      by("-selected").textContent = `${year} selected`;
      const values = [...series.values()].map(line => line[week-1]).filter(Number.isFinite);
      by("-comparison").textContent = `Week ${week} · ` + (values.length ?
        `${Math.min(...values).toFixed(1)}–${Math.max(...values).toFixed(1)} °C across ${values.length} ${values.length === 1 ? "year" : "years"}` :
        "No complete values loaded");
      retry.hidden = !failed.size;
      by("-status").textContent = [
        pending.size ? `Loading ${[...pending].join(", ")}… New locations can take several minutes.` : "",
        failed.size ? `Unavailable: ${[...failed].join(", ")}. Retry shortly.` : "",
      ].join(" ").trim();
      svg.setAttribute("aria-valuemax", count);
      svg.setAttribute("aria-valuenow", week);
      svg.setAttribute("aria-valuetext", `${date} · ${temp}`);
      render();
    }
    // Keep the selected year first and bound both automatic work and concurrency.
    function pump() {
      while (pending.size < 2 && queue.length) {
        const a = queue.shift();
        if (pending.has(a) || series.has(a)) continue;
        pending.add(a);
        annualSeries(a, cell, options.signal).then(line => series.set(a, line), () => failed.add(a))
          .finally(() => {
            pending.delete(a);
            if (!options.signal.aborted) pump();
          });
      }
      update();
    }
    function select(a, w = week) {
      year = clamp(a, firstYear, lastYear);
      week = clamp(w, 1, count);
      if (!series.has(year) && !pending.has(year) && !failed.has(year) && queue[0] !== year) {
        if (queue.includes(year)) queue.splice(queue.indexOf(year), 1);
        queue.unshift(year);
        queue.length = Math.min(3, queue.length);
      }
      pump();
    }
    prev.addEventListener("click", () => select(year-1), options);
    next.addEventListener("click", () => select(year+1), options);
    picker.addEventListener("change", () => select(+picker.value), options);
    slider.addEventListener("input", () => select(year, slider.valueAsNumber), options);
    retry.addEventListener("click", () => {
      queue.push(...failed);
      failed.clear();
      select(year);
    }, options);
    dialog.addEventListener("keydown", event => {
      if (event.target === picker || event.target === slider || event.ctrlKey || event.altKey || event.metaKey) return;
      const delta = { ArrowUp:[1,0], ArrowDown:[-1,0], ArrowLeft:[0,-1], ArrowRight:[0,1] }[event.key];
      if (delta) {
        event.preventDefault();
        select(year+delta[0], week+delta[1]);
      }
    }, options);
    function scrub(event) {
      const rect = svg.getBoundingClientRect();
      select(year, 1 + Math.round((count-1) * (event.clientX-rect.left-left) / (rect.width-left-right)));
    }
    svg.addEventListener("pointerdown", event => { svg.setPointerCapture(event.pointerId); scrub(event); }, options);
    svg.addEventListener("pointermove", event => { if (svg.hasPointerCapture(event.pointerId)) scrub(event); }, options);
    const observer = new ResizeObserver(render);
    dialog.addEventListener("close", () => { controller.abort(); observer.disconnect(); }, {once:true});
    dialog.showModal();
    observer.observe(svg);
    pump();
    svg.focus({preventScroll:true});
  }
  return { open, close };
}
