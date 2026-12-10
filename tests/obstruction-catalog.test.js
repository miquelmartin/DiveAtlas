import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve("chart", "obstructions", "v1-20261210");
const read = async key => JSON.parse(await readFile(resolve(root, `${key}.json`), "utf8"));

it("preserves report totals at every scale without moving coarse records into point tiles", async () => {
  const { sources, tiles } = await read("index");
  const sums = {};
  for (const key of tiles) {
    const [group, xy] = key.split("/"), [tx, ty] = xy.split("_").map(Number);
    for (const [source, rows] of Object.entries(await read(key))) {
      expect(Object.hasOwn(sources, source)).toBe(true);
      const bySource = sums[source] ??= {};
      const counts = bySource[group] ??= [0, 0, 0, 0, 0, 0];
      for (const [x, y, ...rest] of rows) {
        const span = { overview: 90, regions: 30, cells: 10, points: 0.5 }[group];
        if (tx !== Math.floor((x + 180) / span) || ty !== Math.floor((y + 90) / span))
          throw Error(`Geometry outside ${key}`);
        if (group === "points") {
          expect(rest[2]).toBeTruthy(); // Source identifier, not a generated dive site.
          counts[rest[0] === "wreck" ? 3 : 4]++;
        } else {
          if (!Number.isInteger(x) || !Number.isInteger(y)) throw Error(`Invalid area anchor in ${key}`);
          rest.forEach((v, i) => { counts[i] += v; });
        }
      }
    }
  }
  for (const { overview, regions, cells, points } of Object.values(sums)) {
    expect(overview).toEqual(regions);
    expect(regions).toEqual(cells);
    expect(cells.slice(3)).toEqual((points ?? [0, 0, 0, 0, 0, 0]).slice(3));
  }
  for (const src of ["shom", "osm_scuba", "wikivoyage"]) {
    const partition = await read(`partitions/${src}`);
    for (const [key, rows] of Object.entries(partition.tiles)) expect(rows).toEqual((await read(key))[src]);
  }
});
