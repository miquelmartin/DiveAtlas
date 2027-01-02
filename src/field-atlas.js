import {
  attachChart,
  chartMap,
  diagonalMetres,
  inViewport,
  latitudeLimit,
  siteBounds,
  siteMarker,
} from "./field-cartography.js";
import { drawFieldProfile } from "./field-profile.js";
import { flagInView, groupFlags, sailEnd } from "./field-flags.js";
import { filterDives, sortDives } from "./view-model.js";
import { renderSelectionStatistics } from "./statistics-chart.js";
import { deriveDecoDive } from "./utils.js";

const by = (id) => document.getElementById(`field-${id}`);
const mobile = matchMedia("(max-width:760px)");
const name = (d) => d.site || d.location || "Unnamed dive";
const depth = (d) =>
  Number.isFinite(d.maxDepth) ? `${Number(d.maxDepth.toFixed(1))} m` : "—";
const duration = (d) =>
  Number.isFinite(d.durationSeconds)
    ? `${Math.round(d.durationSeconds / 60)} min`
    : "—";
const temp = (d) =>
  Number.isFinite(d.minTemperature)
    ? `${Number(d.minTemperature.toFixed(1))} °C`
    : "—";
const monthYear = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const reading = (value, unit = "") => Number.isFinite(value) ? `${value}${unit}` : "—";
function text(tag, value, parent, cls) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (cls) el.className = cls;
  parent?.append(el);
  return el;
}

const comparisonMetrics = [
  { key: "maxDepth", label: "Max depth", format: depth, unit: "m" },
  { key: "durationSeconds", label: "Duration", format: duration, unit: "min" },
  { key: "minTemperature", label: "Min. temp.", format: temp, unit: "°C" },
];
const comparisonColumns = [{ key: "site", label: "Dive" }, ...comparisonMetrics, { key: "decoDive", label: "Deco" }];
const siteOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function rangeEnd(value, unit) {
  if (unit === "min") {
    const total = Math.round(Math.abs(value)), seconds = total % 60;
    return `${value < 0 ? "-" : ""}${Math.floor(total / 60)} min${seconds ? ` ${seconds} s` : ""}`;
  }
  return `${Number(value.toPrecision(4))} ${unit}`;
}

