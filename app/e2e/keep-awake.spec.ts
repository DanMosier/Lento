/** The screen stays on while music is open: these count the browser's own wake locks as the app takes and drops them. */
import { type Page } from "@playwright/test";
import { SOLO_XML, useFakeLibrary, expectNothingBlocking, openScoreFile, openScreen, scoreReady, test, expect } from "./fixtures";

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(["screen-wake-lock"]); // phones allow it by themselves; a test browser has to be told
  await page.addInitScript(() => {
    const w = window as unknown as { locks: WakeLockSentinel[] };
    w.locks = [];
    const ask = navigator.wakeLock.request.bind(navigator.wakeLock);
    navigator.wakeLock.request = async (type) => {
      const l = await ask(type);
      w.locks.push(l);
      return l;
    };
  });
  await page.goto("/");
});

const held = (page: Page) => page.evaluate(() => (window as unknown as { locks: WakeLockSentinel[] }).locks.filter((l) => !l.released).length);

test("the screen stays on with a score open, not playing, until it closes", async ({ page }) => {
  await openScreen(page, "practice");
  expect(await held(page)).toBe(0);
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await expect.poll(() => held(page)).toBe(1);
  await page.click("#home-btn");
  await page.click('#leave-dialog button[value="ok"]');
  await expect(page.locator("#view-home")).toBeVisible();
  await expect.poll(() => held(page)).toBe(0);
});

test("the switch in Practice's Settings turns it off and on, and is remembered", async ({ page }) => {
  await openScreen(page, "practice");
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.locator("#controls summary", { hasText: "Settings" }).click();
  const box = page.getByLabel("Keep the screen on while music is open");
  await expect(box).toBeChecked();
  await expect(page.locator("#keep-awake-note")).toBeHidden();
  await expectNothingBlocking(page, "Practice settings open");
  await box.uncheck();
  await expect.poll(() => held(page)).toBe(0);
  await page.reload();
  await openScreen(page, "practice");
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.locator("#controls summary", { hasText: "Settings" }).click();
  await expect(box).not.toBeChecked();
  expect(await held(page)).toBe(0);
  await box.check();
  await expect.poll(() => held(page)).toBe(1);
});

test("the screen stays on while an example piece's PDF is open", async ({ page }) => {
  await openScreen(page, "practice");
  await page.click("#examples-btn");
  await page.locator("#examples-list").getByRole("button", { name: /PDF/ }).first().click();
  await expect(page.locator("#ex-pdf")).toBeVisible();
  await expect.poll(() => held(page)).toBe(1);
  await page.getByRole("button", { name: "Close the PDF" }).click();
  await expect.poll(() => held(page)).toBe(0);
});

test("the screen stays on while a library piece's PDF is open", async ({ page }) => {
  await useFakeLibrary(page);
  await openScreen(page, "library");
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  expect(await held(page)).toBe(0);
  await page.locator("#lib-detail").getByRole("button", { name: "PDF", exact: true }).click();
  await expect(page.locator("#pdf-window")).toBeVisible();
  await expect.poll(() => held(page)).toBe(1);
  await page.locator("#pdf-window").getByRole("button", { name: /Close/ }).click();
  await expect.poll(() => held(page)).toBe(0);
});

test("the beta practice screen keeps it on too, and closing the beta leaves Practice's score holding it", async ({ page }) => {
  await openScreen(page, "practice");
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.click("#beta-btn");
  await expect(page.locator("#beta-sheet svg").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#beta-loading")).toBeHidden();
  await expect.poll(() => held(page)).toBe(1);
  await page.locator("#beta-controls summary", { hasText: "Settings" }).click();
  const box = page.locator("#beta-keep-awake");
  await box.uncheck();
  await expect.poll(() => held(page)).toBe(0);
  await expect(page.locator("#keep-awake")).not.toBeChecked(); // one switch for the device
  await box.check();
  await expect.poll(() => held(page)).toBe(1);
  await page.click("#beta-back-btn");
  await expect(page.locator("#view-practice")).toBeVisible();
  await page.waitForTimeout(300);
  await expect.poll(() => held(page)).toBe(1);
});
