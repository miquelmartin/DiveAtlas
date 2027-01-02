import { day, firstAnalysis, isoDate, weekCalendar } from "./field-sst-calendar.js";
import { publicChartCache } from "./public-chart-cache.js";

const by = name => document.getElementById(`field-history${name}`);
const left = 33, right = 16, firstYear = 1981;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const firstMonday = firstAnalysis+6*day;
const spans = [26,13,7,4];

function decode(bytes) {
  const header = new DataView(bytes);
  const until = header.getFloat64(0), latest = header.getFloat64(8);
  const preliminary = new Uint16Array(bytes,18,header.getUint16(16));
  const temperatures = new Int16Array(bytes,18+preliminary.byteLength);
  if (!(until > Date.now() && latest < Date.now()) ||
      preliminary.some(i => i >= temperatures.length) ||
      temperatures.length !== Math.floor((latest+day-firstMonday)/(7*day)) ||
      temperatures.some(t => t !== -9999 && (t < -300 || t > 4500))) throw Error("Invalid temperature history");
  return {temperatures,latest,preliminary};
}

async function cellHistory(cell, signal) {
  const path = `v3/history/${cell.col}/${cell.r}`, key = `sst:${path}`;
  const cached = await publicChartCache.read(key, bytes => new DataView(bytes).getFloat64(0) > Date.now() && decode(bytes));
  signal.throwIfAborted();
  if (cached.value) return cached.value;
  const response = await fetch(new URL(`../api/sst/${path}`, import.meta.url), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw Error(`History unavailable (${response.status})`);
  const flags = JSON.parse(response.headers.get("X-SST-Preliminary"));
  if (!Array.isArray(flags) || flags.some(i => !Number.isInteger(i) || i < 0 || i > 65535))
    throw Error("Invalid preliminary weeks");
  const data = await response.arrayBuffer(), bytes = new ArrayBuffer(18+flags.length*2+data.byteLength);
  const header = new DataView(bytes);
  header.setFloat64(0,Number(response.headers.get("X-SST-Expires")));
  header.setFloat64(8,Date.parse(response.headers.get("X-SST-Latest")));
  header.setUint16(16,flags.length);
  new Uint16Array(bytes,18,flags.length).set(flags);
  new Uint8Array(bytes,18+flags.length*2).set(new Uint8Array(data));
  const result = decode(bytes);
  await publicChartCache.write(key, bytes, cached.epoch, Date.now());
  return result;
}

function draw(svg, series, year, week, first, last, title) {
  const width = svg.clientWidth, height = svg.clientHeight, bottom = height - 25;
  const years = [...series.keys()].sort((a,b) => a-b);
  const values = [...series.values()].flatMap(line => line.slice(first-1,last)).filter(Number.isFinite);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 32;
  const step = [.1,.2,.5,1,2,3,4,5,8,10].find(s => (max-min) / s <= 7);
  const lo = Math.floor(min / step) * step, hi = Math.max(lo + step, Math.ceil(max / step) * step);
  const x = n => left + (n-first) * (width-left-right) / (last-first);
  const y = t => bottom - (t-lo) * (bottom-26) / (hi-lo);
  let markup = '<g fill="#526e65" font-size="11"><text x="5" y="14" font-weight="700">°C</text>';
  for (let t = lo; t <= hi+.001; t += step)
    markup += `<path d="M${left} ${y(t)}H${width-right}" stroke="#dce3d8"/><text x="26" y="${y(t)+4}" text-anchor="end">${+t.toFixed(1)}</text>`;
  const calendar = weekCalendar(year);
  if (last-first > 30) {
    const start = +calendar.range(1).start;
    for (let month = 0; month < 12; month += width < 500 ? 2 : 1) {
      const n = 1 + (Date.UTC(year, month, 1) - start) / (7 * day);
      markup += `<text x="${x(n)}" y="${height-5}" text-anchor="middle">${months[month]}</text>`;
    }
  } else {
    const stride = Math.max(1, Math.ceil(58*(last-first)/(width-left-right)));
    for (let n = first; n <= last; n += stride) {
      const date = calendar.range(n).start;
      markup += `<text x="${Math.min(width-22,x(n))}" y="${height-5}" text-anchor="middle">${date.getUTCDate()} ${months[date.getUTCMonth()]}</text>`;
    }
  }
  markup += "</g>";
  for (const a of [...years.filter(a => a !== year), year]) {
    const line = series.get(a);
    if (!line) continue;
    const opacity = .2 + .65 * (a-years[0]) / Math.max(1, years.at(-1)-years[0]);
    const d = line.map((v,i) => v === null || i+1 < first || i+1 > last ? "" :
      `${i+1 === first || line[i-1] == null ? "M" : "L"}${x(i+1).toFixed(2)} ${y(v).toFixed(2)}`).join("");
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
    const series = new Map();
    const longitude = cell.col * .25 + .125, latitude = cell.r * .25 - 89.875;
    by("-location").textContent = `${latitude.toFixed(3)}°, ${(longitude > 180 ? longitude-360 : longitude).toFixed(3)}° · NOAA cell centre`;
    const height = 6371 * Math.PI / 720, width = height * Math.cos(latitude * Math.PI / 180);
    by("-area").textContent = `Surface temperature estimate for the ≈${width < 1 ? width.toFixed(2) : Math.round(width)} × ${Math.round(height)} km cell containing this point.`;
    picker.replaceChildren();
    for (let a = lastYear; a >= firstYear; a--) picker.add(new Option(a,a));
    let year = selected, count = 53, title, failed = false, archive;
    if (+weekCalendar(year).range(week).end + day > now) year--;
    const years = Array.from({length:lastYear-firstYear+1}, (_,i) => firstYear+i);
    let zoom = 0, first = 1, last = count;
    const render = () => draw(svg, series, year, week, first, last, title);
    function update() {
      const calendar = weekCalendar(year);
      count = Math.max(calendar.count, week);
      const span = spans[zoom-1] ?? count;
      first = clamp(first, Math.max(1,week-span+1), Math.min(week,count-span+1));
      last = first+span-1;
      by("-out").disabled = by("-reset").disabled = !zoom;
      by("-in").disabled = zoom === spans.length;
      const format = date => `${date.getUTCDate()} ${months[date.getUTCMonth()]}`;
      const end = calendar.range(Math.min(last,calendar.count)).end;
      by("-window").textContent = zoom ? `${format(calendar.range(first).start)} – ${format(end)}` : `${year} · All dates`;
      const range = week <= calendar.count ? calendar.range(week) : null;
      title = range?.title ?? "No dates";
      const t = series.get(year)?.[week-1];
      const date = range && range.start.getUTCFullYear() !== range.end.getUTCFullYear() ?
        `${title} · ${range.start.getUTCFullYear()}/${String(range.end.getUTCFullYear()).slice(-2)}` : `${title} · ${year}`;
      const temp = t != null ? `${t.toFixed(2)} °C` : failed ? "Unavailable" : archive ? "No data" : "Loading…";
      picker.value = year;
      slider.max = count;
      slider.value = week;
      prev.disabled = year === firstYear;
      next.disabled = year === lastYear;
      slider.setAttribute("aria-valuetext", date);
      by("-range").textContent = title;
      by("-temperature").textContent = temp;
      const preliminary = t != null && archive.preliminary.includes((+range.start-firstMonday)/(7*day));
      by("-date").textContent = date + (preliminary ? " · Preliminary" : "");
      by("-selected").textContent = `${year} selected`;
      const values = [...series.values()].map(line => line[week-1]).filter(Number.isFinite);
      by("-comparison").textContent = `${title} · ` + (values.length ?
        `${Math.min(...values).toFixed(1)}–${Math.max(...values).toFixed(1)} °C across ${values.length} ${values.length === 1 ? "year" : "years"}` :
        "No complete values loaded");
      retry.hidden = !failed;
      const missing = series.size - values.length;
      by("-status").textContent = [
        `${series.size}/${years.length} years loaded`,
        missing ? `${missing} missing this week` : "",
        failed ? "History unavailable" : !archive ? "Loading…" : "",
      ].filter(Boolean).join(" · ");
      by("-progress").max = years.length;
      by("-progress").value = series.size;
      svg.setAttribute("aria-valuemax", count);
      svg.setAttribute("aria-valuenow", week);
      svg.setAttribute("aria-valuetext", `${date} · ${temp}`);
      render();
    }
    async function load() {
      failed = false;
      by("-source").textContent = "";
      update();
      try {
        archive = await cellHistory(cell,options.signal);
      } catch {
        if (options.signal.aborted) return;
        failed = true;
        update();
        return;
      }
      if (options.signal.aborted) return;
      for (const a of years) {
        const calendar = weekCalendar(a);
        const offset = (+calendar.range(1).start-firstMonday)/(7*day);
        series.set(a,Array.from({length:calendar.count},(_,i) => {
          const value = archive.temperatures[offset+i];
          return value == null || value === -9999 ? null : value/100;
        }));
      }
      const end = firstMonday + archive.temperatures.length*7*day-day;
      const n = archive.preliminary.length;
      by("-source").textContent = `Weeks through ${isoDate(end)}. Daily data through ${isoDate(archive.latest)}. ${n} preliminary ${n === 1 ? "week" : "weeks"}.`;
      update();
    }
    function select(a, w = week) {
      year = clamp(a, firstYear, lastYear);
      week = clamp(w, 1, count);
      update();
    }
    prev.addEventListener("click", () => select(year-1), options);
    next.addEventListener("click", () => select(year+1), options);
    picker.addEventListener("change", () => select(+picker.value), options);
    slider.addEventListener("input", () => select(year, slider.valueAsNumber), options);
    function changeZoom(level) {
      zoom = clamp(level, 0, spans.length);
      first = week - Math.floor(((spans[zoom-1] ?? count)-1)/2);
      update();
    }
    by("-in").addEventListener("click", () => changeZoom(zoom+1), options);
    by("-out").addEventListener("click", () => changeZoom(zoom-1), options);
    by("-reset").addEventListener("click", () => changeZoom(0), options);
    retry.addEventListener("click", load, options);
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
      const nextWeek = clamp(first + Math.round((last-first) * position), first, last);
      if (week !== nextWeek) select(year, nextWeek);
    }
    svg.addEventListener("pointerdown", event => { svg.setPointerCapture(event.pointerId); scrub(event); }, options);
    svg.addEventListener("pointermove", event => { if (svg.hasPointerCapture(event.pointerId)) scrub(event); }, options);
    const observer = new ResizeObserver(render);
    dialog.addEventListener("close", () => { controller.abort(); observer.disconnect(); }, {once:true});
    dialog.showModal();
    observer.observe(svg);
    load();
    svg.focus({preventScroll:true});
  }
  return { open, close };
}
