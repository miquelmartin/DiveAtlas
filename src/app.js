import {
  clearLibrary,
  getAll,
} from "./db.js";
import { createBackup, restoreBackup } from "./backup.js";
import { CloudLibrary } from "./cloud-library.js";
import { publicChartCache } from "./public-chart-cache.js";
import { importSources, prepareCoordinates } from "./importer.js";
import { renderProfileChart } from "./profile-chart.js";
import { renderSelectionStatistics } from "./statistics-chart.js";
import { createFieldAtlas } from "./field-atlas.js";
import { downloadJson, formatBytes } from "./utils.js";
import {
  filterDives,
  filterDivesToBounds,
  sortDives,
} from "./view-model.js";

// Text inputs match :focus-visible even after a tap. Only keyboard navigation
// should bring back the keyboard cue; typing in a clicked search box shouldn't.
window.addEventListener("pointerdown", () => {
  document.documentElement.setAttribute("data-pointer-focus", "");
}, true);
window.addEventListener("keydown", (event) => {
  if (["Tab", "Enter", "Escape", "Home", "End", "PageUp", "PageDown"].includes(event.key) ||
      event.key.startsWith("Arrow") || (event.key === " " && event.target.matches?.(
        'button, [role="button"], summary, select, input:is([type="checkbox"], [type="radio"], [type="file"])',
      ))) {
    document.documentElement.removeAttribute("data-pointer-focus");
  }
}, true);

const state = {
  dives: [],
  mappings: [],
  selectedViewDives: new Set(),
  mapBounds: null,
  showOutsideMap: false,
  cancelled: false,
  diveImporting: false,
  coordinateImporting: false,
  profileRenderVersion: 0,
  dateValues: [],
  sortField: "number",
  sortDirection: "desc",
  accountEpoch: 0,
};

let dashboardMap, dashboardAccount, libraryRefresh, renderedSnapshot, renderedEpoch, dashboardNeedsRefresh = false;
const cloud = new CloudLibrary({ onChange: () => {
  renderAccount();
  syncDashboardMap();
  libraryRefresh = refreshLibrary();
  void libraryRefresh.catch(showCloudError);
} });

const elements = Object.fromEntries(
  [
    "account-status",
    "cloud-status",
    "sign-in",
    "sign-out",
    "refresh-cloud",
    "redeem-invitation",
    "invitation-token",
    "owner-access",
    "access-users",
    "create-invitation",
    "created-invitation",
    "legacy-migration",
    "download-legacy",
    "import-availability",
    "field-import-availability",
    "locations-availability",
    "mapping-list",
    "mapping-status",
    "add-locations",
    "dive-files",
    "dive-drop-zone",
    "dive-selection-status",
    "cancel-dive-import",
    "dive-progress-wrap",
    "dive-import-progress",
    "dive-import-status",
    "dive-import-count",
    "dive-import-results",
    "coordinate-file",
    "coordinate-drop-zone",
    "coordinate-selection-status",
    "coordinate-import-results",
    "dive-count",
    "mapping-count",
    "mapping-search",
    "mapping-empty",
    "storage-usage",
    "persistence-status",
    "request-persistence",
    "clear-public-chart",
    "public-chart-status",
    "download-backup",
    "backup-file",
    "restore-backup",
    "backup-status",
    "clear-all-data",
    "view-search",
    "min-depth",
    "min-duration",
    "date-range-start",
    "date-range-end",
    "date-range-track",
    "date-range-label",
    "clear-filters",
    "show-outside-map",
    "select-map-dives",
    "select-list-dives",
    "clear-view-dives",
    "view-result-count",
    "view-dive-list",
    "dive-detail",
    "selection-stats",
    "selection-empty",
    "profile-chart",
    "map",
    "app-menu-button",
    "app-menu-panel",
    "welcome-dialog",
    "close-welcome",
    "accept-welcome",
    "open-welcome-screenshot",
    "welcome-screenshot-dialog",
    "close-welcome-screenshot",
  ].map((id) => [id, document.getElementById(id)]),
);

const fieldAtlas = createFieldAtlas(setWorkspace);

function selectedRadio(name) {
  return document.querySelector(`input[name="${name}"]:checked`).value;
}

function setAppMenuOpen(open, { focusButton = false } = {}) {
  elements["app-menu-panel"].hidden = !open;
  elements["app-menu-button"].setAttribute("aria-expanded", String(open));
  elements["app-menu-button"].setAttribute("aria-label", open ? "Close menu" : "Open menu");
  if (!open && focusButton) elements["app-menu-button"].focus();
}

function setWorkspace(name) {
  document.body.classList.toggle("field-home", name === "atlas");
  document.querySelectorAll(".workspace").forEach((workspace) => {
    workspace.hidden = workspace.id !== `${name}-workspace`;
  });
  document.querySelectorAll("[data-workspace]").forEach((button) => {
    const selected = button.dataset.workspace === name;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-pressed", selected);
  });
  document.getElementById("workspace").setAttribute("aria-busy", "false");
  if (name === "atlas") fieldAtlas.show();
  else fieldAtlas.hide();
  if (name === "view") setTimeout(() => globalThis.dispatchEvent(new Event("resize")), 0);
  if (name === "view") syncDashboardMap();
  if (name === "view") refreshVisibleDashboard();
}

function refreshVisibleDashboard() {
  // Apply the final library once the dashboard is visible, rather than refitting
  // its marker clusters behind a modal while sites are being added or moved.
  if (!dashboardNeedsRefresh || !dashboardMap || document.getElementById("view-workspace").hidden ||
      document.getElementById("field-settings-dialog").open) return;
  dashboardNeedsRefresh = false;
  renderView({ fitMap: true });
}

