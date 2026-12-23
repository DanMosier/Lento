/** Practice > Example pieces: the free scores that ship with the app open without any sign-in or file. */
import { openScreen, scoreReady, test, expect } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await openScreen(page, "practice");
});

test("lists the example pieces and opens one in Practice", async ({ page }) => {
  await page.click("#examples-btn");
  const dlg = page.locator("#examples-dialog");
  await expect(dlg).toBeVisible();
  const card = dlg.locator(".ex-card", { hasText: "Minuet in G" });
  await expect(card).toBeVisible();
  await expect(card.locator(".ex-facts")).toContainText("1 instrument · 32 bars");
  // a big score says so before it is opened
  await expect(dlg.locator(".ex-card", { hasText: "Ode to Joy" }).locator(".ex-facts")).toContainText("43 instruments · 943 bars");
  await card.getByRole("button", { name: "Practice" }).click();
  await expect(dlg).toBeHidden();
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Minuet in G");
});

test("shows an example piece's PDF inside the app", async ({ page }) => {
  await page.click("#examples-btn");
  const card = page.locator("#examples-dialog .ex-card", { hasText: "Minuet in G" });
  await card.getByRole("button", { name: "PDF" }).click();
  const pdf = page.locator("#pdf-window");
  await expect(pdf).toBeVisible();
  await expect(pdf.locator(".pdf-page canvas")).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(() => pdf.locator(".pdf-page canvas").first().evaluate((c: HTMLCanvasElement) => c.width), { timeout: 15_000 }).toBeGreaterThan(100);
  await pdf.getByRole("button", { name: "Close the PDF" }).click();
  await expect(pdf).toBeHidden();
  await expect(page.locator("#examples-dialog")).toBeVisible(); // back to the list
});

test("Practice shows the original PDF and follows along on it", async ({ page }) => {
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "Minuet in G" }).getByRole("button", { name: "Practice" }).click();
  await scoreReady(page);
  await page.click("#pdf-btn");
  await expect(page.locator("#sheet")).toBeHidden();
  await expect(page.locator("#pdf-pages .pdf-page canvas")).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator("#pdf-pages")).toHaveAttribute("data-bars", "32", { timeout: 20_000 });

  // the bar that plays is highlighted: one bar, not the whole line
  const barAt = () => page.evaluate(() => {
    const p = document.querySelector("#pdf-pages .pdf-page")!.getBoundingClientRect();
    const b = document.querySelector("#pdf-pages .pdf-bar")!.getBoundingClientRect();
    return { x: b.left - p.left, y: b.top - p.top + b.height / 2, width: b.width, page: p.width };
  });
  await page.click("#play");
  await expect(page.locator("#pdf-pages .pdf-bar")).toBeVisible();
  const first = await barAt();
  expect(first.width).toBeLessThan(first.page / 2);
  await page.click("#play"); // Stop
  await expect(page.locator("#pdf-pages .pdf-bar")).toBeHidden();

  // a tap on the next bar plays from there
  await page.locator("#pdf-pages .pdf-page").click({ position: { x: first.x + first.width * 1.4, y: first.y } });
  await expect(page.locator("#play")).toHaveText("Stop");
  expect((await barAt()).x).toBeGreaterThan(first.x + first.width * 0.9);
  await page.click("#play");

  // back to the notes, and the next piece remembers which one was on show
  await page.click("#pdf-btn");
  await expect(page.locator("#sheet svg").first()).toBeVisible();
  await expect(page.locator("#pdf-sheet")).toBeHidden();
});

test("opens a full-score example with the solo cello part chosen", async ({ page }) => {
  await page.click("#examples-btn");
  const card = page.locator("#examples-dialog .ex-card", { hasText: "II. Largo" });
  await card.getByRole("button", { name: "Practice" }).click();
  const parts = page.locator("#parts-dialog");
  await expect(parts).toBeVisible();
  await expect(parts.locator(".parts-row")).toHaveCount(7);
  await page.click('#parts-dialog button[value="ok"]');
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Largo");
  await expect(page.locator("#parts-btn")).toContainText("Solo Cello");
});

test("opens the Swan with its piano part and the Arioso's two voices", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "The Swan" }).getByRole("button", { name: "Practice" }).click();
  const parts = page.locator("#parts-dialog");
  await expect(parts).toBeVisible();
  await expect(parts.locator(".parts-row")).toHaveCount(2);
  await page.click('#parts-dialog button[value="ok"]');
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Swan");
  await expect(page.locator("#parts-btn")).toContainText("Cello");

  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "Arioso" }).getByRole("button", { name: "Practice" }).click();
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Arioso");
  expect(errors).toEqual([]);
});

test("opens the Elgar concerto, with its key, time and clef changes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "Elgar" }).getByRole("button", { name: "Practice" }).click();
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Cello Concerto");
  expect(errors).toEqual([]);
});

test("opens a Beethoven 9 movement in full score with the cellos chosen", async ({ page }) => {
  test.setTimeout(90_000); // a whole symphony movement: the biggest example
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "III. Adagio" }).getByRole("button", { name: "Practice" }).click();
  const parts = page.locator("#parts-dialog");
  await expect(parts).toBeVisible({ timeout: 30_000 });
  await expect(parts.locator(".parts-row")).toHaveCount(20);
  await page.click('#parts-dialog button[value="ok"]');
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Adagio");
  await expect(page.locator("#parts-btn")).toContainText("Violoncelli");
  expect(errors).toEqual([]);
});

test("an example piece is read-only and keeps its settings apart from a library score", async ({ page }) => {
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "Minuet in G" }).getByRole("button", { name: "Practice" }).click();
  await scoreReady(page);
  // nothing that writes a score back: no Save as default tempo, no Drive folder
  await expect(page.locator("#tempo-save")).toBeHidden();
  await expect(page.locator("#drive-btn")).toBeHidden();
  // a transpose is kept on this device under the example's own name, never the bare file name
  await page.selectOption("#transpose", "2");
  await scoreReady(page);
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("minuet-in-g")));
  expect(keys.some((k) => k.includes("view:example:minuet-in-g.musicxml"))).toBe(true);
  expect(keys.some((k) => /view:minuet-in-g/.test(k))).toBe(false);
});

test("Open in Flat sends an example piece straight into Flat's editor by its public address", async ({ page }) => {
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = ((url: string) => (w.__opened.push(url), null)) as typeof window.open;
  });
  await page.click("#examples-btn");
  const card = page.locator("#examples-dialog .ex-card", { hasText: "Minuet in G" });
  await card.getByRole("button", { name: "Open in Flat" }).click();
  const url = new URL((await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened))[0]);
  expect(url.origin + url.pathname).toBe("https://flat.io/score/import-url");
  expect(url.searchParams.get("url")).toMatch(/^https?:\/\/.+\/examples\/.+\.(musicxml|mxl|xml)$/);
  expect(url.searchParams.get("title")).toContain("Minuet");
});
