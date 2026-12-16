/** Import › Convert: choose approved PDFs and queue them, the Review window (play, fix, flag for splitting), the To split list. */
import type { Page } from "@playwright/test";
import { expectOpensDriveFolder, openImport, pdfBytes, showReviewMore, test, expect } from "./fixtures";
import { sheetPdf } from "../perf/fixtures.mjs";

/** The To split list now opens from PDF review. */
async function openToSplit(page: Page): Promise<void> {
  await page.click("#imp-tab-review");
  await page.click("#cv-split-open");
}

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

test("on a phone, More shows the note, Edit, Drive and Flag for splitting", async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("phone"), "phones only: a bigger screen shows them all the time");
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await expect(page.locator("#rv-note")).toBeHidden();
  await page.click("#rv-more");
  for (const id of ["#rv-note", "#rv-edit", "#rv-drive", "#rv-split"]) await expect(page.locator(id)).toBeVisible();
  await page.click("#rv-more");
  await expect(page.locator("#rv-note")).toBeHidden();
  await page.click("#rv-close");
});

test("a fix in the Review window can be undone", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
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

test("Flag for splitting moves a PDF to the bottom and onto the To split list (PR #46, #51)", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await page.waitForTimeout(500); // let the PDF frame load and add its history entry
  const name = (await page.locator("#rv-name").textContent())!;
  await showReviewMore(page);
  await page.click("#rv-split");
  await expect(page.locator("#rv-split")).toHaveAttribute("aria-pressed", "true");
  await page.click("#rv-close");
  await expect(page.locator("#cv-rv-list li").last()).toContainText(name);
  await openToSplit(page);
  await expect(page.locator("#cv-split-list")).toContainText(name);
  await page.click('#cv-split-list button:has-text("Done")');
  await expect(page.locator("#cv-split-list li.done")).toHaveCount(1);
  await expect(page.locator("#cv-split-title")).not.toContainText("(");
  await page.click("#cv-split-close");
});