function syncDashboardMap() {
  // Leaflet's satellite/street layers have no offline tile store.
  const account = navigator.onLine && cloud.mapAccountId;
  if (dashboardMap && dashboardAccount !== account) {
    dashboardMap.destroyMap();
    dashboardMap = null;
    state.mapBounds = null;
  }
  if (!account) {
    elements.map.textContent = navigator.onLine ? "Map locked. Verify an invited account in Settings." : "Dashboard tiles require a connection.";
  } else if (!dashboardMap && !document.getElementById("view-workspace").hidden) {
    void openDashboardMap(account).catch(error => {
      elements.map.textContent = `Dashboard map unavailable: ${error.message}`;
      renderView({ updateMap: false });
    });
  }
}

async function openDashboardMap(account) {
  const module = await import("./map.js");
  if (dashboardMap || !navigator.onLine || cloud.mapAccountId !== account || document.getElementById("view-workspace").hidden) return;
  elements.map.replaceChildren();
  module.initializeMap(elements.map, {
    onBoundsChange: (bounds) => void handleMapBoundsChange(bounds),
    onMarkerSelect: (ids) => void toggleViewDives(ids),
  });
  dashboardMap = module;
  dashboardAccount = account;
  state.mapBounds = null;
  dashboardNeedsRefresh = false;
  renderView({ fitMap: true });
}

function mappingLookup() {
  return new Map(state.mappings.map((mapping) => [mapping.key, mapping]));
}

function appendResult(list, type, filename, message) {
  const item = document.createElement("li");
  item.className = type;
  const name = document.createElement("strong");
  name.textContent = filename;
  item.append(name, document.createTextNode(` — ${message}`));
  list.append(item);
}

function renderImportResults(target, results) {
  target.replaceChildren();
  const summary = document.createElement("p");
  const failures = results.filter((result) => result.type === "error").length;
  summary.textContent = `${results.length} file(s) processed${failures ? ` · ${failures} failed` : ""}.`;
  const list = document.createElement("ul");
  list.className = "result-list";
  results.forEach((result) => {
    const disposition = result.type === "error" ? "Failed" : result.disposition;
    appendResult(list, result.type, result.filename, disposition ? `${disposition}: ${result.message}` : result.message);
    result.issues.forEach((issue) => appendResult(list, "warning", result.filename, issue));
  });
  target.append(summary, list);
}

function diveSelectionText(files, rejected = 0) {
  if (!files.length) {
    return rejected
      ? `${rejected} file(s) ignored. Dive files must end in .uddf.`
      : "No dive files selected.";
  }
  const visibleNames = files.slice(0, 3).map((file) => file.name).join(", ");
  const additional = files.length > 3 ? ` and ${files.length - 3} more` : "";
  const ignored = rejected ? ` · ${rejected} non-UDDF file(s) ignored` : "";
  return `${files.length} dive file${files.length === 1 ? "" : "s"} selected: ${visibleNames}${additional}${ignored}`;
}

function importUnavailableReason() {
  if (!navigator.onLine) return "Offline. Reconnect and refresh your cloud library to import files.";
  if (state.diveImporting || state.coordinateImporting) return "An import is in progress. Wait for it to finish before choosing more files.";
  if (cloud.busy && cloud.online) return "A library change is in progress. Wait for it to finish before importing.";
  return cloud.writable ? "" : cloud.message || "Imports require a connected private library.";
}

function updateImportAvailability() {
  const reason = importUnavailableReason();
  for (const id of ["field-import-availability", "import-availability", "locations-availability"]) {
    elements[id].textContent = reason;
    elements[id].hidden = !reason;
  }
  for (const id of ["dive-files", "coordinate-file", "add-locations"]) {
    elements[id].disabled = Boolean(reason);
  }
  for (const button of elements["mapping-list"].querySelectorAll("button")) button.disabled = Boolean(reason);
}

function reportImportOutcome(status, message) {
  elements[status].textContent = message;
  cloud.message = message;
  elements["cloud-status"].textContent = message;
}

function registerDropZone(zone, onFiles) {
  ["dragenter", "dragover"].forEach((eventName) =>
    zone.addEventListener(eventName, (event) => {
      event.preventDefault();
      zone.classList.add("is-dragging");
    }),
  );
  ["dragleave", "drop"].forEach((eventName) =>
    zone.addEventListener(eventName, (event) => {
      event.preventDefault();
      zone.classList.remove("is-dragging");
    }),
  );
  zone.addEventListener("drop", (event) => onFiles(event.dataTransfer.files));
}

