/** Library: works (one row that opens to its movements), Select mode with batch edit, suggestions while typing. */
import type { Page } from "@playwright/test";
import { expect, LIBRARY, openScreen, test, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS; // folder to save screenshots in, for the pull request
const DARK = !!process.env.LENTO_DARK;
const shot = async (page: Page, name: string, project: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png` });
};

const mvt = (n: number, title: string) => ({
  id: `beethoven_symphony-9-${n}`,
  title: `Symphony No. 9 - Mvt ${n}${title ? `: ${title}` : ""}`,
  composer: "Ludwig van Beethoven",
  catalog_no: "Op. 125",
  genre: "Classical",
  musicxml: true,
  files: [{ name: `beethoven_symphony-9-${n}__score.pdf`, kind: "pdf", variant: "score", musicxml: `beethoven_symphony-9-${n}__score.musicxml`, instruments: 1, bars: 100 + n }],
});
const WORKS_LIBRARY = {
  ...LIBRARY,
  pieces: [...LIBRARY.pieces, mvt(1, "Allegro ma non troppo"), mvt(2, "Molto vivace"), mvt(3, "Adagio molto e cantabile"), mvt(4, "Presto")],
};

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
  await useFakeLibrary(page, WORKS_LIBRARY);
  await openScreen(page, "library");
  await expect(page.locator(".lib-body .lib-row").first()).toBeVisible();
});

const rows = (page: Page) => page.locator(".lib-body .lib-row");
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __orgSent?: Record<string, unknown>[] }).__orgSent ?? []);

async function groupSymphony(page: Page): Promise<void> {
  await page.click("#lib-select");
  await page.click("#lib-sel-find");
  const found = page.locator("#lib-detail .lib-suggest-item", { hasText: "Symphony No. 9" });
  await expect(found).toContainText("4 movements");
  await found.getByRole("button", { name: "Group" }).click();
  await page.click("#lib-detail-close");
  await page.click("#lib-sel-done");
}

test("Find works groups movements by their titles into one row that opens to them", async ({ page }, info) => {
  await expect(rows(page)).toHaveCount(8);
  await groupSymphony(page);
  await expect(rows(page)).toHaveCount(5);
  const work = rows(page).filter({ hasText: "Symphony No. 9 · 4 movements" });
  await expect(work).toHaveCount(1);
  await shot(page, "1-work-row", info.project.name);
  // the arrow opens it in the list
  await work.locator(".lib-star").click();
  await expect(rows(page)).toHaveCount(9);
  await expect(rows(page).filter({ hasText: "2. Molto vivace" })).toHaveCount(1);
  await shot(page, "2-work-open", info.project.name);
  // a tap on the work opens its window: every movement, ready to practise
  await work.click();
  const win = page.locator("#lib-detail .lib-work");
  await expect(win.locator(".lib-work-mvt")).toHaveCount(4);
  await expect(win.locator(".lib-work-mvt").first()).toContainText("1. Allegro ma non troppo");
  await expect(win.locator(".lib-work-mvt").first().getByRole("button", { name: "Practice" })).toBeVisible();
  await shot(page, "3-work-window", info.project.name);
  // reorder, then ungroup
  await win.locator(".lib-work-mvt").nth(1).getByRole("button", { name: /Move .* up/ }).click();
  await expect(win.locator(".lib-work-mvt").first()).toContainText("Molto vivace");
  await win.getByRole("button", { name: "Ungroup" }).click();
  await win.getByRole("button", { name: "Yes, ungroup" }).click();
  await expect(rows(page)).toHaveCount(8);
});

test("search finds a movement inside a work, and a movement's window says which work it is in", async ({ page }) => {
  await groupSymphony(page);
  await page.fill("#lib-search", "vivace");
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1)).toContainText("2. Molto vivace");
  await rows(page).nth(1).click();
  await expect(page.locator("#lib-detail .lib-work-line")).toContainText("Movement 2 of 4 in");
  await page.locator("#lib-detail .lib-work-line button", { hasText: "Symphony No. 9" }).click();
  await expect(page.locator("#lib-detail .lib-work-mvt")).toHaveCount(4);
  await page.click("#lib-detail-close");
});

test("a piece's window offers to group it with the others its title matches", async ({ page }) => {
  await rows(page).filter({ hasText: "Mvt 3" }).click();
  const line = page.locator("#lib-detail .lib-work-line");
  await expect(line).toContainText('Looks like a movement of "Symphony No. 9" (with 3 more)');
  await line.getByRole("button", { name: "Group them" }).click();
  await expect(page.locator("#lib-detail .lib-work-mvt")).toHaveCount(4);
  await page.click("#lib-detail-close");
  await expect(rows(page)).toHaveCount(5);
});

test("Select mode: tick pieces and make them a work by hand", async ({ page }) => {
  await page.click("#lib-select");
  await rows(page).filter({ hasText: "Bach Suite" }).click();
  await rows(page).filter({ hasText: "Elgar Salut" }).click();
  await expect(page.locator("#lib-sel-count")).toHaveText("2 ticked");
  await page.click("#lib-sel-work");
  await page.fill("#lib-detail .lib-make-work input", "Encores");
  await page.click("#lib-detail .lib-make-work button.primary");
  await expect(page.locator("#lib-detail .lib-work-mvt")).toHaveCount(2);
  await page.click("#lib-detail-close");
  await expect(page.locator("#lib-selbar")).toBeHidden();
  await expect(rows(page).filter({ hasText: "Encores · 2 movements" })).toHaveCount(1);
});

test("batch edit: tick a whole work and change composer and opus for every movement at once", async ({ page }, info) => {
  await groupSymphony(page);
  await page.click("#lib-select");
  await rows(page).filter({ hasText: "Symphony No. 9" }).click(); // ticks all 4 movements
  await expect(page.locator("#lib-sel-count")).toHaveText("4 ticked");
  await shot(page, "4-select", info.project.name);
  await page.click("#lib-sel-edit");
  const edit = page.locator("#lib-detail .lib-batch");
  await expect(edit.locator('[data-field="composer"]')).toHaveValue("Ludwig van Beethoven"); // shared by all
  await edit.locator('[data-field="catalog_no"]').fill("Op. 125 (Choral)");
  await edit.locator('[data-field="level"]').fill("Advanced");
  await edit.locator("h2").evaluate((h) => h.scrollIntoView({ block: "start" }));
  await shot(page, "5-batch-edit", info.project.name);
  await edit.getByRole("button", { name: "Save to all 4" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("Saved 4 pieces");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "lock" });
  const pieces = (req as { pieces: Record<string, Record<string, string>> }).pieces;
  expect(Object.keys(pieces)).toHaveLength(4);
  expect(pieces["beethoven_symphony-9-2"]).toEqual({ catalog_no: "Op. 125 (Choral)", level: "Advanced" });
  await page.click("#lib-detail-close");
});

test("Shift+click ticks every piece between, and batch Delete asks first, then deletes the ticked pieces with Undo", async ({ page }, info) => {
  await page.click("#lib-select");
  await rows(page).nth(0).click();
  await rows(page).nth(3).click({ modifiers: ["Shift"] });
  await expect(page.locator("#lib-sel-count")).toHaveText("4 ticked");
  await page.click("#lib-sel-edit");
  const edit = page.locator("#lib-detail .lib-batch");
  await edit.getByRole("button", { name: "Delete all 4 pieces…" }).click();
  await expect(edit.locator(".lib-edit-ask")).toContainText("delete these 4 pieces");
  await shot(page, "6-batch-delete-ask", info.project.name);
  await edit.getByRole("button", { name: "Cancel" }).click();
  expect(await sent(page)).toHaveLength(0); // nothing went before saying yes
  await edit.getByRole("button", { name: "Delete all 4 pieces…" }).click();
  await edit.getByRole("button", { name: "Yes, delete all 4" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("Deleted 4 pieces");
  const req = (await sent(page)) as { step: string; piece: string }[];
  expect(req.map((r) => r.step)).toEqual(Array(4).fill("delete-piece"));
  expect(new Set(req.map((r) => r.piece)).size).toBe(4);
  await edit.getByRole("button", { name: "Undo" }).click();
  await expect(edit.locator(".lib-edit-note")).toContainText("All 4 are back");
  const after = (await sent(page)) as { step: string; piece: string }[];
  expect(after.slice(4).map((r) => r.step)).toEqual(Array(4).fill("undelete-piece"));
  expect(after.slice(4).map((r) => r.piece)).toEqual(req.map((r) => r.piece));
});

test("Edit suggests what the library already has while typing (composer, style, level...)", async ({ page }) => {
  await rows(page).filter({ hasText: "Faure Elegie" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  const composer = page.locator('#lib-detail .lib-edit [data-field="composer"]');
  const list = await composer.getAttribute("list");
  expect(list).toBeTruthy();
  const options = await page.locator(`datalist[id="${list}"] option`).evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  expect(options[0]).toBe("Ludwig van Beethoven"); // the most used first
  expect(options).toContain("Elgar");
  const genre = await page.locator('#lib-detail .lib-edit [data-field="genre"]').getAttribute("list");
  expect(await page.locator(`datalist[id="${genre}"] option`).count()).toBe(3);
  await page.click("#lib-detail-close");
});

test("a whole work can be a favorite", async ({ page }) => {
  await groupSymphony(page);
  await rows(page).filter({ hasText: "Symphony No. 9" }).click();
  await page.locator("#lib-detail .lib-work .lib-fav-btn").click();
  await expect(page.locator("#lib-detail .lib-work .lib-fav-btn")).toHaveText("★ Favorite");
  await page.click("#lib-detail-close");
  await page.click("#lib-tab-fav");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Symphony No. 9");
});
