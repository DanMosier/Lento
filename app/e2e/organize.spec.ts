/** Import › Import new PDFs (formerly Library > To file): the PC's plan for filing new downloads, checked, renamed and imported from the phone. */
import { expect, test } from "./fixtures";
import { openImport, ORGANIZE_PLAN, useFakeLibrary } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.addInitScript((plan) => ((window as unknown as { __orgPlan: string }).__orgPlan = plan), ORGANIZE_PLAN);
  await useFakeLibrary(page);
  await openImport(page, "new");
  await expect(page.locator("#lib-org")).toBeVisible();
});

const sent = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __orgSent?: Record<string, unknown>[] }).__orgSent ?? []);

test("shows the plan by what will happen to each file", async ({ page }) => {
  await expect(page.locator("#lib-org-list .org-item")).toHaveCount(5);
  await expect(page.locator('#lib-org [data-show="move"]')).toContainText("5");
  await expect(page.locator("#lib-org-apply")).toHaveText("Import 5 files");
  await page.click('#lib-org [data-show="check"]');
  await expect(page.locator("#lib-org-list .org-item")).toHaveCount(3);
  await expect(page.locator("#lib-org-list")).toContainText("second download");
  await page.click('#lib-org [data-show="move"]');
  await page.fill("#lib-org-search", "popper");
  await expect(page.locator("#lib-org-list .org-item")).toHaveCount(2);
});

test("a name can be changed and saved to the PC; a bad one blocks filing", async ({ page }) => {
  await page.locator("#lib-org-list .org-row", { hasText: "Gabriel" }).click();
  const id = page.locator('#lib-org .org-edit label:has-text("piece_id") input');
  await id.fill("Gabriel's Oboe");
  await expect(page.locator("#lib-org .org-edit .org-problem")).toContainText("composer_title");
  await expect(page.locator("#lib-org-apply")).toBeDisabled();
  await id.fill("morricone_gabriels-oboe");
  await page.getByRole("textbox", { name: "Composer", exact: true }).fill("Morricone");
  await page.click('#lib-org .org-edit button:has-text("Done")');
  await expect(page.locator("#lib-org-list .org-item.edited")).toContainText("morricone_gabriels-oboe");
  await expect(page.locator("#lib-org-save")).toHaveText("Save 1 change");
  await page.click("#lib-org-save");
  await expect(page.locator("#lib-org-status")).toContainText("Waiting for your PC");
  const [req] = await sent(page);
  expect(req).toMatchObject({
    step: "save",
    edits: { "New downloads (to file)/Gabriel's Oboe.mxl": { piece_id: "morricone_gabriels-oboe", composer: "Morricone" } },
  });
  // the edit stays shown until the PC has written it into the plan
  await page.click("#imp-tab-review");
  await page.click("#imp-tab-new");
  await expect(page.locator("#lib-org-list .org-item.edited")).toContainText("morricone_gabriels-oboe");
});

test("two files given the same name are caught before filing", async ({ page }) => {
  await page.locator("#lib-org-list .org-row", { hasText: "Popper - Hungarian Rhapsody Op.68.pdf" }).click();
  await page.locator('#lib-org .org-edit label:has-text("piece_id") input').fill("elgar_salut-damour-op-12");
  await page.locator('#lib-org .org-edit label:has-text("variant") input').fill("cello-piano");
  await page.click('#lib-org .org-edit button:has-text("Done")');
  await expect(page.locator('#lib-org [data-show="problems"]')).toBeVisible();
  await expect(page.locator("#lib-org-apply")).toBeDisabled();
});

test("filing a folder asks first, then sends the request with any changes", async ({ page }) => {
  await page.locator("#lib-org-list .org-row", { hasText: "Major scales" }).click();
  await page.locator("#lib-org .org-edit select").selectOption("skip");
  await page.click('#lib-org .org-edit button:has-text("Done")');
  await expect(page.locator("#lib-org-apply")).toHaveText("Import 4 files");
  await page.click("#lib-org-apply");
  await expect(page.locator("#lib-org-confirm")).toContainText("Move 4 files");
  await page.click("#lib-org-no");
  expect(await sent(page)).toHaveLength(0);
  await page.click("#lib-org-apply");
  await page.click("#lib-org-yes");
  await expect(page.locator("#lib-org-status")).toContainText("Waiting for your PC to file them");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "apply", batch: "New downloads (to file)", edits: { "New downloads (to file)/Major scales 2 octave.pdf": { action: "skip" } } });
  await expect(page.locator("#lib-org-apply")).toBeDisabled(); // one request at a time
});