async function handleDiveImport(selection) {
  if (importUnavailableReason()) return updateImportAvailability();
  const files = selection.filter((file) => file.name.toLowerCase().endsWith(".uddf"));
  elements["dive-selection-status"].textContent = diveSelectionText(files, selection.length - files.length);
  const accountEpoch = cloud.epoch;
  elements["dive-import-results"].replaceChildren();
  if (!files.length) {
    elements["dive-progress-wrap"].hidden = true;
    return;
  }
  state.cancelled = false;
  state.diveImporting = true;
  updateClearAllDataButton();
  elements["cancel-dive-import"].disabled = false;
  elements["cancel-dive-import"].hidden = false;
  elements["dive-progress-wrap"].hidden = false;
  elements["dive-import-status"].textContent = "Preparing dive import…";
  elements["dive-import-count"].textContent = `0 / ${files.length}`;
  const bar = elements["dive-import-progress"];
  bar.hidden = true;
  let processed;
  try {
    await cloud.mutate(async (databasePromise, archive) => {
      processed = await importSources(files, {
        databasePromise,
        archive,
        isCancelled: () => state.cancelled || cloud.epoch !== accountEpoch,
        onProgress: (index, name, status = {}) => {
          if (cloud.epoch !== accountEpoch) return;
          bar.hidden = !name || Boolean(status.archived);
          if (!bar.hidden) {
            bar.max = files[index].size || 1;
            bar.value = 0;
          }
          elements["dive-import-count"].textContent = name
            ? `${Math.min(index + 1, files.length)} / ${files.length}`
            : `${index} / ${files.length}`;
          elements["dive-import-status"].textContent = name
            ? status.archived ? `Original archived. Parsing ${name}…` : `Uploading ${name}…`
            : status.cancelled
              ? "Parsing cancelled; saving completed files..."
              : "Parsing complete; saving to cloud...";
        },
      });
      return processed;
    }, { archiveSources: true, onUploadProgress: (file, loaded) => {
      if (cloud.epoch !== accountEpoch) return;
      bar.value = loaded;
      elements["dive-import-status"].textContent = loaded < file.size
        ? `Uploading ${file.name} · ${formatBytes(loaded)} of ${formatBytes(file.size)}`
        : `Transfer complete. Waiting for archive confirmation for ${file.name}…`;
    } });
    if (cloud.epoch !== accountEpoch) return;
    reportImportOutcome("dive-import-status", processed.cancelled ? "Dive import cancelled; review the completed files below."
      : processed.results.some((item) => item.type === "error") ? "Dive import finished with errors; review the file results."
        : processed.results.every(item => item.disposition === "Duplicate") ? "Duplicates skipped. No dives added."
        : "Dive import saved to your cloud library.");
    renderImportResults(elements["dive-import-results"], processed.results);
  } catch (error) {
    if (cloud.epoch === accountEpoch) {
      elements["dive-import-status"].textContent = "Dive import not confirmed";
      elements["dive-import-results"].textContent = `Normalized library save not confirmed: ${error.message}`;
      if (processed) {
        const list = document.createElement("ul");
        processed.results.forEach((result) => appendResult(list, "warning", result.filename,
          result.archived && result.type !== "error" ? "Original archived; normalized save not confirmed." : result.message));
        elements["dive-import-results"].append(list);
      }
    }
  } finally {
    state.diveImporting = false;
    updateClearAllDataButton();
    updateImportAvailability();
    elements["cancel-dive-import"].disabled = true;
    elements["cancel-dive-import"].hidden = true;
    bar.hidden = true;
  }
}

async function handleCoordinateImport(selection) {
  if (importUnavailableReason()) return updateImportAvailability();
  const file = selection.find((item) => item.name.toLowerCase().endsWith(".csv"));
  const accountEpoch = cloud.epoch;
  elements["coordinate-import-results"].replaceChildren();
  elements["mapping-status"].textContent = "";
  if (!file) {
    elements["coordinate-selection-status"].textContent = selection.length
      ? `${selection.length} file(s) ignored. Coordinate files must end in .csv.`
      : "No coordinate file selected.";
    return;
  }
  state.coordinateImporting = true;
  updateClearAllDataButton();
  elements["coordinate-selection-status"].textContent = `Importing ${file.name}…`;
  try {
    const { result, changed } = await cloud.changeMappings(async current => {
      const plan = await prepareCoordinates(file, current);
      if (plan.upsert.length && cloud.epoch === accountEpoch) {
        elements["coordinate-selection-status"].textContent = "Saving coordinate import to cloud…";
      }
      return plan;
    });
    if (cloud.epoch !== accountEpoch) return;
    reportImportOutcome("coordinate-selection-status", result.type === "error"
      ? `Could not import ${file.name}.`
      : !result.mappingCount ? `No valid coordinates to import from ${file.name}.`
        : !changed ? `${file.name}: no coordinate changes to save.`
          : `${file.name}: coordinate import saved to your cloud library.`);
    renderImportResults(elements["coordinate-import-results"], [result]);
    if (selection.length > 1) elements["coordinate-import-results"].append(`${selection.length - 1} additional file(s) ignored.`);
  } catch (error) {
    if (cloud.epoch === accountEpoch) {
      elements["coordinate-selection-status"].textContent = `Save not confirmed for ${file.name}.`;
      elements["coordinate-import-results"].textContent = error.message;
    }
  } finally {
    state.coordinateImporting = false;
    updateClearAllDataButton();
    updateImportAvailability();
  }
}

function dateRangeFilters() {
  if (state.dateValues.length < 2) return { from: "", to: "" };
  const start = Number(elements["date-range-start"].value);
  const end = Number(elements["date-range-end"].value);
  const max = state.dateValues.length - 1;
  return {
    from: start > 0 ? state.dateValues[start] : "",
    to: end < max ? state.dateValues[end] : "",
  };
}

function currentViewDives() {
  const dates = dateRangeFilters();
  return filterDives(state.dives, {
    ...dates,
    search: elements["view-search"].value,
    minDepth: elements["min-depth"].value,
    minDuration: elements["min-duration"].value,
  });
}

function selectedDateExtent() {
  if (!state.dateValues.length) return { from: "", to: "" };
  return {
    from: state.dateValues[Number(elements["date-range-start"].value)] ?? "",
    to: state.dateValues[Number(elements["date-range-end"].value)] ?? "",
  };
}

function renderSelectionStats() {
  const dives = state.dives.filter((dive) => state.selectedViewDives.has(dive.id));
  setSelectionPaneEmpty(dives.length === 0);
  if (!state.dives.length) {
    elements["selection-stats"].replaceChildren();
    return;
  }
  renderSelectionStatistics(elements["selection-stats"], dives, {
    ...selectedDateExtent(),
    libraryDives: state.dives,
    onSelectDives: (selectedDives, { fitMap = true } = {}) => {
      void selectViewDives(selectedDives.map((dive) => dive.id), {
        fitMap,
        updateMap: true,
      });
    },
  });
}

function setSelectionPaneEmpty(empty) {
  elements["selection-empty"].hidden = !empty;
  ["profile-chart", "dive-detail"].forEach((id) => {
    elements[id].hidden = empty;
  });
  elements["selection-stats"].hidden = state.dives.length === 0;
}

