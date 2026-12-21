import {
  clearLibrary,
  getAll,
} from "./db.js";
import { createBackup, restoreBackup } from "./backup.js";
import { CloudLibrary } from "./cloud-library.js";
import { publicChartCache } from "./public-chart-cache.js";
import { importSources, prepareCoordinates } from "./importer.js";
import { createFieldAtlas } from "./field-atlas.js";
import { downloadJson, formatBytes } from "./utils.js";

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
  cancelled: false,
  diveImporting: false,
  coordinateImporting: false,
  accountEpoch: 0,
};

let libraryRefresh, renderedSnapshot, renderedEpoch;
const cloud = new CloudLibrary({ onChange: () => {
  renderAccount();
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
    "welcome-dialog",
    "close-welcome",
    "accept-welcome",
  ].map((id) => [id, document.getElementById(id)]),
);

const fieldAtlas = createFieldAtlas();

function selectedRadio(name) {
  return document.querySelector(`input[name="${name}"]:checked`).value;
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
  if (cloud.revision !== null) document.getElementById("workspace").setAttribute("aria-busy", "false");
  elements["dive-count"].textContent = cloud.revision === null ? "—" : dives.length;
  elements["mapping-count"].textContent = cloud.revision === null ? "—" : mappings.length;
  renderLocations();
  if (mappings.some(mapping => !mapping.country)) {
    const { enrichMappingCountry } = await import("./country.js");
    if (cloud.epoch !== epoch || cloud.backup !== snapshot) return;
    state.mappings = state.mappings.map(enrichMappingCountry);
    fieldAtlas.updateCountries(state.mappings);
  }
  await updateStorageStatus();
}

function showCloudError(error) {
  elements["cloud-status"].textContent = error.message;
}

function renderAccount() {
  if (state.accountEpoch !== cloud.epoch) {
    state.accountEpoch = cloud.epoch;
    state.cancelled = true;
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
  window.addEventListener("offline", () => {
    renderAccount();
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
    });
  });
  ["close-welcome", "accept-welcome"].forEach((id) => {
    elements[id].addEventListener("click", () => elements["welcome-dialog"].close());
  });
  elements["welcome-dialog"].addEventListener("click", (event) => {
    if (event.target === elements["welcome-dialog"]) elements["welcome-dialog"].close();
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
}

async function start() {
  registerEvents();
  const refreshing = cloud.refresh({ fromDevice: true });
  await refreshing;
  await libraryRefresh;
  document.getElementById("workspace").setAttribute("aria-busy", "false");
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
