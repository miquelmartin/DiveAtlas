import { expect, test } from "@playwright/test";
import { mockCloud } from "./cloud-api.js";

const sites = [
  ["El Cotillo", -14.022, 28.684],
  ["El Tostón", -14.02, 28.722],
  ["Majanicho", -13.939, 28.754],
  ["Corralejo norte", -13.884, 28.763],
  ["Lobos oeste", -13.837, 28.742],
  ["Lobos norte", -13.815, 28.775],
  ["Grandes Playas", -13.826, 28.695],
];
function fixture(
  api,
  places = sites,
  sequence = [3, 4, 2, 0, 4, 5, 2, 3, 1, 6, 5, -1],
) {
  const { data } = api.backup;
  for (const [key, [site, longitude, latitude]] of places.entries())
    data.mappings.push({
      key: `site-${key}`,
      site,
      location: "Fixture",
      latitude,
      longitude,
      confidence: "Exact",
    });
  for (const [i, s] of sequence.entries()) {
    const id = `fixture-${i}`,
      number = 128 - i;
    data.dives.push({
      id,
      number,
      mappingKey: `site-${s}`,
      site: places[s]?.[0] ?? "Unmapped dive",
      location: "Fixture",
      contentHash: id,
      computer: {},
      decompression: {},
      dateTime: `2025-06-${String(20 - i).padStart(2, "0")}T10:00:00Z`,
      maxDepth: 27 + i,
      durationSeconds: 2800 + i * 70,
      minTemperature: 22,
    });
    data.profiles.push({
      diveId: id,
      samples:
        s < 0
          ? []
          : [
              { time: 0, depth: 0 },
              { time: 240, depth: 18 + i },
              { time: 615, depth: 26 + i },
              { time: 1140, depth: 27 + i },
              { time: 1820, depth: 17 + i },
              { time: 2400, depth: 6 },
              { time: 2800 + i * 70, depth: 0 },
            ],
    });
  }
}
async function open(page, width, height, places, sequence) {
  await page.setViewportSize({ width, height });
  const api = await mockCloud(page);
  fixture(api, places, sequence);
  await page.goto("/");
  await expect(page.locator("#workspace")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  return api;
}

test("desktop Field Atlas compares actual records and keeps map, left picker and right details visible", async ({
  page,
}, info) => {
  await open(page, 1440, 850);
  await expect(page.locator("#field-count")).toHaveText("11 dives in view");
  await expect(page.locator("#field-sites")).toHaveText("7 mapped sites");
  await page.locator("#field-find").click();
  await expect(page.locator("#field-find")).toBeHidden();
  await expect(page.locator("#field-results-count")).toContainText("12 dives");
  await page.locator("#field-rows input").nth(0).check();
  await page.locator("#field-rows input").nth(1).check();
  await page.locator("#field-open-detail").click();
  const panel = page.locator("#field-detail");
  await expect(panel).toContainText("Dive comparison");
  await expect(panel.locator("svg polyline")).toHaveCount(2);
  expect(await page.locator("#field-picker").boundingBox()).toMatchObject({
    x: 16,
    y: 116,
    width: 262,
  });
  expect(await panel.boundingBox()).toMatchObject({
    x: 996,
    y: 66,
    width: 428,
  });
  await expect(page.locator("#field-explore")).toBeHidden();
  await expect(
    page.locator('#field-map svg[viewBox="0 0 1850 1630"]'),
  ).toBeVisible();
  await page.locator("#field-query").fill("Lobos");
  await page.screenshot({ path: info.outputPath("desktop-explore.png") });
  await page.locator("#field-clear").click();
  await expect(panel).toBeHidden();
  await page.locator("#field-query").fill("unmapped");
  await page.locator("#field-rows input").check();
  await page.locator("#field-open-detail").click();
  await expect(panel).toContainText("No recorded profile samples");
  await page.locator("#field-account").click();
  await expect(page.locator("#field-account-dialog")).toContainText(
    "Test Diver",
  );
});

test("phone marker choices keep the map on screen; only explicit Find opens full-screen search", async ({
  page,
}, info) => {
  await open(page, 390, 785);
  await expect(page.locator("#field-count")).toHaveText("7 dives in view");
  const pin = page.getByRole("button", {
    name: "Lobos oeste, 2 dives",
    exact: true,
  });
  await pin.click();
  await expect(page.locator("#field-chooser")).toBeVisible();
  await expect(page.locator("#field-picker")).toBeHidden();
  await page.locator("#field-chooser input").first().check();
  await expect(page.locator("#field-explore")).toBeVisible();
  await page.screenshot({ path: info.outputPath("phone-selection.png") });
  await page.locator("#field-explore").click();
  await expect(page.locator("#field-detail")).toContainText("Depth profile");
  expect(await page.locator("#field-detail").boundingBox()).toMatchObject({
    x: 0,
    y: 0,
    width: 390,
    height: 785,
  });
  await page.screenshot({ path: info.outputPath("phone-detail.png") });
  await page.locator("#field-detail-back").click();
  await page.locator("#field-find").click();
  await page.locator("#field-query").fill("Lobos");
  expect(await page.locator("#field-picker").boundingBox()).toMatchObject({
    x: 0,
    y: 0,
    width: 390,
    height: 785,
  });
  await page.screenshot({ path: info.outputPath("phone-find.png") });
  await page.locator("#field-done").click();
  await page.locator("#field-credits").click();
  await expect(page.locator("#field-settings-heading")).toHaveText(
    "About & credits",
  );
  await expect(page.locator("#field-about-page")).toContainText(
    "Not for navigation or safety at sea",
  );
  await page.locator("#field-settings-back").click();
  await page.locator("#field-go-mappings").click();
  await expect(page.locator("#mapping-search")).toBeFocused();
});

test("native chart reads the recorded cell, and changing account clears the detail, location and readout", async ({
  page,
}) => {
  const api = await open(
    page,
    1000,
    800,
    [["Measured cell", -13.85, 28.749]],
    [0],
  );
  await page.locator("#field-inspect").click();
  await expect(page.locator("#field-chart-status")).toContainText(
    "-19.8 m LAT",
  );
  await expect(
    page.locator("#field-map .field-native canvas").first(),
  ).toBeVisible();
  await page.locator("#field-area").click();
  await page.locator("#field-open-detail").click();
  await page.locator("#field-account").click();
  api.session = {
    status: "denied",
    user: { id: "other", name: "Other" },
    csrfToken: "other",
  };
  await page.locator("#refresh-cloud").click();
  await expect(page.locator("#field-count")).toHaveText("No dives in view");
  await expect(page.locator("#field-detail")).toBeHidden();
  await expect(page.locator("#field-map .field-pin")).toHaveCount(0);
  await expect(page.locator("#field-chart-status")).toHaveText("");
});

test("outside the regional extract a failed tile is not invented land or depth", async ({
  page,
}) => {
  await page.route("https://tiles.versatiles.org/**", (route) =>
    route.abort("internetdisconnected"),
  );
  await open(page, 800, 600, [["Pacific site", -151.5, -16.5]], [0]);
  await expect(page.locator("#field-chart-status")).toContainText(
    "No bundled bathymetry here",
  );
  await expect(page.locator("#field-chart-status")).toContainText(
    "tiles unavailable",
  );
  await expect(page.locator("#field-inspect")).toBeHidden();
  await expect(page.locator("#field-reticle")).toBeHidden();
});