async function renderSelectedDiveDetails() {
  const renderVersion = ++state.profileRenderVersion;
  const dives = state.dives.filter((dive) => state.selectedViewDives.has(dive.id));
  if (!dives.length) {
    setSelectionPaneEmpty(true);
    elements["dive-detail"].replaceChildren();
    elements["profile-chart"].replaceChildren();
    return;
  }
  setSelectionPaneEmpty(false);
  const locationSummary = dives.length === 1 ? document.createElement("p") : null;
  if (locationSummary) {
    locationSummary.className = "selected-dive-location";
    locationSummary.textContent = `${dives[0].site}, ${dives[0].location}`;
  }
  const selectionSummary = document.createElement("p");
  selectionSummary.className = "selection-count-summary";
  const selectedCount = document.createElement("span");
  selectedCount.className = "selection-count selection-count-series";
  const selectedKey = document.createElement("span");
  selectedKey.className = "selection-count-key";
  selectedKey.setAttribute("aria-hidden", "true");
  selectedCount.append(
    document.createTextNode(
      `${dives.length} dive${dives.length === 1 ? "" : "s"} selected`,
    ),
    selectedKey,
  );
  const libraryCount = document.createElement("span");
  libraryCount.className = "library-count selection-count-series";
  const libraryKey = document.createElement("span");
  libraryKey.className = "selection-count-key";
  libraryKey.setAttribute("aria-hidden", "true");
  libraryCount.append(
    document.createTextNode(
      `out of ${state.dives.length}`,
    ),
    libraryKey,
  );
  selectionSummary.append(
    selectedCount,
    document.createTextNode(" "),
    libraryCount,
  );
  const detailsElement = dives.length === 1 ? document.createElement("dl") : null;
  if (dives.length === 1) {
    const dive = dives[0];
    const details = [
      ["Dive", dive.number ?? "—"],
      ["Date", dive.dateTime ? new Date(dive.dateTime).toLocaleString() : "Unknown"],
      ["Maximum depth", Number.isFinite(dive.maxDepth) ? `${dive.maxDepth.toFixed(1)} m` : "—"],
      ["Duration", Number.isFinite(dive.durationSeconds) ? `${Math.round(dive.durationSeconds / 60)} min` : "—"],
      [
        "Dive type",
        dive.decoDive === true
          ? "Decompression"
          : dive.decoDive === false
            ? "No-decompression"
            : "Unknown",
      ],
      ["Computer", [dive.computer.manufacturer, dive.computer.model].filter(Boolean).join(" ") || "Unknown"],
      ["Decompression", dive.decompression.model || "Unknown"],
      ["Gradient factors", Number.isFinite(dive.decompression.gfLow) ? `${dive.decompression.gfLow}/${dive.decompression.gfHigh}` : "—"],
    ];
    details.forEach(([term, value]) => {
      const wrapper = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = term;
      dd.textContent = value;
      wrapper.append(dt, dd);
      detailsElement.append(wrapper);
    });
  }
  elements["dive-detail"].replaceChildren(
    ...[locationSummary, selectionSummary, detailsElement].filter(Boolean),
  );
  const profiles = await Promise.all(
    dives.map(async (dive) => ({
      label: `Dive ${dive.number ?? "—"} · ${dive.site}`,
      number: dive.number,
      location: dive.location,
      site: dive.site,
      samples: cloud.backup.data.profiles.find((profile) => profile.diveId === dive.id)?.samples ?? [],
    })),
  );
  if (renderVersion !== state.profileRenderVersion) return;
  renderProfileChart(elements["profile-chart"], profiles);
}

async function toggleViewDives(ids) {
  const allSelected = ids.every((id) => state.selectedViewDives.has(id));
  ids.forEach((id) =>
    allSelected ? state.selectedViewDives.delete(id) : state.selectedViewDives.add(id),
  );
  await renderSelectedDiveDetails();
  renderView({ updateMap: false });
}

async function selectViewDives(
  ids,
  { fitMap = false, updateMap = fitMap } = {},
) {
  state.selectedViewDives = new Set(ids);
  if (fitMap) state.mapBounds = null;
  renderView({
    updateMap,
    fitMap,
    mapFitDiveIds: updateMap ? state.selectedViewDives : null,
  });
  await renderSelectedDiveDetails();
}

function currentMapDives() {
  const lookup = mappingLookup();
  const mappedDives = currentViewDives().filter((dive) => lookup.has(dive.mappingKey));
  return filterDivesToBounds(mappedDives, lookup, state.mapBounds);
}

function currentListDives() {
  const baseDives = currentViewDives();
  return state.showOutsideMap
    ? baseDives
    : filterDivesToBounds(baseDives, mappingLookup(), state.mapBounds);
}

async function handleMapBoundsChange(bounds) {
  state.mapBounds = bounds;
  const mapDives = currentMapDives();
  const autoSelect = state.selectedViewDives.size === 0 && mapDives.length > 0 && mapDives.length <= 5;
  if (autoSelect) {
    state.selectedViewDives = new Set(mapDives.map((dive) => dive.id));
  }
  renderView({ updateMap: false });
  if (autoSelect) await renderSelectedDiveDetails();
}

