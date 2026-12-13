/** Library: search, filters, a piece's window, favorites, setlists. */
import { expectOpensDriveFolder, openScreen, scoreReady, test, expect } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await openScreen(page, "library");
  await expect(page.locator(".lib-body .lib-row").first()).toBeVisible();
});

test("lists every piece, and search narrows the list", async ({ page }) => {
  await expect(page.locator(".lib-body .lib-row")).toHaveCount(4);
  await page.fill("#lib-search", "elgar");
  await expect(page.locator(".lib-body .lib-row")).toHaveCount(1);
  await expect(page.locator(".lib-body .lib-row")).toContainText("Elgar Salut");
});

test("the MusicXML filter shows only pieces ready to practise", async ({ page }) => {
  await page.locator("#lib-xml").selectOption("yes");
  await expect(page.locator(".lib-body .lib-row")).toHaveCount(2);
  await page.click("#lib-clear");
  await expect(page.locator(".lib-body .lib-row")).toHaveCount(4);
});

test("shows how many instruments and bars a piece has, in the list and its window", async ({ page }) => {
  const row = page.locator(".lib-body .lib-row", { hasText: "Bach Suite" });
  await expect(row).toContainText("42");
  await row.click();
  await expect(page.locator("#lib-detail .lib-facts")).toContainText("1 instrument · 42 bars");
});

test("the Found column sorts newest first, and a piece's window says when the library found it", async ({ page }) => {
  await page.locator(".lib-head button", { hasText: "Found" }).click();
  const titles = page.locator(".lib-body .lib-row");
  await expect(titles.nth(0)).toContainText("Elgar Salut");
  await expect(titles.nth(1)).toContainText("Bach Suite");
  await expect(titles.nth(0)).toContainText("2026");
  await titles.nth(1).click();
  await expect(page.locator("#lib-detail .lib-facts")).toContainText(/Found.*2025/);
});

test("a piece's window opens and closes (✕, and a tap outside it)", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  await expect(page.locator("#lib-detail")).toBeVisible();
  await expect(page.locator("#lib-detail")).toContainText("Make MusicXML");
  await page.click("#lib-detail-close");
  await expect(page.locator("#lib-detail")).toBeHidden();
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  await page.mouse.click(2, 2); // the backdrop
  await expect(page.locator("#lib-detail")).toBeHidden();
});

test("a piece can be added to Favorites and shows on that tab", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.click("#lib-detail .lib-fav-btn");
  await expect(page.locator("#lib-detail .lib-fav-btn")).toHaveAttribute("aria-pressed", "true");
  await page.click("#lib-detail-close");
  await expect(page.locator("#lib-fav-count")).toHaveText("1");
  await page.click("#lib-tab-fav");
  await expect(page.locator(".lib-body .lib-row")).toHaveCount(1);
  await expect(page.locator(".lib-body .lib-row")).toContainText("Bach Suite");
});

test("setlists: make one, add a piece, reorder, delete", async ({ page }) => {
  await page.click("#lib-sets-open");
  await page.fill('#lib-sets input[aria-label="New setlist name"]', "Recital");
  await page.click('#lib-sets button:has-text("Create")');
  await expect(page.locator("#lib-sets-title")).toHaveText("Recital");
  for (const q of ["bach", "swan"]) {
    await page.fill('#lib-sets input[aria-label="Search for a piece to add"]', q);
    await page.locator("#lib-sets .sets-found button").first().click();
  }
  await expect(page.locator("#lib-sets .sets-pieces li")).toHaveCount(2);
  await page.locator('#lib-sets .sets-pieces li').nth(1).locator('button[aria-label="Move up"]').click();
  await expect(page.locator("#lib-sets .sets-pieces li").first()).toContainText("Saint-Saens Swan");
  await page.click("#lib-sets-back");
  await expect(page.locator("#lib-sets .sets-item")).toContainText("Recital");
  await page.locator("#lib-sets .sets-item").click();
  await page.locator("#lib-sets .sets-manage summary").click();
  await page.click('#lib-sets button:has-text("Delete setlist")');
  await page.click('#lib-sets button:has-text("Tap again to delete")');
  await expect(page.locator("#lib-sets .sets-item")).toHaveCount(0);
  await page.click("#lib-sets-close");
});

test("a piece can be added to a setlist from its window", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator("#lib-detail .lib-add-set").selectOption("+");
  await page.fill('#lib-detail input[aria-label="New setlist name"]', "Warm-ups");
  await page.click('#lib-detail .lib-new-set button:has-text("Create")');
  await page.click("#lib-detail-close");
  await page.click("#lib-sets-open");
  await expect(page.locator("#lib-sets .sets-item")).toContainText("Warm-ups");
  await page.click("#lib-sets-close");
});