test("tapping a note in the Review window plays from there", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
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

test("the PDF splitter splits a PDF from this device into pieces", async ({ page }) => {
  await page.click("#cv-tab-review");
  await openToSplit(page).catch(() => {}); // the To split button only shows once something is flagged
  if (!(await page.locator("#cv-split").isVisible())) await page.evaluate(() => (document.getElementById("cv-split") as HTMLDialogElement).showModal());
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
  await page.click("#cv-tab-review");
  await openToSplit(page).catch(() => {});
  if (!(await page.locator("#cv-split").isVisible())) await page.evaluate(() => (document.getElementById("cv-split") as HTMLDialogElement).showModal());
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

/** Opens the splitter on a library PDF flagged for splitting, with saving to Drive stood in for. */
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
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  const name = (await page.locator("#rv-name").textContent())!;
  await showReviewMore(page);
  await page.click("#rv-split");
  await page.click("#rv-close");
  await openToSplit(page);
  await page.locator("#cv-split-list li", { hasText: name }).locator('button:has-text("Split")').click();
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

test("PDFs already split can be moved out of the library in one go, after a second tap", async ({ page }) => {
  await page.click("#cv-tab-review");
  await page.click(".cv-rv-open");
  await showReviewMore(page);
  await page.click("#rv-split");
  await page.click("#rv-close");
  await openToSplit(page);
  await expect(page.locator("#cv-originals")).toBeHidden();
  await page.click('#cv-split-list button:has-text("Done")');
  await expect(page.locator("#cv-originals")).toBeVisible();
  await expect(page.locator("#cv-originals-go")).toHaveText("Move 1 split original out of the library");
  await page.click("#cv-originals-go");
  await expect(page.locator("#cv-originals-go")).toHaveText("Tap again to move 1 PDF");
  expect(await sentSteps(page)).toHaveLength(0); // the first tap only asks
  await page.click("#cv-originals-go");
  await expect(page.locator("#cv-originals-note")).toContainText("Asked your PC to move 1 PDF");
  expect((await sentSteps(page)).map((r) => r.step)).toEqual(["move-split"]);
});

/** What the PC's library scan found (requests/_split_scan.json), for "Find PDFs to split". */
const SCAN = {
  format: "lento-split-scan",
  version: 1,
  state: "stopped",
  at: "2026-12-04T01:00:00+00:00",
  total: 4,
  checked: 3,
  files: {
    "elgar_salut/elgar_salut__x.pdf": { pages: 3, pieces: 3, kind: "set", cuts: [{ page: 2, y: 0, why: "first line indented, title at the top" }, { page: 3, y: 0 }] },
    "faure_elegie/faure_elegie__x.pdf": { pages: 6, pieces: 2, kind: "parts", cuts: [{ page: 4, y: 0 }] },
    "bach_suite/bach_suite__x.pdf": { pages: 3, pieces: 2, kind: "pieces", cuts: [{ page: 2, y: 0.5, why: "title between the lines" }] },
  },
};

async function openScan(page: Page, scan: unknown = SCAN): Promise<void> {
  await page.evaluate(async ([s, pdf]) => {
    (window as unknown as { __splitScan?: unknown }).__splitScan = s;
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    (DriveLibrary.prototype as unknown as Record<string, unknown>).downloadPdf = async () => Uint8Array.from(pdf as number[]).buffer;
  }, [scan, [...pdfBytes(3)]] as const);
  await page.click("#cv-tab-review");
  await openToSplit(page);
  await expect(page.locator("#cv-scan-list li")).toHaveCount(3);
}

test("Find PDFs to split shows what the PC's scan suggests, sorted and filtered", async ({ page }) => {
  await openScan(page);
  await expect(page.locator("#cv-scan-status")).toHaveText("Stopped: 3 of 4 PDFs checked. 3 to look at.");
  await expect(page.locator("#cv-scan-list li").first()).toContainText("Elgar Salut");
  await expect(page.locator("#cv-scan-list li").first()).toContainText("3 pieces in 3 pages · new piece on p. 2, 3");
  await expect(page.locator("#cv-scan-tabs [data-kind=parts]")).toHaveText("Score + part (1)");
  await page.click("#cv-scan-tabs [data-kind=parts]");
  await expect(page.locator("#cv-scan-list li")).toHaveCount(1);
  await expect(page.locator("#cv-scan-list li")).toContainText("Faure Elegie");
  await page.click("#cv-scan-tabs [data-kind=all]");

  // Add puts it on the To split list; Skip takes it off the suggestions for good
  await page.locator("#cv-scan-list li", { hasText: "Elgar Salut" }).locator('button:has-text("Add")').click();
  await expect(page.locator("#cv-split-list li", { hasText: "Elgar Salut" })).toBeVisible();
  await page.locator("#cv-scan-list li", { hasText: "Faure Elegie" }).locator('button:has-text("Skip")').click();
  await expect(page.locator("#cv-scan-list li")).toHaveCount(1);
  await expect(page.locator("#cv-scan-status")).toContainText("1 to look at");
});

test("Find PDFs to split asks the PC to start and stop", async ({ page }) => {
  await openScan(page);
  await expect(page.locator("#cv-scan-go")).toHaveText("Check new PDFs");
  await page.click("#cv-scan-go");
  await expect(page.locator("#cv-scan-go")).toHaveText("Stop scanning");
  await expect(page.locator("#cv-scan-status")).toContainText("Asked your PC to start");
  await page.click("#cv-scan-go");
  await expect(page.locator("#cv-scan-go")).toHaveText("Check new PDFs");
  const sent = await page.evaluate(() => (window as unknown as { __orgSent: { step: string }[] }).__orgSent.map((r) => r.step));
  expect(sent).toEqual(["start", "stop"]);
});

test("Split on a suggestion opens the splitter with the PC's cuts in place", async ({ page }) => {
  await openScan(page);
  await page.locator("#cv-scan-list li", { hasText: "Elgar Salut" }).locator('button:has-text("Split")').click();
  await expect(page.locator("#sp .sp-page")).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator("#sp-status")).toContainText("Your PC's scan suggests 3 pieces");
  await expect(page.locator("#sp-parts li")).toHaveCount(3);
  await expect(page.locator("#sp-parts")).toContainText("Suggested: first line indented");
  await page.click("#sp-close");
});

test("no scan yet: one button to start it", async ({ page }) => {
  await page.click("#cv-tab-review");
  await openToSplit(page);
  await expect(page.locator("#cv-scan-status")).toHaveText("Your PC hasn't scanned the library yet.");
  await expect(page.locator("#cv-scan-go")).toHaveText("Find PDFs to split");
  await expect(page.locator("#cv-scan-tabs")).toBeHidden();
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
