import { expect, it } from "vitest";
import { flagInView, groupFlags } from "../src/field-flags.js";

const flag = (id, x, y = 0, count = 1) => ({ x, y, count, sites: [id] });

it("merges chains and then checks the wider summary pennant for new overlaps", () => {
  const grouped = groupFlags([flag("a", 0), flag("b", 0, 1, 8), flag("c", 0, 2), flag("d", 23)]);
  expect(grouped).toMatchObject([{ count: 11, sites: ["a", "b", "c", "d"] }]);
  const chain = groupFlags([flag("a", 0), flag("b", 12), flag("c", 23)]);
  expect(chain).toMatchObject([{ sites: ["a", "b", "c"] }]);
});

it("uses the ink footprint, including edge clipping, not the button or empty space below the sail", () => {
  expect(groupFlags([flag("a", 0, 0, 12), flag("b", 18, 19)])).toHaveLength(2);
  expect(flagInView(flag("edge", -16, 15, 12), [0, 0, 300, 240])).toBe(true);
  expect(flagInView(flag("past edge", -16, 15), [0, 0, 300, 240])).toBe(false);
});
