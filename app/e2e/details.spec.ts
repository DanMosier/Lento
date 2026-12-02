/** Library > Details: what the PC found online about pieces already in the library, approved and locked from the phone. */
import { expect, test } from "./fixtures";
import { DETAILS_CHECK, openScreen, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS; // folder to save screenshots in, for the pull request
const DARK = !!process.env.LENTO_DARK; // with SHOTS: dark-mode screenshots

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript((check) => ((window as unknown as { __detailsCheck: string }).__detailsCheck = check), DETAILS_CHECK);
  await useFakeLibrary(page);
  await openScreen(page, "library");
  await page.click("#lib-det-open");
  await expect(page.locator("#lib-det")).toBeVisible();
});

const sent = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __orgSent?: Record<string, unknown>[] }).__orgSent ?? []);

test("sorts the pieces by what the PC found, sure ones first", async ({ page }, info) => {
  await expect(page.locator("#lib-det-progress")).toContainText("checked all 3 pieces");
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(2);
  await expect(page.locator("#lib-det-list .det-item").first()).toContainText("Cello Suite No.1 in G major, BWV 1007: Prélude");
  await expect(page.locator("#lib-det-list .det-item").first()).toContainText("IMSLP · sure");
  await expect(page.locator("#lib-det-list .det-item").nth(1)).toContainText("less sure");
  await expect(page.locator('#lib-det [data-show="none"]')).toContainText("1");
  await expect(page.locator('#lib-det [data-show="locked"]')).toContainText("1");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/1-to-review-${info.project.name}${DARK ? "-dark" : ""}.png` });
});

test("a suggestion can be changed, then locked", async ({ page }, info) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Salut" }).click();
  const instruments = page.getByRole("textbox", { name: "Instruments" });
  await expect(instruments).toHaveValue("violin, piano");
  await expect(page.locator("#lib-det .det-edit")).toContainText("Now: Elgar Salut");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/2-edit-${info.project.name}${DARK ? "-dark" : ""}.png` });
  await instruments.fill("cello, piano");
  await page.click('#lib-det .det-edit button:has-text("Use these, lock")');
  await expect(page.locator("#lib-det-status")).toContainText("Waiting for your PC");
  const [req] = await sent(page);
  expect(req).toMatchObject({
    step: "lock",
    pieces: { elgar_salut: { title: "Salut d'amour, Op.12", composer: "Edward Elgar", catalog_no: "Op.12", instrumentation: "cello, piano" } },
  });
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(1); // off To review at once
  await page.click('#lib-det [data-show="locked"]');
  await expect(page.locator("#lib-det-list")).toContainText("locking…");
});

test("keep mine locks without changing anything", async ({ page }) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Prélude" }).click();
  await page.click('#lib-det .det-edit button:has-text("Keep mine, lock")');
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "lock", pieces: { bach_suite: {} } });
});

test("sure ones can be ticked and locked together, after asking", async ({ page }, info) => {
  await page.click("#lib-det-tick-sure");
  await expect(page.locator("#lib-det-lock")).toHaveText("Lock 1 ticked");
  await page.click("#lib-det-lock");
  await expect(page.locator("#lib-det-confirm")).toContainText("won't check it again until you unlock it");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/3-lock-ticked-${info.project.name}${DARK ? "-dark" : ""}.png` });
  await page.click("#lib-det-yes");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "lock", pieces: { bach_suite: { title: "Cello Suite No.1 in G major, BWV 1007: Prélude", key: "G major" } } });
});

test("a locked piece can be edited or unlocked", async ({ page }, info) => {
  await page.click('#lib-det [data-show="locked"]');
  await page.locator("#lib-det-list .org-row", { hasText: "Swan" }).click();
  const save = page.locator('#lib-det .det-edit button:has-text("Save")');
  await expect(save).toBeDisabled();
  await page.getByRole("textbox", { name: "Title" }).fill("The Swan (Le cygne)");
  await expect(save).toBeEnabled();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/4-locked-${info.project.name}${DARK ? "-dark" : ""}.png` });
  await page.click('#lib-det .det-edit button:has-text("Unlock")');
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "unlock", pieces: { saint_swan: {} } });
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(0);
});

test("a piece not found can be checked again", async ({ page }) => {
  await page.click('#lib-det [data-show="none"]');
  await page.locator("#lib-det-list .org-row", { hasText: "Faure" }).click();
  await page.click('#lib-det .det-edit button:has-text("Check again")');
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "recheck", pieces: { faure_elegie: {} } });
});

test("a piece's PDF and MusicXML open inside the window, to check before locking", async ({ page }, info) => {
  await page.route("https://drive.google.com/file/d/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>Drive PDF viewer</p>" }));
  await page.locator("#lib-det-list .org-row", { hasText: "Prélude" }).click();
  const tabs = page.locator("#lib-det .org-edit-tabs button");
  await expect(tabs).toHaveText(["Details", "PDF", "MusicXML"]);
  await tabs.nth(1).click();
  await expect(page.locator("#lib-det .org-prev-pdf")).toHaveAttribute("src", /drive\.google\.com\/file\/d\/.+pieces%2Fbach_suite%2Fbach_suite__x\.pdf\/preview/);
  await tabs.nth(2).click();
  await expect(page.locator("#lib-det .org-prev-xml svg").first()).toBeVisible({ timeout: 15_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/5-musicxml-${info.project.name}${DARK ? "-dark" : ""}.png` });
  await tabs.nth(0).click();
  await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible();
  // a piece with a PDF and no MusicXML yet
  await page.locator("#lib-det-list .org-row", { hasText: "Salut" }).click();
  await expect(page.locator("#lib-det .org-edit-tabs button").nth(2)).toBeDisabled();
});
