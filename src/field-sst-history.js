import { day, firstAnalysis, weekCalendar } from "./field-sst-calendar.js";
import { drawLocator } from "./field-sst-locator.js";
import { publicChartCache } from "./public-chart-cache.js";

const by = name => document.getElementById(`field-history${name}`);
const left = 33, right = 16, firstYear = 1981;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const firstMonday = firstAnalysis+6*day;
const stronger = 80;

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

async function cellHistory(cell, published, signal) {
  const path = `v3/history/${cell.col}/${cell.r}`, key = `sst:${path}`;
  const cached = await publicChartCache.read(key, bytes => new DataView(bytes).getFloat64(0) > Date.now() && decode(bytes));
  signal.throwIfAborted();
  if (cached.value && cached.value.latest >= published) return cached.value;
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
  if (result.latest < published) throw Error("Temperature history is behind the published week");
  await publicChartCache.write(key, bytes, cached.epoch, Date.now());
  return result;
}

function tint(age, fade) {
  // Blend towards the paper before applying opacity so dense crossings also fade.
  const k = fade/100, ink = 1-k + k*(.035 + .93*age**7);
  const rgb = [252,251,242].map((paper,i) => Math.round(paper + ([21,94,86][i]-paper)*ink));
  return {
    stroke: `rgb(${rgb.join(",")})`,
    opacity: (.2 + .65*age)*(1-.36*k*(1-age)),
    weight: 1.4-.37*k*(1-age),
  };
}

function weeklyTrend(series, week) {
  const observed = [...series].map(([year,line]) => [year,line[week-1]]).filter(([,t]) => Number.isFinite(t));
  if (observed.length < 2) return null;
  const meanYear = observed.reduce((sum,[year]) => sum+year,0) / observed.length;
  const mean = observed.reduce((sum,[,t]) => sum+t,0) / observed.length;
  let covariance = 0, variance = 0;
  for (const [year,t] of observed) {
    covariance += (year-meanYear) * (t-mean);
    variance += (year-meanYear)**2;
  }
  const slope = covariance/variance;
  return {first:observed[0][0], last:observed.at(-1)[0], slope, at:year => mean + slope*(year-meanYear)};
}