test("the list has room on a short screen (phone on its side)", async ({ page }) => {
  await page.setViewportSize({ width: 915, height: 380 });
  await page.locator("#lib-org-list .org-item").first().scrollIntoViewIfNeeded();
  const seen = await page.evaluate(() => {
    const bottom = document.querySelector("#lib-org .org-foot")!.getBoundingClientRect().top;
    return [...document.querySelectorAll("#lib-org-list .org-item")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= bottom + 1;
    }).length;
  });
  expect(seen, "at least one file should show whole above the buttons").toBeGreaterThan(0);
});

test("a file's PDF and MusicXML can be previewed from its row", async ({ page }) => {
  await page.route("https://drive.google.com/file/d/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>Drive PDF viewer</p>" }));
  await page.locator("#lib-org-list .org-row", { hasText: "Popper - Hungarian Rhapsody Op.68.pdf" }).click();
  const tabs = page.locator("#lib-org .org-edit-tabs button");
  await expect(tabs.nth(1)).toBeEnabled(); // PDF
  await expect(tabs.nth(2)).toBeEnabled(); // its MusicXML, with the same name
  await tabs.nth(1).click();
  await expect(page.locator("#lib-org .org-prev-pdf")).toHaveAttribute("src", /drive\.google\.com\/file\/d\/.+Hungarian.+\.pdf\/preview/);
  await tabs.nth(2).click();
  await expect(page.locator("#lib-org .org-prev-xml svg").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#lib-org .org-prev")).toContainText("bars");
  await tabs.nth(0).click();
  await expect(page.locator('#lib-org .org-edit label:has-text("piece_id") input')).toBeVisible();
  // a file without a MusicXML of the same name
  await page.click('#lib-org .org-edit button:has-text("Done")');
  await page.locator("#lib-org-list .org-row", { hasText: "Major scales" }).click();
  await expect(page.locator("#lib-org .org-edit-tabs button").nth(2)).toBeDisabled();
});

test("ticked files go to the top and only they are filed", async ({ page }) => {
  const box = (name: string) => page.locator("#lib-org-list .org-item", { hasText: name }).locator(".org-tick input");
  await expect(page.locator("#lib-org-list .org-item").first()).toContainText("Elgar");
  await box("Gabriel's Oboe").check();
  await box("Popper - Hungarian Rhapsody Op.68.pdf").check();
  await expect(page.locator("#lib-org-list .org-item").first()).toContainText("Popper"); // ticked first, in list order
  await expect(page.locator("#lib-org-list .org-item").nth(1)).toContainText("Gabriel's Oboe");
  await expect(page.locator("#lib-org-apply")).toHaveText("Import 2 ticked");
  await page.click("#lib-org-apply");
  await expect(page.locator("#lib-org-confirm")).toContainText("the 2 ticked files");
  await expect(page.locator("#lib-org-confirm")).toContainText("The other 3 files to import wait for later");
  await page.click("#lib-org-yes");
  const [req] = await sent(page);
  expect(req).toMatchObject({ step: "apply", sources: ["New downloads (to file)/Popper - Hungarian Rhapsody Op.68.pdf", "New downloads (to file)/Gabriel's Oboe.mxl"] });
  // ticks are kept on this device until the files are filed
  expect(await page.evaluate(() => localStorage.getItem("lento.library.organizeTicked"))).toContain("Gabriel's Oboe.mxl");
  await page.click("#imp-tab-review");
  await page.click("#imp-tab-new");
  await expect(box("Gabriel's Oboe")).toBeChecked();
});

test("Select all ticks every file to import that the list shows, and Clear ticks undoes it", async ({ page }, info) => {
  const all = page.locator("#lib-org-all");
  await expect(all).toHaveText("Select all");
  await all.click();
  await expect(page.locator("#lib-org-list .org-tick input:checked")).toHaveCount(5);
  await expect(page.locator("#lib-org-apply")).toHaveText("Import 5 ticked");
  if (process.env.LENTO_SHOTS) await page.screenshot({ path: `${process.env.LENTO_SHOTS}/8-select-all-${info.project.name}.png` });
  await expect(all).toHaveText("Clear ticks");
  await all.click();
  await expect(page.locator("#lib-org-list .org-tick input:checked")).toHaveCount(0);
  await expect(page.locator("#lib-org-apply")).toHaveText("Import 5 files");
  // with a search: only what it shows
  await page.fill("#lib-org-search", "popper");
  await expect(all).toHaveText("Select all 2 shown");
  await all.click();
  await expect(page.locator("#lib-org-apply")).toHaveText("Import 2 ticked");
  // not on the other tabs, where nothing can be ticked
  await page.click('#lib-org [data-show="check"]');
  await expect(all).toBeHidden();
});
