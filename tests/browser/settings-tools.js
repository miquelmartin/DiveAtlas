import { expect } from "@playwright/test";

export async function settingsTool(page, tool) {
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "false");
  if (await page.locator("dialog[open]:not(#field-settings-dialog)").count()) await page.keyboard.press("Escape");
  if (!await page.locator("#field-settings-dialog").isVisible()) {
    if (await page.locator("#atlas-workspace").isVisible()) {
      await page.locator("#field-settings").click();
    } else {
      await page.locator("#app-menu-button").click();
      await page.locator("#dashboard-settings").click();
    }
  }
  await page.locator(`#field-go-${tool === "add-locations" ? "mappings" : tool}`).click();
  if (tool === "add-locations" && !await page.locator("#coordinate-file").isVisible()) {
    await page.locator("#add-locations").click();
  }
}