function draw(svg, series, year, week, {first, last}, across, fade) {
  const width = svg.clientWidth, height = svg.clientHeight, top = 51, bottom = height - 25;
  if (width <= left+right) return;
  const years = [...series.keys()];
  const weekly = years.map(a => series.get(a)[week-1]);
  const trend = across && weeklyTrend(series, week);
  const key = by("-trend");
  key.hidden = !trend;
  svg.setAttribute("aria-describedby", trend ? "field-history-help field-history-trend" : "field-history-help");
  if (trend) {
    const rate = +(trend.slope*10).toFixed(2);
    key.textContent = `Trend ${rate > 0 ? "+" : ""}${rate.toFixed(2)} °C/decade`;
  }
  const values = (across ? weekly.slice(first-firstYear,last-firstYear+1) :
    [...series.values()].flatMap(line => line.slice(first-1,last))).filter(Number.isFinite);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 32;
  const step = [.1,.2,.5,1,2,3,4,5,8,10].find(s => (max-min) / s <= 7);
  const lo = Math.floor(min / step) * step, hi = Math.max(lo + step, Math.ceil(max / step) * step);
  const x = n => left + (n-first) * (width-left-right) / (last-first);
  const y = t => bottom - (t-lo) * (bottom-top) / (hi-lo);
  let markup = '<g fill="#526e65" font-size="11"><text x="5" y="30" font-weight="700">°C</text>';
  for (let t = lo; t <= hi+.001; t += step)
    markup += `<path d="M${left} ${y(t)}H${width-right}" stroke="#dce3d8"/><text x="26" y="${y(t)+4}" text-anchor="end">${+t.toFixed(1)}</text>`;
  const calendar = weekCalendar(year);
  if (across) {
    const stride = Math.ceil(46*(last-first)/(width-left-right));
    for (let a = first; a <= last; a += stride)
      markup += `<text x="${Math.min(width-18,x(a))}" y="${height-5}" text-anchor="middle">${a}</text>`;
  } else if (last-first > 30) {
    const start = +calendar.range(1).start;
    for (let month = 0; month < 12; month += width < 500 ? 2 : 1) {
      const n = 1 + (Date.UTC(year, month, 1) - start) / (7 * day);
      markup += `<text x="${x(n)}" y="${height-5}" text-anchor="middle">${months[month]}</text>`;
    }
  } else {
    const stride = Math.max(1, Math.ceil(58*(last-first)/(width-left-right)));
    for (let n = first; n <= Math.min(last,calendar.count); n += stride) {
      const date = calendar.range(n).start;
      markup += `<text x="${Math.min(width-22,x(n))}" y="${height-5}" text-anchor="middle">${date.getUTCDate()} ${months[date.getUTCMonth()]}</text>`;
    }
  }
  markup += "</g>";
  function plot(line, base, label, {stroke,weight,opacity}) {
    let d = "", points = "";
    for (let n = first; n <= last; n++) {
      const i = n-base, v = line[i];
      if (v == null) continue;
      const move = n === first || line[i-1] == null;
      const px = x(n).toFixed(2), py = y(v).toFixed(2);
      d += `${move ? "M" : "L"}${px} ${py}`;
      if (across) points += `<circle cx="${px}" cy="${py}" r="3" fill="${stroke}" stroke="#fcfbf2"/>`;
      else if (move && (n === last || line[i+1] == null)) d += "l0 0";
    }
    markup += `<path ${label} d="${d}" fill="none" stroke="${stroke}"
      stroke-linejoin="round" stroke-linecap="round" stroke-width="${weight}" opacity="${opacity}"/>`;
    return points;
  }
  if (across) {
    const points = plot(weekly, firstYear, `data-week="${week}"`, {stroke:"#15685f",weight:2.25,opacity:1});
    if (trend) {
      const start = Math.max(first,trend.first), end = Math.min(last,trend.last);
      if (start < end) {
        markup += `<clipPath id="field-trend-clip"><rect x="${left}" y="${top-1}" width="${width-left-right}" height="${bottom-top+2}"/></clipPath>
          <line class="field-trend-line" clip-path="url(#field-trend-clip)" x1="${x(start)}" y1="${y(trend.at(start))}"
            x2="${x(end)}" y2="${y(trend.at(end))}" stroke-width="2" stroke-dasharray="7 5"/>`;
      }
    }
    markup += points;
  } else if (years.length) {
    for (const a of years) if (a !== year)
      plot(series.get(a), 1, `data-year="${a}"`, tint((a-firstYear)/Math.max(1,years.length-1), fade));
    plot(series.get(year), 1, `data-year="${year}"`, {stroke:"#bc471e",weight:3,opacity:1});
  }
  const t = series.get(year)?.[week-1], cx = x(across ? year : week);
  markup += `<path d="M${cx} 39V${bottom}" stroke="#193f3b" stroke-dasharray="4 3"/>`;
  if (t != null) markup += `<circle cx="${cx}" cy="${y(t)}" r="5.5" fill="#bc471e" stroke="#fcfbf2" stroke-width="2.5"/>`;
  svg.innerHTML = markup;
  const marker = by("-marker"), reverse = cx > width/2;
  marker.style.flexDirection = reverse ? "row-reverse" : "row";
  const half = by("-tip").offsetWidth/2;
  marker.style.left = `${clamp(cx-(reverse ? marker.offsetWidth-half : half),left-4,width-marker.offsetWidth)}px`;
}

