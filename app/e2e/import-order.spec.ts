/** Convert: its lists sort (A-Z, Z-A, newest or oldest added, likely wrong first) and filter by the PC's check. */
import { expect, test } from "./fixtures";
import { LIBRARY, openImport, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS; // folder to save screenshots in, for the pull request
const DARK = !!process.env.LENTO_DARK;
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
});

test("Convert: To convert filters by scan, Review by the converter's check", async ({ page }, info) => {
  await useFakeLibrary(page, LIBRARY);
  await openImport(page, "convert");
  await expect(page.locator("#cv-todo")).toContainText("Elgar Salut");
  await page.selectOption("#cv-check", "good");
  await expect(page.locator("#cv-todo")).not.toContainText("Elgar Salut");
  await expect(page.locator("#cv-counts")).toContainText("0 match the filter");
  await page.selectOption("#cv-check", "wrong");
  await expect(page.locator("#cv-todo")).toContainText("Elgar Salut");
  await page.click("#cv-tab-review");
  await page.selectOption("#cv-rv-filter", "all");
  const rows = page.locator("#cv-rv-list li");
  await expect(rows.first()).toContainText("Saint-Saens"); // likely wrong first: the converter flagged it
  await page.selectOption("#cv-rv-sort", "az");
  await expect(rows.first()).toContainText("Bach");
  await page.selectOption("#cv-rv-check", "wrong");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Saint-Saens");
  if (SHOTS) await page.screenshot({ path: shot("3-convert-review", info.project.name) });
});

test("Convert › Review: MusicXML added by hand is left out (approved on import), a converted one is listed", async ({ page }, info) => {
  const lib = structuredClone(LIBRARY) as typeof LIBRARY;
  Object.assign(lib.pieces[0].files[0], { review: "approved", made_by: "added" }); // Bach: put in the library by hand
  Object.assign(lib.pieces[3].files[0], { review: "approved" }); // Saint-Saens: converted by Lento (homr)
  await useFakeLibrary(page, lib);
  await openImport(page, "convert");
  await page.click("#cv-tab-review");
  await page.selectOption("#cv-rv-filter", "all");
  const list = page.locator("#cv-rv-list");
  await expect(list).toContainText("Saint-Saens");
  await expect(list).not.toContainText("Bach");
  await page.selectOption("#cv-rv-filter", "approved");
  await expect(list.locator("li").first().locator(".rv-badge.approved")).toHaveText("Approved");
  if (SHOTS) await page.screenshot({ path: shot("4-imported", info.project.name) });
});

test("Convert › Review: Hide possible splits hides PDFs that may hold several pieces, and is kept", async ({ page }, info) => {
  // the PC's check counted 3 pieces in the Saint-Saens PDF
  const lib = structuredClone(LIBRARY) as typeof LIBRARY;
  const swan = lib.pieces.find((p) => p.id === "saint_swan")!;
  (swan.files[0] as Record<string, unknown>).split_pieces = 3;
  await useFakeLibrary(page, lib);
  await openImport(page, "convert");
  await page.click("#cv-tab-review");
  await page.selectOption("#cv-rv-filter", "all");
  const list = page.locator("#cv-rv-list");
  await expect(list).toContainText("Saint-Saens");
  await expect(list.locator(".rv-badge.split")).toHaveText("3 pieces?");
  if (SHOTS) await page.screenshot({ path: shot("1-before", info.project.name) });
  await page.check("#cv-rv-nosplit");
  await expect(list).not.toContainText("Saint-Saens");
  await expect(list).toContainText("Bach");
  await expect(list).toContainText("1 possible split hidden.");
  if (SHOTS) await page.screenshot({ path: shot("2-hidden", info.project.name) });
  expect(await page.evaluate(() => localStorage.getItem("lento.import.nosplit.converted"))).toBe("true");
  await page.uncheck("#cv-rv-nosplit");
  await expect(list).toContainText("Saint-Saens");
});

test("Convert › Review: a saved Hide possible splits is ticked when Convert opens", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lento.import.nosplit.converted", "true"));
  await useFakeLibrary(page);
  await openImport(page, "convert");
  await page.click("#cv-tab-review");
  await expect(page.locator("#cv-rv-nosplit")).toBeChecked();
});
