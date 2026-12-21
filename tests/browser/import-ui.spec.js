import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { settingsTool } from "./settings-tools.js";
import { mockCloud, mockedUpload } from "./cloud-api.js";

const representative = join(process.cwd(), "tests", "fixtures", "representative.uddf");
const malformed = join(process.cwd(), "tests", "fixtures", "malformed.uddf");
const mappings = join(process.cwd(), "tests", "fixtures", "mappings.csv");
const sampleDives = [
  join(process.cwd(), "samples", "bajon-del-rio.uddf"),
  join(process.cwd(), "samples", "ss-thistlegorm.uddf"),
];
const sampleMappings = join(process.cwd(), "samples", "locations.csv");

test.beforeEach(async ({ page }) => {
  await mockCloud(page);
});

async function openProductionShell(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} (${message.location().url})`);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy","false");
  await page.locator("#field-settings").click();
  await expect(page.locator("#dive-selection-status")).toHaveText(
    "No dive files selected.",
  );
  await page.locator("#field-go-upload").click();
  await expect(page.locator("#field-upload-dialog")).toBeVisible();
  return errors;
}

test("empty libraries open Field Atlas with help accessible from Settings", async ({
  page,
}) => {
  await page.goto("/");
  const dialog = page.locator("#welcome-dialog");
  await expect(page.locator("#atlas-workspace")).toBeVisible();
  await expect(page.locator("#field-notice")).toContainText("Your library is empty");
  await page.locator("#field-settings").click();
  await page.locator("#field-help").click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("This is your Dive Atlas");
  await expect(dialog).toContainText("Library statistics");
  await expect(dialog).toContainText("Find dives");
  await expect(dialog).toContainText("private cloud library");
  await expect(dialog.getByRole("link", { name: "privacy notice" })).toHaveAttribute(
    "href",
    "PRIVACY.md",
  );
  await expect(dialog.locator("ol > li")).toHaveCount(2);
  await expect(dialog.getByRole("link", { name: "UDDF format" })).toHaveAttribute(
    "href",
    "https://www.streit.cc/extern/uddf_v321/en/index.html",
  );
  await expect(dialog.locator('a[href*="/tree/main/samples"]')).toHaveAttribute(
    "href",
    "https://github.com/miquelmartin/DiveAtlas/tree/main/samples",
  );
  await expect(dialog.getByRole("link", { name: "here" }).last()).toHaveAttribute(
    "href",
    "https://github.com/miquelmartin/DiveAtlas/issues",
  );

  await page.mouse.click(2, 2);
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(dialog).toBeHidden();
  await page.locator("#field-settings").click();
  await page.locator("#field-help").click();
  await page.getByRole("button", { name: "Close welcome dialog" }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(dialog).toBeHidden();
  await page.locator("#field-settings").click();
  await page.locator("#field-help").click();
  await page.getByRole("button", { name: "Let's go!" }).click();
  await expect(dialog).not.toBeVisible();
});

test("dedicated file pickers show selection, results, and refreshed tables", async ({ page }) => {
  const errors = await openProductionShell(page);

  await page.locator("#dive-files").setInputFiles(await mockedUpload(representative));
  await expect(page.locator("#dive-selection-status")).toContainText(
    "1 dive file selected: representative.uddf",
  );
  await expect(page.locator("#dive-import-status")).toContainText("saved to your cloud library");
  await expect(page.locator("#dive-import-results")).toContainText("1 dive(s) imported");
  await expect(page.locator("#dive-count")).toHaveText("1");

  await settingsTool(page, "add-locations");
  await page.locator("#coordinate-file").setInputFiles(mappings);
  await expect(page.locator("#coordinate-selection-status")).toHaveText(
    "mappings.csv: coordinate import saved to your cloud library.",
  );
  await expect(page.locator("#coordinate-import-results")).toContainText(
    "2 mapping(s) added",
  );
  await expect(page.locator("#mapping-count")).toHaveText("2");
  await expect(page.locator("#mapping-list")).toContainText("Blue Wall");
  await expect(page.locator("#mapping-list")).toContainText("Spain");
  await expect(page.locator("#data-workspace, #settings-workspace")).toHaveCount(0);
  await settingsTool(page, "add-locations");
  await page.locator("#coordinate-file").setInputFiles({
    name: "updated-mappings.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      'Location,Site,Latitude,Longitude\n"Example Island, Test Region",Blue Wall,1.23456,2.34567\n',
    ),
  });
  await expect(page.locator("#coordinate-import-results")).toContainText(
    "1 existing mapping(s) updated",
  );
  await expect(page.locator("#mapping-list")).toContainText("1.23456");

  await settingsTool(page, "upload");
  await page.locator("#dive-files").setInputFiles(await mockedUpload(malformed));
  await expect(page.locator("#dive-import-results")).toContainText("malformed XML");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("diveatlas-theme"))).toBe("dark");
  await page.reload();
  await expect(page.locator("#welcome-dialog")).not.toBeVisible();
  await page.locator("#field-settings").click();
  const restoredMenu = page.getByRole("group", { name: "Theme" });
  await expect(restoredMenu.getByRole("button", { name: "Dark" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await restoredMenu.getByRole("button", { name: "Auto" }).click();
  expect(await page.evaluate(() => localStorage.getItem("diveatlas-theme"))).toBeNull();
  await settingsTool(page, "maintenance");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Clear all data" }).click();
  await expect(page.locator("#field-maintenance-dialog")).toBeVisible();
  await expect(page.locator("#dive-count")).toHaveText("0");
  await expect(page.locator("#mapping-count")).toHaveText("0");
  expect(errors).toEqual([]);
});

test("mobile file selection imports into Find dives and Explore", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await openProductionShell(page);
  const divePicker = page.locator("#dive-files");
  await expect(divePicker).toBeVisible();
  await expect(divePicker).toHaveAttribute("multiple", "");
  await expect(divePicker).not.toHaveAttribute("accept", /.+/);
  const [diveChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    divePicker.click(),
  ]);
  await diveChooser.setFiles(await Promise.all(sampleDives.map(mockedUpload)));
  await expect(page.locator("#dive-count")).toHaveText("2");
  const [repeatDiveChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    divePicker.click(),
  ]);
  await repeatDiveChooser.setFiles(await Promise.all(sampleDives.map(mockedUpload)));
  await expect(page.locator("#dive-import-results")).toContainText(
    "Exact source already imported; skipped",
  );
  await settingsTool(page, "add-locations");
  const coordinatePicker = page.locator("#coordinate-file");
  await expect(coordinatePicker).toBeVisible();
  const [coordinateChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    coordinatePicker.click(),
  ]);
  await coordinateChooser.setFiles(sampleMappings);
  await expect(page.locator("#coordinate-import-results")).toContainText("2 mapping(s) added");
  await settingsTool(page, "maintenance");
  const backupPicker = page.locator("#backup-file");
  await expect(backupPicker).toBeVisible();
  const [backupChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    backupPicker.click(),
  ]);
  await backupChooser.setFiles({
    name: "mobile-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(page.locator("#restore-backup")).toBeEnabled();
  await expect(page.locator("#field-maintenance-dialog")).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator("#field-find").click();
  await expect(page.locator(".field-row")).toHaveCount(2);
  await page.locator("#field-select-results").click();
  await page.locator("#field-open-detail").click();
  await expect(page.locator("#field-picker")).toBeHidden();
  await expect(page.locator(".field-profile polyline")).toHaveCount(2);
  await expect(page.locator("#field-detail tbody tr")).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("dropping a UDDF updates selection and imports through the real UI", async ({ page }) => {
  const errors = await openProductionShell(page);
  const text = await readFile(representative, "utf8");
  await page.evaluate((contents) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([contents], "dropped-dive.uddf", { type: "application/xml" }),
    );
    document.querySelector("#dive-drop-zone").dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
  }, text);

  await expect(page.locator("#dive-selection-status")).toContainText(
    "1 dive file selected: dropped-dive.uddf",
  );
  await expect(page.locator("#dive-import-results")).toContainText("1 dive(s) imported");
  await expect(page.locator("#dive-count")).toHaveText("1");
  expect(errors).toEqual([]);
});
