import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { elevationAt } from "../src/field-cartography.js";

it("keeps the approved source geometry and reads only measured native cells inside the extract", async () => {
  const [bytes, geometry] = await Promise.all(
    ["fuerteventura.f32", "fuerteventura.json"].map((file) =>
      readFile(`chart/${file}`),
    ),
  );
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  expect(sha(bytes)).toBe(
    "962213552c68dec598c49c2d3b541d87eec167343071a4bff882b08c0d82deb8",
  );
  expect(sha(geometry)).toBe(
    "d3ffe8ddc9bed54057c35b2ce3e216db3e55ba74b0f02abc82b287ca9a670a05",
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(elevationAt(view, 28.749, -13.85)).toBeCloseTo(-19.8, 4);
  expect(elevationAt(view, 28.749, -14.14)).toBeNaN();
  expect(elevationAt(view, 28.89, -13.85)).toBeNaN();
  expect(elevationAt(view, 28.7, -13.9)).toBeNaN();
});
