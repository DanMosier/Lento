/**
 * Getting around: the Home button returns to the home screen from every feature, the phone's Back button does too,
 * and a score opened from the Library leaves Practice usable.
 */
import type { Page } from "@playwright/test";
import { SCREENS, goHome, openScreen, scoreReady, test, expect } from "./fixtures";

for (const screen of SCREENS)
  test(`Home goes home from ${screen}`, async ({ page }) => {
    await openScreen(page, screen);
    await goHome(page);
  });

test("the Back button goes home", async ({ page }) => {
  await openScreen(page, "settings");
  await page.goBack();
  await expect(page.locator("#view-home")).toBeVisible();
});

test("a score opened from the Library leaves Practice usable (PR #47)", async ({ page }) => {
  await openScreen(page, "library");
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  await expect(page.locator("dialog[open]"), "no window should stay open behind Practice").toHaveCount(0);
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Play");
  await goHome(page);
});

test("going home with a score open asks first, and Stay keeps the score", async ({ page }) => {
  await openScreen(page, "library");
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  await page.click("#home-btn");
  await page.click('#leave-dialog button[value="cancel"]'); // Stay
  await expect(page.locator("#view-practice")).toBeVisible();
  await expect(page.locator("#sheet svg").first()).toBeVisible();
  await goHome(page);
});

/** A one-finger swipe on the page, as a real touch. */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  for (let i = 1; i <= 8; i++) {
    const at = { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("swiping down to refresh with a score open asks first", async ({ page, hasTouch }) => {
  test.skip(!hasTouch, "needs a touch screen");
  const ask = page.locator("#leave-dialog");
  const browserRefresh = () => page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY);
  await openScreen(page, "library");
  expect(await browserRefresh(), "other screens keep the browser's own refresh").toBe("auto");
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  expect(await browserRefresh(), "the browser must not refresh by itself").toBe("contain");
  await page.evaluate(() => ((window as unknown as { same: boolean }).same = true)); // gone after a refresh
  const same = () => page.evaluate(() => (window as unknown as { same?: boolean }).same === true);

  // Not a refresh: scrolling back up from further down, a short swipe, a sideways one
  await page.addStyleTag({ content: "body { padding-bottom: 600px }" }); // this short score fits a tablet whole: make room to scroll
  await page.evaluate(() => window.scrollTo(0, 100));
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await swipe(page, { x: 200, y: 90 }, { x: 200, y: 300 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await swipe(page, { x: 200, y: 90 }, { x: 200, y: 150 });
  await swipe(page, { x: 60, y: 90 }, { x: 300, y: 230 });
  await expect(ask).toBeHidden();

  await page.evaluate(() => window.scrollTo(0, 0));
  await swipe(page, { x: 200, y: 90 }, { x: 200, y: 300 });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText("Refreshing closes the score");
  await page.click('#leave-dialog button[value="cancel"]'); // Stay
  await expect(page.locator("#sheet svg").first()).toBeVisible();
  expect(await same(), "Stay must not refresh").toBe(true);

  await page.click("#home-btn"); // the Home button's own wording is back
  await expect(ask).toContainText("Going home closes the score");
  await page.click('#leave-dialog button[value="cancel"]');

  await swipe(page, { x: 200, y: 90 }, { x: 200, y: 300 });
  await page.click('#leave-dialog button:has-text("Close score and refresh")');
  await expect(page.locator("#view-home")).toBeVisible();
  expect(await same(), "the page was refreshed").toBe(false);
});

test("home cards say which features need your PC, and the note leads to Settings → Your PC", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('.home-card[data-go="convert"] .where')).toHaveText("Needs your PC");
  for (const s of ["practice", "exercises", "tuner"]) await expect(page.locator(`.home-card[data-go="${s}"] .where`)).toHaveText("This device");
  await page.locator(".home-where button").click();
  await expect(page.locator("#set-pc-head")).toBeVisible();
});

test("every screen has its own color and the easy-to-read font, which comes with the app", async ({ page }) => {
  const top = () => page.locator(".top").evaluate((e) => getComputedStyle(e).backgroundColor);
  const seen = new Set([await top()]);
  for (const screen of SCREENS) {
    await openScreen(page, screen);
    seen.add(await top());
    await goHome(page);
  }
  expect(seen.size, "Home and each screen have different colors").toBe(SCREENS.length + 1);
  expect(await page.evaluate(async () => (await document.fonts.load('18px "Atkinson Hyperlegible Next"')).length)).toBeGreaterThan(0);
});
