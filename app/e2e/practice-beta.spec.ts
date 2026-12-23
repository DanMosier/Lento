/** The beta practice screen: a separate copy of Practice that can play along on the piece's original PDF. */
import { openScreen, scoreReady, test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const settings = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith("lento.") && !k.startsWith("lento.beta."))));

test.beforeEach(async ({ page }) => {
  await openScreen(page, "practice");
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "Minuet in G" }).getByRole("button", { name: "Practice" }).click();
  await scoreReady(page);
});

test("follows along on the original PDF, and Practice is as it was when you come back", async ({ page }) => {
  await page.selectOption("#from", { index: 4 });
  await expect(page.locator("#tempo")).toHaveValue("100"); // every piece opens at its own speed
  await page.locator("#tempo").fill("80");
  const before = await settings(page);
  await page.click("#beta-btn");
  await expect(page.locator("#view-practice-beta")).toBeVisible();
  await expect(page.locator("#view-practice")).toBeHidden();
  await expect(page.locator("#beta-from")).toHaveValue("4"); // the measures chosen in Practice
  await expect(page.locator("#beta-tempo")).toHaveValue("100"); // the tempo starts over
  await page.locator("#beta-tempo").fill("90");
  await expect(page.locator("#beta-pdf-pages .pdf-page canvas")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator("#beta-pdf-pages")).toHaveAttribute("data-bars", "32", { timeout: 20_000 });

  // the bar that plays is highlighted: one bar, not the whole line
  const barAt = () => page.evaluate(() => {
    const p = document.querySelector("#beta-pdf-pages .pdf-page")!.getBoundingClientRect();
    const b = document.querySelector("#beta-pdf-pages .pdf-bar")!.getBoundingClientRect();
    return { x: b.left - p.left, y: b.top - p.top + b.height / 2, width: b.width, page: p.width };
  });
  await page.selectOption("#beta-from", "0");
  await page.click("#beta-play");
  await expect(page.locator("#beta-pdf-pages .pdf-bar")).toBeVisible();
  const first = await barAt();
  expect(first.width).toBeLessThan(first.page / 2);
  await page.click("#beta-play"); // Stop
  await expect(page.locator("#beta-pdf-pages .pdf-bar")).toBeHidden();

  // a tap on the next bar plays from there
  await page.locator("#beta-pdf-pages .pdf-page").click({ position: { x: first.x + first.width * 1.4, y: first.y } });
  await expect(page.locator("#beta-play")).toHaveText("Stop");
  expect((await barAt()).x).toBeGreaterThan(first.x + first.width * 0.9);

  // the drawn notes are there too
  await page.click("#beta-pdf-btn");
  await expect(page.locator("#beta-sheet svg").first()).toBeVisible();
  await page.selectOption("#beta-transpose", "2");
  await expect(page.locator("#beta-loading")).toBeHidden();

  await page.click("#beta-back-btn");
  await expect(page.locator("#view-practice")).toBeVisible();
  await expect(page.locator("#sheet svg").first()).toBeVisible();
  await expect(page.locator("#from")).toHaveValue("4");
  await expect(page.locator("#tempo")).toHaveValue("100"); // and again coming back
  await expect(page.locator("#transpose")).toHaveValue("0");
  expect(await settings(page)).toEqual(before); // nothing the beta did changed Practice's settings
});

test("Back returns to Practice, and Home asks first and closes both", async ({ page }) => {
  await page.click("#beta-btn");
  await expect(page.locator("#beta-pdf-pages .pdf-page")).toHaveCount(1, { timeout: 15_000 });
  await page.goBack();
  await expect(page.locator("#view-practice")).toBeVisible();
  await page.goForward(); // nothing is open in the beta any more, so it stays
  await expect(page.locator("#view-practice")).toBeVisible();

  await page.click("#beta-btn");
  await expect(page.locator("#beta-pdf-pages .pdf-page")).toHaveCount(1, { timeout: 15_000 });
  await page.click("#home-btn");
  await page.click('#leave-dialog button[value="ok"]');
  await expect(page.locator("#view-home")).toBeVisible();
  await page.click('.home-card[data-go="practice"]');
  await expect(page.locator("#welcome")).toBeVisible();
});

test("records and checks a take, and offers a PDF for a score that has none", async ({ page }) => {
  const { SOLO_XML, pdfBytes } = await import("./fixtures");
  await page.setInputFiles("#score-file", { name: "own.musicxml", mimeType: "application/xml", buffer: Buffer.from(SOLO_XML) });
  await expect(page.locator("#title")).toHaveText("Test Piece");
  await page.click("#beta-btn");
  await expect(page.locator("#beta-sheet svg").first()).toBeVisible(); // no PDF: the notes
  await expect(page.locator("#beta-pdf-btn")).toBeHidden();
  await page.setInputFiles("#beta-pdf-file", { name: "own.pdf", mimeType: "application/pdf", buffer: pdfBytes(2) });
  await expect(page.locator("#beta-pdf-pages .pdf-page")).toHaveCount(2, { timeout: 15_000 });
  await page.uncheck("#beta-count-in");
  await page.fill("#beta-tempo", "200");
  await page.click("#beta-record"); // stops by itself at the end of the two bars
  await expect(page.locator("#beta-record")).toHaveText(/Stop/);
  await expect(page.locator("#beta-feedback")).toBeVisible({ timeout: 20_000 });
});

test("the beta's speed trainer has the results card and the no-listening mode", async ({ page }) => {
  await page.click("#beta-btn");
  await expect(page.locator("#beta-pdf-pages .pdf-page")).toHaveCount(1, { timeout: 15_000 });
  await page.selectOption("#beta-to", "0");
  await page.uncheck("#beta-count-in");
  await page.locator("#beta-trainer summary").click();
  await page.selectOption("#beta-tr-start", "200");
  await page.selectOption("#beta-tr-target", "200");
  await page.click("#beta-tr-go");
  await expect(page.locator("#beta-tr-card")).toContainText("notes checked", { timeout: 15_000 });
  await page.click("#beta-mini-trainer");
  await expect(page.locator("#beta-tr-card")).toBeHidden();
  await expect(page.locator("#beta-pdf-sheet")).toBeHidden(); // the drawn notes, with their colors
  await expect(page.locator('#beta-sheet .vf-notehead[style*="fill"]').first()).toBeVisible();
  await page.uncheck("#beta-tr-listen");
  await page.click("#beta-tr-go");
  await expect(page.locator("#beta-status")).toContainText("you reached 200%", { timeout: 15_000 });
});
