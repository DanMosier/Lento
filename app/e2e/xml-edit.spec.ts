/** Library › Edit › Edit MusicXML: a new tempo from a bar, and splitting a converted book into pieces at bars. */
import { openScreen, test, expect } from "./fixtures";

/** A book of three 8-bar pieces in one MusicXML: final bar lines after bars 8 and 16, a new key at bar 9. */
function book(): string {
  const n = (s: string) => `<note><pitch><step>${s}</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>`;
  const bars = Array.from({ length: 24 }, (_, i) => {
    const attrs = i === 0 ? "<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes><direction><direction-type><words>Allegro</words></direction-type><sound tempo=\"120\"/></direction>" : i === 8 ? "<attributes><key><fifths>1</fifths></key></attributes><direction><direction-type><words>Minuet</words></direction-type></direction>" : "";
    const end = i === 7 || i === 15 || i === 23 ? '<barline location="right"><bar-style>light-heavy</bar-style></barline>' : "";
    return `<measure number="${i + 1}">${attrs}${n("CDEFGAB"[i % 7])}${end}</measure>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>Etudes</work-title></work><part-list><score-part id="P1"><part-name>Violoncello</part-name></score-part></part-list><part id="P1">${bars.join("")}</part></score-partwise>`;
}

test.beforeEach(async ({ page }) => {
  await page.evaluate(async (xml) => {
    const { DriveLibrary } = await import(/* @vite-ignore */ "/src/core/library/library.ts");
    const P = DriveLibrary.prototype as unknown as Record<string, unknown>;
    const w = window as unknown as { __split?: { folder: string; files: { name: string; xml: string }[] } };
    P.open = async (_p: unknown, f: { kind: string }) => (f.kind === "pdf" ? { link: "https://drive.example/x", offline: false } : { data: new TextEncoder().encode(xml).buffer, offline: false });
    P.saveSplit = async (folder: string, files: { name: string; bytes: Uint8Array }[], progress: (n: number) => void) => {
      w.__split = { folder, files: files.map((f) => ({ name: f.name, xml: new TextDecoder().decode(f.bytes) })) };
      progress(files.length);
      return { names: files.map((f) => f.name), link: "https://drive.google.com/drive/folders/split" };
    };
  }, book());
  await openScreen(page, "library");
  await page.locator(".lib-body .lib-row", { hasText: "Bach Suite" }).click();
  await page.click("#lib-detail .lib-edit-btn");
  await page.locator("#lib-detail .lib-xml-edit").click();
  await expect(page.locator("#sx")).toBeVisible();
  await expect(page.locator("#sx-score svg")).toBeVisible({ timeout: 20_000 });
});

test("a new tempo from a bar is saved into the score", async ({ page }) => {
  const row = page.locator(".sx-row").first();
  await row.locator(".sx-bar").fill("5");
  await expect(row.locator(".sx-bpm")).toHaveAttribute("placeholder", "120");
  await row.locator(".sx-bpm").fill("80");
  await expect(page.locator(".sx-mark")).toHaveCount(1);
  await expect(page.locator(".sx-mark")).toContainText("♩ = 80");
  await page.click("#sx-save");
  await expect(page.locator("#sx-status")).toContainText("Tempo saved");
  const saved = await page.evaluate(() => (window as unknown as { __savedScore: { xml: string } }).__savedScore);
  expect(saved.xml).toContain('<sound tempo="80"/>');
});

test("Suggest splits finds the final bar lines; saving makes named pieces, a work and moves the original", async ({ page }) => {
  await page.click("#sx-suggest");
  await expect(page.locator(".sx-row")).toHaveCount(2);
  await expect(page.locator(".sx-row .sx-bar").nth(0)).toHaveValue("9");
  await expect(page.locator(".sx-row .sx-name").nth(0)).toHaveValue("Bach Suite - 2");
  await expect(page.locator("#sx-first")).toHaveValue("Bach Suite - 1");
  await expect(page.locator(".sx-mark.split")).toHaveCount(2);
  await page.locator(".sx-row .sx-name").nth(1).fill("Gigue");
  await expect(page.locator("#sx-save")).toHaveText("Save 3 pieces");
  await expect(page.locator("#sx-work")).toBeChecked();
  await page.click("#sx-save");
  await expect(page.locator("#sx-status")).toContainText("Saved 3 MusicXML");
  await expect(page.locator("#sx-status")).toContainText("Work “Bach Suite” made");
  const split = await page.evaluate(() => (window as unknown as { __split: { folder: string; files: { name: string; xml: string }[] } }).__split);
  expect(split.folder).toBe("bach_suite__x (split MusicXML)");
  expect(split.files.map((f) => f.name)).toEqual(["01 - Bach Suite - 1.musicxml", "02 - Bach Suite - 2.musicxml", "03 - Bach - Gigue.musicxml"]);
  expect(split.files[1].xml).toContain("<fifths>1</fifths>"); // the key it starts in
  expect(split.files[2].xml).toContain('<sound tempo="120"/>'); // the tempo in force
  expect(split.files[2].xml).toContain("<work-title>Gigue</work-title>");
  const sent = await page.evaluate(() => (window as unknown as { __orgSent: { step: string; pdf: string }[] }).__orgSent);
  expect(sent.filter((s) => s.step === "move").map((s) => s.pdf)).toEqual(["bach_suite__x.musicxml", "bach_suite__x.pdf"]);
});

test("tapping a bar on the score puts it in the row", async ({ page }) => {
  // where bar 3 is drawn: shown by its highlight
  await page.locator(".sx-row .sx-bar").first().fill("3");
  const at = (await page.locator(".sx-mark").boundingBox())!;
  await page.locator(".sx-row .sx-del").first().click();
  await expect(page.locator(".sx-mark")).toHaveCount(0);
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(page.locator(".sx-row .sx-bar").first()).toHaveValue("3");
  await expect(page.locator(".sx-mark")).toHaveCount(1);
});
