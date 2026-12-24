/** The practice log: what a session on a library piece writes to its "Practice log" folder in Drive. */
import type { Page } from "@playwright/test";
import { openScreen, SOLO_XML, test, expect } from "./fixtures";
// @ts-expect-error plain JavaScript test data shared with the performance check
import { takeWav } from "../perf/fixtures.mjs";

const logs = (page: Page) => page.evaluate(() => (window as unknown as { __logs?: Record<string, string> }).__logs ?? {});

async function openLibraryPiece(page: Page): Promise<void> {
  await openScreen(page, "practice");
  // the stand-in library was replaced by the reload: put its log back
  await page.evaluate(async () => {
    const path = "/src/core/library/library.ts";
    const { DriveLibrary } = await import(/* @vite-ignore */ path);
    DriveLibrary.prototype.writeLog = async (id: string | null, name: (p: boolean) => string, merge: (o: string) => string) => {
      const w = window as unknown as { __logs?: Record<string, string> };
      const key = `${id ?? ""}/${name(!!id)}`;
      w.__logs = { ...w.__logs, [key]: merge(w.__logs?.[key] ?? "") };
    };
  });
  await page.evaluate(async (xml) => {
    const path = "/src/core/app.ts";
    const { requestOpenScore } = await import(/* @vite-ignore */ path);
    requestOpenScore({ name: "bach_suite__x.musicxml", data: new TextEncoder().encode(xml).buffer, pieceId: "bach_suite" });
  }, SOLO_XML);
  await expect(page.locator("#title")).toContainText("Test Piece", { timeout: 20_000 });
  await expect(page.locator("#loading")).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  // signed in to the library, as after opening it
  await page.addInitScript(() => localStorage.setItem("lento.library.auth", JSON.stringify({ clientId: "x", token: "t", expires: Date.now() + 3_000_000 })));
  await page.reload();
});

test("a checked recording goes in the open score's practice log, with its percent and feedback", async ({ page }) => {
  await openLibraryPiece(page);
  await page.setInputFiles("#audio-file", { name: "take.wav", mimeType: "audio/wav", buffer: Buffer.from(takeWav(2)) });
  await expect(page.locator("#feedback")).toBeVisible({ timeout: 30_000 });
  await page.click("#play");
  await expect.poll(async () => Object.keys(await logs(page)).join(), { timeout: 10_000 }).toMatch(/^bach_suite\/Practice log \d{4}-\d\d-\d\d\.md$/);
  const [text] = Object.values(await logs(page));
  expect(text).toContain("# Practice log: Test Piece");
  expect(text).toMatch(/### \d+:\d\d [AP]M, Recording from a file checked: Measures 1 to 2/);
  expect(text).toMatch(/- Correct: (\d+% \(\d+ of \d+ notes|no notes)/);
  expect(text).toContain("- Timing:");
  await expect(page.locator("#log-note")).toContainText("Saved in Google Drive, in this piece's “Practice log” folder.");
});

test("playing, the speed trainer and Wait mode are logged too", async ({ page }) => {
  await openLibraryPiece(page);
  await page.locator("#tempo").fill("200");
  await page.uncheck("#count-in");
  await page.locator("#loop").check();
  await page.click("#play");
  await page.waitForTimeout(8000); // shorter playing than 5 s isn't listed
  await page.click("#play");
  await page.locator("#trainer summary").click();
  await page.locator("#tr-listen").uncheck();
  await page.locator("#tr-start").selectOption("195");
  await page.locator("#tr-target").selectOption("200");
  await page.click("#tr-go");
  await expect(page.locator("#tr-log li")).toHaveCount(2, { timeout: 30_000 });
  await page.click("#wait");
  await page.click("#wait-skip");
  await page.click("#wait-stop");
  const text = async () => Object.values(await logs(page)).join();
  await expect.poll(text, { timeout: 10_000 }).toContain("Wait mode: Measure 1\n");
  expect(await text()).toMatch(/- Measures? 1( to 2)? at 200% speed \(180 bpm\), playback: \d+ s/);
  expect(await text()).toMatch(/Speed trainer: Measures 1 to 2\n\n- 195%: played, up to 200%\n- 200%: played/);
  if (process.env.SHOW_LOG) console.log(await text());
});
