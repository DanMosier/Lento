/** Convert: choose PDFs and queue them, the Review window (play, fix), and the splitter. */
import type { Page } from "@playwright/test";
import { repeatXml, expectNothingBlocking, expectOpensDriveFolder, openImport, pdfBytes, showReviewMore, test, expect } from "./fixtures";
import { sheetPdf } from "../perf/fixtures.mjs";
import { readFileSync } from "node:fs";

test.beforeEach(async ({ page }) => {
  await openImport(page, "convert");
  await expect(page.locator("#cv-todo li").first()).toBeVisible();
});

test("lists PDFs without MusicXML, and queues the chosen ones", async ({ page }) => {
  await expect(page.locator("#cv-todo")).toContainText("Elgar Salut");
  await expect(page.locator("#cv-failed-box")).toContainText("Faure Elegie");
  await expect(page.locator("#cv-go")).toBeDisabled();
  await page.click("#cv-all");
  await expect(page.locator("#cv-go")).toBeEnabled();
  await page.click("#cv-go");
  await expect(page.locator("#cv-status")).not.toBeEmpty();
});

test("the Review window plays the score, then stops", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  await page.click("#rv-play");
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
  await page.click("#rv-play");
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "false");
  await page.click("#rv-close");
  await expect(page.locator("#rv")).toBeHidden();
});

test("PDF / Both / MusicXML switch what the Review window shows", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  for (const show of ["pdf", "xml", "both"]) {
    await page.click(`#rv [data-show="${show}"]`);
    await expect(page.locator("#rv-panes")).toHaveAttribute("data-show", show);
  }
  await page.click("#rv-close");
});

/** Opens the first conversion under Both, with a real PDF and its MusicXML (the Minuet example) in the stand-in library. */
async function openBoth(page: Page) {
  const file = (name: string) => readFileSync(new URL(`../public/examples/${name}`, import.meta.url));
  await page.evaluate(([pdf, xml]) => Object.assign(window, { __pdf: pdf, __xml: xml }), [file("minuet-in-g.pdf").toString("base64"), file("minuet-in-g.musicxml").toString("utf8")]);
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="both"]');
  await expect(page.locator("#rv-over-pages")).toHaveAttribute("data-bars", "32", { timeout: 20_000 });
  await expect(page.locator("#rv-over-pages .pdf-notes")).toBeVisible({ timeout: 15_000 });
}

test("Both draws the MusicXML's notes over the PDF, and a fix shows there at once", async ({ page }) => {
  await openBoth(page);
  const notes = page.locator("#rv-over-pages .pdf-notes");
  const missing = () => notes.evaluate((e) => Number((e as SVGElement).dataset.missing));
  const all = await notes.evaluate((e) => Number((e as SVGElement).dataset.notes));
  expect(all).toBeGreaterThan(100);
  expect(await missing()).toBeLessThan(all * 0.05);
  await expect(page.locator("#rv-over-note")).toContainText("notes");
  await expect(page.locator("#rv-pdf")).toBeHidden();
  await expect(page.locator("#rv-xml")).toBeHidden();
  if (process.env.LENTO_SHOTS) await page.screenshot({ path: `${process.env.LENTO_SHOTS}/both-${test.info().project.name}.png` });

  await page.fill("#rv-over-color", "#0055ff");
  await expect(notes).toHaveCSS("color", "rgb(0, 85, 255)");
  await page.fill("#rv-over-fade", "30");
  await expect(page.locator("#rv-over-pages canvas").first()).toHaveCSS("opacity", "0.3");

  // a clef the notes keep their names under: they move to other lines, so the print no longer agrees
  await page.click("#rv-fix summary");
  await page.selectOption("#rv-clef", { label: "Alto" });
  await page.uncheck("#rv-move");
  await page.click("#rv-clef-go");
  await expect.poll(missing, { timeout: 15_000 }).toBeGreaterThan(20);
  if (process.env.LENTO_SHOTS) await page.screenshot({ path: `${process.env.LENTO_SHOTS}/both-wrong-${test.info().project.name}.png` });
  await page.click("#rv-undo");
  await expect.poll(missing, { timeout: 15_000 }).toBeLessThan(all * 0.05);

  // away and back: nothing is read again
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  await page.click('#rv [data-show="both"]');
  await expect(notes).toBeVisible();
  await page.click("#rv-close");
  await expect(page.locator("#rv-over-pages")).toBeEmpty();
});

test("in Both, a tap on a bar plays from it, with the bar highlighted", async ({ page }) => {
  await openBoth(page);
  await page.click("#rv-play");
  const bar = page.locator("#rv-over-pages .pdf-bar");
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await page.click("#rv-play");
  await expect(bar).toBeHidden();
  const p = (await page.locator("#rv-over-pages .pdf-page").boundingBox())!;
  const signs = (await page.locator("#rv-over-pages .pdf-notes path.full").boundingBox())!;
  await page.mouse.click(p.x + p.width * 0.75, signs.y + 12);
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
  await expect(page.locator("#rv-play-at")).toHaveText(/m\. [2-9]/);
  await page.click("#rv-play");
  await page.click("#rv-full"); // full screen: its buttons zoom the PDF
  const wide = async () => (await page.locator("#rv-over-pages .pdf-page").boundingBox())!.width;
  const before = await wide();
  await page.click("#rv-zoom-in");
  await expect.poll(wide).toBeGreaterThan(before);
  await page.click("#rv-full-exit");
  await page.click("#rv-close");
});

