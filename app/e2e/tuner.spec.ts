/** Tuner: listens to the (stand-in) microphone, stops, and plays a drone. */
import { listenToPage, openScreen, test, expect } from "./fixtures";

test("starts and stops listening", async ({ page }) => {
  await openScreen(page, "tuner");
  await expect(page.locator("#tuner-readout")).toHaveText("Not listening");
  await page.click("#tuner-toggle");
  await expect(page.locator("#tuner-toggle")).toHaveText("Stop listening");
  await expect(page.locator("#tuner-readout")).not.toHaveText("Not listening");
  await expect(page.locator("#tuner-readout")).not.toContainText("Could not use the microphone");
  await page.click("#tuner-toggle");
  await expect(page.locator("#tuner-readout")).toHaveText("Not listening");
});

test("the drone holds the chosen note, follows the menus and the tuning, and stops", async ({ page }) => {
  const heard = await listenToPage(page);
  const near = async (hz: number) => {
    await expect.poll(async () => Math.abs(1200 * Math.log2(((await heard()) ?? 1) / hz)), { timeout: 15_000 }).toBeLessThan(12);
  };
  await openScreen(page, "tuner");
  const button = page.locator("#drone-toggle");
  await page.selectOption("#drone-instrument", "clarinet");
  await page.selectOption("#drone-note", "9");
  await page.selectOption("#drone-octave", "4");
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await near(440);
  await page.fill("#tuner-a4", "415");
  await page.locator("#tuner-a4").blur();
  await near(415);
  await expect(page.locator("#tuner-a4-reset")).toBeVisible();
  await page.selectOption("#drone-note", "0"); // C4, a sixth lower
  await near(415 * 2 ** (-9 / 12));
  await page.click("#tuner-a4-reset");
  await expect(page.locator("#tuner-a4")).toHaveValue("440");
  await near(440 * 2 ** (-9 / 12));
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect.poll(heard).toBeNull();
});

test("the drone offers only octaves the instrument has", async ({ page }) => {
  await openScreen(page, "tuner");
  await page.selectOption("#drone-instrument", "cello");
  await page.selectOption("#drone-note", "0");
  await page.selectOption("#drone-octave", "2");
  await expect(page.locator('#drone-octave option[value="1"]')).toHaveAttribute("disabled", "");
  await page.selectOption("#drone-instrument", "violin");
  await expect(page.locator("#drone-octave")).toHaveValue("4");
  await page.selectOption("#drone-instrument", "cello");
  await expect(page.locator("#drone-octave")).toHaveValue("2");
});

test("the drone stops when you leave the Tuner", async ({ page }) => {
  await openScreen(page, "tuner");
  await page.click("#drone-toggle");
  await page.click("#home-btn");
  await page.click('.home-card[data-go="tuner"]');
  await expect(page.locator("#drone-toggle")).toHaveAttribute("aria-pressed", "false");
});

test("stops listening when you leave the Tuner", async ({ page }) => {
  await openScreen(page, "tuner");
  await page.click("#tuner-toggle");
  await expect(page.locator("#tuner-toggle")).toHaveText("Stop listening");
  await page.click("#home-btn");
  await page.click('.home-card[data-go="tuner"]');
  await expect(page.locator("#tuner-toggle")).toHaveText("Start listening");
});
