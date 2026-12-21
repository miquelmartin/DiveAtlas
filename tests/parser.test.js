import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCoordinateCsv, parseUddf } from "../src/parser.js";
import {
  mappingKey,
  normalizedDivePayload,
  normalizeKey,
  stableDiveId,
  stableStringify,
} from "../src/utils.js";

const fixture = (name) =>
  readFile(join(process.cwd(), "tests", "fixtures", name), "utf8");
const sample = (name) => readFile(join(process.cwd(), "samples", name), "utf8");

describe("UDDF parser", () => {
  it("parses representative Shearwater metadata and profile fields", async () => {
    const [{ dive, profile }] = parseUddf(
      await fixture("representative.uddf"),
      "representative.uddf",
    );
    expect(dive.id).toBe(
      "meta|42|2025-06-15t09%3a30%3a00.000z|example%20island%2c%20test%20region|blue%20wall",
    );
    expect(dive.number).toBe(42);
    expect(dive.location).toBe("Example Island, Test Region");
    expect(dive.site).toBe("Blue Wall");
    expect(dive.computer.model).toBe("Perdix 2");
    expect(dive.decompression).toMatchObject({ model: "buehlmann", gfLow: 40, gfHigh: 85 });
    expect(dive.maxDepth).toBe(24.2);
    expect(dive.durationSeconds).toBe(180);
    expect(dive.decoDive).toBe(false);
    expect(profile.samples).toHaveLength(4);
    expect(profile.samples[0].temperature).toBeCloseTo(20);
    expect(profile.samples[2].nodeco).toBe(0);
    expect(profile.samples[1]).toMatchObject({ gf99: 35, cns: 2, ppo2: 1.1 });
  });

  it("parses the sanitized public sample dives and matching coordinates", async () => {
    const bajon = parseUddf(await sample("bajon-del-rio.uddf"), "bajon-del-rio.uddf")[0];
    const thistlegorm = parseUddf(
      await sample("ss-thistlegorm.uddf"),
      "ss-thistlegorm.uddf",
    )[0];
    const coordinates = parseCoordinateCsv(await sample("locations.csv"), "locations.csv");

    expect(bajon.dive).toMatchObject({
      location: "Fuerteventura, Corralejo",
      site: "Bajon del Rio",
      durationSeconds: 2880,
      maxDepth: 27.8,
      sampleCount: 6,
    });
    expect(thistlegorm.dive).toMatchObject({
      location: "Egypt, Red Sea",
      site: "SS Thistlegorm wreck",
      durationSeconds: 3000,
      maxDepth: 30.2,
      sampleCount: 6,
    });
    expect(coordinates.headers).toEqual(["Location", "Site", "Latitude", "Longitude"]);
    expect(coordinates.issues).toEqual([]);
    expect(coordinates.mappings.map(({ location, site }) => ({ location, site }))).toEqual([
      { location: "Fuerteventura, Corralejo", site: "Bajon del Rio" },
      { location: "Egypt, Red Sea", site: "SS Thistlegorm wreck" },
    ]);
  });

  it("rejects malformed and unsupported documents with actionable errors", async () => {
    const malformed = await fixture("malformed.uddf");
    expect(() => parseUddf(malformed, "bad.uddf")).toThrow(
      "bad.uddf: malformed XML",
    );
    expect(() =>
      parseUddf('<uddf version="2.2"><profiledata/></uddf>', "old.uddf"),
    ).toThrow("unsupported UDDF version");
  });

  it("does not turn missing waypoint values into zero-valued samples", async () => {
    const invalidWaypoint = (await fixture("representative.uddf"))
      .replace("<divetime>0</divetime><depth>0</depth>", "<divetime></divetime><depth></depth>")
      .replace("<divetime>60</divetime><depth>12.5</depth>", "<temperature>290</temperature>");
    const [{ profile }] = parseUddf(invalidWaypoint, "missing-values.uddf");
    expect(profile.samples).toHaveLength(2);
    expect(profile.samples[0].time).toBe(120);
  });

  it("imports dive metadata when no profile samples are present", async () => {
    const metadataOnly = (await fixture("representative.uddf")).replace(
      /        <samples>[\s\S]*?        <\/samples>\r?\n/,
      "",
    );
    const [{ dive, profile }] = parseUddf(metadataOnly, "metadata-only.uddf");
    expect(dive).toMatchObject({
      number: 42,
      location: "Example Island, Test Region",
      site: "Blue Wall",
      maxDepth: null,
      durationSeconds: 180,
      sampleCount: 0,
      decoDive: null,
    });
    expect(profile.samples).toEqual([]);
  });

  it("does not infer a mandatory stop from missing or zero NDL", async () => {
    const source = await fixture("representative.uddf");
    const missing = source.replaceAll(/<nodecotime>[^<]+<\/nodecotime>/g, "");
    const explicitDeco = source.replace(
      "<depth>24.2</depth>",
      "<depth>24.2</depth><nodecotime>0</nodecotime>",
    );
    const missingRecord = parseUddf(missing)[0];
    const explicitRecord = parseUddf(explicitDeco)[0];
    expect(missingRecord.dive.decoDive).toBe(false);
    expect(explicitRecord.dive.decoDive).toBe(false);
    expect(stableStringify(normalizedDivePayload(missingRecord.dive, missingRecord.profile))).not
      .toBe(stableStringify(normalizedDivePayload(explicitRecord.dive, explicitRecord.profile)));
  });

  it("keeps only the deepest positive mandatory decodepth at each waypoint, even with zero duration", async () => {
    const source = (await fixture("representative.uddf"))
      .replace("<depth>12.5</depth>", `<depth>12.5</depth>
        <decostop kind="safety" decodepth="12" duration="30"/>
        <decostop kind="mandatory" decodepth="6.5" duration="0"/>
        <decostop kind="mandatory" decodepth="3" duration="300"/>`)
      .replace("<depth>24.2</depth>", `<depth>24.2</depth>
        <decostop kind="mandatory" decodepth="0" duration="120"/>
        <decostop kind="mandatory" duration="300"/>`);
    const [{ dive, profile }] = parseUddf(source);
    expect(dive.decoDive).toBe(true);
    expect(profile.decoStops).toEqual({ 1: 6.5 });
    expect(parseUddf(source.replaceAll("mandatory", "safety"))[0].dive.decoDive).toBe(false);
    const [unaligned] = parseUddf(source.replace("<divetime>60</divetime>", ""));
    expect(unaligned.dive.decoDive).toBe(true);
    expect(unaligned.profile.decoStops).toEqual({});
    const [gap] = parseUddf(source.replace("<divetime>120</divetime>", "")
      .replace("<depth>0.5</depth>", '<depth>0.5</depth><decostop kind="mandatory" decodepth="3"/>'));
    expect(gap.profile).toMatchObject({ decoStops: { 1: 6.5, 2: 3 }, stopBreaks: [1] });
  });

  it("finds metadata-only dive records outside profiledata", async () => {
    const source = (await fixture("representative.uddf"))
      .replace("<profiledata>", "<logbook>")
      .replace("</profiledata>", "</logbook>")
      .replace(/        <samples>[\s\S]*?        <\/samples>\r?\n/, "");
    const [{ dive, profile }] = parseUddf(source, "logbook-only.uddf");
    expect(dive).toMatchObject({ number: 42, sampleCount: 0 });
    expect(profile.samples).toEqual([]);
  });

  it("finds metadata-only dives alongside profiledata dives", async () => {
    const source = (await fixture("representative.uddf")).replace(
      "</uddf>",
      `<logbook>
        <dive id="metadata-only">
          <informationbeforedive>
            <divenumber>45</divenumber>
            <date>2025-06-18</date>
            <time>10:00:00</time>
          </informationbeforedive>
        </dive>
      </logbook>
    </uddf>`,
    );
    const records = parseUddf(source, "mixed-records.uddf");
    expect(records.map(({ dive }) => dive.number)).toEqual([42, 45]);
    expect(records[1].profile.samples).toEqual([]);
  });

  it("builds a stable metadata identity when an explicit ID is absent", () => {
    const dive = {
      number: 7,
      dateTime: "2024-01-01T10:00:00Z",
      location: "  Red   Sea ",
      site: "THE WALL",
    };
    expect(stableDiveId(dive)).toBe(
      "meta|7|2024-01-01t10%3a00%3a00.000z|red%20sea|the%20wall",
    );
  });

  it("scopes a document-local explicit ID with canonical dive metadata", () => {
    const common = {
      uddfId: "1",
      number: 1,
      dateTime: "2024-01-01T10:00:00Z",
      location: "Red Sea",
    };
    const first = stableDiveId({ ...common, site: "North Wall" });
    const reexport = stableDiveId({ ...common, uddfId: "7", site: "North Wall" });
    const second = stableDiveId({
      ...common,
      dateTime: "2024-01-02T10:00:00+00:00",
      site: "South Wall",
    });
    expect(first).toBe(reexport);
    expect(first).not.toBe(second);
    expect(first).toBe(
      stableDiveId({ ...common, site: "  NORTH   WALL " }),
    );
  });
});