test("Open in Drive opens the piece's folder, from its window and from Practice", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await expectOpensDriveFolder(page, "#lib-detail .lib-drive-btn", "bach_suite");
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  await expect(page.locator("#drive-btn")).toBeVisible();
  await expectOpensDriveFolder(page, "#drive-btn", "bach_suite");
});

test("Save as default tempo writes the slider's speed into the library score and resets the slider", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  await page.locator("#tempo").fill("100");
  await expect(page.locator("#tempo-save")).toBeDisabled(); // nothing to save at 100%
  await page.locator("#tempo").fill("60");
  await expect(page.locator("#tempo-out")).toContainText("60% · 54 bpm"); // the stand-in score has no tempo: 90
  await page.click("#tempo-save");
  await expect(page.locator("#status")).toContainText("Default tempo saved: 54 bpm");
  await expect(page.locator("#tempo")).toHaveValue("100");
  await expect(page.locator("#tempo-out")).toContainText("100% · 54 bpm");
  const saved = await page.evaluate(() => (window as unknown as { __savedScore: { id: string; xml: string } }).__savedScore);
  expect(saved.id).toBe("bach_suite");
  expect(saved.xml).toContain('<sound tempo="54"/>');
  expect(saved.xml).toContain("<per-minute>54</per-minute>");
});

const sent = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __orgSent?: Record<string, unknown>[] }).__orgSent ?? []);

test("Edit in a piece's window saves the details as a lock, so your PC's check never changes them back", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  const edit = page.locator("#lib-detail .lib-edit");
  await expect(edit.locator('[data-field="composer"]')).toHaveValue("Bach");
  await expect(edit.locator('[data-field="level"]')).toHaveValue("Intermediate");
  await edit.locator('[data-field="year"]').fill("1720");
  await edit.locator('[data-field="level"]').fill("Advanced");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("Saved");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "lock", pieces: { bach_suite: { year: "1720", level: "Advanced" } } });
  await page.click("#lib-detail .lib-edit-btn"); // closes it again
  await expect(edit).toHaveCount(0);
});

test("Import data asks your PC to look the piece up, and what it found can be used", async ({ page }) => {
  test.setTimeout(30_000);
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  const edit = page.locator("#lib-detail .lib-edit");
  await edit.getByRole("button", { name: "Import data" }).click();
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "lookup", pieces: { bach_suite: {} } });
  await page.evaluate((id) => {
    (window as unknown as { __detailsAnswers?: unknown }).__detailsAnswers = {
      recent: [{ id, ok: true, step: "lookup", results: { bach_suite: { at: "x", source: "IMSLP", page: "Cello Suite No.1", sure: true, found: { title: "Cello Suite No.1, BWV 1007", composer: "Bach", year: "1720" } } } }],
    };
  }, req.id as string);
  const title = edit.locator("label", { has: page.locator('[data-field="title"]') });
  await expect(title).toContainText("Found: Cello Suite No.1, BWV 1007", { timeout: 15_000 });
  await expect(edit.locator("label", { has: page.locator('[data-field="composer"]') }).locator("small")).toBeHidden(); // nothing new
  await title.getByRole("button", { name: "Use" }).click();
  await expect(edit.locator('[data-field="title"]')).toHaveValue("Cello Suite No.1, BWV 1007");
});

test("Edit can delete the MusicXML or the whole piece (recoverable, asks first, with Undo)", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  const edit = page.locator("#lib-detail .lib-edit");
  await edit.getByRole("button", { name: "Delete MusicXML…" }).click();
  await expect(edit.locator(".lib-edit-ask")).toContainText("Are you sure");
  await edit.getByRole("button", { name: "Cancel" }).click();
  expect(await sent(page)).toHaveLength(0);
  await edit.getByRole("button", { name: "Delete MusicXML…" }).click();
  await edit.getByRole("button", { name: "Yes, delete" }).click();
  expect((await sent(page))[0]).toMatchObject({ step: "delete", piece: "bach_suite", pdf: "bach_suite__x.musicxml" });
  await edit.getByRole("button", { name: "Undo" }).click();
  expect((await sent(page))[1]).toMatchObject({ step: "undelete", piece: "bach_suite", pdf: "bach_suite__x.musicxml" });
  await edit.getByRole("button", { name: "Delete whole piece…" }).click();
  await edit.getByRole("button", { name: "Yes, delete it all" }).click();
  expect((await sent(page))[2]).toMatchObject({ step: "delete-piece", piece: "bach_suite" });
  await expect(edit.locator(".lib-edit-note")).toContainText("Deleted");
});