/** Where the n-th note of the page is, on the screen. */
async function notePoint(page: Page, n: number) {
  return page.locator("#rv-over-pages .pdf-notes").evaluate((svg, n) => {
    const full = svg.querySelector("path.signs, path.full")!.ownerSVGElement!;
    const ovals = [...svg.querySelectorAll("path.full")].flatMap((p) => [...p.getAttribute("d")!.matchAll(/M(-?\d+) (-?\d+)A(\d+) \d+ -?\d+ 0 1 (-?\d+) (-?\d+)A/g)]); // note heads are the only ovals of two arcs drawn this way
    const heads = ovals.filter((m) => Number(m[2]) !== Number(m[5])).map((m) => ({ x: (Number(m[1]) + Number(m[4])) / 2, y: (Number(m[2]) + Number(m[5])) / 2 }));
    const at = new DOMPoint(heads[n].x, heads[n].y).matrixTransform(full.getScreenCTM()!);
    return { x: at.x, y: at.y };
  }, n);
}

test("Edit notes: a note is chosen on the PDF, moved, made longer, taken out, and Approve saves it", async ({ page }) => {
  await openBoth(page);
  const notes = page.locator("#rv-over-pages .pdf-notes");
  const missing = () => notes.evaluate((e) => Number((e as SVGElement).dataset.missing));
  const count = () => notes.evaluate((e) => Number((e as SVGElement).dataset.notes));
  const [all, off] = [await count(), await missing()];
  await page.click("#rv-ed-go");
  await expect(page.locator("#rv-ed-title")).toHaveText("Tap a note on the PDF");
  await expect(page.locator("#rv-ed-up")).toBeDisabled();
  await expectNothingBlocking(page, "Review, editing notes");
  const p = await notePoint(page, 2);
  if (test.info().project.use.hasTouch) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
  await expect(page.locator(".pdf-pick")).toBeVisible();
  const title = page.locator("#rv-ed-title");
  await expect(title).toHaveText(/^Measure \d+ · [A-G]/);
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "false"); // a tap no longer plays
  const was = await title.textContent();

  // up two lines: it isn't on the print there; back down, and it is
  for (let i = 0; i < 2; i++) await page.click("#rv-ed-up");
  await expect(title).not.toHaveText(was!);
  await expect(page.locator("#rv-ed-say")).toContainText("is now");
  await expect.poll(missing).toBe(off + 1);
  if (process.env.LENTO_SHOTS) await page.screenshot({ path: `${process.env.LENTO_SHOTS}/edit-moved-${test.info().project.name}.png` });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(title).toHaveText(was!);
  await expect.poll(missing).toBe(off);

  await page.click('#rv-ed-lengths [aria-label="half"]');
  await expect(title).toContainText("half");
  await expect(page.locator("#rv-ed-beats")).toHaveAttribute("data-off", "");
  await page.click("#rv-ed-undo");
  await expect(title).toHaveText(was!);
  await expect(page.locator("#rv-ed-beats")).not.toHaveAttribute("data-off", "");

  await page.click("#rv-ed-delete");
  await expect.poll(count).toBe(all - 1);
  await page.keyboard.press("Control+z");
  await expect.poll(count).toBe(all);
  await page.click("#rv-ed-rest");
  await expect(title).toContainText("rest");
  await expect.poll(count).toBe(all - 1);
  await expect(page.locator(".pdf-pick")).toBeVisible(); // a rest can be chosen too
  await page.click("#rv-ed-next");
  await expect(title).not.toContainText("rest");
  await page.keyboard.press("ArrowLeft");
  await expect(title).toContainText("rest");

  // full screen keeps the buttons
  await page.keyboard.press("Escape");
  await expect(page.locator("#rv-ed")).toBeHidden();
  await expect(page.locator("#rv")).toBeVisible();
  await page.click("#rv-full");
  await page.click("#rv-full-edit");
  await expect(page.locator("#rv-ed-done")).toBeVisible();
  await expect(page.locator("#rv-play")).toBeHidden();
  await page.click("#rv-ed-done");
  await page.click("#rv-full-exit");

  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).writeFixedScore = async (_piece: string, _name: string, xml: string) => void Object.assign(window, { __fixed: xml });
  });
  await page.click("#rv-approve");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __fixed?: string }).__fixed?.match(/<rest\b/g)?.length ?? 0)).toBeGreaterThan(0);
  await page.locator("#rv-close").click();
});

