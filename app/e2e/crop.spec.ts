/**
 * "Crop score area": choose the part of a PDF your PC converts, from Import › Convert, the Review window and PDF
 * review. It saves a note beside the PDF (<pdf stem>.crop.json); the PDF itself is never changed.
 *
 * Screenshots for a pull request:  LENTO_SHOTS=/some/folder npx playwright test e2e/crop.spec.ts --project=phone
 */
import type { Page } from "@playwright/test";
import { IMPORT_LIBRARY, openImport, showReviewMore, test, expect, useFakeLibrary } from "./fixtures";
import { sheetPdf } from "../perf/fixtures.mjs";

const SHOTS = process.env.LENTO_SHOTS;
const DARK = !!process.env.LENTO_DARK;
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;
const NOTE = "elgar_salut__x.crop.json";

/** The PDF the crop window downloads: four pages of music. */
async function usePdf(page: Page): Promise<void> {
  const bytes = [...sheetPdf(4)];
  await page.evaluate(async (b) => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).downloadPdf = async () => new Uint8Array(b).buffer;
  }, bytes);
}

const savedNote = (page: Page, id = "elgar_salut", name = NOTE) =>
  page.evaluate(
    async ([i, n]) => {
      const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
      return (DriveLibrary.prototype as unknown as { readSidecar: (a: string, b: string) => Promise<unknown> }).readSidecar(i, n);
    },
    [id, name] as const,
  ) as Promise<Record<string, unknown> | null>;

/** Opens page `n` in the crop window and cuts it `y` of the way down (0: at its top). */
async function cutAt(page: Page, n: number, y: number): Promise<void> {
  await page.locator(`#sp .sp-page[data-page="${n}"]`).click();
  await expect(page.locator("#sp-view")).toBeVisible();
  if (y === 0) await page.click("#sp-top");
  else {
    const sheet = page.locator("#sp-sheet");
    await expect(sheet.locator("canvas")).toBeVisible();
    const box = (await sheet.boundingBox())!;
    await sheet.click({ position: { x: box.width / 2, y: box.height * y } }); // scrolled into view first
  }
}

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
  await usePdf(page);
});