function renderView({ updateMap = true, fitMap = false, mapFitDiveIds = null } = {}) {
  const baseDives = currentViewDives();
  const lookup = mappingLookup();
  const divesInMap = filterDivesToBounds(baseDives, lookup, state.mapBounds);
  const showOutside = state.showOutsideMap;
  const dives = showOutside ? baseDives : divesInMap;
  const divesInMapIds = new Set(divesInMap.map((dive) => dive.id));
  const outsideCount = baseDives.length - divesInMap.length;
  elements["view-result-count"].textContent = state.mapBounds
    ? `${divesInMap.length} of ${baseDives.length} dives in map view${
        showOutside ? " · showing all" : ""
      }`
    : outsideCount
      ? `${divesInMap.length} of ${baseDives.length} mapped dives${
          showOutside ? " · showing all" : ""
        }`
      : `${dives.length} dive${dives.length === 1 ? "" : "s"}`;
  elements["show-outside-map"].disabled = outsideCount === 0;
  elements["show-outside-map"].checked = showOutside;
  const mapDiveCount = currentMapDives().length;
  elements["select-map-dives"].disabled = mapDiveCount === 0;
  elements["select-map-dives"].textContent = `Select ${mapDiveCount} dive${
    mapDiveCount === 1 ? "" : "s"
  } in map`;
  elements["select-list-dives"].disabled = dives.length === 0;
  elements["clear-view-dives"].disabled = state.selectedViewDives.size === 0;
  renderSelectionStats();
  elements["view-dive-list"].replaceChildren();
  const diveRows = dives.map((dive) => ({
    ...dive,
    country: lookup.get(dive.mappingKey)?.country ?? "Unmapped",
  }));
  sortDives(diveRows, state.sortField, state.sortDirection).forEach((dive) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dive-row";
    const outsideMap = showOutside && !divesInMapIds.has(dive.id);
    button.classList.toggle("is-outside-map", outsideMap);
    const selected = state.selectedViewDives.has(dive.id);
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", selected);
    button.setAttribute(
      "aria-label",
      `Dive ${dive.number ?? "unknown"}, ${dive.location}, ${dive.site}${
        outsideMap ? ", outside the current map view" : ""
      }`,
    );
    const values = [
      ["dive-cell dive-number", dive.number ?? "—"],
      ["dive-cell", dive.site],
      ["dive-cell", dive.location],
      ["dive-cell dive-country", dive.country],
    ];
    values.forEach(([className, value]) => {
      const item = document.createElement("span");
      item.className = className;
      item.textContent = value;
      item.title = String(value);
      button.append(item);
    });
    const stats = document.createElement("span");
    stats.className = "dive-stats";
    const depth = Number.isFinite(dive.maxDepth) ? `${dive.maxDepth.toFixed(1)} m` : "—";
    const duration = Number.isFinite(dive.durationSeconds)
      ? `${Math.round(dive.durationSeconds / 60)} min`
      : "—";
    stats.textContent = `${
      dive.dateTime?.slice(0, 10) || "Unknown date"
    } · ${depth} · ${duration}`;
    if (outsideMap) {
      const outsideLabel = document.createElement("span");
      outsideLabel.className = "outside-map-label";
      outsideLabel.textContent = "Outside map";
      stats.append(outsideLabel);
    }
    button.append(stats);
    button.addEventListener("click", () => void toggleViewDives([dive.id]));
    elements["view-dive-list"].append(button);
  });
  if (!dives.length) {
    const message = document.createElement("p");
    message.textContent = "No dives match these filters.";
    elements["view-dive-list"].append(message);
  }
  const groups = new Map();
  baseDives.forEach((dive) => {
    const mapping = lookup.get(dive.mappingKey);
    if (!mapping) return;
    if (!groups.has(mapping.key)) groups.set(mapping.key, { mapping, dives: [] });
    groups.get(mapping.key).dives.push(dive);
  });
  if (updateMap) {
    dashboardMap?.renderMap([...groups.values()], {
      fit: fitMap,
      fitDiveIds: mapFitDiveIds,
      selectedDiveIds: state.selectedViewDives,
    });
  } else {
    dashboardMap?.updateMapSelection(state.selectedViewDives);
  }
  document.querySelectorAll("[data-sort]").forEach((button) => {
    const active = button.dataset.sort === state.sortField;
    button.textContent = `${button.dataset.label}${active ? (state.sortDirection === "asc" ? " ↑" : " ↓") : ""}`;
    if (active) button.dataset.direction = state.sortDirection;
    else delete button.dataset.direction;
  });
}

function configureDateRange() {
  state.dateValues = [
    ...new Set(state.dives.map((dive) => dive.dateTime?.slice(0, 10)).filter(Boolean)),
  ].sort();
  const max = Math.max(0, state.dateValues.length - 1);
  ["date-range-start", "date-range-end"].forEach((id) => {
    elements[id].max = max;
    elements[id].disabled = state.dateValues.length < 2;
  });
  elements["date-range-start"].value = 0;
  elements["date-range-end"].value = max;
  updateDateRangeLabel();
}

function updateDateRangeLabel() {
  if (!state.dateValues.length) {
    elements["date-range-label"].value = "No dated dives";
    return;
  }
  const start = state.dateValues[Number(elements["date-range-start"].value)];
  const end = state.dateValues[Number(elements["date-range-end"].value)];
  elements["date-range-label"].value = start === end ? start : `${start} – ${end}`;
  const max = state.dateValues.length - 1;
  const startPercent = max > 0 ? (Number(elements["date-range-start"].value) / max) * 100 : 0;
  const endPercent = max > 0 ? (Number(elements["date-range-end"].value) / max) * 100 : 100;
  elements["date-range-track"].style.setProperty("--range-start", `${startPercent}%`);
  elements["date-range-track"].style.setProperty("--range-end", `${endPercent}%`);
}

function updateClearAllDataButton() {
  elements["clear-all-data"].disabled = Boolean(importUnavailableReason());
}