test("Edit notes: a missing note is added by tapping where it is printed, and bars are added and deleted", async ({ page }) => {
  await openBoth(page);
  const notes = page.locator("#rv-over-pages .pdf-notes");
  const missing = () => notes.evaluate((e) => Number((e as SVGElement).dataset.missing));
  const count = () => notes.evaluate((e) => Number((e as SVGElement).dataset.notes));
  const tap = (p: { x: number; y: number }) => (test.info().project.use.hasTouch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  const [all, off] = [await count(), await missing()];
  const title = page.locator("#rv-ed-title");
  await page.click("#rv-ed-go");
  const p = await notePoint(page, 3);
  await tap(p);
  await expect(title).toHaveText(/^Measure 1 · /);
  const was = await title.textContent();
  await page.click("#rv-ed-delete");
  await expect.poll(count).toBe(all - 1);

  await page.click("#rv-ed-add");
  await expect(page.locator("#rv-ed-say")).toContainText("Tap each missing note");
  await tap({ x: p.x + 2, y: p.y + 2 }); // not quite on it: the printed head is found
  await expect.poll(count).toBe(all);
  await expect(title).toHaveText(was!);
  await expect.poll(missing).toBe(off);
  await expect(page.locator(".pdf-pick")).toBeVisible();
  await tap(p); // it is there now
  await expect(page.locator("#rv-ed-say")).toContainText("already there");
  await page.click("#rv-ed-add");
  await expect(page.locator("#rv-ed-add")).toHaveAttribute("aria-pressed", "false");

  await page.click("#rv-ed-bars");
  await expectNothingBlocking(page, "Review, editing bars");
  for (const id of ["#rv-ed-undo", "#rv-ed-bar-delete"]) await expect(page.locator(id)).toBeInViewport({ ratio: 1 }); // nothing runs off the side
  if (process.env.LENTO_SHOTS) await page.screenshot({ path: `${process.env.LENTO_SHOTS}/edit-bars-${test.info().project.name}.png` });
  await page.click("#rv-ed-bar-after");
  await expect(title).toHaveText("Measure 2 · whole-bar rest");
  await expect(page.locator("#rv-over-pages")).toHaveAttribute("data-bars", /3[23]/, { timeout: 15_000 });
  await expect(page.locator("#rv-ed-say")).toHaveText("Empty measure 2 added.");
  await page.click("#rv-ed-bar-delete");
  await expect(page.locator("#rv-ed-say")).toHaveText("Measure 2 taken out.");
  await expect.poll(async () => [await count(), await missing()], { timeout: 15_000 }).toEqual([all, off]);
  for (let i = 0; i < 4; i++) await page.click("#rv-ed-undo"); // both bars, the added note, the deleted one
  await expect(page.locator("#rv-ed-undo")).toBeDisabled();
  await expect.poll(async () => [await count(), await missing()], { timeout: 15_000 }).toEqual([all, off]);
  await expect(title).toHaveText(was!);
  await page.keyboard.press("Escape");
  await page.click("#rv-close");
});

test("Both looks for the notes only in the part of the PDF that was converted", async ({ page }) => {
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).readSidecar = async () => ({ format: "lento-crop", version: 1, status: "set", pages: 1, keep: [{ start: 1, startY: 0, end: 1, endY: 0.3 }] });
    localStorage.setItem("lento.import.crop", JSON.stringify({ "saint_swan__x.pdf": "page 1 of 1 (part of page 1)", "bach_suite__x.pdf": "page 1 of 1 (part of page 1)" }));
  });
  const file = (name: string) => readFileSync(new URL(`../public/examples/${name}`, import.meta.url));
  const twelve = file("minuet-in-g.musicxml").toString("utf8").replace(/<measure number="(\d+)"[\s\S]*?<\/measure>/g, (m, n) => (Number(n) <= 12 ? m : "")); // the first two lines
  await page.evaluate(([pdf, xml]) => Object.assign(window, { __pdf: pdf, __xml: xml }), [file("minuet-in-g.pdf").toString("base64"), twelve]);
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="both"]');
  const notes = page.locator("#rv-over-pages .pdf-notes");
  await expect(notes).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#rv-over-note")).toContainText(/^All \d+ notes are on the PDF\.$/);
  const low = await notes.evaluate((e) => ((e as SVGSVGElement).getBBox().y + (e as SVGSVGElement).getBBox().height) / (e as SVGSVGElement).viewBox.baseVal.height);
  expect(low).toBeLessThan(0.3);
  await page.click("#rv-close");
});

test("Both says why when the PDF can't be had", async ({ page }) => {
  await page.evaluate(async () => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).downloadPdf = async () => Promise.reject(new Error("offline"));
  });
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="both"]');
  await expect(page.locator("#rv-over-note")).toHaveText("Couldn't show the PDF: offline");
  await page.click("#rv-close");
});

