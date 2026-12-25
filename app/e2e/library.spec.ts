/** Library: search, filters, a piece's window, favorites, setlists. */
import { expectNothingBlocking, expectOpensDriveFolder, goHome, listenToPage, openScreen, scoreReady, test, expect } from "./fixtures";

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

test("the Imported column sorts newest first, and a piece's window says when it was imported", async ({ page }) => {
  await page.locator(".lib-head button", { hasText: "Imported" }).click();
  const titles = page.locator(".lib-body .lib-row");
  await expect(titles.nth(0)).toContainText("Elgar Salut");
  await expect(titles.nth(1)).toContainText("Bach Suite");
  await expect(titles.nth(0)).toContainText("2026");
  await titles.nth(1).click();
  await expect(page.locator("#lib-detail .lib-facts")).toContainText(/Imported.*2025/);
});

test("Last played, just before Imported, fills in when a piece's PDF or score is opened, and sorts newest first", async ({ page }) => {
  await expect(page.locator(".lib-head [role=columnheader]").nth(-2)).toHaveText("Last played");
  const rows = page.locator(".lib-body .lib-row");
  const played = (title: string) => rows.filter({ hasText: title }).locator(".lib-c").nth(-2);
  await expect(played("Elgar Salut")).toHaveText("");
  await rows.filter({ hasText: "Elgar Salut" }).click();
  await expect(page.locator("#lib-detail .lib-played")).toHaveText("Not yet");
  await page.locator("#lib-detail").getByRole("button", { name: "PDF", exact: true }).click();
  await expect(page.locator("#pdf-window")).toBeVisible();
  await page.locator("#pdf-window").getByRole("button", { name: "Close" }).click();
  const year = String(new Date().getFullYear());
  await expect(page.locator("#lib-detail .lib-played")).toContainText(year);
  await page.click("#lib-detail-close");
  await expect(played("Elgar Salut")).toContainText(year);
  await page.locator(".lib-head button", { hasText: "Last played" }).click();
  await expect(rows.first()).toContainText("Elgar Salut");
  await rows.filter({ hasText: "Bach Suite" }).click();
  await page.locator("#lib-detail").getByRole("button", { name: "Practice", exact: true }).click();
  await scoreReady(page);
  await goHome(page);
  await openScreen(page, "library");
  await expect(rows.first()).toContainText("Bach Suite");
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

test("Make MusicXML asks about splitting or cropping first, then converts", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  await page.click("#lib-detail .lib-make-xml");
  const ask = page.locator("#lib-detail .lib-before");
  await expect(ask).toContainText("Do you want to split or crop the PDF first?");
  await expect(ask.locator(".lib-before-split")).toBeVisible();
  await expect(ask.locator(".lib-before-crop")).toBeVisible();
  await expect(ask.locator(".lib-before-go")).toHaveText("Convert the whole PDF");
  await ask.locator(".lib-before-back").click();
  await expect(page.locator("#lib-detail .lib-make-xml")).toBeVisible();
  await page.click("#lib-detail .lib-make-xml");
  await page.click("#lib-detail .lib-before-go");
  await expect(page.locator("#lib-detail")).toContainText("MusicXML requested");
  await expect(page.locator("#lib-detail .lib-before")).toHaveCount(0);
});

test("selecting text in a piece's window and letting go outside it keeps the window open", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  const box = (await page.locator("#lib-detail .lib-facts").boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(2, 2, { steps: 5 }); // drag out over the backdrop
  await page.mouse.up();
  await expect(page.locator("#lib-detail")).toBeVisible();
  await page.mouse.click(2, 2); // a real tap outside still closes it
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

/** Catches what window.open is given, instead of leaving the test for YouTube. */
const catchOpens = (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = ((url: string) => (w.__opened.push(url), null)) as typeof window.open;
  });
const opened = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

test("Hear it live opens the piece's YouTube recording at its start time, from its window and from Practice", async ({ page }) => {
  await catchOpens(page);
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  await expect(page.locator("#lib-detail .lib-yt-btn")).toHaveCount(0); // no recording set
  await page.locator("#lib-detail-close").click();
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  const btn = page.locator("#lib-detail .lib-yt-btn");
  await expect(btn).toHaveText("▶ Hear it live (from 1:30)");
  await btn.click();
  expect(await opened(page)).toEqual(["https://youtu.be/dQw4w9WgXcQ?t=90"]);
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  await expect(page.locator("#yt-btn")).toBeVisible();
  await page.click("#yt-btn");
  expect(await opened(page)).toEqual(["https://youtu.be/dQw4w9WgXcQ?t=90", "https://youtu.be/dQw4w9WgXcQ?t=90"]);
});

test("Edit saves a pasted YouTube link with its start time, and an empty link takes it off", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  const edit = page.locator("#lib-detail .lib-edit");
  const link = edit.locator('[data-field="youtube"]');
  await link.fill("not a link");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("doesn't look like a YouTube link");
  await link.fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s");
  await link.dispatchEvent("change");
  await expect(edit.locator('[data-field="youtube-start"]')).toHaveValue("1:05");
  await edit.locator('[data-field="youtube-start"]').fill("2:10");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("Saved");
  expect((await sent(page)).at(-1)).toMatchObject({ step: "lock", pieces: { elgar_salut: { youtube: "https://youtu.be/dQw4w9WgXcQ?t=130" } } });

  await page.locator("#lib-detail-close").click();
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  await expect(edit.locator('[data-field="youtube"]')).toHaveValue("https://youtu.be/dQw4w9WgXcQ?t=90");
  await expect(edit.locator('[data-field="youtube-start"]')).toHaveValue("1:30");
  await edit.locator('[data-field="youtube"]').fill("");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("Saved");
  expect((await sent(page)).at(-1)).toMatchObject({ step: "lock", pieces: { bach_suite: { youtube: "" } } });
});

test("Save as default tempo writes the chosen speed into the library score, which becomes its 100%", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator('#lib-detail button:has-text("Practice")').click();
  await scoreReady(page);
  await expect(page.locator("#tempo")).toHaveValue("90"); // the stand-in score has no tempo: 90
  await expect(page.locator("#tempo-save")).toBeDisabled(); // nothing to save at 100%
  await page.locator("#tempo").fill("54");
  await page.locator("#tempo").press("Enter");
  await expect(page.locator("#tempo-out")).toHaveText("60% of 90");
  await page.click("#tempo-save");
  await expect(page.locator("#status")).toContainText("Default tempo saved: 54 bpm");
  await expect(page.locator("#tempo")).toHaveValue("54");
  await expect(page.locator("#tempo-out")).toHaveText("as written");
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
  await page.click("#lib-detail .lib-edit-btn"); // folds it away
  await expect(edit).toBeHidden();
  await page.click("#lib-detail .lib-edit-btn");
  await edit.locator('[data-field="year"]').fill("1721");
  await edit.locator(".lib-edit-hide").click(); // so does the arrow on its title bar, wherever the box is scrolled
  await expect(edit).toBeHidden();
  await expect(page.locator("#lib-detail .lib-edit-btn")).toHaveAttribute("aria-expanded", "false");
  await page.click("#lib-detail .lib-edit-btn");
  await expect(edit.locator('[data-field="year"]')).toHaveValue("1721"); // folding keeps what was typed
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
  await expect(edit.locator(".lib-edit-ask")).toContainText("The PDF stays.");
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

test("Open in Flat sits beside Practice, saves the MusicXML and opens Flat's library to import it", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  const practice = page.locator('#lib-detail button:has-text("Practice")').first();
  const flat = page.locator("#lib-detail .lib-flat").first();
  await expect(flat).toHaveText("Open in Flat");
  expect(await practice.evaluate((b) => b.nextElementSibling?.className)).toBe("lib-flat");
  await catchOpens(page);
  const saved = page.waitForEvent("download");
  await flat.click();
  expect((await saved).suggestedFilename()).toMatch(/\.(musicxml|xml|mxl)$/);
  await expect.poll(() => opened(page)).toContain("https://flat.io/my-library");
  await expect(page.locator("#lib-status")).toContainText("Import file");
});

test("a piece's PDF opens inside Lento, with or without MusicXML", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click(); // no MusicXML
  await page.locator("#lib-detail").getByRole("button", { name: "PDF", exact: true }).click();
  const pdf = page.locator("#pdf-window");
  await expect(pdf).toBeVisible();
  await expect(pdf.locator(".pdf-page")).toHaveCount(3, { timeout: 15_000 });
  await expect(pdf.locator(".pdf-page canvas").first()).toBeVisible({ timeout: 15_000 });
  await expect(pdf.getByRole("link", { name: "Open in Drive" })).toHaveAttribute("href", /drive\.example/);
  const width = () => pdf.locator(".pdf-page").first().evaluate((e) => e.clientWidth);
  const before = await width();
  await pdf.getByRole("button", { name: "Larger" }).click();
  expect(await width()).toBeGreaterThan(before);
  await pdf.getByRole("button", { name: "Close the PDF" }).click();
  await expect(pdf).toBeHidden();
  await expect(page.locator("#lib-detail")).toBeVisible(); // back where it was opened
});