describe("coordinate CSV parser", () => {
  it("accepts extended schemas and defaults blank Confidence to Exact", async () => {
    const result = parseCoordinateCsv(await fixture("mappings.csv"));
    expect(result.headers).toContain("Notes");
    expect(result.mappings).toHaveLength(2);
    expect(result.mappings[1].confidence).toBe("Exact");
  });

  it("requires contract headers", () => {
    expect(() => parseCoordinateCsv("Location,Site\nA,B")).toThrow(
      "missing required header(s): Latitude, Longitude",
    );
  });

  it("validates coordinate ranges without discarding valid rows", () => {
    const result = parseCoordinateCsv(
      "Location,Site,Latitude,Longitude\nA,Valid,10,20\nB,Bad,91,0\nC,Worse,0,-181",
    );
    expect(result.mappings).toHaveLength(1);
    expect(result.issues.map((issue) => issue.type)).toEqual(["invalid", "invalid"]);
  });

  it("reports blank coordinates instead of treating them as zero", () => {
    const result = parseCoordinateCsv(
      "Location,Site,Latitude,Longitude\nA,Blank,,\nB,Valid,0,0",
    );
    expect(result.mappings).toEqual([
      expect.objectContaining({ location: "B", latitude: 0, longitude: 0 }),
    ]);
    expect(result.issues).toEqual([
      expect.objectContaining({ line: 2, type: "invalid" }),
    ]);
  });

  it("reports duplicate and conflicting normalized keys and retains the first", () => {
    const result = parseCoordinateCsv(
      "Location,Site,Latitude,Longitude\nRed Sea,Wall,10,20\n red   sea ,WALL,10,20\nRED SEA,wall,11,20",
    );
    expect(result.mappings).toHaveLength(1);
    expect(result.issues.map((issue) => issue.type)).toEqual(["duplicate", "conflict"]);
    expect(result.mappings[0].key).toBe(mappingKey("red sea", "wall"));
    expect(normalizeKey("  RED   SEA ")).toBe("red sea");
  });
});