test("the Review window opens the PDF in a new tab", async ({ page }) => {
  await page.context().route("https://drive.example/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>PDF</p>" }));
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await expect(page.locator("#rv-pdf-tab")).toBeEnabled();
  const [tab] = await Promise.all([page.context().waitForEvent("page", { timeout: 8000 }), page.click("#rv-pdf-tab")]);
  await tab.waitForURL("https://drive.example/file/d/1/view", { timeout: 8000 });
  await tab.close();
  await expect(page.locator("#rv")).toBeVisible(); // the review stays open behind it
  await page.click("#rv-close");
});

test("full screen shows only the score, zooms, and the phone's Back leaves it first", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  await page.click("#rv-full");
  await expect(page.locator("#rv-approve")).toBeHidden();
  await expect(page.locator("#rv-full-exit")).toBeVisible();
  const tall = async () => (await page.locator("#rv-xml svg").first().boundingBox())!.height;
  const before = await tall();
  await page.click("#rv-zoom-in");
  await expect.poll(tall).toBeGreaterThan(before);
  await page.click("#rv-zoom-out");
  await page.keyboard.press("Escape"); // like Back: leaves full screen, the window stays
  await expect(page.locator("#rv-approve")).toBeVisible();
  await expect(page.locator("#rv")).toBeVisible();
  await page.click("#rv-full");
  await page.click("#rv-full-exit");
  await expect(page.locator("#rv-approve")).toBeVisible();
  await page.click("#rv-close");
});

test("on a phone, More shows the note, Edit and Drive", async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("phone"), "phones only: a bigger screen shows them all the time");
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await expect(page.locator("#rv-note")).toBeHidden();
  await page.click("#rv-more");
  for (const id of ["#rv-note", "#rv-edit", "#rv-drive"]) await expect(page.locator(id)).toBeVisible();
  await page.click("#rv-more");
  await expect(page.locator("#rv-note")).toBeHidden();
  await page.click("#rv-close");
});

test("the Fix box has a down arrow that folds it away, and keeps the fixes made", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  const title = page.locator("#rv-fix summary");
  const arrow = () => title.evaluate((e) => getComputedStyle(e, "::after").content);
  expect(await arrow()).toContain("Show ▴");
  await title.click();
  expect(await arrow()).toContain("Hide ▾");
  await page.click("#rv-key-go");
  await expect(page.locator("#rv-fix-count")).toContainText("1 unsaved");
  // the title bar stays in reach when the fixes are scrolled
  await page.locator("#rv-undo").scrollIntoViewIfNeeded();
  await expect(title).toBeInViewport();
  await title.click();
  await expect(page.locator("#rv-key-go")).toBeHidden();
  await expect(page.locator("#rv-fix-count")).toContainText("1 unsaved");
  await title.click();
  await expect(page.locator("#rv-undo")).toBeEnabled();
  await page.click("#rv-undo");
  await page.click("#rv-close");
});

test("a fix in the Review window can be undone", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  await page.click("#rv-fix summary");
  await page.click("#rv-key-go");
  await expect(page.locator("#rv-undo")).toBeEnabled();
  await page.click("#rv-undo");
  await expect(page.locator("#rv-undo")).toBeDisabled();
  await page.click("#rv-close");
});

test("the Review window's tempo shows the default, and a new one is a fix that plays and can be undone", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#rv-tempo")).toHaveValue("90"); // the stand-in score gives no tempo
  await expect(page.locator("#rv-tempo-note")).not.toHaveAttribute("hidden"); // (folded away on a phone)
  await page.click("#rv-play");
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
  await page.fill("#rv-tempo", "66");
  await page.press("#rv-tempo", "Enter");
  await expect(page.locator("#rv-status")).toContainText("Tempo 66 BPM");
  await expect(page.locator("#rv-tempo-note")).toHaveAttribute("hidden", ""); // now the score's own
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 }); // playing on at the new tempo
  await expect(page.locator("#rv-xml svg")).toContainText("66"); // the mark is drawn
  await page.click("#rv-play");
  await page.fill("#rv-tempo", "5"); // out of range: refused, nothing changes
  await page.press("#rv-tempo", "Enter");
  await expect(page.locator("#rv-status")).toContainText("between 10 and 500");
  await expect(page.locator("#rv-tempo")).toHaveValue("66");
  await page.click("#rv-fix summary");
  await expect(page.locator("#rv-changes")).toContainText("Tempo 66 BPM");
  await page.click("#rv-undo");
  await expect(page.locator("#rv-tempo")).toHaveValue("90");
  await page.click("#rv-close");
});

test("Approve takes a score off the To review list", async ({ page }) => {
  await page.click("#cv-tab-review");
  const before = await page.locator("#cv-rv-list li").count();
  await page.click(".cv-rv-open");
  await page.click("#rv-approve");
  await page.locator("#rv-close").click({ timeout: 2000 }).catch(() => {}); // approving the last one may close it
  await expect(page.locator("#rv")).toBeHidden();
  await expect(page.locator("#cv-rv-list li .cv-rv-open")).toHaveCount(before - 1);
});