test("crop a PDF waiting to convert: keep from partway down page 2 to the end of page 3", async ({ page }, info) => {
  await openImport(page, "convert");
  const row = page.locator("#cv-todo li", { hasText: "Elgar Salut" });
  await expect(row.locator(".cv-crop")).toHaveText("Crop");
  if (SHOTS) await page.screenshot({ path: shot("1-to-convert", info.project.name) });
  await row.locator(".cv-crop").click();
  await expect(page.locator("#sp")).toBeVisible();
  await expect(page.locator("#sp-name")).toHaveText("Crop: Elgar Salut");
  await expect(page.locator("#sp .sp-page")).toHaveCount(4, { timeout: 20_000 });
  await expect(page.locator("#sp-suggest")).toBeHidden();
  await expect(page.locator("#sp-download")).toBeHidden();
  await expect(page.locator("#sp-save")).toHaveText("Save crop");

  await cutAt(page, 2, 0.45);
  await expect(page.locator("#sp-sheet .sp-line")).toHaveCount(1);
  await expect(page.locator("#sp-sheet .sp-handle")).toContainText("Section 2");
  if (SHOTS) await page.screenshot({ path: shot("2-cut-page", info.project.name) });
  await page.click("#sp-next");
  await page.click("#sp-next");
  await page.click("#sp-top");
  await expect(page.locator("#sp-top")).toHaveText("✓ Cut at top of this page");
  await page.click("#sp-view-done");

  const sections = page.locator("#sp-parts li");
  await expect(sections).toHaveCount(3);
  await page.getByRole("checkbox", { name: "Read section 1" }).uncheck();
  await page.getByRole("checkbox", { name: "Read section 3" }).uncheck();
  await expect(sections.nth(0)).toContainText("Skipped");
  await expect(sections.nth(1)).toContainText("Converted");
  await expect(page.locator('#sp .sp-page[data-page="4"]')).toHaveClass(/off/);
  if (SHOTS) await page.screenshot({ path: shot("3-sections", info.project.name) });
  await page.click("#sp-save");
  await expect(page.locator("#sp-status")).toContainText("Crop saved. Your PC reads only pages 2-3 of 4 (part of page 2)");
  await expect(page.locator("#sp-save")).toHaveText("Crop saved ✓");
  const note = (await savedNote(page))!;
  expect(note).toMatchObject({ format: "lento-crop", status: "set", pages: 4 });
  expect(note.keep).toHaveLength(1);
  expect(note.keep).toMatchObject([{ start: 2, end: 3, endY: 1 }]);

  await page.click("#sp-close");
  await expect(row).toContainText("Crop: reads pages 2-3 of 4 (part of page 2)");
  await expect(row.locator(".cv-crop")).toHaveText("Crop ✓");
  await expect(page.locator("#cv-status")).toContainText("Crop saved for Elgar Salut");
  if (SHOTS) await page.screenshot({ path: shot("4-cropped-row", info.project.name) });

  // opened again: the same sections and ticks; Clear crop reads the whole PDF again
  await row.locator(".cv-crop").click();
  await expect(page.locator("#sp-parts li")).toHaveCount(3, { timeout: 20_000 });
  await expect(page.getByRole("checkbox", { name: "Read section 2" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Read section 1" })).not.toBeChecked();
  await expect(page.locator("#sp-status")).toContainText("Saved crop: your PC reads pages 2-3 of 4");
  await page.click("#sp-clear");
  await expect(page.locator("#sp-status")).toContainText("Crop cleared");
  expect(await savedNote(page)).toMatchObject({ status: "cleared" });
  await page.click("#sp-close");
  await expect(row).not.toContainText("Crop: reads");
});

test("Split sits under Crop on a PDF waiting to convert and opens the splitter", async ({ page }, info) => {
  await openImport(page, "convert");
  const row = page.locator("#cv-todo li", { hasText: "Elgar Salut" });
  const crop = row.locator(".cv-crop");
  const split = row.locator(".cv-split");
  await expect(crop).toHaveText("Crop");
  await expect(split).toHaveText("Split");
  const [c, s] = [(await crop.boundingBox())!, (await split.boundingBox())!];
  expect(s.y).toBeGreaterThanOrEqual(c.y + c.height); // under Crop, not beside it
  if (SHOTS) await page.screenshot({ path: shot("6-split-button", info.project.name) });
  await split.click();
  await expect(page.locator("#sp")).toBeVisible();
  await expect(page.locator("#sp-name")).toHaveText("Elgar Salut"); // the splitter, not the crop window
  await expect(page.locator("#sp .sp-page")).toHaveCount(4, { timeout: 20_000 });
  await expect(page.locator("#sp-suggest")).toBeVisible();
  await page.click("#sp-close");
  await expect(crop).toHaveText("Crop");
});

test("the Review window crops the PDF of a converted score, ready to reconvert", async ({ page }) => {
  await openImport(page, "convert");
  await page.click("#cv-tab-review");
  await page.locator(".cv-rv-open").first().click();
  await showReviewMore(page);
  await expect(page.locator("#rv-crop")).toHaveText("Crop score area");
  await page.click("#rv-crop");
  await expect(page.locator("#sp .sp-page")).toHaveCount(4, { timeout: 20_000 });
  await cutAt(page, 3, 0);
  await page.click("#sp-view-done");
  await page.getByRole("checkbox", { name: "Read section 2" }).uncheck();
  await page.click("#sp-save");
  await expect(page.locator("#sp-status")).toContainText("pages 1-2 of 4");
  await page.click("#sp-close");
  await expect(page.locator("#rv-status")).toContainText("press Reconvert");
  await expect(page.locator("#rv-crop")).toHaveText("Crop score area ✓");
});

test("PDF review shows a PDF's crop and clears it", async ({ page }, info) => {
  await useFakeLibrary(page, {
    ...IMPORT_LIBRARY,
    pieces: IMPORT_LIBRARY.pieces.map((p) => (p.id === "popper_rhapsody" ? { ...p, files: p.files.map((f) => ({ ...f, crop: "pages 3-7 of 12 (part of page 3)" })) } : p)),
  });
  await usePdf(page);
  await openImport(page, "review");
  await page.locator("#lib-det-list .org-row", { hasText: "Popper" }).click();
  const note = page.locator("#lib-det .det-crop-note");
  await expect(note).toContainText("Crop: your PC converts only pages 3-7 of 12 (part of page 3) of popper_rhapsody__score.pdf");
  await expect(page.locator("#lib-det .det-crop")).toHaveText("Crop ✓");
  if (SHOTS) {
    await page.locator("#lib-det .det-crop").evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: shot("5-pdf-review", info.project.name) });
  }
  await note.getByRole("button", { name: "Clear crop" }).click();
  await expect(page.locator("#lib-det-status")).toContainText("Crop cleared for Popper Rhapsody");
  await expect(page.locator("#lib-det .det-crop-note")).toHaveCount(0);
  expect(await savedNote(page, "popper_rhapsody", "popper_rhapsody__score.crop.json")).toMatchObject({ status: "cleared" });
  await page.locator("#lib-det .det-crop").click();
  await expect(page.locator("#sp-name")).toHaveText("Crop: Popper Rhapsody");
});
