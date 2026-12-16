/**
 * Import › Convert › To convert keeps the split hint PDF review shows: "N pieces?" when the PC counted several pieces
 * in the PDF, and "Flagged to split" when it is on the To split list, each with a short note under the row.
 *
 * Screenshots for a pull request:  LENTO_SHOTS=/some/folder npx playwright test e2e/split-hint.spec.ts --project=phone
 */
import { LIBRARY, openImport, test, expect, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS;
const DARK = !!process.env.LENTO_DARK;

const approved = { split_checked: true, pdf_review: "approved" };
const SPLIT_LIBRARY = {
  ...LIBRARY,
  pieces: [
    ...LIBRARY.pieces,
    { id: "popper_rhapsody", title: "Popper Rhapsody", composer: "Popper", files: [{ name: "popper_rhapsody__score.pdf", kind: "pdf", variant: "score", pages: 12, split_pieces: 3, ...approved }] },
    { id: "dvorak_silent", title: "Dvorak Silent Woods", composer: "Dvorak", files: [{ name: "dvorak_silent__x.pdf", kind: "pdf", variant: "x", ...approved }] },
    { id: "suzuki_book", title: "Suzuki Book", composer: "Suzuki", files: [{ name: "suzuki_book__score.pdf", kind: "pdf", variant: "score", split_pieces: 4, ...approved }] },
  ],
};

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
  const now = Date.now();
  const entry = (piece: string, pdf: string, state: string) => ({ piece, pdf, title: piece, state, flagged: now, at: now });
  const split = {
    format: "lento-split",
    version: 1,
    entries: {
      "dvorak_silent/dvorak_silent__x.pdf": entry("dvorak_silent", "dvorak_silent__x.pdf", "flagged"),
      "suzuki_book/suzuki_book__score.pdf": entry("suzuki_book", "suzuki_book__score.pdf", "off"), // "not one to split"
    },
  };
  await page.addInitScript((s) => localStorage.setItem("lento.convert.split", JSON.stringify(s)), split);
  await useFakeLibrary(page, SPLIT_LIBRARY); // loads the page again, after the To split list is in place
});

test("To convert shows the split hint from PDF review: pieces counted, or flagged to split", async ({ page }, info) => {
  await openImport(page, "convert");
  const row = (name: string) => page.locator("#cv-todo li", { hasText: name });
  await expect(row("Popper Rhapsody").locator(".rv-badge.split")).toHaveText("3 pieces?");
  await expect(row("Popper Rhapsody").locator(".cv-split-note")).toContainText("Looks like 3 pieces in one PDF");
  await expect(row("Dvorak Silent Woods").locator(".rv-badge.split")).toHaveText("Flagged to split");
  await expect(row("Dvorak Silent Woods").locator(".cv-split-note")).toContainText("On your To split list");
  await expect(row("Elgar Salut").locator(".rv-badge.split")).toHaveCount(0); // one piece
  await expect(row("Suzuki Book").locator(".rv-badge.split")).toHaveCount(0); // marked not one to split
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split-hint-${info.project.name}${DARK ? "-dark" : ""}.png` });
});
