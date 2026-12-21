/** Exercises: pick a type and a key, open it in Practice (it draws and plays), or save its MusicXML. */
import { expectNothingBlocking, openScreen, scoreReady, test, expect } from "./fixtures";

test("a G-sharp harmonic minor scale opens in Practice and plays", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "scale2");
  await page.selectOption("#ex-key", "harmonic:g-sharp");
  await expect(page.locator("#ex-about")).toContainText("two octaves");
  await page.click("#ex-open");
  await scoreReady(page);
  await expect(page.locator("#view-practice")).toBeVisible();
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  await page.click("#play");
  await expectNothingBlocking(page, "Practice after opening an exercise");
});

test("a Galamian day in a minor key opens in Practice", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "galamian");
  await page.selectOption("#ex-key", "melodic:e-flat");
  await page.click("#ex-open");
  await scoreReady(page);
  expect(await page.locator("#sheet svg").count()).toBeGreaterThan(0);
});

test("All 12 keys is offered only where it can be made", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "arpeggio3");
  await page.selectOption("#ex-key", "natural:all");
  await expect(page.locator("#ex-about")).toContainText("circle of fifths");
  await page.selectOption("#ex-type", "galamian");
  await expect(page.locator('#ex-key option[value="natural:all"]')).toHaveJSProperty("disabled", true);
  await expect(page.locator("#ex-key")).toHaveValue("natural:a");
});

test("saves the MusicXML", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "scale3");
  await page.selectOption("#ex-key", "major:d-flat");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ex-save")]);
  expect(download.suggestedFilename()).toBe("exercises_d-flat-major-scale-three-octaves.musicxml");
  await expect(page.locator("#ex-status")).toContainText("Saved");
});

test("remembers the last choice", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "arpeggio2");
  await page.selectOption("#ex-key", "major:b-flat");
  await page.reload();
  await openScreen(page, "exercises");
  await expect(page.locator("#ex-type")).toHaveValue("arpeggio2");
  await expect(page.locator("#ex-key")).toHaveValue("major:b-flat");
});

test("a long tones warmup opens in Practice and plays", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "longtones");
  await page.selectOption("#ex-pattern", "full");
  await expect(page.locator("#ex-shuffle")).toBeHidden();
  await page.click("#ex-open");
  await scoreReady(page);
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  await page.click("#play");
  await expectNothingBlocking(page, "Practice after opening long tones");
});

test("New random pattern makes another one, and Save keeps the one shown", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "longtones");
  await page.selectOption("#ex-pattern", "random");
  const number = async () => (await page.locator("#ex-about").textContent())!.match(/Pattern (\d+)/)![1];
  const first = await number();
  await expect(async () => {
    await page.click("#ex-shuffle");
    expect(await number()).not.toBe(first);
  }).toPass(); // one time in 9,000 the same number comes up again
  const shown = await number();
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ex-save")]);
  expect(download.suggestedFilename()).toContain(`long-tones-${shown}-`);
  await page.selectOption("#ex-type", "scale2");
  await expect(page.locator("#ex-pattern-row")).toBeHidden();
  await expect(page.locator("#ex-shuffle")).toBeHidden();
});

test("a three-octave scale and arpeggio opens in Practice", async ({ page }) => {
  await openScreen(page, "exercises");
  await page.selectOption("#ex-type", "both3");
  await page.selectOption("#ex-key", "major:g");
  await page.click("#ex-open");
  await scoreReady(page);
  expect(await page.locator("#sheet svg").count()).toBeGreaterThan(0);
});