function renderLocations() {
  if (!document.getElementById("field-locations-dialog").open) return;
  const query = elements["mapping-search"].value.trim().toLowerCase();
  const list = elements["mapping-list"];
  list.replaceChildren();
  for (const mapping of state.mappings) {
    if (!`${mapping.location} ${mapping.site} ${mapping.country}`.toLowerCase().includes(query)) continue;
    const row = document.createElement("li"), description = document.createElement("div");
    const site = document.createElement("strong"), location = document.createElement("span"), coordinates = document.createElement("small");
    site.textContent = mapping.site;
    location.textContent = [mapping.location, mapping.country].filter(Boolean).join(" · ");
    coordinates.textContent = `${mapping.latitude.toFixed(5)}, ${mapping.longitude.toFixed(5)}`;
    description.append(site, location, coordinates);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Remove";
    button.setAttribute("aria-label", `Remove ${mapping.site} in ${mapping.location}`);
    button.disabled = Boolean(importUnavailableReason());
    button.onclick = async () => {
      if (importUnavailableReason() || !confirm(`Remove coordinates for ${mapping.site} in ${mapping.location}? Your dives will be kept.`)) return;
      const epoch = cloud.epoch;
      try {
        await cloud.changeMappings(() => ({ upsert: [], remove: [mapping.key] }));
        if (epoch === cloud.epoch) elements["mapping-status"].textContent = `Removed ${mapping.site}. Your dives are unchanged.`;
      } catch (error) {
        if (epoch === cloud.epoch) elements["mapping-status"].textContent = `Removal not confirmed: ${error.message}`;
      } finally {
        const dialog = document.getElementById("field-locations-dialog");
        if (dialog.open && [dialog, document.body].includes(document.activeElement)) {
          elements["mapping-search"].focus();
        }
      }
    };
    row.append(description, button);
    list.append(row);
  }
  elements["mapping-empty"].hidden = Boolean(list.childElementCount);
  elements["mapping-empty"].textContent = cloud.revision === null ? "Library not available." : query ? "No matching sites." : "No saved locations.";
}

async function updateStorageStatus() {
  if (!navigator.storage) {
    elements["storage-usage"].textContent = "Not reported by this browser";
    elements["persistence-status"].textContent = "Not supported";
    elements["request-persistence"].disabled = true;
    return;
  }
  const estimate = await navigator.storage.estimate();
  elements["storage-usage"].textContent = `${formatBytes(estimate.usage)} of ${formatBytes(estimate.quota)}`;
  elements["persistence-status"].textContent = (await navigator.storage.persisted())
    ? "Persistent"
    : "Best effort";
}

async function refreshLibrary() {
  const snapshot = cloud.backup, epoch = cloud.epoch;
  if (renderedSnapshot === snapshot && renderedEpoch === epoch) {
    fieldAtlas.updateStatus(cloud);
    return;
  }
  renderedSnapshot = snapshot;
  renderedEpoch = epoch;
  const { dives, mappings } = snapshot.data;
  state.dives = [...dives];
  state.mappings = [...mappings];
  state.dives.sort((a, b) => (b.dateTime || "").localeCompare(a.dateTime || ""));
  state.mappings.sort((a, b) =>
    `${a.location}\u001f${a.site}`.localeCompare(`${b.location}\u001f${b.site}`),
  );
  fieldAtlas.update(state.dives, state.mappings, cloud.backup.data.profiles, cloud);
  if (cloud.revision !== null && document.getElementById("workspace").getAttribute("aria-busy") === "true" &&
      document.body.classList.contains("field-home")) setWorkspace("atlas");
  elements["dive-count"].textContent = cloud.revision === null ? "—" : dives.length;
  elements["mapping-count"].textContent = cloud.revision === null ? "—" : mappings.length;
  renderLocations();
  if (mappings.some(mapping => !mapping.country)) {
    const { enrichMappingCountry } = await import("./country.js");
    if (cloud.epoch !== epoch || cloud.backup !== snapshot) return;
    state.mappings = state.mappings.map(enrichMappingCountry);
  }
  const diveIds = new Set(state.dives.map((dive) => dive.id));
  state.selectedViewDives = new Set(
    [...state.selectedViewDives].filter((id) => diveIds.has(id)),
  );
  state.mapBounds = null;
  configureDateRange();
  if (dashboardMap && !dives.length) {
    // Drop private rows and markers immediately on sign-out, even behind Settings.
    dashboardNeedsRefresh = false;
    renderView({ fitMap: false });
  } else {
    dashboardNeedsRefresh = true;
    refreshVisibleDashboard();
  }
  await renderSelectedDiveDetails();
  await updateStorageStatus();
}

function showCloudError(error) {
  elements["cloud-status"].textContent = error.message;
}

function renderAccount() {
  if (state.accountEpoch !== cloud.epoch) {
    state.accountEpoch = cloud.epoch;
    state.cancelled = true;
    state.selectedViewDives.clear();
    elements["backup-file"].value = "";
    elements["invitation-token"].value = "";
    elements["dive-import-results"].replaceChildren();
    elements["coordinate-import-results"].replaceChildren();
    elements["mapping-list"].replaceChildren();
    elements["mapping-search"].value = "";
    elements["mapping-status"].textContent = "";
    elements["backup-status"].textContent = "";
    elements["dive-progress-wrap"].hidden = true;
    elements["dive-import-status"].textContent = "";
    elements["dive-import-count"].textContent = "";
    elements["dive-selection-status"].textContent = diveSelectionText([]);
    elements["coordinate-selection-status"].textContent = "No coordinate file selected.";
  }
  const { status, user } = cloud.session;
  elements["account-status"].textContent = user
    ? `${user.name} - ${status === "access_unavailable" ? "signed in; library access unavailable" : status}`
    : status === "unauthenticated" ? "Not signed in" : cloud.busy ? "" : "Microsoft identity not verified";
  elements["cloud-status"].textContent = cloud.busy && (state.diveImporting || state.coordinateImporting)
    ? "Import in progress…" : cloud.message;
  elements["sign-in"].hidden = Boolean(user) || (cloud.busy && status === "unverified");
  elements["sign-out"].hidden = !user && !cloud.revision;
  elements["redeem-invitation"].hidden = !["uninvited", "denied"].includes(status);
  elements["owner-access"].hidden = status !== "owner" || !cloud.online;
  if (elements["owner-access"].hidden) {
    elements["access-users"].replaceChildren();
    elements["created-invitation"].textContent = "";
  }
  updateImportAvailability();
  elements["backup-file"].disabled = !navigator.onLine || !cloud.writable;
  elements["restore-backup"].disabled = elements["backup-file"].disabled || !elements["backup-file"].files.length;
  elements["download-backup"].disabled = cloud.revision === null;
  elements["refresh-cloud"].disabled = cloud.busy;
  updateClearAllDataButton();
}

