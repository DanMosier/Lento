/** Convert (it was Import): one screen, the Library's intake marks, Prioritize in the queue, and Watch live. */
import { expect, test } from "./fixtures";
import { IMPORT_LIBRARY, LIBRARY, openImport, openScreen, SOLO_XML, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS;
const DARK = !!process.env.LENTO_DARK;
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
});

test("Convert is one screen: no Import new PDFs or PDF review, and unapproved PDFs can be queued", async ({ page }, info) => {
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openImport(page);
  await expect(page.locator("#imp-tab-new, #imp-tab-review, #lib-org, #lib-det, #cv-split-open")).toHaveCount(0);
  // never approved in a PDF review, and still offered
  await expect(page.locator("#cv-todo")).toContainText("Dvorak Silent Woods");
  await expect(page.locator("#cv-todo")).toContainText("Popper Rhapsody");
  await expect(page.locator("#cv-counts")).not.toContainText("PDF review");
  if (SHOTS) await page.screenshot({ path: shot("1-convert", info.project.name), fullPage: true });
});

test("the Library shows Importing beside the date, then a scan light and (n pieces?) by the PDF", async ({ page }, info) => {
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openScreen(page, "library");
  const dvorak = page.locator(".lib-row", { hasText: "Dvorak Silent Woods" });
  await expect(dvorak).toContainText("Importing"); // graded, but the split check and cleaned copy are still to come
  await expect(page.locator(".lib-row", { hasText: "Popper Rhapsody" })).not.toContainText("Importing");
  if (SHOTS) {
    await page.locator("#lib-table").evaluate((t) => (t.scrollLeft = t.scrollWidth)); // the Imported column is the last
    await page.screenshot({ path: shot("2-library-importing", info.project.name) });
  }
  await page.locator(".lib-row", { hasText: "Popper Rhapsody" }).click();
  const win = page.locator("#lib-detail");
  await expect(win.locator(".scan-light.poor")).toHaveAttribute("aria-label", "Bad scan");
  await expect(win.locator(".lib-pieces")).toHaveText("(3 pieces?)");
  if (SHOTS) await page.screenshot({ path: shot("3-piece-window", info.project.name) });
  await win.locator(".lib-pieces").click(); // opens the splitter on that PDF
  await expect(page.locator("#sp")).toBeVisible();
  await expect(page.locator("#sp-name")).toContainText("Popper Rhapsody");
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

test("the Queue labels a PDF that Flat is reading", async ({ page }, info) => {
  await page.addInitScript((st) => ((window as unknown as { __pcStatus: unknown }).__pcStatus = st), { ...converting([]), engine: { pdf: "elgar_salut__x.pdf", engine: "flat" } });
  await useFakeLibrary(page, LIBRARY);
  await openImport(page, "convert");
  await page.click("#cv-tab-queue");
  await expect(page.locator("#cv-q-now li").first().locator(".eng-flat")).toHaveText("Flat");
  await expect(page.locator("#cv-q-flat")).toBeHidden();
  if (SHOTS) await page.screenshot({ path: shot("flat-reading", info.project.name) });
});

test("the Queue flags Flat running out of credits, with the reason on the failed row", async ({ page }, info) => {
  const s = {
    ...converting([]),
    flat: { out_of_credits: true, since: new Date(Date.now() - 20 * 60_000).toISOString(), pdf: "faure_elegie__x.pdf" },
    results: [
      { pdf: "faure_elegie__x.pdf", ok: false, at: new Date(Date.now() - 20 * 60_000).toISOString(), error: "Flat is out of credits (3 left, this PDF needs 6): buy a page pack at flat.io/settings/ai-credits, then press Try Flat again in Lento's Settings" },
    ],
  };
  await page.addInitScript((st) => ((window as unknown as { __pcStatus: unknown }).__pcStatus = st), s);
  await useFakeLibrary(page, LIBRARY);
  await openImport(page, "convert");
  await page.click("#cv-tab-queue");
  await expect(page.locator("#cv-q-now .eng-flat")).toHaveCount(0); // homr is reading this one
  await expect(page.locator("#cv-q-flat")).toBeVisible();
  await expect(page.locator("#cv-q-flat")).toContainText("Flat is out of credits (ran out 20 min ago, on Faure Elegie)");
  const recent = page.locator("#cv-q-recent li").first();
  await expect(recent.locator(".flat-out")).toHaveText("Flat: out of credits");
  await expect(recent).toContainText("3 left, this PDF needs 6");
  if (SHOTS) await page.screenshot({ path: shot("flat-out-queue", info.project.name), fullPage: true });
  // ✕ closes the box, and it stays closed (here and in Settings) until Flat runs out again
  await page.click("#cv-q-flat-x");
  await expect(page.locator("#cv-q-flat")).toBeHidden();
  await page.click("#cv-tab-review");
  await page.click("#cv-tab-queue");
  await expect(page.locator("#cv-q-flat")).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("lento.flat.closed"))).toBe(JSON.stringify(s.flat.since));
});
