import { day, isoDate, weekCalendar } from "./field-sst-calendar.js";
import { publicChartCache } from "./public-chart-cache.js";

const by = name => document.getElementById(`field-history${name}`);
const left = 33, right = 16, firstYear = 1981;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const pathFor = (year, cell) => `v2/history/${year}/${cell.col}/${cell.r}`;

function validate(year, { firstMonday, temperatures }) {
  const calendar = weekCalendar(year);
  if (firstMonday !== isoDate(calendar.range(1).start) || !Array.isArray(temperatures) ||
      temperatures.length !== calendar.count ||
      temperatures.some(t => t !== null && !(Number.isFinite(t) && t >= -3 && t <= 45)))
    throw Error("Invalid temperature history");
  return temperatures;
}

async function annualSeries(year, cell, signal, epoch) {
  const path = pathFor(year, cell);
  const response = await fetch(new URL(`../api/sst/${path}`, import.meta.url), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(200000)]),
    referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
  });
  if (!response.ok) {
    const error = Error(`History unavailable (${response.status})`);
    const code = response.headers.get("Content-Type")?.startsWith("application/json") ?
      (await response.json()).error?.code : null;
    error.pause = [401,403,429].includes(response.status) || response.headers.has("Retry-After") ||
      ["sst_noaa_http_401", "sst_noaa_http_403", "sst_noaa_http_429", "sst_noaa_backoff"].includes(code);
    throw error;
  }
  const data = await response.json();
  const temperatures = validate(year, data);
  const until = Number(response.headers.get("X-SST-Expires"));
  if (until > Date.now()) {
    const bytes = new TextEncoder().encode(JSON.stringify({...data, until}));
    await publicChartCache.write(`sst:${path}`, bytes.buffer, epoch, Date.now());
  }
  return temperatures;
}

