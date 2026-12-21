import { describe, expect, it } from "vitest";
import { drawFieldProfile } from "../src/field-profile.js";
import {
  filterDives,
  histogramBins,
  monthlyDiveCounts,
  sortDives,
} from "../src/view-model.js";

const dives = [
  {
    id: "one",
    number: 1,
    dateTime: "2024-01-10T10:00:00Z",
    location: "Island",
    site: "Wall",
    region: "Atlantic",
    maxDepth: 18,
    durationSeconds: 1800,
  },
  {
    id: "two",
    number: 2,
    dateTime: "2025-02-10T10:00:00Z",
    location: "Island",
    site: "Reef",
    region: "Atlantic",
    maxDepth: 32,
    durationSeconds: 3600,
  },
];

it("combines location, site, date, and text filters", () => {
  expect(
    filterDives(dives, {
      location: "Island",
      site: "Wall",
      from: "2024-01-01",
      to: "2024-12-31",
      search: "atlantic",
    }),
  ).toEqual([dives[0]]);
});

it("filters by minimum depth, duration, and date range", () => {
  expect(
    filterDives(dives, {
      minDepth: 30,
      minDuration: 45,
      from: "2025-01-01",
      to: "2025-12-31",
    }),
  ).toEqual([dives[1]]);
});

it("sorts the flat dive list by any visible column", () => {
  const sorted = sortDives(
    [
      { ...dives[0], country: "Spain" },
      { ...dives[1], country: "France" },
      { ...dives[0], id: "three", number: 3, site: "Arch", country: "Spain" },
    ],
    "site",
    "asc",
  );
  expect(sorted.map((dive) => dive.site)).toEqual(["Arch", "Reef", "Wall"]);
  expect(sortDives(sorted, "country", "asc").map((dive) => dive.country)).toEqual([
    "France",
    "Spain",
    "Spain",
  ]);
});

it("builds monthly counts across the full selected date range", () => {
  const counts = monthlyDiveCounts(dives, "2024-01-01", "2025-03-31");
  expect(counts).toHaveLength(15);
  expect(counts[0]).toEqual({ month: "2024-01", count: 1 });
  expect(counts.find(({ month }) => month === "2024-08")).toEqual({
    month: "2024-08",
    count: 0,
  });
  expect(counts.find(({ month }) => month === "2025-02")).toEqual({
    month: "2025-02",
    count: 1,
  });
  expect(counts.at(-1)).toEqual({ month: "2025-03", count: 0 });
});

it("creates bounded histogram bins and retains the maximum value", () => {
  expect(histogramBins([], 5)).toEqual([]);
  const equalBins = histogramBins([7, 7], 5);
  expect(equalBins).toHaveLength(5);
  expect(equalBins.reduce((total, bin) => total + bin.count, 0)).toBe(2);
  const zeroBins = histogramBins([0, 0], 10, { lowerBound: 0 });
  expect(zeroBins).toHaveLength(10);
  expect(zeroBins[0].start).toBe(0);
  expect(zeroBins.every((bin) => bin.start >= 0)).toBe(true);
  const bins = histogramBins([0, 5, 10, 15, 20], 4);
  expect(bins).toHaveLength(4);
  expect(bins.map((bin) => bin.count)).toEqual([1, 1, 1, 2]);
  expect(bins.at(-1).end).toBe(20);
  const fixedDomainBins = histogramBins([25, 50], 20, {
    lowerBound: 0,
    upperBound: 100,
  });
  expect(fixedDomainBins).toHaveLength(20);
  expect(fixedDomainBins[0].start).toBe(0);
  expect(fixedDomainBins.at(-1).end).toBe(100);
  expect(fixedDomainBins.reduce((total, bin) => total + bin.count, 0)).toBe(2);
});

describe("Field Atlas profiles", () => {
  const samples = [{ time: 0, depth: 0 }, { time: 450, depth: 20 }, { time: 900, depth: 0 }];
  function draw(series, overlay = false) {
    const container = document.createElement("div");
    const records = series.map((_, i) => ({ ...dives[i % 2], id: String(i) }));
    drawFieldProfile(container, records, new Map(records.map((d, i) => [d.id, { samples: series[i] }])));
    if (overlay) container.querySelector("button").click();
    const graph = container.querySelector("svg");
    if (graph) graph.getBoundingClientRect = () => ({ left: 0, top: 0, width: 420, height: 192 });
    return container;
  }

  it("inspects the nearest recorded point, including non-adjacent times", () => {
    const panel = draw([samples, [
      ...Array.from({ length: 5 }, (_, time) => ({ time, depth: 19 })),
      { time: 460, depth: 10 },
    ]]);
    const svg = panel.querySelector("svg");
    expect(panel.querySelectorAll("polyline")).toHaveLength(2);
    svg.dispatchEvent(new PointerEvent("pointermove", { clientX: 218, clientY: 84 }));
    expect(panel.querySelector("output").textContent).toBe("Dive 2 · Island · Reef · 10.0 m · 7.7 min");
    svg.dispatchEvent(new PointerEvent("pointerleave"));
    expect(panel.querySelector("output").hidden).toBe(true);
    const steep = draw([[...Array.from({ length: 5 }, (_, time) => ({ time, depth: 100 })), { time: 10, depth: 0 }]]);
    steep.querySelector("svg").dispatchEvent(new PointerEvent("pointermove", { clientX: 30, clientY: 18 }));
    expect(steep.querySelector("output").textContent).toContain("0.0 m · 0.2 min");
  });

  it("keeps usable samples when a profile is missing", () => {
    const partial = draw([[], samples]);
    expect(partial.querySelector("polyline").getAttribute("points")).toContain("218.00,151.00");
    expect(partial.textContent).toContain("1 selected dive(s) have no recorded profile");
    expect(draw([[]]).textContent).toContain("No recorded profile samples");
  });

  it("can overlay large selections without spreading every sample", () => {
    const large = Array.from({ length: 650 }, (_, time) => ({ time, depth: time % 50 }));
    expect(draw(Array(200).fill(large), true).querySelectorAll("polyline")).toHaveLength(200);
  });
});