function drawComparison(body, ds, comparison, select, highlight) {
  const { sort } = comparison;
  const table = text("table", "", body);
  table.setAttribute("aria-label", "Side by side: selected dives");
  table.setAttribute("aria-describedby", "field-comparison-scales");
  const header = table.createTHead().insertRow(), rows = table.createTBody();
  const limits = new Map(), scales = [];
  for (const { key, label, unit } of comparisonColumns) {
    const th = text("th", "", header);
    th.scope = "col";
    const button = text("button", label + " ", th);
    button.type = "button";
    text("span", "", button, "field-sort-arrow").setAttribute("aria-hidden", "true");
    button.onclick = () => {
      sort.ascending = key === sort.key ? !sort.ascending : key === "site";
      sort.key = key;
      renderRows();
    };
    if (!unit) continue;
    let min = 0, max = 0, recorded = false;
    for (const d of ds) {
      if (!Number.isFinite(d[key])) continue;
      recorded = true;
      min = Math.min(min, d[key]);
      max = Math.max(max, d[key]);
    }
    limits.set(key, { min, max });
    const range = (min === max ? "" : `${min === 0 ? "0" : rangeEnd(min, unit)} to `) + rangeEnd(max, unit);
    scales.push(`${label}: ${recorded ? range : "not recorded"}`);
  }
  const legend = text("p", `Selected scales · ${scales.join(" · ")}. ` +
    "Dashed line = 0 °C. Deco = mandatory stop recorded, excluding safety stops. — = data unavailable.", body);
  legend.id = "field-comparison-scales";

  const rowFor = new Map();
  let pinned = ds.find(d => d.id === comparison.pinnedId);
  let hovered, focused, highlighted, suppressed;
  function preview(pinChanged = false) {
    const next = hovered ?? focused ?? pinned;
    if (!pinChanged && next === highlighted) return;
    rowFor.get(highlighted)?.classList.remove("field-highlight");
    highlighted = next;
    rowFor.get(next)?.classList.add("field-highlight");
    highlight(next, Boolean(next && next === pinned));
  }
  function markPinned(dive, active) {
    const row = rowFor.get(dive);
    row.classList.toggle("field-pinned", active);
    row.querySelector(".field-preview-toggle").setAttribute("aria-pressed", String(active));
  }
  for (const d of ds) {
    const row = rows.insertRow();
    rowFor.set(d, row);
    // Scrolling to keyboard focus can move a row under a stationary cursor.
    row.onpointermove = event => {
      if (event.pointerType === "touch" || hovered === d || suppressed === d) return;
      hovered = d;
      preview();
    };
    row.onpointerleave = () => {
      if (suppressed === d) suppressed = null;
      if (hovered === d) { hovered = null; preview(); }
    };
    row.onclick = () => {
      if (pinned) markPinned(pinned, false);
      pinned = pinned === d ? null : d;
      comparison.pinnedId = pinned?.id;
      if (pinned) markPinned(pinned, true);
      // Unpin immediately even if the pointer or keyboard focus stays on this button.
      suppressed = pinned ? null : d;
      hovered = focused = null;
      preview(true);
    };
    const dive = text("th", "", row);
    dive.scope = "row";
    const toggle = text("button", "", dive, "field-preview-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-pressed", "false");
    toggle.onfocus = () => { focused = d; hovered = suppressed = null; preview(); };
    toggle.onblur = () => { focused = null; preview(); };
    text("span", "Pin profile: ", toggle, "visually-hidden");
    text("strong", d.site || "Unknown site", toggle);
    text("span", d.location || "Unknown location", toggle);
    text("small", `#${d.number ?? "—"}`, toggle);
    const inspect = text("button", "Details →", dive, "field-inspect");
    inspect.type = "button";
    inspect.setAttribute("aria-label", `Details for dive #${d.number ?? "—"} · ${name(d)}`);
    inspect.onclick = event => {
      event.stopPropagation();
      select([d], { fitMap: false });
    };
    for (const { key, format } of comparisonMetrics) {
      const cell = row.insertCell(), v = d[key];
      if (!Number.isFinite(v)) {
        text("span", "—", cell).setAttribute("aria-hidden", "true");
        text("span", "Not recorded", cell, "visually-hidden");
        continue;
      }
      const { min, max } = limits.get(key), span = max - min || 1;
      const bar = text("span", "", cell, "field-cell-bar");
      bar.setAttribute("aria-hidden", "true");
      bar.classList.toggle("signed", key === "minTemperature");
      bar.classList.toggle("negative", v < 0);
      bar.classList.toggle("zero", v === 0);
      bar.style.setProperty("--origin", `${-min / span * 100}%`);
      bar.style.setProperty("--start", `${(Math.min(0, v) - min) / span * 100}%`);
      bar.style.setProperty("--length", `${Math.abs(v) / span * 100}%`);
      text("span", format(d), cell);
    }
    const deco = row.insertCell();
    deco.textContent = d.decoDive == null ? "—" : d.decoDive ? "Yes" : "No";
    if (d.decoDive == null) deco.setAttribute("aria-label", "Stop data unavailable");
  }

  function renderRows() {
    hovered = focused = null;
    preview();
    comparisonColumns.forEach(({ key, label }, i) => {
      const th = header.cells[i], button = th.firstChild, active = key === sort.key;
      if (active) th.setAttribute("aria-sort", sort.ascending ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
      button.lastChild.textContent = active ? (sort.ascending ? "↑" : "↓") : "↕";
      const nextAscending = active ? !sort.ascending : key === "site";
      button.setAttribute("aria-label", `${label}: sort ${nextAscending ? "ascending" : "descending"}`);
    });
    const byName = sort.key === "site";
    const ordered = [...ds].sort((a, b) => {
      const x = byName ? a.site || a.location : a[sort.key];
      const y = byName ? b.site || b.location : b[sort.key];
      const hasX = byName ? Boolean(x) : typeof x === "boolean" || Number.isFinite(x);
      const hasY = byName ? Boolean(y) : typeof y === "boolean" || Number.isFinite(y);
      if (hasX !== hasY) return hasX ? -1 : 1;
      if (!hasX) return 0;
      let cmp = byName ? siteOrder.compare(x, y) : x - y;
      if (byName && !cmp) {
        const hasA = Number.isFinite(a.number), hasB = Number.isFinite(b.number);
        if (hasA !== hasB) return hasA ? -1 : 1;
        if (hasA) cmp = a.number - b.number;
      }
      return sort.ascending ? cmp : -cmp;
    });
    const fragment = document.createDocumentFragment();
    for (const d of ordered) fragment.append(rowFor.get(d));
    rows.replaceChildren(fragment);
  }
  if (pinned) markPinned(pinned, true);
  renderRows();
}

function hitFlag(event) {
  if (!event.detail) return event.currentTarget; // Keyboard activation belongs to the focused button.
  const { clientX: x, clientY: y } = event;
  const hits = document.elementsFromPoint(x, y);
  const glyph = hits.find((el) => el.closest(".field-pin svg"));
  if (glyph) return glyph.closest(".field-pin");

  // Where transparent targets overlap, use the nearest actual stem foot, not DOM stacking order.
  let closest = event.currentTarget, distance = Infinity;
  for (const el of hits) {
    if (!el.matches(".field-pin")) continue;
    const r = el.getBoundingClientRect();
    const d = Math.hypot(x - r.left - r.width / 2, y - r.top - r.height / 2);
    if (d < distance) {
      closest = el;
      distance = d;
    }
  }
  return closest;
}

function drawFacts(body, d) {
  const grid = text("div", "", body, "field-facts");
  const computer = [d.computer?.manufacturer, d.computer?.model].filter(Boolean).join(" ");
  const { model, gfLow, gfHigh } = d.decompression ?? {};
  for (const [key, value] of [
    ["Location", d.location || "Unknown"],
    ["Site", d.site || "Unknown"],
    ["Country", d.country],
    ["Dive number", d.number ?? "—"],
    ["Max depth", depth(d)],
    ["Duration", duration(d)],
    ["Min. temperature", temp(d)],
    ["Dive type", d.decoDive === true ? "Decompression" : d.decoDive === false ? "No-decompression" : "Unknown"],
    ["Computer", computer || "Unknown"],
    ["Decompression model", model || "Unknown"],
    ["Gradient factors", `${reading(gfLow)} / ${reading(gfHigh)}`],
    ["Maximum GF99", reading(d.maxGf99, "%")],
    ["Maximum CNS", reading(d.maxCns, "%")],
    ["Region", d.region || "—"],
  ]) text("strong", value, text("div", key, grid));
}

export function createFieldAtlas() {
  const stage = by("stage"),
    picker = by("picker"),
    detail = by("detail");
  const accountDialog = by("account-dialog"),
    settings = by("settings-dialog");
  const picks = new Set(),
    markers = new Map();
  const comparison = { sort: { key: "maxDepth", ascending: false }, pinnedId: undefined };
  let map, chart,
    unavailable = false,
    dives = [],
    matches = [],
    profiles = new Map(),
    locations = new Map(),
    groups = new Map(), allGroups = new Map(), polarSites = false;
  let mapAccount = null, startupTimer;
  let trigger, statistics = false,
    fromPicker = false,
    fitPending = true,
    sessionKey = null;
  function fit(opening = false, selected = false) {
    if (!map || !map.getContainer().clientWidth) return;
    const coords = [...(selected ? allGroups : groups).values()]
      .filter(g => !selected || g.dives.some(d => picks.has(d.id)))
      .map(g => g.coords);
    if (selected && !coords.length) return;
    if (coords.length) {
      const bounds = siteBounds(coords),
        { clientWidth: w, clientHeight: h } = map.getContainer();
      const panel = mobile.matches ? null : !detail.hidden ? detail : !picker.hidden ? picker : null;
      const left = panel ? panel.offsetLeft + panel.offsetWidth + 36 : Math.min(220, w * 0.15);
      const right = panel ? 70 : left;
      if (
        opening &&
        mobile.matches &&
        coords.length > 1 &&
        bounds[1][0] - bounds[0][0] < 180 &&
        diagonalMetres(bounds) < 60000
      ) {
        // Start near the median logged dive on narrow screens; Fit always reveals every site.
        const midLng = (bounds[0][0] + bounds[1][0]) / 2;
        const points = [...groups.values()].flatMap((g) =>
          g.dives.map(() => [
            g.coords[0] + 360 * Math.round((midLng - g.coords[0]) / 360),
            g.coords[1],
          ]),
        );
        const median = (axis) => {
          const values = points.map((p) => p[axis]).sort((a, b) => a - b),
            mid = (values.length - 1) / 2;
          return (values[Math.floor(mid)] + values[Math.ceil(mid)]) / 2;
        };
        map.jumpTo({ center: [median(0), median(1)], zoom: 11 });
      } else if (coords.length === 1) {
        map.easeTo({ center: coords[0], zoom: 11.75, offset: [(left - right) / 2, 0], duration: 0 });
      } else
        map.fitBounds(bounds, {
          padding: {
            left, right,
            top: Math.min(120, h * 0.15),
            bottom: Math.min(120, h * 0.15),
          },
          maxZoom: 11.75,
          duration: 0,
        });
    } else map.jumpTo({ center: [0, 18], zoom: 1 });
    fitPending = false;
  }
  function visibleGroups() {
    if (!map) return [];
    const bounds = map.getBounds();
    return [...groups.values()].filter((g) => inViewport(bounds, g.coords));
  }
  function fitAndEnableDetail() {
    if (fitPending) fit(true);
    if (!fitPending) chart?.enableDetail();
  }
  function summary() {
    const visible = visibleGroups(),
      count = visible.reduce((sum, g) => sum + g.dives.length, 0);
    by("count").textContent = count
      ? `${count} ${count === 1 ? "dive" : "dives"} in view`
      : unavailable
        ? "Map unavailable · Find dives"
        : "No dives in view";
    by("sites").textContent =
      visible.length === 1
        ? visible[0].label
        : visible.length
          ? `${visible.length} mapped sites`
          : "";
    const area = by("area");
    area.disabled = !count;
    area.querySelector("b").textContent = count;
    area.querySelector("span").textContent =
      mobile.matches &&
      count &&
      visible.every((g) => g.dives.every((d) => picks.has(d.id)))
        ? "Deselect visible"
        : "Select visible";
  }
  const toggle = (id) => (picks.has(id) ? picks.delete(id) : picks.add(id));
  function openPicker(origin = by("find")) {
    trigger = origin;
    picker.hidden = false;
    if (mobile.matches) detail.hidden = true;
    else if (!detail.hidden) fromPicker = true;
    resetFilters();
    applyFilters();
    sync();
    by("query").focus();
  }
  function closePicker() {
    picker.hidden = true;
    fromPicker = false;
    resetFilters();
    applyFilters();
    sync();
    (trigger?.isConnected ? trigger : by("find")).focus();
  }
  let listScroll = 0;
  function openDetail(showStats = false) {
    if (!showStats && !picks.size) return;
    statistics = showStats;
    const opening = detail.hidden;
    if (opening) fromPicker = !picker.hidden;
    if (mobile.matches && !picker.hidden) {
      listScroll = by("rows").scrollTop;
      picker.hidden = true;
    }
    detail.hidden = false;
    sync();
    if (opening && !mobile.matches && !showStats && !by("in-view").checked) fit(false, true);
    detail.scrollTop = 0;
    detail.querySelector("h1").focus({ preventScroll: true });
  }
  function closeDetail() {
    detail.hidden = true;
    if (mobile.matches && fromPicker) picker.hidden = false;
    sync();
    if (mobile.matches && fromPicker) by("rows").scrollTop = listScroll;
    (!picker.hidden
      ? by(statistics ? "stats" : "open-detail")
      : picks.size
        ? by("explore")
        : by("find")
    ).focus({ preventScroll: true });
  }
  function paintMarkers() {
    for (const { marker, sites, count } of markers.values()) {
      const el = marker.getElement();
      let selected = 0;
      for (const site of sites) for (const dive of site.dives) if (picks.has(dive.id)) selected++;
      el.classList.toggle("picked", selected > 0);
      el.setAttribute("aria-description", `Select all dives at this flag. ${selected} of ${count} selected.`);
    }
  }
  function activateFlag(event) {
    event.stopPropagation();
    const hit = hitFlag(event), { sites } = markers.get(hit.dataset.flag);
    hit.focus({ preventScroll: true });
    for (const site of sites) for (const dive of site.dives) picks.add(dive.id);
    sync();
  }

  function layoutMarkers() {
    if (!map) return;
    const center = map.getCenter().lng, container = map.getContainer();
    const viewport = [0, 0, container.clientWidth, container.clientHeight];
    const visible = [], outside = [];
    for (const g of groups.values()) {
      const [lng, lat] = g.coords;
      const point = map.project([lng + 360 * Math.round((center - lng) / 360), lat]);
      const flag = { x: point.x, y: point.y, sites: [g], count: g.dives.length };
      (flagInView(flag, viewport) ? visible : outside).push(flag);
    }
    const keep = new Set();
    const focused = markers.get(document.activeElement?.dataset.flag)?.sites[0];
    let focusTarget, changed = false;
    for (const { sites, count } of [...groupFlags(visible), ...outside]) {
      const key = JSON.stringify(sites.map(g => g.key));
      keep.add(key);
      if (markers.has(key)) continue;
      changed = true;
      const combined = sites.length > 1;
      const label = combined ? `${sites.length} sites` : sites[0].label;
      const content = by("flag-template").content.firstElementChild.cloneNode(true);
      content.dataset.flag = key;
      content.classList.toggle("combined", combined);
      const description = `${label}, ${count} ${count === 1 ? "dive" : "dives"}`;
      content.title = `${description} · Select all dives at this flag`;
      content.setAttribute("aria-label", description);
      content.querySelector(".pin-label").textContent = label;
      if (count > 1) {
        const end = sailEnd(count);
        content.querySelector(".flag-sail").setAttribute("d", `M0 -20H${end}l-3 6 3 7H0Z`);
        content.querySelector("text").textContent = count;
      }
      const marker = siteMarker(map, sites[0].coords, content);
      content.onclick = activateFlag;
      markers.set(key, { marker, sites, count });
      if (focused && sites.includes(focused)) focusTarget = content;
    }
    for (const [key, { marker }] of markers) {
      if (keep.has(key)) continue;
      marker.remove();
      markers.delete(key);
    }
    if (changed) paintMarkers();
    focusTarget?.focus({ preventScroll: true });
  }
  function rebuildMarkers() {
    for (const { marker } of markers.values()) marker.remove();
    markers.clear();
    layoutMarkers();
  }
  function resetFilters() {
    by("filters").reset();
    by("filter-toggle").setAttribute("aria-expanded", "false");
    by("options").hidden = true;
  }
  function applyFilters() {
    matches = filterDives(dives, {
      search: by("query").value,
      from: by("from").value,
      to: by("to").value,
      minDepth: by("min-depth").value,
      minDuration: by("min-duration").value,
    });
    if (matches.length === dives.length) {
      if (groups === allGroups) return;
      groups = allGroups;
    } else {
      groups = new Map();
      for (const d of matches) {
        const site = allGroups.get(d.mappingKey);
        if (!site) continue;
        if (!groups.has(site.key)) groups.set(site.key, { ...site, dives: [] });
        groups.get(site.key).dives.push(d);
      }
    }
    rebuildMarkers();
    summary();
  }
  function filtered() {
    const visible = new Set(visibleGroups().map(g => g.key));
    const result = by("in-view").checked
      ? matches.filter(d => visible.has(d.mappingKey)) : matches;
    return { result, visible };
  }
  function rows(container, items, visible) {
    const scroll = container.scrollTop;
    const active = container.contains(document.activeElement)
      ? document.activeElement.dataset.dive
      : null;
    const frag = document.createDocumentFragment();
    for (const d of items) {
      const row = document.createElement("label");
      row.className = "field-row";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.dataset.dive = d.id;
      check.checked = picks.has(d.id);
      check.onchange = () => {
        toggle(d.id);
        sync();
      };
      row.append(check);
      const date = Date.parse(d.dateTime?.slice(0, 10));
      const number = d.number ?? "—";
      text("span", number, row, "field-number");
      text("span", "·", row, "field-separator");
      text("strong", name(d), row);
      text("span", "·", row, "field-separator");
      text("span", Number.isFinite(date) ? monthYear.format(date) : "Undated", row, "field-month");
      const outside = map && locations.has(d.mappingKey) && !visible.has(d.mappingKey);
      row.title = [number, name(d), d.site && d.location, d.country, d.dateTime?.slice(0, 10) || "Undated",
        outside && "Outside map"].filter(value => value || value === 0).join(" · ");
      check.setAttribute("aria-label", row.title);
      frag.append(row);
    }
    if (!items.length)
      text(
        "p",
        dives.length
          ? "No dives match these filters."
          : "No dives in this library.",
        frag,
      );
    container.replaceChildren(frag);
    container.scrollTop = scroll;
    if (active)
      container
        .querySelector(`input[data-dive="${CSS.escape(active)}"]`)
        ?.focus({ preventScroll: true });
  }
  function selectDives(selected, { fitMap = true } = {}) {
    if (!selected.length) return;
    const { result } = filtered();
    const ids = new Set(result.map(d => d.id));
    if (selected.some(d => !ids.has(d.id))) {
      resetFilters();
      applyFilters();
    }
    picks.clear();
    selected.forEach(d => picks.add(d.id));
    if (fitMap) fit(false, true);
    openDetail();
  }
  function renderDetails() {
    const ds = dives.filter((d) => picks.has(d.id)),
      one = ds.length === 1,
      body = by("detail-body");
    body.replaceChildren();
    by("detail-back").textContent = fromPicker ? "‹ Dive list" : "‹ Atlas";
    if (statistics) {
      text("h1", "Library statistics", body).tabIndex = -1;
      const summary = text("p", "", body, "field-stat-key");
      text("span", `${ds.length} selected`, summary);
      text("span", `${dives.length} in library`, summary);
      if (ds.length) {
        const back = text("button", "View selection →", body, "field-link");
        back.onclick = () => openDetail();
      }
      const charts = text("div", "", body, "selection-stats");
      renderSelectionStatistics(charts, ds, { libraryDives: dives, onSelectDives: selectDives });
      return;
    }
    text(
      "h1",
      one
        ? name(ds[0])
        : ds.length > 3
          ? "Selection overview"
          : "Dive comparison",
      body,
    ).tabIndex = -1;
    const date = new Date(ds[0].dateTime);
    text("p", one
      ? `#${ds[0].number ?? "—"} · ${ds[0].dateTime && Number.isFinite(date.getTime()) ? date.toLocaleString() : "Undated"}`
      : `${ds.length} selected dives out of ${dives.length}`, body);
    text("button", "Library statistics →", body, "field-link").onclick = () => openDetail(true);
    text(
      "h2",
      one ? "Depth profile" : ds.length > 3 ? "Depth range" : "Depth profiles",
      body,
    );
    const highlight = drawFieldProfile(text("div", "", body, "field-profile"), ds, profiles);
    text("h2", one ? "Dive facts" : "Side by side", body);
    if (one) drawFacts(body, ds[0]);
    else drawComparison(body, ds, comparison, selectDives, highlight);
  }
  function renderPicker() {
    if (picker.hidden) return;
    const { result, visible } = filtered();
    const sort = by("sort"), direction = by("direction").value;
    const order = sort.value === "dateTime" ? (direction === "desc" ? "Newest first" : "Oldest first")
      : `${sort.selectedOptions[0].text} ${direction === "desc" ? "↓" : "↑"}`;
    by("results-count").textContent = `${result.length} ${result.length === 1 ? "dive" : "dives"} · ${order}`;
    by("select-results").disabled = !result.some((d) => !picks.has(d.id));
    by("clear").hidden = !picks.size;
    by("picked").textContent = `${picks.size} selected`;
    by("open-detail").disabled = !picks.size;
    by("stats").disabled = !dives.length;
    by("in-view").disabled = !map;
    by("filter-toggle").textContent = by("in-view").checked ||
      ["from", "to", "min-depth", "min-duration"].some(id => by(id).value)
      ? "Filter & sort •" : "Filter & sort";
    rows(by("rows"), sortDives(result, sort.value, direction), visible);
  }
  function sync() {
    if (picks.size < 2 || !picks.has(comparison.pinnedId)) comparison.pinnedId = undefined;
    if (!dives.length || (!picks.size && !statistics)) {
      detail.hidden = true;
      by("detail-body").replaceChildren();
    }
    by("find").hidden = !picker.hidden;
    by("explore").hidden = !picks.size || !picker.hidden || !detail.hidden;
    by("explore").querySelector("b").textContent = picks.size;
    stage.inert = mobile.matches && (!picker.hidden || !detail.hidden);
    // The active phone dialog owns the dock so its controls stay in the focus loop.
    const selectorHost = stage.inert ? (detail.hidden ? picker : detail) : lowerTools;
    if (selector.parentElement !== selectorHost) selectorHost.append(selector);
    picker.setAttribute("aria-modal", String(mobile.matches));
    detail.setAttribute("role", mobile.matches ? "dialog" : "complementary");
    detail.setAttribute("aria-modal", String(mobile.matches));
    renderPicker();
    if (!detail.hidden) renderDetails();
    paintMarkers();
    summary();
  }
  function openAccount() {
    accountDialog.showModal();
  }
  by("gate-account").onclick = () => {
    openAccount();
    document.getElementById("invitation-token").focus();
  };
  by("gate-retry").onclick = () => {
    by("gate-title").focus();
    if (!mapAccount) {
      document.getElementById("refresh-cloud").click();
      return;
    }
    removeMap();
    show();
  };
  function settingsPage(about) {
    by("library-settings").hidden = about;
    by("about-page").hidden = !about;
    by("settings-heading").textContent = about ? "About & credits" : "Settings";
    settings.scrollTop = 0;
    by("settings-heading").focus();
  }
  function openSettings() {
    settings.showModal();
    settingsPage(false);
  }
  by("account").onclick = openAccount;
  accountDialog.querySelector("header button").onclick = () =>
    accountDialog.close();
  by("go-account").onclick = openAccount;
  by("settings").onclick = event => {
    event.currentTarget.focus();
    openSettings();
  };
  by("about").onclick = () => settingsPage(true);
  by("settings-back").onclick = () => settingsPage(false);
  settings.querySelector("header button").onclick = () => settings.close();
  for (const [id, dialogId] of [
    ["go-upload", "upload-dialog"],
    ["go-mappings", "locations-dialog"],
    ["go-maintenance", "maintenance-dialog"],
  ]) {
    const dialog = by(dialogId);
    by(id).onclick = event => {
      event.currentTarget.focus();
      dialog.showModal();
      dialog.querySelector("h2").focus();
    };
    dialog.querySelector("[data-dialog-back]").onclick = () => dialog.close();
  }
  by("help").onclick = () => {
    document.getElementById("welcome-dialog").showModal();
  };
  by("find").onclick = () => openPicker();
  by("filters").onsubmit = event => event.preventDefault();
  by("filters").oninput = event => {
    if (event.target === by("sort"))
      by("direction").value = ["dateTime", "number"].includes(event.target.value) ? "desc" : "asc";
    if (!event.target.matches("select, [type=checkbox]")) applyFilters();
    renderPicker();
  };
  by("filter-toggle").onclick = () => {
    by("options").hidden = !by("options").hidden;
    by("filter-toggle").setAttribute("aria-expanded", String(!by("options").hidden));
  };
  by("reset").onclick = () => {
    by("filters").reset();
    applyFilters();
    renderPicker();
  };
  by("stats").onclick = () => openDetail(true);
  picker.querySelector(".field-dismiss").onclick = by("picker-back").onclick =
    closePicker;
  by("area").onclick = () => {
    const ds = visibleGroups().flatMap((g) => g.dives);
    const remove = mobile.matches && ds.every((d) => picks.has(d.id));
    ds.forEach((d) => (remove ? picks.delete(d.id) : picks.add(d.id)));
    if (mobile.matches) sync();
    else if (picker.hidden) openPicker(by("area"));
    else sync();
  };
  by("clear").onclick = () => {
    picks.clear();
    sync();
  };
  by("select-results").onclick = () => {
    filtered().result.forEach((d) => picks.add(d.id));
    sync();
  };
  by("explore").onclick = by("open-detail").onclick = () => openDetail();
  by("detail-back").onclick = detail.querySelector(
    "header button:last-child",
  ).onclick = closeDetail;
  by("plus").onclick = () => map?.zoomIn({ duration: 200 });
  by("minus").onclick = () => map?.zoomOut({ duration: 200 });
  by("fit").onclick = () => fit();
  const locate = by("locate"), locationStatus = by("location-status");
  let locationRequest, locationMarker;
  function endLocationRequest(message = "", announceOnly = false) {
    locationRequest = null;
    locate.removeAttribute("aria-busy");
    locationStatus.classList.toggle("visually-hidden", announceOnly);
    locationStatus.textContent = message;
  }
  function clearLocation(message) {
    endLocationRequest(message);
    locationMarker?.remove();
    locationMarker = null;
  }
  window.addEventListener("pagehide", () => clearLocation());
  locate.onclick = () => {
    if (!map || locationRequest) return;
    if (!navigator.geolocation?.getCurrentPosition) {
      clearLocation("Location is unavailable in this browser.");
      return;
    }
    const request = Symbol();
    locationRequest = request;
    locate.setAttribute("aria-busy", "true");
    locationStatus.classList.remove("visually-hidden");
    locationStatus.textContent = "Finding your location…";
    navigator.geolocation.getCurrentPosition(({ coords: { latitude, longitude } }) => {
      if (locationRequest !== request) return;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
          Math.abs(latitude) > latitudeLimit || Math.abs(longitude) > 180) {
        clearLocation("This position is outside the chart.");
        return;
      }
      const center = [longitude, latitude];
      map.jumpTo({ center, zoom: 6 });
      if (locationMarker) locationMarker.setLngLat(center);
      else {
        const dot = document.createElement("span");
        dot.className = "field-location-dot";
        dot.setAttribute("aria-hidden", "true");
        locationMarker = siteMarker(map, center, dot);
      }
      endLocationRequest("Map centred on your location.", true);
    }, ({ code }) => {
      if (locationRequest !== request) return;
      if (code === 1) clearLocation("Location access denied. Allow location in your browser settings to try again.");
      else if (code === 3) clearLocation("Location request timed out. Try again.");
      else clearLocation("Location unavailable. Try again.");
    }, { timeout: 10000, maximumAge: 0 });
  };
  const layers = by("layers"), options = by("layer-options");
  const selector = layers.parentElement, lowerTools = selector.parentElement;
  new ResizeObserver(() => {
    stage.parentElement.style.setProperty("--dock-height", `${selector.offsetHeight}px`);
  }).observe(selector);
  new ResizeObserver(() => detail.toggleAttribute("data-short", detail.clientHeight < 540)).observe(detail);
  function layerPreference(id, defaultOn = false) {
    // Keep the original browser preference across wreck catalogue editions.
    const key = `diveatlas-layer-${id === "wreck-dives" ? "obstructions" : id}`;
    const override = defaultOn ? "off" : "on";
    let enabled = defaultOn;
    try {
      const saved = localStorage.getItem(key);
      if (saved === override) enabled = !defaultOn;
      else if (saved !== null) console.warn(`Ignoring invalid ${id} layer preference`);
    } catch (error) {
      console.warn(`Cannot read ${id} layer preference`, error);
    }
    return {
      get enabled() { return enabled; },
      set enabled(value) {
        enabled = value;
        try {
          if (value === defaultOn) localStorage.removeItem(key);
          else localStorage.setItem(key, override);
        } catch (error) {
          console.warn(`Cannot save ${id} layer preference`, error);
        }
      },
    };
  }
  for (const id of ["roads", "contours", "hillshading", "extrema", "mountains", "rivers", "ferries", "landmarks", "wreck-dives", "plates", "volcanoes", "earthquakes"]) {
    const control = by(id), preference = layerPreference(id === "roads" ? "terrain-roads" : id, control.defaultChecked);
    control.checked = preference.enabled;
    control.addEventListener("change", () => { preference.enabled = control.checked; });
  }
  const tray = by("layer-tray"), layerGroups = options.querySelectorAll(".field-groups button");
  const groupKey = "diveatlas-last-layer-group";
  let lastGroup = by("colours");
  try {
    const saved = sessionStorage.getItem(groupKey);
    lastGroup = [...layerGroups].find(group => group.id === saved) ?? lastGroup;
  } catch (error) {
    console.warn("Cannot read the last Layers group", error);
  }
  function showGroup(button) {
    for (const group of layerGroups) {
      group.setAttribute("aria-expanded", String(group === button));
      document.getElementById(`${group.id}-options`).hidden = group !== button;
    }
    tray.hidden = !button;
    if (!button) return;
    if (button !== lastGroup) {
      lastGroup = button;
      try {
        sessionStorage.setItem(groupKey, button.id);
      } catch (error) {
        console.warn("Cannot save the last Layers group", error);
      }
    }
    tray.setAttribute("aria-labelledby", button.id);
    tray.scrollTop = 0;
  }
  for (const group of layerGroups) {
    group.onclick = () => showGroup(group.getAttribute("aria-expanded") === "true" ? null : group);
    group.onkeydown = event => {
      if (event.key !== "ArrowUp") return;
      event.preventDefault();
      showGroup(group);
      [...tray.querySelectorAll("input:enabled")].find(el => el.offsetWidth)?.focus();
    };
  }
  by("close-tray").onclick = () => {
    document.getElementById(tray.getAttribute("aria-labelledby")).focus();
    showGroup(null);
  };
  function showLayers(open) {
    options.hidden = !open;
    layers.setAttribute("aria-expanded", String(open));
    layers.title = open ? "Fold layers" : "Layers";
    showGroup(open ? lastGroup : null);
  }
  layers.onclick = () => showLayers(options.hidden);
  function dismissLayers(event) {
    if (!options.hidden && stage.contains(event.target) && !selector.contains(event.target)) showLayers(false);
  }
  document.addEventListener("pointerdown", dismissLayers);
  document.addEventListener("focusin", dismissLayers);
  document.addEventListener("keydown", (event) => {
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      if (!options.hidden) {
        showLayers(false);
        layers.focus();
      } else if (!detail.hidden) closeDetail();
      else if (!picker.hidden) closePicker();
    }
    if (
      event.key === "Tab" &&
      mobile.matches &&
      (!detail.hidden || !picker.hidden)
    ) {
      const root = detail.hidden ? picker : detail;
      const nodes = [
        ...root.querySelectorAll("button:enabled, input:enabled, select:enabled, [tabindex='0']"),
      ].filter((n) => n.getClientRects().length);
      const first = nodes[0],
        last = nodes.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  mobile.addEventListener("change", () => {
    if (!detail.hidden && fromPicker) {
      if (mobile.matches) listScroll = by("rows").scrollTop;
      picker.hidden = mobile.matches;
    }
    sync();
    if (!mobile.matches && !detail.hidden && fromPicker) by("rows").scrollTop = listScroll;
  });
  function cover(title = "Getting things ready", copy = "", action, error = false) {
    stage.setAttribute("data-covered", "");
    stage.toggleAttribute("data-map-error", error);
    by("map").inert = true;
    by("gate").hidden = false;
    by("gate").toggleAttribute("data-working", !action);
    if (by("gate-title").textContent !== title) by("gate-title").textContent = title;
    if (by("gate-copy").textContent !== copy) by("gate-copy").textContent = copy;
    for (const id of ["login", "account", "retry"]) by(`gate-${id}`).hidden = action !== id;
  }
  function removeMap() {
    clearTimeout(startupTimer);
    clearLocation();
    if (map) stage.append(by("reticle"));
    const previous = map;
    map = chart = null;
    for (const { marker } of markers.values()) marker.remove();
    markers.clear();
    previous?.remove();
    by("map").replaceChildren();
    by("reticle").hidden = by("chart-warning").hidden = true;
    by("sounding").textContent = "";
    by("chart-status").textContent = "No centre reading yet.";
    fitPending = true;
    unavailable = false;
    showLayers(false);
  }
  function updateStatus(cloud) {
    const account = cloud.mapAccountId;
    if (mapAccount !== account) {
      removeMap();
      picker.hidden = detail.hidden = true;
      stage.inert = false;
      mapAccount = account;
    }
    if (!account) {
      const { status } = cloud.session;
      if (cloud.busy || cloud.signingOut) cover();
      else if (status === "unauthenticated") cover("Sign in to DiveAtlas", "Use your invited Microsoft account to open the map and your dive library.", "login");
      else if (["uninvited", "denied"].includes(status)) cover("An invitation is required", "Redeem a token from the owner to open the depth chart.", "account");
      else if (!navigator.onLine) cover("Map unavailable offline", "Connect and verify an approved account on this device first.", "retry");
      else cover("Map access unavailable", "We couldn't verify access to this chart. Check your connection and try again.", "retry");
    } else if (!map && !unavailable) show();
    const notice = by("notice");
    notice.hidden = false;
    notice.onclick = openAccount;
    if (!account || (cloud.busy && !cloud.online)) {
      notice.hidden = true;
    } else if (!cloud.online && cloud.revision !== null) {
      notice.textContent = "Offline library · Read only";
    } else if (!dives.length) {
      notice.textContent = "Your library is empty · Add dives in Settings";
      notice.onclick = () => openSettings();
    } else if (polarSites) {
      notice.textContent = "Sites beyond 85.05° N/S · Use Find";
      notice.onclick = () => openPicker();
    } else if (!allGroups.size) {
      notice.textContent = "No mapped sites · Find dives or add coordinates";
      notice.onclick = () => openPicker();
    } else notice.hidden = true;
    if (map) fitAndEnableDetail();
  }
  function show() {
    if (!mapAccount) return;
    if (!map && !unavailable) {
      cover();
      try {
        map = chartMap(by("map"));
      } catch (error) {
        unavailable = true;
        console.warn("Field Atlas WebGL initialization failed", error);
        const message = "WebGL 2 chart unavailable on this device. Use Find dives to explore your logbook.";
        cover("Map unavailable", message, "retry", true);
        by("chart-status").textContent = message;
        sync();
        return;
      }
      const opening = map;
      // Keep the centre cross behind the location dot and the sounding below it.
      map.getCanvasContainer().append(by("reticle"));
      map.on("movestart", () => endLocationRequest());
      const initialView = result => {
        if (map !== opening) return;
        clearTimeout(startupTimer);
        if (result === "slow") {
          cover("Still loading the chart", "This area is taking longer than usual. Keep waiting or try again.", "retry", true);
        } else if (result === "failed") {
          cover(navigator.onLine ? "Depth chart unavailable" : "No saved chart for this view",
            navigator.onLine ? "The first depth tiles couldn't be loaded. Try again or use Find dives." :
              "Reconnect to load this area. Your saved logbook is still available.", "retry", true);
        } else {
          const returnFocus = by("gate").contains(document.activeElement);
          by("gate").hidden = true;
          by("gate").removeAttribute("data-working");
          by("map").inert = false;
          stage.removeAttribute("data-covered");
          stage.removeAttribute("data-map-error");
          if (returnFocus) map.getCanvas().focus({ preventScroll: true });
        }
      };
      startupTimer = setTimeout(() => initialView("slow"), 45000);
      chart = attachChart(map, by("chart-status"), { deferDetail: true, onInitialView: initialView });
      function zoomButtons() {
        by("plus").disabled = map.getZoom() >= map.getMaxZoom();
        by("minus").disabled = map.getZoom() <= map.getMinZoom();
      }
      map.on("zoom", zoomButtons);
      zoomButtons();
      map.on("moveend", () => { layoutMarkers(); summary(); renderPicker(); });
      map.on("touchstart", event => {
        // Repeated flag taps select dives; they aren't a map double-tap.
        const touch = event.originalEvent;
        if (touch.touches.length === 1 && touch.target.closest(".field-pin"))
          event.preventDefault();
      });
      rebuildMarkers();
    }
    map?.resize();
    if (map) fitAndEnableDetail();
    sync();
  }
  return {
    updateStatus,
    startupFailed(message) {
      if (!by("gate").hasAttribute("data-working")) return false;
      clearTimeout(startupTimer);
      cover("DiveAtlas could not start", message, "retry");
      return true;
    },
    updateCountries(mappings) {
      locations = new Map(mappings.map(m => [m.key, m]));
      for (const d of dives) d.country = locations.get(d.mappingKey)?.country || "Not mapped";
      if (by("query").value) applyFilters();
      renderPicker();
      if (!detail.hidden) renderDetails();
    },
    update(records, mappings, profileRecords, cloud) {
      const hadSites = allGroups.size > 0;
      if (sessionKey !== cloud.epoch) {
        sessionKey = cloud.epoch;
        clearLocation();
        picks.clear();
        picker.hidden = true;
        detail.hidden = true;
        resetFilters();
        statistics = fromPicker = false;
        by("picked").textContent = "";
        by("results-count").textContent = "";
        by("rows").replaceChildren();
        by("detail-body").replaceChildren();
        fitPending = true;
      }
      locations = new Map(mappings.map((m) => [m.key, m]));
      profiles = new Map(profileRecords.map(p => [p.diveId, p]));
      dives = records.map(d => ({ ...d, decoDive: deriveDecoDive(profiles.get(d.id)), country: locations.has(d.mappingKey)
        ? locations.get(d.mappingKey).country || "Checking country…" : "Not mapped" }));
      allGroups = new Map();
      polarSites = false;
      for (const d of dives) {
        const loc = locations.get(d.mappingKey);
        if (!loc) continue;
        if (Math.abs(loc.latitude) > latitudeLimit) {
          polarSites = true;
          continue;
        }
        if (!allGroups.has(loc.key))
          allGroups.set(loc.key, {
            key: loc.key,
            label: loc.site || name(d),
            coords: [loc.longitude, loc.latitude],
            dives: [],
          });
        allGroups.get(loc.key).dives.push(d);
      }
      const ids = new Set(dives.map((d) => d.id));
      for (const id of picks) if (!ids.has(id)) picks.delete(id);
      if (hadSites !== (allGroups.size > 0)) fitPending = true;
      applyFilters();
      updateStatus(cloud);
      sync();
    },
  };
}
