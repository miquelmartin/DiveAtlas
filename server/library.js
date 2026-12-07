import { validateBackup } from "../src/backup.js";
import { APP_VERSION, BACKUP_FORMAT, BACKUP_VERSION } from "../src/config.js";
import { canonicalizeLibraryIdentities, mappingKey, stableDiveId } from "../src/utils.js";

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function emptyBackup() {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: APP_VERSION,
    createdAt: new Date().toISOString(),
    data: { dives: [], profiles: [], mappings: [], imports: [], settings: [] },
  };
}

export function normalizeBackup(backup) {
  try {
    const data = validateBackup(backup);
    for (const name of ["dives", "profiles", "mappings", "imports", "settings"]) {
      if ((data[name] ?? []).some((record) => !record || typeof record !== "object" || Array.isArray(record))) {
        throw new Error(`${name} contains an invalid record`);
      }
    }
    if (new Set(data.imports.map((record) => record.sourceHash)).size !== data.imports.length) {
      throw new Error("Import source hashes are duplicated");
    }
    if (data.imports.some((record) => record.recordId !== `source:${record.sourceHash}`)) {
      throw new Error("Import records must be keyed by their source hash");
    }
    const settings = data.settings ?? [];
    if (new Set(settings.map((record) => record.key)).size !== settings.length) {
      throw new Error("Setting keys are duplicated");
    }
    if (data.mappings.some((record) => record.key !== mappingKey(record.location, record.site))) {
      throw new Error("Mapping keys do not match location and site");
    }
    // Normalized conflict records already carry their migration history. Re-running
    // migration on every write would append the same issue to settings repeatedly.
    const alreadyNormalized = data.dives.every((dive) => {
      const base = stableDiveId(dive);
      return dive.id === base || (dive.id.startsWith(`${base}|conflict-`) &&
        /^[0-9a-f]{16}$/.test(dive.id.slice(base.length + "|conflict-".length)));
    });
    if (alreadyNormalized) return { ...backup, data: { ...data, settings } };
    const canonical = canonicalizeLibraryIdentities(data);
    // Migration can collapse exact duplicates, but must never lose a distinct profile.
    validateBackup({ ...backup, data: canonical });
    const { identityIssues: _issues, ...normalized } = canonical;
    return { ...backup, data: normalized };
  } catch (error) {
    throw new HttpError(400, "invalid_backup", error.message);
  }
}
