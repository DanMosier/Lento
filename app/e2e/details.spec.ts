/** Import › PDF review (formerly Library > Details): check a PDF's details, its original and cleaned copy, split it, approve it for Convert. */
import { expect, test } from "./fixtures";
import { DETAILS_CHECK, expectOpensDriveFolder, IMPORT_LIBRARY, openImport, useFakeLibrary } from "./fixtures";

const SHOTS = process.env.LENTO_SHOTS; // folder to save screenshots in, for the pull request
const DARK = !!process.env.LENTO_DARK; // with SHOTS: dark-mode screenshots
const shot = (name: string, project: string) => `${SHOTS}/${name}-${project}${DARK ? "-dark" : ""}.png`;

test.beforeEach(async ({ page }) => {
  if (DARK) await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript((check) => ((window as unknown as { __detailsCheck: string }).__detailsCheck = check), DETAILS_CHECK);
  await useFakeLibrary(page, IMPORT_LIBRARY);
  await openImport(page, "review");
  await expect(page.locator("#lib-det")).toBeVisible();
});

const sent = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __orgSent?: Record<string, unknown>[] }).__orgSent ?? []);

test("lists the PDFs your PC has checked, with their scan, cleaned copy and split badges", async ({ page }, info) => {
  const rows = page.locator("#lib-det-list .det-item");
  await expect(rows).toHaveCount(2); // Elgar and Popper; Dvorak is still being checked
  await expect(page.locator("#lib-det-list")).not.toContainText("Dvorak");
  const popper = rows.filter({ hasText: "Popper" });
  await expect(popper).toContainText("Cleaned copy");
  await expect(popper).toContainText("3 pieces?");
  await expect(rows.filter({ hasText: "Elgar" })).toContainText("IMSLP: maybe new details");
  await expect(page.locator("#imp-tab-review .imp-count")).toHaveText("2");
  if (SHOTS) await page.screenshot({ path: shot("2-pdf-review", info.project.name) });
});

test("a PDF can be approved with changed details: it moves on to Convert", async ({ page }, info) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Salut" }).click();
  const instruments = page.getByRole("textbox", { name: "Instruments" });
  await expect(instruments).toHaveValue("violin, piano");
  await expect(page.locator("#lib-det .det-edit")).toContainText("Now: Elgar Salut");
  await instruments.fill("cello, piano");
  await page.click('#lib-det .det-edit button:has-text("Approve")');
  await expect(page.locator("#lib-det-status")).toContainText("Approved 1 piece");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "lock", pieces: { elgar_salut: { title: "Salut d'amour, Op.12", instrumentation: "cello, piano" } } });
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(1);
  await page.click('#lib-det [data-show="approved"]');
  await expect(page.locator("#lib-det-list")).toContainText("Salut");
  // and Convert offers it now
  await page.click("#imp-tab-convert");
  await expect(page.locator("#cv-todo")).toContainText("Elgar Salut");
  if (SHOTS) await page.screenshot({ path: shot("3-convert", info.project.name) });
});

test("a PDF taken back from Approved returns to review and leaves Convert", async ({ page }) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Salut" }).click();
  await page.click('#lib-det .det-edit button:has-text("Approve")');
  await page.click('#lib-det [data-show="approved"]');
  await page.locator("#lib-det-list .org-row", { hasText: "Salut" }).click();
  await page.click('#lib-det .det-edit button:has-text("Back to review")');
  await expect(page.locator("#lib-det-status")).toContainText("back in To review");
  await page.click('#lib-det [data-show="review"]');
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(2);
  await page.click("#imp-tab-convert");
  await expect(page.locator("#cv-todo")).not.toContainText("Elgar Salut");
});