test("Review tab: select all and reject, then select all rejected and reconvert", async ({ page }) => {
  await page.click("#cv-tab-review");
  await expect(page.locator("#cv-rv-acts")).toBeHidden();
  await page.click("#cv-rv-all");
  await expect(page.locator("#cv-rv-count")).toHaveText("2 selected");
  await expect(page.locator(".cv-rv-box:checked")).toHaveCount(2);
  await page.click("#cv-rv-reject");
  await expect(page.locator("#cv-status")).toHaveText(/^Rejected 2\. Your PC moves rejected MusicXML to "Deleted \(recoverable\)"/);
  await expect(page.locator("#cv-rv-list")).toContainText("Nothing left to review.");
  await expect(page.locator("#cv-rv-acts")).toBeHidden();

  await page.click("#cv-rv-rejected");
  await expect(page.locator("#cv-rv-filter")).toHaveValue("rejected");
  await expect(page.locator("#cv-rv-count")).toHaveText("2 selected");
  await expect(page.locator("#cv-rv-redo")).toHaveText("Reconvert 2");
  await page.click("#cv-rv-redo"); // all rejected: no second tap needed
  await expect(page.locator("#cv-status")).toContainText("Queued 2 to reconvert");
  expect(await page.evaluate(() => (window as unknown as { lastRequest: unknown }).lastRequest)).toEqual({ count: 2, reconvert: true });
  // back under To review, waiting for the PC: marked, and nothing to tick until the new MusicXML arrives
  await page.selectOption("#cv-rv-filter", "todo");
  await expect(page.locator("#cv-rv-list .rv-badge.reconverting")).toHaveCount(2);
  await expect(page.locator(".cv-rv-box:disabled")).toHaveCount(2);
  await expect(page.locator("#cv-tab-review")).toHaveText("Review");
  await page.click("#cv-tab-queue");
  await expect(page.locator("#cv-q-pickup")).toContainText("Saint-Saens Swan");
});

test("Review tab: batch Approve, and Reconvert of approved scores asks for a second tap", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.locator("#cv-rv-list li", { hasText: "Bach Suite" }).locator(".cv-rv-box").check();
  await expect(page.locator("#cv-rv-count")).toHaveText("1 selected");
  await page.click("#cv-rv-approve");
  await expect(page.locator("#cv-status")).toHaveText("Approved 1.");
  await expect(page.locator("#cv-rv-list li .cv-rv-open")).toHaveCount(1);
  await page.selectOption("#cv-rv-filter", "approved");
  await page.click("#cv-rv-all");
  await page.click("#cv-rv-redo");
  await expect(page.locator("#cv-rv-redo")).toHaveText("Sure? Reconvert 1");
  await expect(page.locator("#cv-status")).toContainText("Tap again");
  expect(await page.evaluate(() => (window as unknown as { lastRequest?: unknown }).lastRequest)).toBeUndefined();
  await page.click("#cv-rv-redo");
  await expect(page.locator("#cv-status")).toContainText("Queued 1 to reconvert");
});

test("tapping a note in the Review window plays from there", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  const head = page.locator("#rv-xml svg .vf-notehead").last();
  await head.scrollIntoViewIfNeeded();
  const box = (await head.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator("#rv-play")).toHaveAttribute("aria-pressed", "true", { timeout: 5000 });
  await expect(page.locator("#rv-play-at")).not.toHaveText("m. 1"); // the last note is in measure 2
  await page.click("#rv-play");
  await page.click("#rv-close");
});

test("the PDF splitter shows pages scanned as black-and-white fax images", async ({ page }) => {
  // fax-scan.pdf: one page of ruled lines stored as a CCITT fax image, the way many scanned books (IMSLP, the
  // Clarinet Institute) are. pdf.js needs its decoder files for these, or the page comes out white.
  const scan = readFileSync(new URL("./fax-scan.pdf", import.meta.url));
  await page.setInputFiles("#cv-split-file", { name: "fax-scan.pdf", mimeType: "application/pdf", buffer: scan });
  await expect(page.locator("#sp .sp-page")).toHaveCount(1, { timeout: 20_000 });
  const inked = () =>
    page.locator("#sp .sp-page canvas").evaluate((c: HTMLCanvasElement) => {
      const px = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let dark = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] < 128) dark++;
      return dark / (c.width * c.height);
    });
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(0.05);
});

