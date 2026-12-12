/** Import: the three stages, what your PC is still checking, Prioritize in the queue, and Watch live. */
import { expect, test } from "./fixtures";
import { IMPORT_LIBRARY, LIBRARY, openImport, SOLO_XML, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS;
const DARK = !!process.env.LENTO_DARK;
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
});

test("the stage tabs show counts, and Import lists what the PC is still checking", async ({ page }, info) => {
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openImport(page, "new");
  await expect(page.locator("#imp-tab-review .imp-count")).toHaveText("2");
  await expect(page.locator("#imp-checking-list")).toContainText("Dvorak Silent Woods");
  await expect(page.locator("#imp-checking-list")).toContainText("✓ scan graded: check");
  await expect(page.locator("#imp-checking-list")).toContainText("… checking for several pieces");
  await expect(page.locator("#imp-checking-list")).toContainText("… making a cleaned copy");
  if (SHOTS) await page.screenshot({ path: shot("1-import-new", info.project.name), fullPage: true });
  // no waiting for the PC: review them as they are
  await page.click("#imp-checking-skip");
  await expect(page.locator("#imp-review")).toBeVisible();
  await expect(page.locator("#lib-det-list")).toContainText("Dvorak Silent Woods");
});

test("the stage you were on comes back next time", async ({ page }) => {
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openImport(page, "review");
  await page.reload();
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await page.click('.home-card[data-go="convert"]');
  await expect(page.locator("#imp-review")).toBeVisible();
  await expect(page.locator("#imp-tab-review")).toHaveAttribute("aria-selected", "true");
});

const converting = (queue: string[]) => ({
  pc: "PC",
  state: "converting",
  heartbeat: new Date().toISOString(),
  interval_s: 10,
  current: "elgar_salut__x.pdf",
  current_files: ["elgar_salut__x.pdf"],
  started: new Date(Date.now() - 30_000).toISOString(),
  queue,
  results: [],
  page: { pdf: "elgar_salut__x.pdf", page: 2, pages: 4 },
});

test("Prioritize moves a queued PDF up next and tells the PC", async ({ page }, info) => {
  const lib = {
    ...LIBRARY,
    pieces: [
      ...LIBRARY.pieces,
      ...["a", "b", "c"].map((k) => ({ id: `p_${k}`, title: `Piece ${k.toUpperCase()}`, composer: "X", files: [{ name: `p_${k}__x.pdf`, kind: "pdf", variant: "x", requested: true, pdf_review: "approved" }] })),
    ],
  };
  await page.addInitScript((s) => ((window as unknown as { __pcStatus: unknown }).__pcStatus = s), converting(["p_a__x.pdf", "p_b__x.pdf", "p_c__x.pdf"]));
  await useFakeLibrary(page, lib);
  await openImport(page, "convert");
  await page.click("#cv-tab-queue");
  const next = page.locator("#cv-q-next li");
  await expect(next).toHaveCount(3);
  await expect(next.first()).toContainText("Piece A");
  await expect(next.first().locator(".cv-prio")).toHaveCount(0); // already up next
  await next.nth(2).locator(".cv-prio").click();
  await expect(next.first()).toContainText("Piece C");
  await expect(next.first()).toContainText("Prioritized");
  expect(await page.evaluate(() => (window as unknown as { __prioritized?: string[] }).__prioritized)).toEqual(["p_c__x.pdf"]);
  if (SHOTS) await page.screenshot({ path: shot("5-queue", info.project.name), fullPage: true });
});

test("Watch live shows the page being read and the bars so far, only while watching", async ({ page }, info) => {
  await page.addInitScript((s) => ((window as unknown as { __pcStatus: unknown }).__pcStatus = s), converting([]));
  await page.addInitScript(
    () =>
      ((window as unknown as { __live: unknown }).__live = {
        pdf: "elgar_salut__x.pdf",
        page: 2,
        pages: 4,
        at: new Date().toISOString(),
        image: "requests/_live/page.jpg",
        bars: "requests/_live/bars.musicxml",
      }),
  );
  await useFakeLibrary(page, LIBRARY);
  void SOLO_XML;
  await openImport(page, "convert");
  await page.click("#cv-tab-queue");
  await expect(page.locator("#cv-live")).toBeVisible();
  await expect(page.locator("#cv-live-body")).toBeHidden();
  await page.click("#cv-live-toggle");
  await expect(page.locator("#cv-live-text")).toContainText("Reading page 2 of 4");
  await expect(page.locator("#cv-live-bars svg").first()).toBeVisible({ timeout: 15_000 });
  if (SHOTS) await page.screenshot({ path: shot("6-live", info.project.name), fullPage: true });
  await page.click("#cv-live-toggle");
  await expect(page.locator("#cv-live-body")).toBeHidden();
});
