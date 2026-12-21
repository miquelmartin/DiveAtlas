import {
  applyMappings,
  hasSourceHash,
  importDiveSource,
  openDatabase,
  planMappings,
} from "./db.js";
import { parseCoordinateCsv, parseUddf } from "./parser.js";
import { DIVE_IMPORT_VERSION } from "./config.js";
import {
  mappingKey,
  normalizedDivePayload,
  sha256Text,
  stableStringify,
} from "./utils.js";

export class ImportWorkerClient {
  constructor() {
    this.sequence = 0;
    this.pending = new Map();
    this.worker =
      typeof Worker === "undefined"
        ? null
        : new Worker(new URL("./import-worker.js", import.meta.url), { type: "module" });
    this.worker?.addEventListener("message", (event) => {
      const request = this.pending.get(event.data.id);
      if (!request) return;
      this.pending.delete(event.data.id);
      event.data.ok ? request.resolve(event.data.result) : request.reject(new Error(event.data.error));
    });
  }

  async process(file, operation) {
    const buffer = await file.arrayBuffer();
    if (!this.worker) {
      const text = new TextDecoder().decode(buffer);
      const digest = await crypto.subtle.digest("SHA-256", buffer);
      const sourceHash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      return operation === "csv"
        ? { sourceHash, parsed: parseCoordinateCsv(text, file.name) }
        : { sourceHash, text };
    }
    const id = ++this.sequence;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.worker.postMessage({ id, operation, buffer, name: file.name }, [buffer]);
    return promise;
  }
}

async function importDiveFile({ sourceHash, text }, filename, database) {
  if (await hasSourceHash(sourceHash, database)) {
    return { type: "warning", disposition: "Duplicate", filename, message: "Exact source already imported; skipped", issues: [], status: "duplicate" };
  }
  const conflicts = [];
  const candidates = new Map();
  const blocked = new Set();
  let repeated = 0;
  for (const parsed of parseUddf(text, filename)) {
    parsed.dive.mappingKey = mappingKey(parsed.dive.location, parsed.dive.site);
    parsed.dive.contentHash = await sha256Text(stableStringify(normalizedDivePayload(parsed.dive, parsed.profile)));
    const id = parsed.dive.id;
    if (blocked.has(id)) continue;
    const prior = candidates.get(id);
    if (!prior) {
      candidates.set(id, parsed);
    } else if (prior.dive.contentHash === parsed.dive.contentHash) {
      repeated += 1;
    } else {
      candidates.delete(id);
      blocked.add(id);
      conflicts.push(`Source contains multiple dives with identity ${id} but different content; all colliding entries were skipped`);
    }
  }
  const stored = await importDiveSource([...candidates.values()], sourceHash, filename, conflicts.length > 0, database);
  const duplicates = repeated + stored.duplicates;
  conflicts.push(...stored.conflicts);
  return {
    type: conflicts.length || duplicates ? "warning" : "success",
    disposition: conflicts.length ? "Conflict" : !stored.added && !stored.enriched && duplicates ? "Duplicate" : "Completed",
    filename,
    message: `${stored.added} dive(s) imported${
      stored.enriched ? `; ${stored.enriched} stored dive(s) enriched` : ""
    }${duplicates ? `; ${duplicates} normalized duplicate(s) skipped` : ""}${conflicts.length ? `; ${conflicts.length} conflict(s)` : ""}`,
    issues: conflicts,
    status: conflicts.length ? "conflict" : "parsed",
  };
}

async function enrichCoordinates(parsed) {
  const { enrichMappingCountry } = await import("./country.js");
  return parsed.mappings.map(enrichMappingCountry);
}

function coordinateResult(file, parsed, applied) {
  const issueCount = parsed.issues.length + applied.conflicts.length;
  return {
    type: issueCount ? "warning" : "success",
    mappingCount: parsed.mappings.length,
    filename: file.name,
    message: `${applied.added} mapping(s) added${
      applied.updated ? `; ${applied.updated} existing mapping(s) updated` : ""
    }${
      issueCount ? `; ${issueCount} duplicate, replaced, or invalid row(s) reported` : ""
    }`,
    issues: [
      ...parsed.issues.map((issue) => `Line ${issue.line}: ${issue.message}`),
      ...applied.conflicts.map((issue) => issue.message),
    ],
  };
}

export async function prepareCoordinates(file, current) {
  const worker = new ImportWorkerClient();
  try {
    const { parsed } = await worker.process(file, "csv");
    const plan = planMappings(current, await enrichCoordinates(parsed));
    return { upsert: plan.upsert, remove: [], result: coordinateResult(file, parsed, plan) };
  } catch (error) {
    return { upsert: [], remove: [], result: {
      type: "error", filename: file.name, message: error.message, issues: [],
    } };
  } finally {
    worker.worker?.terminate();
  }
}

export async function importSources(
  files,
  {
    mappingMode = "merge",
    databasePromise = openDatabase(),
    workerClient = new ImportWorkerClient(),
    onProgress = () => {},
    isCancelled = () => false,
    archive,
    yieldToMain = () => new Promise((resolve) => setTimeout(resolve, 0)),
  } = {},
) {
  const results = [];
  let replaceApplied = false;
  let processedCount = 0;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    if (isCancelled()) break;
    onProgress(index, file.name);
    const csv = file.name.toLowerCase().endsWith(".csv");
    let archivedHash;
    let parseStatus = "processing_failed";
    try {
      if (!csv && archive) {
        archivedHash = await archive.upload(file);
        onProgress(index, file.name, { archived: true });
      }
      const processed = await workerClient.process(file, csv ? "csv" : "uddf");
      if (archivedHash && archivedHash !== processed.sourceHash) throw new Error("Original and parsed file hashes differ");
      if (csv) {
        const mode = mappingMode === "replace" && !replaceApplied ? "replace" : "merge";
        const applied = await applyMappings(await enrichCoordinates(processed.parsed), mode, databasePromise);
        results.push(coordinateResult(file, processed.parsed, applied));
        replaceApplied ||= mode === "replace";
      } else {
        const { status, ...result } = await importDiveFile(processed, file.name, databasePromise);
        parseStatus = status;
        results.push(result);
      }
    } catch (error) {
      if (error.code === "no_dives") parseStatus = "no_dives";
      results.push({
        type: "error",
        filename: file.name,
        message: error instanceof Error ? error.message : String(error),
        issues: [],
      });
    }
    if (!csv && archive) {
      const result = results.at(-1);
      result.archived = Boolean(archivedHash);
      result.message = archivedHash
        ? `Original archived. ${result.message}`
        : `Upload not confirmed; file was not parsed. ${result.message}`;
      if (archivedHash) {
        try {
          await archive.record({ filename: file.name, sourceHash: archivedHash, status: parseStatus, importVersion: DIVE_IMPORT_VERSION });
        } catch (error) {
          if (result.type === "success") result.type = "warning";
          result.issues.push(`Original retained; processing status update not confirmed: ${error.message}`);
        }
      }
    }
    processedCount += 1;
    await yieldToMain();
  }
  const cancelled = processedCount < files.length && isCancelled();
  onProgress(processedCount, "", { cancelled });
  return { results, processedCount, totalCount: files.length, cancelled };
}
