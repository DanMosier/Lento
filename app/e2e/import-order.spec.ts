/** Import: every tab's lists sort (A-Z, Z-A, newest or oldest added, likely wrong first) and filter by the PC's check. */
import { expect, test } from "./fixtures";
import { IMPORT_LIBRARY, LIBRARY, openImport, ORGANIZE_PLAN, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS; // folder to save screenshots in, for the pull request
const DARK = !!process.env.LENTO_DARK;
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;

// the plan as a newer PC writes it: each file dated by when it arrived
const DATED_PLAN = ORGANIZE_PLAN.replace("title,note\r\n", "title,note,added\r\n")
  .split("\r\n")
  .map((l, i) => (i === 0 || !l ? l : `${l},2026-12-${String(10 + i).padStart(2, "0")}T08:00:00Z`))
  .join("\r\n");

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
});

test("Import new PDFs: the plan sorts A-Z, Z-A and by date added, and the choice is kept", async ({ page }, info) => {
  await page.addInitScript((plan) => ((window as unknown as { __orgPlan: string }).__orgPlan = plan), DATED_PLAN);
  await useFakeLibrary(page);
  await openImport(page, "new");
  const first = page.locator("#lib-org-list .org-item").first();
  await expect(first).toContainText("Elgar"); // A-Z by file name
  await page.selectOption("#lib-org-sort", "za");
  await expect(first).toContainText("Popper - Hungarian Rhapsody Op.68.pdf");
  await page.selectOption("#lib-org-sort", "new");
  await expect(first).toContainText("Gabriel's Oboe"); // the last row of the plan, dated latest
  await page.selectOption("#lib-org-sort", "old");
  await expect(first).toContainText("Elgar - Salut d'amour, Op. 12");
  await page.selectOption("#lib-org-sort", "new");
  if (SHOTS) await page.screenshot({ path: shot("1-import-new", info.project.name) });
  expect(await page.evaluate(() => localStorage.getItem("lento.import.order.plan"))).toContain('"sort":"new"'); // kept on this device
});

test("Checking on your PC: filters by scan grade", async ({ page }) => {
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openImport(page, "new");
  const list = page.locator("#imp-checking-list");
  await expect(list).toContainText("Dvorak"); // a "check" scan, split check not done yet
  await page.selectOption("#imp-checking-check", "good");
  await expect(list).not.toContainText("Dvorak");
  await expect(page.locator("#imp-checking-hint")).toHaveText("None of them match the filter.");
  await page.selectOption("#imp-checking-check", "wrong");
  await expect(list).toContainText("Dvorak");
});

test("PDF review: sorts and filters good scans from likely wrong ones", async ({ page }, info) => {
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openImport(page, "review");
  const rows = page.locator("#lib-det-list .det-item");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Popper"); // newest added first
  await page.selectOption("#lib-det-sort", "az");
  await expect(rows.first()).toContainText("Elgar");
  await page.selectOption("#lib-det-sort", "worst");
  await expect(rows.first()).toContainText("Popper"); // 30% likely to convert well, Elgar 34%
  await page.selectOption("#lib-det-check", "good");
  await expect(rows).toHaveCount(0);
  await expect(page.locator("#lib-det-list")).toContainText("Nothing matches.");
  await page.selectOption("#lib-det-check", "wrong");
  await expect(rows).toHaveCount(2);
  if (SHOTS) await page.screenshot({ path: shot("2-pdf-review", info.project.name) });
  // Tick all ticks only what the filter shows
  await page.selectOption("#lib-det-check", "unchecked");
  await page.click("#lib-det-tick-sure");
  await expect(page.locator("#lib-det-lock")).toBeDisabled();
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

test("Convert › Review: a saved Hide possible splits is ticked when Import opens", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lento.import.nosplit.converted", "true"));
  await useFakeLibrary(page);
  await openImport(page, "convert");
  await page.click("#cv-tab-review");
  await expect(page.locator("#cv-rv-nosplit")).toBeChecked();
});