test("a PDF has a metronome and a drone in the corner, which stop when it closes", async ({ page }) => {
  const heard = await listenToPage(page);
  const pdf = page.locator("#pdf-window");
  const open = async () => {
    await page.locator("#lib-detail").getByRole("button", { name: "PDF", exact: true }).click();
    await expect(pdf.locator(".pdf-page")).toHaveCount(3, { timeout: 15_000 });
  };
  await page.locator(".lib-body .lib-row", { hasText: "Elgar Salut" }).click();
  await open();
  const metronome = pdf.getByRole("button", { name: /^Metronome, / });
  const drone = pdf.getByRole("button", { name: /^Drone, / });
  const settings = pdf.getByRole("button", { name: "Metronome and drone settings" });
  await expect(drone).toHaveAccessibleName("Drone, A4");

  await settings.click();
  await pdf.getByLabel("Beats a minute", { exact: true }).fill("96");
  await pdf.getByLabel("Beats in a bar").selectOption("3");
  await pdf.getByRole("button", { name: "Faster" }).click();
  await expect(metronome).toHaveAccessibleName("Metronome, 97 beats a minute");
  await pdf.getByLabel("Instrument").selectOption("clarinet");
  await expectNothingBlocking(page, "PDF window with the metronome and drone settings open");
  await settings.click();
  await expect(pdf.locator("#pdf-tools-panel")).toBeHidden();

  await drone.click();
  await expect(drone).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => Math.abs(1200 * Math.log2(((await heard()) ?? 1) / 440)), { timeout: 15_000 }).toBeLessThan(12);
  await drone.click();
  await expect.poll(heard).toBeNull();
  await metronome.click();
  await expect(metronome).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await heard()) ?? 0).toBeGreaterThan(2500); // clicks are far above the drone
  await drone.click(); // both at once

  await pdf.getByRole("button", { name: "Close the PDF" }).click();
  await expect.poll(heard).toBeNull();
  await open();
  await expect(metronome).toHaveAttribute("aria-pressed", "false");
  await expect(drone).toHaveAttribute("aria-pressed", "false");
  await expect(metronome).toHaveAccessibleName("Metronome, 97 beats a minute"); // this PDF's own tempo is kept
  await expect(pdf.getByRole("combobox", { name: "Beats in a bar", includeHidden: true })).toHaveValue("3");
});

test("a PDF that doesn't fit the score still shows in the beta practice screen, and says it can't follow", async ({ page }) => {
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.locator("#lib-detail").getByRole("button", { name: "Practice", exact: true }).click();
  await scoreReady(page);
  await page.click("#beta-btn");
  await expect(page.locator("#beta-pdf-note")).toContainText("Couldn't match this PDF", { timeout: 20_000 });
  await expect(page.locator("#beta-pdf-pages .pdf-page")).toHaveCount(3);
});
