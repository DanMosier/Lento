/** Pause / Resume and Cancel in Convert > Queue. */
import { expect, test } from "./fixtures";
import { LIBRARY, openImport, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS;
const DARK = !!process.env.LENTO_DARK;
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
});

const LIB = {
  ...LIBRARY,
  pieces: [
    ...LIBRARY.pieces,
    ...["a", "b"].map((k) => ({ id: `p_${k}`, title: `Piece ${k.toUpperCase()}`, composer: "X", files: [{ name: `p_${k}__x.pdf`, kind: "pdf", variant: "x", requested: true }] })),
  ],
};

const converting = (extra: object = {}) => ({
  pc: "PC",
  state: "converting",
  heartbeat: new Date().toISOString(),
  interval_s: 10,
  current: "elgar_salut__x.pdf",
  current_files: ["elgar_salut__x.pdf"],
  started: new Date(Date.now() - 30_000).toISOString(),
  queue: ["p_a__x.pdf", "p_b__x.pdf"],
  batch: { total: 3, done: 0, started: new Date(Date.now() - 30_000).toISOString() },
  avg_s: 240,
  results: [],
  page: { pdf: "elgar_salut__x.pdf", page: 2, pages: 4 },
  ...extra,
});

async function openQueue(page: import("@playwright/test").Page, status: object): Promise<void> {
  await page.addInitScript((s) => ((window as unknown as { __pcStatus: unknown }).__pcStatus = s), status);
  await useFakeLibrary(page, LIB);
  await openImport(page, "convert");
  await page.click("#cv-tab-queue");
}

/** The PC reports in again (the Queue checks every 15 s; switching tabs checks at once). */
async function pcSays(page: import("@playwright/test").Page, status: object): Promise<void> {
  await page.evaluate((s) => ((window as unknown as { __pcStatus: unknown }).__pcStatus = s), status);
  await page.click("#cv-tab-review");
  await page.click("#cv-tab-queue");
}

test("Pause tells the PC, shows Pausing until it agrees, then Paused with Resume", async ({ page }, info) => {
  await openQueue(page, converting());
  const pause = page.locator("#cv-q-pause");
  await expect(pause).toHaveText("Pause");
  await expect(page.locator("#cv-q-paused")).toBeHidden();
  await pause.click();
  await expect(pause).toHaveText("Resume");
  await expect(pause).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#cv-q-paused")).toContainText("Pausing");
  expect(await page.evaluate(() => (window as unknown as { __paused?: boolean }).__paused)).toBe(true);
  if (SHOTS) await page.screenshot({ path: shot("1-pausing", info.project.name), fullPage: true });
  // the PC stopped: nothing converting, everything still queued
  await pcSays(page, { ...converting(), state: "idle", current: null, current_files: [], queue: [], heartbeat: new Date(Date.now() + 2000).toISOString(), paused: { since: "", waiting: 3 } });
  await expect(page.locator("#cv-q-paused")).toContainText("Paused: 3 PDFs waiting");
  await expect(page.locator("#cv-pc")).toContainText("paused");
  if (SHOTS) await page.screenshot({ path: shot("2-paused", info.project.name), fullPage: true });
  await pause.click();
  await expect(pause).toHaveText("Pause");
  await expect(page.locator("#cv-q-paused")).toContainText("Resuming");
  expect(await page.evaluate(() => (window as unknown as { __paused?: boolean }).__paused)).toBe(false);
});

test("Cancel on the PDF converting now needs a second tap, then shows it being stopped", async ({ page }, info) => {
  await openQueue(page, converting());
  const now = page.locator("#cv-q-now li").first();
  const stop = now.locator(".cv-stop");
  await expect(stop).toHaveText("Cancel");
  await stop.click();
  await expect(stop).toHaveText("Sure? Cancel");
  expect(await page.evaluate(() => (window as unknown as { __cancelled?: unknown }).__cancelled)).toBeUndefined();
  if (SHOTS) await page.screenshot({ path: shot("3-cancel-sure", info.project.name), fullPage: true });
  await stop.click();
  await expect(now).toContainText("Cancelling");
  await expect(page.locator("#cv-status")).toContainText("Your PC stops it within a minute");
  expect(await page.evaluate(() => (window as unknown as { __cancelled?: string[][] }).__cancelled)).toEqual([["elgar_salut__x.pdf"]]);
  await expect(page.locator("#cv-q-cancel-all")).toHaveText("Cancel all 2");
  if (SHOTS) await page.screenshot({ path: shot("4-cancelling", info.project.name), fullPage: true });
  // the PC let it go and moved on: shown as cancelled, not failed
  await pcSays(page, {
    ...converting(),
    current: "p_a__x.pdf",
    current_files: ["p_a__x.pdf"],
    queue: ["p_b__x.pdf"],
    page: undefined,
    results: [{ pdf: "elgar_salut__x.pdf", ok: false, at: new Date().toISOString(), error: "Cancelled from the app", cancelled: true }],
  });
  await expect(page.locator("#cv-q-now li").first()).toContainText("Piece A");
  const recent = page.locator("#cv-q-recent li").first();
  await expect(recent).toContainText("cancelled");
  await expect(recent).not.toContainText("failed");
  await expect(recent.locator(".cv-reason")).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: shot("5-cancelled", info.project.name), fullPage: true });
});

test("Cancel all takes off the one converting and everything waiting, after a second tap", async ({ page }) => {
  await openQueue(page, converting());
  const all = page.locator("#cv-q-cancel-all");
  await expect(all).toHaveText("Cancel all 3");
  await all.click();
  await expect(all).toHaveText("Sure? Cancel all 3");
  await all.click();
  expect(await page.evaluate(() => (window as unknown as { __cancelled?: string[][] }).__cancelled)).toEqual([["elgar_salut__x.pdf", "p_a__x.pdf", "p_b__x.pdf"]]);
  await expect(page.locator("#cv-status")).toContainText("Cancelled 3");
  await expect(page.locator("#cv-q-next li")).toHaveCount(1); // "Nothing else in this batch."
  await expect(all).toHaveText("Cancel all");
  await expect(all).toBeDisabled();
});

test("an unconfirmed Cancel goes back after a few seconds", async ({ page }) => {
  await openQueue(page, converting());
  const stop = page.locator("#cv-q-now .cv-stop");
  await stop.click();
  await expect(stop).toHaveText("Sure? Cancel");
  await expect(stop).toHaveText("Cancel", { timeout: 8000 });
});
