import { expect, test } from "vitest";
import { ferryOverview, ferryTiles } from "../scripts/build-ferry-routes.mjs";
import { visibleTiles } from "../src/field-chart-tiles.js";

test("a shared return leg is drawn once, without joining the remaining routes across a gap", () => {
  const way = (...xs) => ({ type: "way", geometry: xs.map(lon => ({ lon, lat: 41 })) });
  const { index, cells } = ferryTiles({
    osm3s: { timestamp_osm_base: "2026-12-19T16:03:39Z" },
    elements: [way(2,13), way(14,13,2,1)],
  });
  const bounds = { getWest: () => 367, getEast: () => 374, getNorth: () => 42, getSouth: () => 41 };
  const keys = visibleTiles(bounds, index.span, "", new Set(index.cells));
  expect(keys).toHaveLength(2);
  expect([...new Map(keys.flatMap(key => cells.get(key))).values()]).toEqual([
    [[2,41],[13,41]], [[14,41],[13,41]],
  ]);
  expect(index.segments).toBe(3);
});

test("an interrupted Overpass download cannot become a partial edition", () => {
  expect(() => ferryTiles({ remark: "query timed out", elements: [{}] })).toThrow("query timed out");
});

test("overview cells share complete crossings, preserving bends and short loops", () => {
  const line = [[-1,41],[2,41],[6,41],[7,42]];
  const loop = [[1,41],[1.001,41],[1.001,41.001],[1,41]];
  const { cells } = ferryTiles({
    osm3s: { timestamp_osm_base: "2026-12-19T16:03:39Z" },
    elements: [line,loop].map(path => ({ type: "way", geometry: path.map(([lon,lat]) => ({lon,lat})) })),
  });
  const overview = ferryOverview(cells);
  const bounds = { getWest: () => 359, getEast: () => 367, getNorth: () => 42, getSouth: () => 41 };
  const keys = visibleTiles(bounds, overview.index.span, "overview", new Set(overview.index.cells));
  expect(keys).toHaveLength(2);
  for (const key of keys) expect(overview.cells.get(key).get(0)).toEqual([line[0],line[2],line[3]]);
  expect(overview.cells.get(keys[1]).get(1)).toEqual(loop);
});