async function renderAccessUsers() {
  const epoch = cloud.epoch;
  const userId = cloud.session.user?.id;
  const data = await cloud.request("/api/admin/access");
  if (cloud.epoch !== epoch || cloud.session.user?.id !== userId || cloud.session.status !== "owner" || !cloud.online) return;
  elements["access-users"].replaceChildren();
  for (const user of data.users) {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${user.name} - ${user.status}`;
    row.append(label);
    if (user.status !== "owner") {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Revoke access";
      button.addEventListener("click", () => void (async () => {
        await cloud.access("/api/admin/access", { userId: user.id, status: "denied" });
        await renderAccessUsers();
      })().catch(showCloudError));
      row.append(button);
    }
    elements["access-users"].append(row);
  }
}

function registerEvents() {
  document.getElementById("field-settings-dialog").addEventListener("close", refreshVisibleDashboard);
  window.addEventListener("offline", () => {
    renderAccount();
    syncDashboardMap();
    fieldAtlas.updateStatus(cloud);
  });
  window.addEventListener("online", () => {
    if (!cloud.busy && !cloud.signingOut) void cloud.refresh().catch(showCloudError);
  });
  document.getElementById("field-locations-dialog").addEventListener("toggle", renderLocations);
  elements["mapping-search"].addEventListener("input", renderLocations);
  elements["add-locations"].onclick = () => {
    const panel = document.getElementById("location-import");
    panel.hidden = !panel.hidden;
    elements["add-locations"].setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) elements["coordinate-file"].focus();
  };
  document.getElementById("dashboard-settings").onclick = () => {
    setAppMenuOpen(false, { focusButton: true });
    fieldAtlas.openSettings();
  };
  elements["sign-out"].addEventListener("click", () => void cloud.signOut().catch(showCloudError));
  elements["refresh-cloud"].addEventListener("click", () => void (async () => {
    await cloud.refresh();
    if (cloud.session.status === "owner" && cloud.online) await renderAccessUsers();
  })().catch(showCloudError));
  elements["redeem-invitation"].addEventListener("submit", (event) => {
    event.preventDefault();
    void (async () => {
      await cloud.access("/api/access/redeem", { token: elements["invitation-token"].value.trim() });
      elements["invitation-token"].value = "";
      await cloud.refresh();
    })().catch(showCloudError);
  });
  elements["create-invitation"].addEventListener("click", () => void (async () => {
    const invitation = await cloud.access("/api/admin/invitations", {});
    elements["created-invitation"].textContent = `Share this single-use token privately: ${invitation.token} (expires ${invitation.expiresAt}).`;
  })().catch(showCloudError));
  const updateThemeButtons = (preference) => {
    document.querySelectorAll("[data-theme-choice]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.themeChoice === preference));
    });
  };
  updateThemeButtons(globalThis.diveAtlasTheme?.preference ?? "system");
  document.querySelectorAll("[data-theme-choice]").forEach((button) => {
    button.addEventListener("click", () => {
      globalThis.diveAtlasTheme?.set(button.dataset.themeChoice);
      updateThemeButtons(button.dataset.themeChoice);
      setAppMenuOpen(false, { focusButton: true });
    });
  });
  document.querySelectorAll("[data-workspace]").forEach((button) => {
    button.addEventListener("click", () => {
      setWorkspace(button.dataset.workspace);
      setAppMenuOpen(false, { focusButton: true });
    });
  });
  elements["app-menu-button"].addEventListener("click", () => {
    setAppMenuOpen(elements["app-menu-panel"].hidden);
  });
  document.addEventListener("click", (event) => {
    if (
      elements["app-menu-panel"].hidden ||
      event.target.closest(".app-menu")
    ) {
      return;
    }
    setAppMenuOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || elements["app-menu-panel"].hidden) return;
    setAppMenuOpen(false, { focusButton: true });
  });
  ["close-welcome", "accept-welcome"].forEach((id) => {
    elements[id].addEventListener("click", () => elements["welcome-dialog"].close());
  });
  elements["welcome-dialog"].addEventListener("click", (event) => {
    if (event.target === elements["welcome-dialog"]) elements["welcome-dialog"].close();
  });
  elements["open-welcome-screenshot"].addEventListener("click", () => {
    elements["welcome-screenshot-dialog"].showModal();
  });
  elements["close-welcome-screenshot"].addEventListener("click", () => {
    elements["welcome-screenshot-dialog"].close();
  });
  elements["welcome-screenshot-dialog"].addEventListener("click", (event) => {
    if (event.target === elements["welcome-screenshot-dialog"]) {
      elements["welcome-screenshot-dialog"].close();
    }
  });
  for (const [input, zone, importFiles] of [
    ["dive-files", "dive-drop-zone", handleDiveImport],
    ["coordinate-file", "coordinate-drop-zone", handleCoordinateImport],
  ]) {
    elements[input].addEventListener("change", (event) => {
      const files = [...event.target.files];
      event.target.value = "";
      void importFiles(files);
    });
    registerDropZone(elements[zone], (files) => void importFiles([...files]));
  }
  elements["cancel-dive-import"].addEventListener("click", () => {
    state.cancelled = true;
    elements["dive-import-status"].textContent = "Cancelling after current file…";
  });
  elements["clear-all-data"].addEventListener("click", async () => {
    if (
      !confirm(
        "Delete all original UDDF files, dives, profiles, mappings, import history, and settings from your cloud library on every device?",
      )
    ) {
      return;
    }
    try {
      await cloud.mutate((database) => clearLibrary(database), { clearSources: true });
      state.selectedViewDives.clear();
      elements["backup-status"].textContent = "Cloud library cleared.";
    } catch (error) { elements["backup-status"].textContent = error.message; }
  });
  elements["request-persistence"].addEventListener("click", async () => {
    const granted = await navigator.storage.persist();
    elements["persistence-status"].textContent = granted ? "Persistent" : "Best effort";
  });
  elements["clear-public-chart"].addEventListener("click", async () => {
    const button = elements["clear-public-chart"];
    button.disabled = true;
    try {
      await publicChartCache.clear();
      elements["public-chart-status"].textContent = "Saved map tiles cleared on this device. Your library is unchanged.";
    } catch (error) {
      elements["public-chart-status"].textContent = `Could not clear saved map tiles: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  });
  elements["download-backup"].addEventListener("click", async () => {
    const backup = { ...cloud.backup, createdAt: new Date().toISOString() };
    downloadJson(`diveatlas-backup-${new Date().toISOString().slice(0, 10)}.json`, backup);
  });
  elements["download-legacy"].addEventListener("click", () => void (async () => {
    const backup = await createBackup();
    downloadJson(`diveatlas-legacy-backup-${new Date().toISOString().slice(0, 10)}.json`, backup);
  })().catch(showCloudError));
  elements["backup-file"].addEventListener("change", () => {
    renderAccount();
  });
  elements["restore-backup"].addEventListener("click", async () => {
    const file = elements["backup-file"].files[0];
    const mode = selectedRadio("restore-mode");
    if (mode === "replace" && !confirm("Replace your entire cloud library on every device with this backup?")) return;
    try {
      const backup = JSON.parse(await file.text());
      const result = await cloud.mutate((database) => restoreBackup(backup, mode, database));
      elements["backup-status"].textContent = `${result.addedDives} dive(s) and ${result.addedMappings} mapping(s) restored${
        result.conflicts.length ? `; ${result.conflicts.length} conflict(s) retained` : ""
      }.`;
      await refreshLibrary();
    } catch (error) {
      elements["backup-status"].textContent = error instanceof Error ? error.message : String(error);
    }
  });
  ["view-search", "min-depth", "min-duration"].forEach((id) =>
    elements[id].addEventListener("input", () => renderView()),
  );
  const updateDateFilter = (changed) => {
    let start = Number(elements["date-range-start"].value);
    let end = Number(elements["date-range-end"].value);
    if (start > end) {
      if (changed === "date-range-start") end = start;
      else start = end;
      elements["date-range-start"].value = start;
      elements["date-range-end"].value = end;
    }
    updateDateRangeLabel();
    renderView();
  };
  ["date-range-start", "date-range-end"].forEach((id) =>
    elements[id].addEventListener("input", () => updateDateFilter(id)),
  );
  document.querySelectorAll("[data-sort]").forEach((button) =>
    button.addEventListener("click", () => {
      const field = button.dataset.sort;
      if (state.sortField === field) {
        state.sortDirection = state.sortDirection === "asc" ? "desc" : "asc";
      } else {
        state.sortField = field;
        state.sortDirection = field === "number" ? "desc" : "asc";
      }
      renderView({ updateMap: false });
    }),
  );
  elements["clear-filters"].addEventListener("click", () => {
    elements["view-search"].value = "";
    elements["min-depth"].value = "0";
    elements["min-duration"].value = "0";
    elements["date-range-start"].value = 0;
    elements["date-range-end"].value = Math.max(0, state.dateValues.length - 1);
    updateDateRangeLabel();
    state.mapBounds = null;
    state.showOutsideMap = false;
    renderView({ fitMap: true });
  });
  elements["show-outside-map"].addEventListener("change", (event) => {
    state.showOutsideMap = event.currentTarget.checked;
    renderView({ updateMap: false });
  });
  elements["select-map-dives"].addEventListener("click", async () => {
    const ids = currentMapDives().map((dive) => dive.id);
    state.selectedViewDives = new Set(ids);
    renderView({ updateMap: false });
    await renderSelectedDiveDetails();
  });
  elements["select-list-dives"].addEventListener("click", async () => {
    const ids = currentListDives().map((dive) => dive.id);
    state.selectedViewDives = new Set(ids);
    renderView({ updateMap: false });
    await renderSelectedDiveDetails();
  });
  elements["clear-view-dives"].addEventListener("click", async () => {
    state.selectedViewDives.clear();
    renderView({ updateMap: false });
    await renderSelectedDiveDetails();
  });
}

async function start() {
  registerEvents();
  const refreshing = cloud.refresh({ fromDevice: true });
  await refreshing;
  await libraryRefresh;
  if (document.body.classList.contains("field-home") && document.getElementById("workspace").getAttribute("aria-busy") === "true") setWorkspace("atlas");
  if (cloud.session.status === "owner" && cloud.online) {
    void renderAccessUsers().catch(showCloudError);
  }
  const [legacy, legacyMappings] = await Promise.all([getAll("dives"), getAll("mappings")]);
  elements["legacy-migration"].hidden = !legacy.length && !legacyMappings.length;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(new URL("../sw.js", import.meta.url));
  }
}

start().catch((error) => {
  const notice = document.getElementById("field-notice");
  document.getElementById("workspace").setAttribute("aria-busy", "false");
  if (fieldAtlas.startupFailed(error.message)) return;
  notice.hidden = false;
  notice.textContent = `DiveAtlas could not finish starting: ${error.message} · Account`;
  notice.onclick = () => document.getElementById("field-account-dialog").showModal();
});