test("the PDF splitter splits a PDF from this device into pieces", async ({ page }) => {
  await page.setInputFiles("#cv-split-file", { name: "two-pieces.pdf", mimeType: "application/pdf", buffer: pdfBytes(3) });
  await expect(page.locator("#sp .sp-page")).toHaveCount(3, { timeout: 20_000 });
  await splitAtTop(page, 3); // a second piece starts on page 3
  await expect(page.locator("#sp-parts li")).toHaveCount(2);
  await expect(page.locator("#sp-download")).toHaveText("Download 2 PDFs");
  await expect(page.locator("#sp .sp-open")).toHaveCount(0); // no ✂ button: tapping the page opens it
  // the Piece tag sits at the top of the page it starts on
  const cell = (await page.locator('#sp .sp-page[data-page="3"] .sp-thumb').boundingBox())!;
  const tag = (await page.locator('#sp .sp-page[data-page="3"] .sp-mark').boundingBox())!;
  expect(tag.y - cell.y).toBeLessThan(cell.height / 4);
  // the list of pieces folds down to its title bar, for more room for the pages, and stays folded next time
  const box = (await page.locator(".sp-parts-box").boundingBox())!.height;
  await expect(page.locator(".sp-fold")).toHaveText("Hide ▾");
  await page.click("#sp-parts-title");
  await expect(page.locator("#sp-parts")).toBeHidden();
  await expect(page.locator(".sp-fold")).toHaveText("Show ▴");
  // (a phone on its side keeps the buttons beside the list, so the row stays their height)
  if (page.viewportSize()!.height > 500) await expect.poll(async () => (await page.locator(".sp-parts-box").boundingBox())!.height).toBeLessThan(box - 20);
  expect(await page.evaluate(() => localStorage.getItem("lento.split.piecesOpen"))).toBe("false");
  await page.click("#sp-parts-title");
  await expect(page.locator("#sp-parts")).toBeVisible();
  await page.click("#sp-close");
  await expect(page.locator("#sp")).toBeHidden();
});

/** Opens page `n` of the splitter large, splits at its top, and goes back to the pages. */
async function splitAtTop(page: Page, n: number) {
  await page.locator(`#sp .sp-page[data-page="${n}"]`).click();
  await expect(page.locator("#sp-view")).toBeVisible();
  await page.click("#sp-top");
  await expect(page.locator("#sp-top")).toHaveText("✓ Split at top of this page");
  await page.click("#sp-view-done");
}

async function openSplitterWith(page: Page, name: string, buffer: Buffer) {
  await page.setInputFiles("#cv-split-file", { name, mimeType: "application/pdf", buffer });
}

test("the PDF splitter suggests where pieces start, inside pages too", async ({ page }) => {
  // pieces start on page 1, partway down page 2, at the top of page 4 and partway down page 5; no bookmarks
  const book = Buffer.from(sheetPdf(6, [], [[1, 0], [2, 4], [4, 0], [5, 2]]));
  await openSplitterWith(page, "book.pdf", book);
  await expect(page.locator("#sp .sp-page")).toHaveCount(6, { timeout: 20_000 });
  await page.click("#sp-suggest");
  await expect(page.locator("#sp-status")).toContainText("Suggested 3 splits (2 inside a page)", { timeout: 20_000 });
  await expect(page.locator("#sp-parts li")).toHaveCount(4);
  await expect(page.locator("#sp-parts .sp-range")).toHaveText(["p. 1–2 (upper part)", "p. 2 (lower part)–3", "p. 4–5 (upper part)", "p. 5 (lower part)–6"]);
  await expect(page.locator("#sp-parts li").nth(1)).toContainText("Suggested: first line indented");
  await expect(page.locator('#sp .sp-page[data-page="2"] .sp-cutmark')).toHaveCount(1);
});

test("the page view adds, moves and removes a cut inside a page", async ({ page }) => {
  await openSplitterWith(page, "book.pdf", Buffer.from(sheetPdf(3)));
  await expect(page.locator("#sp .sp-page")).toHaveCount(3, { timeout: 20_000 });
  await page.click('#sp .sp-page[data-page="2"]'); // tapping a page opens it large
  await expect(page.locator("#sp-view")).toBeVisible();
  await expect(page.locator("#sp-view-page")).toHaveText("Page 2 of 3");
  const sheet = page.locator("#sp-sheet");
  await expect(sheet.locator("canvas")).toBeVisible();
  // the page fits the width of the screen (up to 1200 px on a big one)
  await expect
    .poll(() =>
      sheet.evaluate((e) => {
        const body = e.parentElement!;
        const css = getComputedStyle(body);
        const room = Math.min(1200, body.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight));
        return Math.abs(e.getBoundingClientRect().width - room) <= 2;
      }),
    )
    .toBe(true);
  await expect(sheet.locator(".sp-guide").first()).toBeAttached({ timeout: 15_000 }); // the gaps between lines, to snap to
  const box = (await sheet.boundingBox())!;
  await sheet.click({ position: { x: box.width / 2, y: box.height * 0.5 } });
  await expect(sheet.locator(".sp-line")).toHaveCount(1);
  await expect(page.locator("#sp-parts li")).toHaveCount(2);
  await expect(page.locator("#sp-parts .sp-range").nth(1)).toHaveText("p. 2 (lower part)–3");
  // drag it up a few lines
  const handle = sheet.locator(".sp-handle");
  await handle.scrollIntoViewIfNeeded();
  const h = (await handle.boundingBox())!;
  const before = await sheet.locator(".sp-line").evaluate((e) => parseFloat((e as HTMLElement).style.top));
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2 - box.height * 0.2, { steps: 5 });
  await page.mouse.up();
  const after = await sheet.locator(".sp-line").evaluate((e) => parseFloat((e as HTMLElement).style.top));
  expect(after).toBeLessThan(before - 10);
  // the top of the page, then remove both
  await page.click("#sp-top");
  await expect(page.locator("#sp-parts li")).toHaveCount(3);
  await sheet.locator(".sp-line:not(.at-top) .sp-del").click();
  await expect(page.locator("#sp-parts li")).toHaveCount(2);
  await page.click("#sp-view-done");
  await expect(page.locator("#sp-grid")).toBeVisible();
  await page.locator("#sp-parts .sp-join").click(); // ✕ in the list joins piece 2 back onto piece 1
  await expect(page.locator("#sp-parts li")).toHaveCount(1);
  await page.click("#sp-close");
});

