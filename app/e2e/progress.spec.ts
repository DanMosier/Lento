/** The Progress screen: practice time, accuracy and trouble spots, read from the practice logs in Drive. */
import type { Page } from "@playwright/test";
import { expect, expectNothingBlocking, goHome, openScreen, test } from "./fixtures";
// @ts-expect-error plain JavaScript test data shared with the performance check
import { practiceLogs } from "../perf/fixtures.mjs";

const day = (): string => {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
};
/** Puts logs in the stand-in Drive, signed in as after opening the Library. */
async function withLogs(page: Page, days = 40, signedIn = true): Promise<void> {
  await page.evaluate(
    ([logs, on]) => {
      (window as unknown as { __practiceLogs: unknown }).__practiceLogs = logs;
      if (on) localStorage.setItem("lento.library.auth", JSON.stringify({ clientId: "x", token: "t", expires: Date.now() + 3_000_000 }));
    },
    [practiceLogs(days, 3, day()), signedIn] as const,
  );
}
const read = (page: Page) => page.evaluate(() => (window as unknown as { __logReads?: number }).__logReads ?? 0);

test("shows time, accuracy and trouble spots, for every piece or one", async ({ page }) => {
  await withLogs(page);
  await openScreen(page, "progress");
  await expect(page.locator("#pg-time .pg-bar").first()).toBeVisible();
  await expect(page.locator("#pg-tiles")).toContainText("Days practised");
  await expect(page.locator("#pg-acc .pg-line")).toHaveCount(2);
  await expect(page.locator("#pg-spots li").first()).toContainText(/Measure 7 · .+\d+ of \d+ checks/);
  await expectNothingBlocking(page, "Progress");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/all-${test.info().project.name}.png`, fullPage: true });

  await page.locator("#pg-pieces button").first().click();
  await expect(page.locator("#pg-pieces-box")).toBeHidden();
  await expect(page.locator("#pg-spots li").first()).toContainText("C#4 sharp");
  await expect(page.locator("#pg-spots li").first()).not.toContainText("·");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/piece-${test.info().project.name}.png`, fullPage: true });

  await page.click('.pg-range [data-days="7"]');
  await expect(page.locator('.pg-range [data-days="7"]')).toHaveAttribute("aria-pressed", "true");
  await page.selectOption("#pg-piece", "");
  await page.locator("#pg-time svg").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#pg-time-read")).toContainText(/: \d+ (min|h).* on 3 pieces/);
  await page.locator(".pg-table summary").click();
  await expect(page.locator("#pg-numbers tr")).toHaveCount(6); // the stand-in logs take a day off
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(wide, "nothing sticks out sideways").toBeLessThanOrEqual(0);
});

test("reads each log once, and works without signing in after that", async ({ page }) => {
  await withLogs(page, 5);
  await openScreen(page, "progress");
  await expect(page.locator("#pg-main")).toBeVisible();
  expect(await read(page)).toBe(15);
  await goHome(page);
  await openScreen(page, "progress");
  await expect(page.locator("#pg-refresh")).toBeEnabled();
  expect(await read(page), "unchanged logs aren't downloaded again").toBe(15);
});

test("not signed in: nothing is asked of Google until Refresh", async ({ page }) => {
  await withLogs(page, 5, false);
  await openScreen(page, "progress");
  await expect(page.locator("#pg-status")).toContainText("Refresh signs in");
  await expect(page.locator("#pg-empty")).toContainText("No practice logged yet");
  expect(await read(page)).toBe(0);
  await page.click("#pg-refresh");
  await expect(page.locator("#pg-main")).toBeVisible();
});