test("the original and cleaned PDF open inside the editor, and the copy to convert can be chosen", async ({ page }, info) => {
  await page.route("https://drive.google.com/file/d/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>Drive PDF viewer</p>" }));
  await page.locator("#lib-det-list .org-row", { hasText: "Popper" }).click();
  const tabs = page.locator("#lib-det .org-edit-tabs button");
  await expect(tabs).toHaveText(["Details", "Original", "Cleaned", "MusicXML"]);
  await expect(tabs.nth(3)).toBeDisabled(); // no MusicXML yet
  await expect(page.locator("#lib-det .imp-use input[value=cleaned]")).toBeChecked();
  await page.check("#lib-det .imp-use input[value=original]");
  await tabs.nth(2).click();
  await expect(page.locator("#lib-det .org-prev-pdf")).toHaveAttribute("src", /_cleaned%2Fpopper_rhapsody%2Fpopper_rhapsody__score\.pdf\/preview/);
  await expect(page.locator("#lib-det .imp-prev-note")).toContainText("straightened 2 pages");
  if (SHOTS) await page.screenshot({ path: shot("4-cleaned", info.project.name) });
  await tabs.nth(1).click();
  await expect(page.locator("#lib-det .org-prev-pdf")).toHaveAttribute("src", /pieces%2Fpopper_rhapsody%2Fpopper_rhapsody__score\.pdf\/preview/);
  await tabs.nth(0).click();
  await page.click('#lib-det .det-edit button:has-text("Approve")');
  const written = await page.evaluate(() => localStorage.getItem("lento.import.approved"));
  expect(written).toContain("popper_rhapsody__score.pdf");
});

test("Split opens the splitter on that PDF", async ({ page }) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Popper" }).click();
  await page.click('#lib-det .det-edit button:has-text("Split (3 pieces?)")');
  await expect(page.locator("#sp")).toBeVisible();
});

test("ticked PDFs are approved together, after asking", async ({ page }) => {
  await page.click("#lib-det-tick-sure");
  await expect(page.locator("#lib-det-lock")).toHaveText("Approve 2 ticked");
  await page.click("#lib-det-lock");
  await expect(page.locator("#lib-det-confirm")).toContainText("Approve 2 pieces?");
  await page.click("#lib-det-no");
  expect(await sent(page)).toHaveLength(0);
  await page.click("#lib-det-lock");
  await page.click("#lib-det-yes");
  await expect(page.locator("#lib-det-status")).toContainText("Approved 2 pieces");
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(0);
});

test("All pieces: a locked piece can be edited or unlocked", async ({ page }) => {
  await page.click('#lib-det [data-show="all"]');
  await page.locator("#lib-det-list .org-row", { hasText: "Swan" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("The Swan (Le cygne)");
  await page.click('#lib-det .det-edit button:has-text("Unlock")');
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "unlock", pieces: { saint_swan: {} } });
});

test("Delete asks first, hides the PDF, asks the PC to move it somewhere recoverable, and can be undone", async ({ page }, info) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Popper" }).click();
  await page.click('#lib-det .det-edit button:has-text("Delete")');
  await expect(page.locator("#lib-det-confirm")).toContainText('Are you sure you want to delete "Popper Rhapsody"?');
  await expect(page.locator("#lib-det-confirm")).toContainText("Deleted (recoverable)");
  if (SHOTS) await page.screenshot({ path: shot("7-delete", info.project.name) });
  await page.click("#lib-det-no");
  expect(await sent(page)).toHaveLength(0);
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(2);
  await page.click('#lib-det .det-edit button:has-text("Delete")');
  await page.click("#lib-det-yes");
  await expect(page.locator("#lib-det-status")).toContainText("Deleted Popper Rhapsody");
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(1);
  await expect(page.locator("#imp-tab-review .imp-count")).toHaveText("1");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "delete", piece: "popper_rhapsody", pdf: "popper_rhapsody__score.pdf" });
  await page.click("#lib-det-undo");
  await expect(page.locator("#lib-det-list .det-item")).toHaveCount(2);
  expect((await sent(page))[1]).toMatchObject({ step: "undelete", piece: "popper_rhapsody" });
});

test("Open in Drive opens the folder holding the PDF", async ({ page }) => {
  await page.locator("#lib-det-list .org-row", { hasText: "Popper" }).click();
  await expectOpensDriveFolder(page, '#lib-det .det-edit button:has-text("Open in Drive")', "popper_rhapsody");
});