function draw(svg, series, year, week, count, title) {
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
  const start = +weekCalendar(year).range(1).start;
  for (let month = 0; month < 12; month += width < 500 ? 2 : 1) {
    const n = 1 + (Date.UTC(year, month, 1) - start) / (7 * day);
    markup += `<text x="${x(n)}" y="${height-5}" text-anchor="middle">${months[month]}</text>`;
  }
  markup += "</g>";
  for (const a of [...years.filter(a => a !== year), year]) {
    const line = series.get(a);
    if (!line) continue;
    const opacity = .2 + .65 * (a-years[0]) / Math.max(1, years.at(-1)-years[0]);
    const d = line.map((v,i) => v === null || i >= count ? "" :
      `${line[i-1] == null ? "M" : "L"}${x(i+1).toFixed(2)} ${y(v).toFixed(2)}`).join("");
    markup += `<path data-year="${a}" d="${d}" fill="none" stroke="${a === year ? "#bc471e" : "#155e56"}"
      stroke-linejoin="round" stroke-linecap="round" stroke-width="${a === year ? 3 : 1.4}" opacity="${a === year ? 1 : opacity}"/>`;
  }
  const t = series.get(year)?.[week-1], cx = x(week), label = clamp(cx, left+49, width-right-49);
  markup += `<path d="M${cx} 22V${bottom}" stroke="#193f3b" stroke-dasharray="4 3"/>
    <rect x="${label-49}" y="1" rx="4" width="98" height="19" fill="#193f3b"/>
    <text x="${label}" y="14.5" fill="white" font-size="11" text-anchor="middle">${title}</text>`;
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
    const now = Date.now();
    let lastYear = new Date(now).getFullYear();
    if (+weekCalendar(lastYear).range(1).end + day > now) lastYear--;
    const series = new Map(), pending = new Set(), failed = new Set(), epochs = new Map();
    const longitude = cell.col * .25 + .125, latitude = cell.r * .25 - 89.875;
    by("-location").textContent = `${latitude.toFixed(3)}°, ${(longitude > 180 ? longitude-360 : longitude).toFixed(3)}° · NOAA cell centre`;
    picker.replaceChildren();
    for (let a = lastYear; a >= firstYear; a--) picker.add(new Option(a,a));
    let year = selected, count = 53, title, failures = 0, paused = false;
    if (+weekCalendar(year).range(week).end + day > now) year--;
    const years = Array.from({length:lastYear-firstYear+1}, (_,i) => firstYear+i);
    const queue = [];
    const render = () => draw(svg, series, year, week, count, title);
    function update() {
      const calendar = weekCalendar(year);
      count = Math.max(calendar.count, week);
      const range = week <= calendar.count ? calendar.range(week) : null;
      title = range?.title ?? "No dates";
      const t = series.get(year)?.[week-1];
      const date = range && range.start.getUTCFullYear() !== range.end.getUTCFullYear() ?
        `${title} · ${range.start.getUTCFullYear()}/${String(range.end.getUTCFullYear()).slice(-2)}` : `${title} · ${year}`;
      const temp = t != null ? `${t.toFixed(2)} °C` : failed.has(year) ? "Unavailable" :
        series.has(year) ? "No data" : paused && !pending.has(year) ? "Paused" : "Loading…";
      picker.value = year;
      slider.max = count;
      slider.value = week;
      prev.disabled = year === firstYear;
      next.disabled = year === lastYear;
      slider.setAttribute("aria-valuetext", date);
      by("-range").textContent = title;
      by("-temperature").textContent = temp;
      by("-date").textContent = date;
      by("-selected").textContent = `${year} selected`;
      const values = [...series.values()].map(line => line[week-1]).filter(Number.isFinite);
      by("-comparison").textContent = `${title} · ` + (values.length ?
        `${Math.min(...values).toFixed(1)}–${Math.max(...values).toFixed(1)} °C across ${values.length} ${values.length === 1 ? "year" : "years"}` :
        "No complete values loaded");
      retry.hidden = !failed.size && !paused;
      const missing = series.size - values.length;
      by("-status").textContent = [
        `${series.size}/${years.length} years loaded`,
        missing ? `${missing} missing this week` : "",
        failed.size ? `${failed.size} failed` : "",
        paused ? "Loading paused" : pending.size ? `Loading ${[...pending].join(", ")}…` : "",
      ].filter(Boolean).join(" · ");
      by("-progress").max = years.length;
      by("-progress").value = series.size;
      svg.setAttribute("aria-valuemax", count);
      svg.setAttribute("aria-valuenow", week);
      svg.setAttribute("aria-valuetext", `${date} · ${temp}`);
      render();
    }
    // Reorder unsent requests instead of cancelling and restarting cold NOAA jobs.
    function pump() {
      if (options.signal.aborted || !dialog.open) return;
      queue.sort((a,b) => Math.abs(a-year) - Math.abs(b-year) || b-a);
      while (!paused && pending.size < 2 && queue.length) {
        const a = queue.shift();
        pending.add(a);
        annualSeries(a, cell, options.signal, epochs.get(a))
          .then(line => {
            series.set(a, line);
            failures = 0;
          }, error => {
            failed.add(a);
            if (error.pause || ++failures >= 3) paused = true;
          })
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
      pump();
    }
    prev.addEventListener("click", () => select(year-1), options);
    next.addEventListener("click", () => select(year+1), options);
    picker.addEventListener("change", () => select(+picker.value), options);
    slider.addEventListener("input", () => select(year, slider.valueAsNumber), options);
    retry.addEventListener("click", () => {
      queue.push(...failed);
      failed.clear();
      paused = false;
      failures = 0;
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
      const position = (event.clientX-rect.left-left) / (rect.width-left-right);
      const nextWeek = clamp(1 + Math.round((count-1) * position), 1, count);
      if (week !== nextWeek) select(year, nextWeek);
    }
    svg.addEventListener("pointerdown", event => { svg.setPointerCapture(event.pointerId); scrub(event); }, options);
    svg.addEventListener("pointermove", event => { if (svg.hasPointerCapture(event.pointerId)) scrub(event); }, options);
    const observer = new ResizeObserver(render);
    dialog.addEventListener("close", () => { controller.abort(); observer.disconnect(); }, {once:true});
    dialog.showModal();
    observer.observe(svg);
    update();
    // Restore every cached line before slow remote years occupy both slots.
    Promise.all(years.map(async a => {
      const key = `sst:${pathFor(a,cell)}`;
      const cached = await publicChartCache.read(key, bytes => {
        const data = JSON.parse(new TextDecoder().decode(bytes));
        if (data.until > Date.now()) return validate(a, data);
      });
      epochs.set(a, cached.epoch);
      if (cached.value) series.set(a, cached.value);
      else queue.push(a);
    })).then(pump);
    svg.focus({preventScroll:true});
  }
  return { open, close };
}