export function temperatureHistory(signal, ocean) {
  const dialog = by(""), svg = by("-chart"), picker = by("-year"), slider = by("-week");
  const prev = by("-prev"), next = by("-next"), retry = by("-retry");
  const mode = by("-across"), fading = by("-fade");
  let fade = stronger;
  const close = () => dialog.close();
  by("-close").addEventListener("click", close, {signal});
  signal.addEventListener("abort", close, {once:true});

  function open(cell, selected, week, published) {
    const controller = new AbortController(), options = { signal: controller.signal };
    const lastYear = published.getUTCFullYear();
    const series = new Map();
    const longitude = (cell.col >= 720 ? cell.col-1440 : cell.col) * .25 + .125, latitude = cell.r * .25 - 89.875;
    by("-location").textContent = `${Math.abs(latitude).toFixed(3)}° ${latitude < 0 ? "S" : "N"}, ${Math.abs(longitude).toFixed(3)}° ${longitude < 0 ? "W" : "E"} · NOAA cell centre`;
    drawLocator(by("-map"), ocean, longitude, latitude, options.signal);
    const height = 6371 * Math.PI / 720, width = height * Math.cos(latitude * Math.PI / 180);
    by("-area").textContent = `Surface temperature estimate for the ≈${width < 1 ? width.toFixed(2) : Math.round(width)} × ${Math.round(height)} km cell containing this point.`;
    picker.replaceChildren();
    for (let a = lastYear; a >= firstYear; a--) picker.add(new Option(a,a));
    let year = selected, count = 53, failed = false, archive;
    const years = Array.from({length:lastYear-firstYear+1}, (_,i) => firstYear+i);
    const dates = {zoom:0, first:1, spans:[26,13,7,4]};
    const annual = {zoom:0, first:firstYear, spans:[24,12,6,4]};
    let view = dates;
    const render = () => draw(svg, series, year, week, view, view === annual, fade);
    function setFade(value) {
      fade = value;
      fading.value = value;
      fading.setAttribute("aria-valuetext", value ? `${value}% extra fade` : "Current appearance");
      by("-amount").textContent = `${value}%`;
      by("-current").setAttribute("aria-pressed", value === 0);
      by("-strong").setAttribute("aria-pressed", value === stronger);
      const stops = Array.from({length:10}, (_,i) => {
        const {stroke,opacity} = tint(i/9, value);
        return `color-mix(in srgb, ${stroke} ${opacity*100}%, #fcfbf2)`;
      });
      by("-tint").querySelector("i").style.background = `linear-gradient(90deg,${stops.join(",")})`;
    }
    function setView(nextView) {
      view = nextView;
      const across = view === annual;
      by("-reset").textContent = across ? "All years" : "Full year";
      by("-out").setAttribute("aria-label", across ? "Zoom out years" : "Zoom out dates");
      by("-in").setAttribute("aria-label", across ? "Zoom in years" : "Zoom in dates");
      by("-tint").hidden = by("-fading").hidden = across;
      by("-fixed").hidden = mode.querySelector("span").hidden = !across;
      mode.querySelector("path").setAttribute("d", across ? "M20 12H4m7-7-7 7 7 7" : "M3 3v17h18M6 15l5-6 4 3 6-8");
      by("-help").textContent = across ?
        "Drag or use ← → to inspect a year. Each point uses the same numbered week; dates vary. Gaps mean no data. Trends use all available years." :
        "Drag or use ← → for dates, ↑ ↓ for year. Tap the chart icon beside the date to compare that week across years.";
      svg.setAttribute("aria-label", across ? "Highlighted year" : "Week of year, up and down change year");
    }
    function update() {
      const calendar = weekCalendar(year);
      count = Math.max(calendar.count, week);
      const across = view === annual, {zoom,spans} = view;
      const min = across ? firstYear : 1, max = across ? lastYear : count;
      const focus = across ? year : week, span = spans[zoom-1] ?? max-min+1;
      view.first = clamp(view.first, Math.max(min,focus-span+1), Math.min(focus,max-span+1));
      view.last = view.first+span-1;
      const {first,last} = view;
      by("-out").disabled = by("-reset").disabled = !zoom;
      by("-in").disabled = zoom === spans.length;
      const format = date => `${date.getUTCDate()} ${months[date.getUTCMonth()]}`;
      by("-window").textContent = across ? `${first}–${last}` : zoom ?
        `${format(calendar.range(first).start)} – ${format(calendar.range(Math.min(last,calendar.count)).end)}` : `${year} · All dates`;
      const range = week <= calendar.count ? calendar.range(week) : null;
      const title = range?.title ?? "No dates";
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
      by("-tip").textContent = across ? year : title;
      by("-fixed").textContent = `${title} · By year`;
      mode.title = across ? "Return to all weeks" : `Compare ${title} across years`;
      mode.setAttribute("aria-label", mode.title);
      by("-temperature").textContent = temp;
      const preliminary = t != null && archive.preliminary.includes((+range.start-firstMonday)/(7*day));
      by("-date").textContent = date + (preliminary ? " · Preliminary" : "");
      by("-selected").textContent = `${year} selected`;
      const values = [...series.values()].map(line => line[week-1]).filter(Number.isFinite);
      by("-comparison").textContent = failed ? "History unavailable" : !archive ? "Loading…" :
        `${title} · ` + (values.length ?
          `${Math.min(...values).toFixed(2)}–${Math.max(...values).toFixed(2)} °C across ${values.length} ${values.length === 1 ? "year" : "years"}` :
          "No data");
      retry.hidden = !failed;
      svg.setAttribute("aria-valuemin", min);
      svg.setAttribute("aria-valuemax", max);
      svg.setAttribute("aria-valuenow", focus);
      svg.setAttribute("aria-valuetext", `${date} · ${temp}`);
      render();
    }
    async function load() {
      failed = false;
      update();
      try {
        archive = await cellHistory(cell,published,options.signal);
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
    setView(dates);
    mode.addEventListener("click", () => {
      setView(view === dates ? annual : dates);
      update();
    }, options);
    setFade(fade);
    by("-current").addEventListener("click", () => { setFade(0); render(); }, options);
    by("-strong").addEventListener("click", () => { setFade(stronger); render(); }, options);
    fading.addEventListener("input", () => { setFade(fading.valueAsNumber); render(); }, options);
    function changeZoom(level) {
      view.zoom = clamp(level, 0, view.spans.length);
      view.first = (view === annual ? year : week) - Math.floor(((view.spans[view.zoom-1] ?? count)-1)/2);
      update();
    }
    by("-in").addEventListener("click", () => changeZoom(view.zoom+1), options);
    by("-out").addEventListener("click", () => changeZoom(view.zoom-1), options);
    by("-reset").addEventListener("click", () => changeZoom(0), options);
    retry.addEventListener("click", load, options);
    dialog.addEventListener("keydown", event => {
      if ([picker,slider,fading].includes(event.target) || event.ctrlKey || event.altKey || event.metaKey) return;
      const delta = { ArrowUp:1, ArrowDown:-1, ArrowLeft:-1, ArrowRight:1 }[event.key];
      if (delta) {
        event.preventDefault();
        if (view === annual || event.key === "ArrowUp" || event.key === "ArrowDown") select(year+delta);
        else select(year, week+delta);
      } else if (event.target === svg && (event.key === "Home" || event.key === "End")) {
        event.preventDefault();
        const n = event.key === "Home" ? view.first : view.last;
        if (view === annual) select(n);
        else select(year,n);
      }
    }, options);
    function scrub(event) {
      const rect = svg.getBoundingClientRect();
      const position = (event.clientX-rect.left-left) / (rect.width-left-right);
      const {first,last} = view;
      const n = clamp(first + Math.round((last-first) * position), first, last);
      if (view === annual) {
        if (year !== n) select(n);
      } else if (week !== n) select(year,n);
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