test("a conversion the converter flagged shows a Check badge and what it found", async ({ page }) => {
  await page.click("#cv-tab-review");
  const swan = page.locator("#cv-rv-list li", { hasText: "Saint-Saens Swan" });
  await expect(swan).toContainText("Check");
  await swan.locator(".cv-rv-open").click();
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#rv-found")).toBeVisible();
  await expect(page.locator("#rv-found")).toContainText("116 slurs");
  await page.click("#rv-close");
});

test("Open in Drive in the Review window opens that piece's folder", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.locator("#cv-rv-list li", { hasText: "Saint-Saens Swan" }).locator(".cv-rv-open").click();
  await showReviewMore(page);
  await expectOpensDriveFolder(page, "#rv-drive", "saint_swan");
  await page.click("#rv-close");
});

/** Opens the splitter on a library PDF waiting to convert (its Split button), with saving to Drive stood in for. */
async function splitFlagged(page: Page): Promise<string> {
  await page.evaluate(async (pdf) => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    P.downloadPdf = async () => Uint8Array.from(pdf).buffer;
    P.saveSplit = async (folder: string, files: { name: string }[], progress: (n: number) => void) => {
      files.forEach((_, i) => progress(i + 1));
      return { names: files.map((f) => f.name), link: `https://drive.google.com/drive/folders/inbox-${encodeURIComponent(folder)}` };
    };
  }, [...pdfBytes(3)]);
  await page.locator("#cv-todo .cv-split").first().click();
  await expect(page.locator("#sp .sp-page")).toHaveCount(3, { timeout: 20_000 });
  return (await page.locator("#sp-name").textContent())!;
}

test("after saving a split, it offers a collection of the pieces, named after the PDF", async ({ page }) => {
  const title = await splitFlagged(page);
  await splitAtTop(page, 3); // a second piece starts on page 3
  await expect(page.locator("#sp-collect")).toBeHidden();
  await page.click("#sp-save");
  await expect(page.locator("#sp-status")).toContainText("Saved 2 PDFs");
  await expect(page.locator("#sp-collect")).toBeVisible();
  await expect(page.locator("#sp-collect-ask")).toContainText("these 2 pieces");
  await expect(page.locator("#sp-collect-name")).toHaveValue(title);
  await page.fill("#sp-collect-name", `${title} (all)`);
  await page.click('#sp-collect button:has-text("Collection (setlist)")');
  await expect(page.locator("#sp-collect")).toBeHidden();
  await expect(page.locator("#sp-status")).toContainText(`Collection “${title} (all)” made`);
  await expect(page.locator("#sp-status a")).toHaveCount(1); // the link to the saved folder stays
  const sets = await page.evaluate(() => JSON.parse(localStorage.getItem("lento.library.lists") ?? "{}").setlists);
  const made = Object.values(sets as Record<string, { name: string; pieces: string[] }>);
  expect(made).toHaveLength(1);
  expect(made[0].name).toBe(`${title} (all)`);
  expect(made[0].pieces).toHaveLength(2);
  expect(made[0].pieces[0]).toMatch(/^inbox:inbox\/.+ \(split\)\/.+\.pdf$/);
});

test("after saving a split, it can make the pieces movements of one work instead", async ({ page }) => {
  const title = await splitFlagged(page);
  await splitAtTop(page, 3);
  await page.click("#sp-save");
  await expect(page.locator("#sp-collect")).toBeVisible();
  await page.click('#sp-collect button:has-text("Movements of one work")');
  await expect(page.locator("#sp-collect")).toBeHidden();
  await expect(page.locator("#sp-status")).toContainText(`Work “${title}” made`);
  const works = await page.evaluate(() => JSON.parse(localStorage.getItem("lento.library.works") ?? "{}").works);
  const made = Object.values(works as Record<string, { title: string; movements: string[] }>);
  expect(made).toHaveLength(1);
  expect(made[0].title).toBe(title);
  expect(made[0].movements).toHaveLength(2);
  expect(made[0].movements[0]).toMatch(/^inbox:inbox\/.+ \(split\)\/.+\.pdf$/);
  const sets = await page.evaluate(() => JSON.parse(localStorage.getItem("lento.library.lists") ?? "{}").setlists ?? {});
  expect(Object.keys(sets)).toHaveLength(0);
});

