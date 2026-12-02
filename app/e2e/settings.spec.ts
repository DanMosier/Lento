/** Settings: changes are kept and reach the features that use them. */
import { goHome, openScreen, test, expect, useFakeLibrary } from "./fixtures";

test("tuning (A =) set here is used by the Tuner", async ({ page }) => {
  await openScreen(page, "settings");
  await page.fill("#set-a4", "442");
  await page.press("#set-a4", "Enter");
  await page.locator("#set-a4").blur();
  await goHome(page);
  await openScreen(page, "tuner");
  await expect(page.locator("#tuner-a4")).toHaveValue("442");
});

test("settings are still there after reloading the app", async ({ page }) => {
  await openScreen(page, "settings");
  await page.locator("#set-sound").selectOption("synth");
  await page.locator("#set-room").uncheck();
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-sound")).toHaveValue("synth");
  await expect(page.locator("#set-room")).not.toBeChecked();
});

test("headphone delay slider shows its value", async ({ page }) => {
  await openScreen(page, "settings");
  await page.locator("#set-delay").fill("100");
  await expect(page.locator("#set-delay-out")).toContainText("100");
});

test("About shows the version and the problems list", async ({ page }) => {
  await openScreen(page, "settings");
  await expect(page.locator("#set-version")).not.toBeEmpty();
  await expect(page.locator("#set-problems")).toContainText("Nothing so far"); // a fresh device has no problems
  await expect(page.locator("#set-clear-problems")).toBeHidden(); // so there's nothing to clear
});

test("count-in length set here shows beside Practice's Count-in box and stays after reloading", async ({ page }) => {
  await openScreen(page, "settings");
  await page.locator("#set-count-in").selectOption("2");
  await expect(page.locator("#set-count-in-status")).toContainText("2 bars");
  await goHome(page);
  await openScreen(page, "practice");
  await expect(page.locator("#count-in-bars")).toHaveText(" (2 bars)");
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-count-in")).toHaveValue("2");
});

test("fermata and caesura lengths start at 2× and 1 beat, and stay after reloading", async ({ page }) => {
  await openScreen(page, "settings");
  await expect(page.locator("#set-fermata")).toHaveValue("2");
  await expect(page.locator("#set-caesura")).toHaveValue("1");
  await page.locator("#set-fermata").selectOption("3");
  await expect(page.locator("#set-holds-status")).toContainText("held 3× as long");
  await page.locator("#set-caesura").selectOption("0");
  await expect(page.locator("#set-holds-status")).toContainText("no pause");
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-fermata")).toHaveValue("3");
  await expect(page.locator("#set-caesura")).toHaveValue("0");
});

test("Your PC names the PC that runs conversions, and What runs where lists each feature", async ({ page }) => {
  await useFakeLibrary(page);
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).pcStatus = async () => ({
      pc: "CELLO-PC", state: "idle", heartbeat: new Date().toISOString(), interval_s: 30, queue: [], current: null, results: [],
    });
  });
  await openScreen(page, "settings");
  await page.locator("#set-pc-check").click();
  await expect(page.locator("#set-pc-name")).toHaveText("CELLO-PC");
  await expect(page.locator("#set-pc-text")).toContainText("is on and watching");
  await page.locator(".where-list summary").click();
  await expect(page.locator("#set-where li", { hasText: "Convert PDF" })).toContainText("Needs your PC");
  await expect(page.locator("#set-where li", { hasText: "Tuner" })).toContainText("This device");
  // shown again at once next time, before checking
  await page.reload();
  await openScreen(page, "settings");
  await expect(page.locator("#set-pc-name")).toHaveText("CELLO-PC");
});
