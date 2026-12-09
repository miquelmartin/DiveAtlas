// Opt-in live integration check. Only the fixed public locations below are used.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";

const server = createServer(async (req, res) => {
  if (req.url === "/")
    return res
      .setHeader("Content-Type", "text/html")
      .end("<title>Public bathymetry verification</title>");
  if (
    !["/src/field-bathymetry.js", "/src/public-chart-cache.js", "/vendor/field-vector.js"].includes(req.url)
  )
    return res.writeHead(404).end();
  res.setHeader("Content-Type", "text/javascript");
  res.end(await readFile(new URL(`..${req.url}`, import.meta.url)));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext(),
    page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const report = await page.evaluate(async () => {
    const {
      createBathymetryProvider,
      tileAt,
      numericTileURL,
      decodeBip,
      elevation,
    } = await import("/src/field-bathymetry.js");
    let handler, scheme;
    const p = createBathymetryProvider({
      addProtocol(k, h) {
        scheme = k;
        handler = h;
      },
      removeProtocol() {},
    });
    window.fixtureProvider = p;
    const root = numericTileURL(1, { z: 0, x: 0, y: 0 }).split(
      "/exportImage?",
    )[0];
    const report = [];
    for (const [site, lng, lat, zoom, grid] of [
      ["Atlantic", 0, -12, 9, "ETOPO_2022_v1_15s_surface_elev"],
      ["Pacific", -135, 12, 9, "ETOPO_2022_v1_15s_surface_elev"],
      ["Indian", 70, -11, 9, "ETOPO_2022_v1_15s_surface_elev"],
      ["Puerto Rico", -66, 18.48, 13, "crm_vol9_2023"],
      ["Monterey", -122.1, 36.8, 14, "monterey_ca_mhw"],
      ["Guam", 144.65, 13.5, 14, "guam_1_3s_20081014"],
    ]) {
      const start = performance.now(),
        result = await p.sample({ lng, lat }, zoom);
      if (result.state !== "depth") throw Error(`${site}: ${result.state}`);
      const t = tileAt(lng, lat, zoom),
        i = Math.floor(t.u * 256),
        j = Math.floor(t.v * 256),
        world = Math.PI * 6378137;
      const point = {
        x: (((t.x + (i + 0.5) / 256) / 2 ** zoom) * 2 - 1) * world,
        y: (1 - ((t.y + (j + 0.5) / 256) / 2 ** zoom) * 2) * world,
        spatialReference: { wkid: 3857 },
      };
      const where = new URLSearchParams({
        where: `Category=1 AND Name='${grid}'`,
        outFields: "OBJECTID",
        returnGeometry: "false",
        f: "json",
      });
      const id = (await (await fetch(`${root}/query?${where}`)).json())
        .features[0].attributes.OBJECTID;
      // Independent verification of registration/units at a public fixture's pixel centre.
      // getSamples is NEVER called in the application.
      const query = new URLSearchParams({
        geometry: JSON.stringify(point),
        geometryType: "esriGeometryPoint",
        returnFirstValueOnly: "true",
        mosaicRule: JSON.stringify({
          mosaicMethod: "esriMosaicLockRaster",
          lockRasterIds: [id],
        }),
        interpolation: "RSP_NearestNeighbor",
        f: "json",
      });
      const sample = (await (await fetch(`${root}/getSamples?${query}`)).json())
        .samples[0];
      report.push({
        site,
        grid,
        xyz: `${zoom}/${t.x}/${t.y}`,
        depth: result.depth,
        datum: result.datum,
        sourceArcsec: sample.resolution * 3600,
        errorM: Math.abs(result.depth + Number(sample.value)),
        ms: Math.round(performance.now() - start),
      });
    }

    // Both points lie inside the same tile. Verify the *rendered* image alpha
    // where a below-datum terrestrial elevation would otherwise look like sea.
    const coast = tileAt(3.6, 52.31, 7),
      polder = tileAt(4.75, 52.31, 7);
    const url = `${scheme}://${coast.z}/${coast.x}/${coast.y}`;
    const { data: image } = await handler({ url }, new AbortController());
    const ctx = new OffscreenCanvas(256, 256).getContext("2d");
    ctx.drawImage(image, 0, 0);
    image.close();
    const alpha = ({ u, v }) =>
      ctx.getImageData(Math.floor(u * 256), Math.floor(v * 256), 1, 1).data[3];
    const raw = async (id, t) =>
      decodeBip(await (await fetch(numericTileURL(id, t))).arrayBuffer());
    const ids = await (
      await fetch(
        `${root}/query?${new URLSearchParams({ where: "Category=1 AND Name IN ('ETOPO_2022_v1_15s_surface_elev','crm_vol9_2023')", outFields: "OBJECTID,Name", returnGeometry: "false", f: "json" })}`,
      )
    ).json();
    const idByName = new Map(
      ids.features.map((f) => [f.attributes.Name, f.attributes.OBJECTID]),
    );
    const worldId = idByName.get("ETOPO_2022_v1_15s_surface_elev"),
      pr = idByName.get("crm_vol9_2023");
    const dutch = await raw(worldId, coast),
      near = tileAt(-66, 18.48, 13);
    const unique = (tile) => {
      const set = new Set();
      for (let i = 0; i < 256 * 256; i++) {
        const v = elevation(tile, i);
        if (v < 0) set.add(v);
      }
      return set.size;
    };
    const [coarse, fine] = await Promise.all([
      raw(worldId, near),
      raw(pr, near),
    ]);
    const edge = await raw(pr, { z: 10, x: 329, y: 458 });
    return {
      report,
      seaAlpha: alpha(coast),
      landAlpha: alpha(polder),
      polderElevationM: elevation(
        dutch,
        Math.floor(polder.v * 256) * 256 + Math.floor(polder.u * 256),
      ),
      polderState: (await p.sample({ lng: 4.75, lat: 52.31 }, 7)).state,
      sameExtentUnique: { etopo: unique(coarse), crm: unique(fine) },
      edgeCoverage: {
        lastInside: elevation(edge, 62),
        firstOutsideNoData: Number.isNaN(elevation(edge, 63)),
      },
    };
  });
  console.table(report.report);
  const { report: ignored, ...other } = report;
  console.log(other);
  for (const row of report.report)
    assert.ok(row.errorM < 0.001 && row.depth > 0, row.site);
  assert.equal(report.landAlpha, 0);
  assert.equal(report.seaAlpha, 255);
  assert.equal(report.polderState, "not-ocean");
  assert.ok(report.polderElevationM < 0);
  assert.ok(report.sameExtentUnique.crm > report.sameExtentUnique.etopo * 10);
  assert.ok(
    report.edgeCoverage.lastInside < 0 &&
      report.edgeCoverage.firstOutsideNoData,
  );
  await context.setOffline(true);
  const offline = await page.evaluate(() =>
    window.fixtureProvider.sample({ lng: -31, lat: -27 }, 9),
  );
  assert.equal(offline.state, "unavailable");
  console.log(
    "Browser CORS, registration, native refinement, coastal mask, no-data and offline checks passed.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