test("No thanks leaves the split without a collection", async ({ page }) => {
  await splitFlagged(page);
  await splitAtTop(page, 2);
  await page.click("#sp-save");
  await expect(page.locator("#sp-collect")).toBeVisible();
  await page.click('#sp-collect button:has-text("No thanks")');
  await expect(page.locator("#sp-collect")).toBeHidden();
  const sets = await page.evaluate(() => JSON.parse(localStorage.getItem("lento.library.lists") ?? "{}").setlists ?? {});
  expect(Object.keys(sets)).toHaveLength(0);
});

type Sent = { step: string; piece?: string; pdf?: string }[];
const sentSteps = (page: Page) => page.evaluate(() => ((window as unknown as { __orgSent?: Sent }).__orgSent ?? []));

test("after saving a split, the PC is asked to move the original out of the library", async ({ page }) => {
  await splitFlagged(page);
  await expect(page.locator("#sp-move")).toBeChecked();
  await splitAtTop(page, 3);
  await page.click("#sp-save");
  await expect(page.locator("#sp-status")).toContainText("Originals (pre-split)");
  const sent = (await sentSteps(page)).filter((r) => r.step === "move");
  expect(sent).toHaveLength(1);
  expect(sent[0].piece).toBeTruthy();
  expect(sent[0].pdf).toMatch(/\.pdf$/);
});

test("unticking Move the original keeps it in the library, and is remembered", async ({ page }) => {
  await splitFlagged(page);
  await page.uncheck("#sp-move");
  await splitAtTop(page, 3);
  await page.click("#sp-save");
  await expect(page.locator("#sp-status")).toContainText("Saved 2 PDFs");
  await expect(page.locator("#sp-status")).not.toContainText("Originals");
  expect((await sentSteps(page)).filter((r) => r.step === "move")).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem("lento.split.moveOriginal"))).toBe("false");
});

test("Send to Flat asks once, then queues that PDF on the PC for Flat", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await showReviewMore(page);
  await page.click("#rv-flat");
  await expect(page.locator("#rv-flat")).toContainText("Sure?");
  expect(await page.evaluate(() => (window as unknown as { lastRequest?: unknown }).lastRequest)).toBeUndefined();
  await page.click("#rv-flat");
  await expect(page.locator("#rv-flat")).toHaveText("Send to Flat");
  expect(await page.evaluate(() => (window as unknown as { lastRequest: unknown }).lastRequest)).toEqual({ count: 1, reconvert: true, engine: "flat" });
});

test("the PC's scan grade shows beside a PDF waiting to convert, and in Review", async ({ page }) => {
  await expect(page.locator("#cv-todo li", { hasText: "elgar" }).first()).toContainText("Poor scan");
  await expect(page.locator("#cv-todo li", { hasText: "elgar" }).first()).toContainText("very small print");
  await page.click("#cv-tab-review");
  await expect(page.locator("#cv-rv-list li", { hasText: "saint" }).first()).toContainText("Check scan");
});

test("tapping a piece in To convert opens its window, as in the Library; the checkbox still ticks it", async ({ page }) => {
  const row = page.locator("#cv-todo li", { hasText: "Elgar Salut" });
  await row.locator('input[type="checkbox"]').check();
  await expect(page.locator("#cv-go")).toBeEnabled();
  await expect(page.locator("#lib-detail")).not.toBeVisible();
  await row.locator(".cv-row-info").click();
  await expect(page.locator("#lib-detail")).toBeVisible();
  await expect(page.locator("#lib-detail-body")).toContainText("Elgar Salut");
  await expect(page.locator("#lib-detail .lib-edit-btn")).toBeVisible();
  if (process.env.LENTO_SHOTS) await page.screenshot({ path: `${process.env.LENTO_SHOTS}/piece-window-${test.info().project.name}.png` });
  await page.click("#lib-detail-close");
  await expect(page.locator("#lib-detail")).not.toBeVisible();
  await expect(row.locator('input[type="checkbox"]')).toBeChecked(); // the tap didn't change the tick
  await expect(page.locator("#view-library #lib-detail")).toHaveCount(1); // back where the Library keeps it
});

test("Review plays the repeats, and says which measure is heard", async ({ page }) => {
  await page.evaluate((xml) => Object.assign(window, { __xml: xml }), repeatXml(160));
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.click('#rv [data-show="xml"]');
  await expect(page.locator("#rv-xml svg").first()).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => {
    const seen = ((window as unknown as { heard: string[] }).heard = [] as string[]);
    new MutationObserver(() => {
      const m = document.querySelector("#rv-play-at")!.textContent!.replace("m. ", "");
      if (m && seen.at(-1) !== m) seen.push(m);
    }).observe(document.querySelector("#rv-play-at")!, { childList: true, characterData: true, subtree: true });
  });
  await page.click("#rv-play");
  await expect(page.locator("#rv-play")).toContainText("Stop");
  await expect(page.locator("#rv-play")).toContainText("Play", { timeout: 20_000 });
  expect(await page.evaluate(() => (window as unknown as { heard: string[] }).heard.join(" "))).toBe("1 2 1 3");
});
