/** Practice: open a score, choose parts, play, change tempo, transpose, marks, hide controls, Wait mode. */
import { DUET_XML, SOLO_XML, barsPlayed, repeatXml, expectNothingBlocking, openScoreFile, openScreen, scoreReady, test, expect } from "./fixtures";
import { suiteXml } from "./scores";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await openScreen(page, "practice");
});

test("opens a score and plays it", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await expect(page.locator("#title")).toContainText("Test Piece");
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Play");
});

test("asks which part to practise in a score with several parts", async ({ page }) => {
  await openScoreFile(page, DUET_XML, "duet.musicxml");
  await expect(page.locator("#parts-dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: "Hear Piano" })).toHaveAttribute("aria-pressed", "true"); // every part plays at first
  await page.click("#parts-show");
  await page.click('#parts-dialog button[value="ok"]');
  await scoreReady(page);
  await expect(page.locator("#parts-btn")).toBeVisible();
  await expect(page.locator("#accomp")).toBeChecked();
});

test("mutes, unmutes, shows and hides several parts at once", async ({ page }) => {
  await openScoreFile(page, DUET_XML, "duet.musicxml");
  const dlg = page.locator("#parts-dialog");
  await expect(dlg).toBeVisible();
  const hear = (n: string) => dlg.getByRole("button", { name: `Hear ${n}` });
  await page.click("#parts-mute"); // nothing selected: every part
  await expect(hear("Piano")).toHaveAttribute("aria-pressed", "false");
  await expect(hear("Violoncello")).toHaveAttribute("aria-pressed", "false");
  await dlg.getByLabel("Select Piano").check();
  await expect(page.locator("#parts-sel-n")).toHaveText("1 selected");
  await page.click("#parts-unmute"); // only the selected part
  await expect(hear("Piano")).toHaveAttribute("aria-pressed", "true");
  await expect(hear("Violoncello")).toHaveAttribute("aria-pressed", "false");
  await page.click("#parts-show");
  await expect(dlg.getByLabel("Show Piano")).toBeChecked();
  await page.click("#parts-sel"); // Select all
  await expect(page.locator("#parts-sel")).toHaveText("Clear");
  await page.click("#parts-hide");
  await expect(dlg.getByLabel("Show Piano")).not.toBeChecked();
  await expect(dlg.getByLabel("Show Violoncello")).toBeChecked(); // your own part stays shown
  await page.click("#parts-sel"); // Clear
  await expect(page.locator("#parts-sel-n")).toHaveText("All parts");
});

test("hears a part without showing it, with its own volume, saved for the score", async ({ page }) => {
  await openScoreFile(page, DUET_XML, "duet.musicxml");
  const dlg = page.locator("#parts-dialog");
  await expect(dlg).toBeVisible();
  const piano = dlg.locator(".parts-row", { hasText: "Piano" });
  await expect(piano.getByRole("button", { name: "Hear Piano" })).toHaveAttribute("aria-pressed", "true");
  await piano.getByLabel("Piano volume").fill("60");
  await expect(piano.locator(".parts-pct")).toHaveText("60%");
  await page.click('#parts-dialog button[value="ok"]');
  await scoreReady(page);
  await expect(page.locator("#parts-btn")).toContainText("+ 1");
  await expect(page.locator("#accomp")).toBeChecked(); // "Play other parts"
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  await page.click("#play");

  // only the sound changes: the score is not laid out again
  await page.click("#parts-btn");
  await page.locator("#parts-dialog .parts-row", { hasText: "Violoncello" }).getByRole("button", { name: /^Hear/ }).click();
  await page.click('#parts-dialog button[value="ok"]');
  await expect(page.locator("#status")).toContainText("1 other part, not yours");

  // saved for this score
  await page.reload();
  await openScreen(page, "practice");
  await openScoreFile(page, DUET_XML, "duet.musicxml");
  await expect(piano.getByRole("button", { name: "Hear Piano" })).toHaveAttribute("aria-pressed", "true");
  await expect(piano.getByLabel("Piano volume")).toHaveValue("60");
});

test("the tempo is typed in beats a minute, or stepped with − and +", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  const tempo = page.locator("#tempo");
  const out = page.locator("#tempo-out");
  await expect(tempo).toHaveValue("90"); // no tempo in the score: 90
  await expect(out).toHaveText("as written");
  await tempo.fill("45");
  await tempo.press("Enter");
  await expect(out).toHaveText("50% of 90");
  await page.click("#tempo-faster");
  await expect(tempo).toHaveValue("46");
  await tempo.fill("60"); // typed, and the box not left yet
  await page.click("#tempo-slower");
  await expect(tempo).toHaveValue("59");
  await expect(out).toHaveText("66% of 90");
  await tempo.fill("");
  await tempo.press("Enter");
  await expect(tempo).toHaveValue("59"); // not a number: the last one stays
  await tempo.fill("90");
  await tempo.press("Enter");
  await expect(out).toHaveText("as written");
});

test("the tempo shown follows the first measure chosen, at the same share of the written tempo", async ({ page }) => {
  let bar = 0;
  const xml = SOLO_XML.replace(/<measure [^>]*>/g, (m) => (++bar === 1 ? `${m}<sound tempo="100"/>` : bar === 2 ? `${m}<sound tempo="60"/>` : m));
  await openScoreFile(page, xml);
  await scoreReady(page);
  const tempo = page.locator("#tempo");
  await expect(tempo).toHaveValue("100");
  await tempo.fill("50");
  await tempo.press("Enter");
  await page.selectOption("#from", { index: 1 });
  await expect(tempo).toHaveValue("30");
  await expect(page.locator("#tempo-out")).toHaveText("50% of 60");
});

test("the tempo goes from 10% to 200% of the written one, and a score from a file saves its new tempo as a download", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await expect(page.locator("#tempo")).toHaveAttribute("min", "9");
  await expect(page.locator("#tempo")).toHaveAttribute("max", "180");
  await page.locator("#tempo").fill("500");
  await page.locator("#tempo").press("Enter");
  await expect(page.locator("#tempo")).toHaveValue("180");
  await expect(page.locator("#tempo-faster")).toBeDisabled();
  await page.locator("#tempo").fill("135");
  const [file] = await Promise.all([page.waitForEvent("download"), page.click("#tempo-save")]);
  expect(file.suggestedFilename()).toBe("test.musicxml");
  await expect(page.locator("#tempo")).toHaveValue("135");
  await expect(page.locator("#tempo-out")).toHaveText("as written");
});

test("transposing and changing clef redraw the score", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  const before = await page.locator("#sheet").innerHTML();
  await page.locator("#transpose").selectOption({ index: 0 });
  await expect.poll(() => page.locator("#sheet").innerHTML(), { timeout: 10_000 }).not.toBe(before);
  const clefs = await page.locator("#clef option").count();
  if (clefs > 1) await page.locator("#clef").selectOption({ index: clefs - 1 });
  await expect(page.locator("#loading")).toBeHidden({ timeout: 10_000 });
});

test("Marks mode opens and closes", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.click("#marks-btn");
  await expect(page.locator("#marks-bar")).toBeVisible();
  await page.click('#marks-bar [data-kind="finger"][data-value="1"]');
  await page.click("#marks-done");
  await expect(page.locator("#marks-bar")).toBeHidden();
});

test("Hide controls shows the mini bar, and Show controls brings them back", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.click("#focus-btn");
  await expect(page.locator("#mini-bar")).toBeVisible();
  await expect(page.locator("#controls")).toBeHidden();
  await page.click("#mini-play");
  await expect(page.locator("#mini-play")).toHaveText("Stop");
  await page.click("#mini-play");
  await page.click("#mini-show");
  await expect(page.locator("#controls")).toBeVisible();
});

test("Wait mode starts and stops", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.click("#wait");
  await expect(page.locator("#wait-panel")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#wait-note")).not.toBeEmpty();
  await page.click("#wait-skip");
  await page.click("#wait-stop");
  await expect(page.locator("#wait-panel")).toBeHidden();
});

test("the speed trainer starts and stops", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.locator("#trainer summary").click();
  await page.click("#tr-go");
  // the panel folds away and the controls hide so the passage is in view; the slim bar can stop it
  await expect(page.locator("#trainer")).not.toHaveAttribute("open", "");
  await expect(page.locator("#controls")).toBeHidden();
  await expect(page.locator("#mini-trainer")).toBeVisible();
  await expect(page.locator("#mini-play")).toBeHidden();
  await expect(page.locator("#mini-info")).toContainText("Pass 1");
  await page.click("#mini-trainer");
  // stopping brings the controls and the trainer panel (with its pass list) back
  await expect(page.locator("#controls")).toBeVisible();
  await expect(page.locator("#trainer")).toHaveAttribute("open", "");
  await expect(page.locator("#tr-go")).toHaveText("Start trainer");
  await expect(page.locator("#mini-bar")).toBeHidden();
});

test("the speed trainer shows each pass's results until the next pass", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.uncheck("#count-in");
  await page.locator("#trainer summary").click();
  await page.selectOption("#tr-start", "200");
  await page.selectOption("#tr-target", "200");
  await page.selectOption("#tr-times", "3");
  await page.click("#tr-go");
  await expect(page.locator("#mini-info")).toContainText("clean 0 of 3");
  const card = page.locator("#tr-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText(/\d+%/);
  await expect(card).toContainText(/\d+% = \d right ÷ [1-5] notes checked/);
  await expect(card).toContainText("Right means in tune or slightly off");
  // every checked note has the color of its result, on the score as it stands (how much of the passage the stand-in
  // microphone's beeps cover differs from run to run)
  const checked = +(await card.innerText()).match(/(\d) notes checked/)![1];
  const colored = page.locator('#sheet .vf-notehead[style*="fill"]');
  await expect(colored).toHaveCount(checked);
  await expect(page.locator("#tr-next")).toContainText(/Next pass now \(\d+\)/);
  await page.click("#tr-keep"); // stops the countdown
  await expect(page.locator("#tr-next")).toHaveText("Next pass");
  await expectNothingBlocking(page, "Practice: speed trainer results");
  await page.click("#tr-next");
  await expect(card).toBeHidden();
  await expect(page.locator("#mini-info")).toContainText("Pass 2");
  await page.click("#mini-trainer");
  await expect(page.locator("#tr-log li")).toHaveCount(1);
  await expect(colored).toHaveCount(checked);
  await expect(page.locator("#feedback")).toContainText("Speed trainer score:");
  await page.getByRole("button", { name: "Hide colors" }).click();
  await expect(colored).toHaveCount(0);
  await page.getByRole("button", { name: "Show colors" }).click();
  await expect(colored).toHaveCount(checked);
});

test("the speed trainer's results fold away to look over the score, and no pass starts meanwhile", async ({ page }) => {
  // the two bars, then two hundred more, so the score is longer than the screen
  const more = Array.from({ length: 200 }, (_, i) => `<measure number="${i + 3}"><note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note></measure>`).join("");
  await openScoreFile(page, SOLO_XML.replace("</part></score-partwise>", `${more}</part></score-partwise>`));
  await scoreReady(page);
  await page.selectOption("#to", "1");
  await page.uncheck("#count-in");
  await page.locator("#trainer summary").click();
  await page.selectOption("#tr-start", "200");
  await page.selectOption("#tr-target", "200");
  await page.selectOption("#tr-times", "3");
  await page.selectOption("#tr-pause", "3");
  await page.click("#tr-go");
  const card = page.locator("#tr-card");
  const fold = page.locator("#tr-fold");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toContainText(/\d+% right/);
  await expect(page.locator("#tr-card-body")).toBeHidden();
  expect((await card.boundingBox())!.height).toBeLessThan(100);
  await expect(page.locator('#sheet .vf-notehead[style*="fill"]').first()).toBeAttached();
  // the end of the score scrolls clear of the folded card
  await page.mouse.move(200, 200);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const end = await page.locator("#sheet").boundingBox();
  expect(end!.y + end!.height).toBeLessThanOrEqual((await card.boundingBox())!.y + 1);
  await page.waitForTimeout(3500); // longer than the results would have stayed
  await expect(page.locator("#mini-info")).not.toContainText("Pass 2");
  await expectNothingBlocking(page, "Practice: folded speed trainer results");
  await fold.click();
  await expect(page.locator("#tr-card-body")).toBeVisible();
  await expect(page.locator("#tr-next")).toHaveText("Next pass"); // still waiting
  await fold.click();
  await page.click("#tr-next");
  await expect(card).toBeHidden();
  await expect(page.locator("#mini-info")).toContainText("Pass 2");
  await expect(card).toBeVisible({ timeout: 15_000 }); // the next results open unfolded
  await expect(page.locator("#tr-card-body")).toBeVisible();
  await page.click("#mini-trainer");
});

test("the speed trainer goes up every time without listening, and never opens the microphone", async ({ page }) => {
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error("the microphone was opened"));
  });
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.uncheck("#count-in");
  await page.check("#loop");
  await page.locator("#trainer summary").click();
  await page.uncheck("#tr-listen");
  await expect(page.locator("#tr-need")).toBeHidden();
  await expect(page.locator("#tr-pause")).toBeHidden();
  await page.selectOption("#tr-start", "190");
  await page.selectOption("#tr-target", "200");
  await page.selectOption("#tr-step", "10");
  await page.click("#tr-go");
  await expect(page.locator("#mini-info")).toContainText("Pass 2 at 200%", { timeout: 15_000 });
  await expect(page.locator("#status")).toContainText("you reached 200%", { timeout: 15_000 });
  await expect(page.locator("#tr-log li")).toHaveCount(2);
});

test("opening another piece clears the last one's speed trainer results, but not its choices, and starts at its own tempo", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.locator("#tempo").fill("63");
  await page.uncheck("#count-in");
  await page.locator("#trainer summary").click();
  await page.selectOption("#tr-start", "200");
  await page.selectOption("#tr-target", "200");
  await page.selectOption("#tr-times", "3");
  await page.click("#tr-go");
  await expect(page.locator("#tr-card")).toBeVisible({ timeout: 15_000 });
  await page.click("#mini-trainer");
  await expect(page.locator("#tr-log li")).toHaveCount(1);
  await expect(page.locator("#feedback")).toBeVisible();

  await openScoreFile(page, SOLO_XML.replace("Test Piece", "Second Piece"), "second.musicxml");
  await scoreReady(page);
  await expect(page.locator("#title")).toHaveText("Second Piece");
  await expect(page.locator("#tr-log li")).toHaveCount(0);
  await expect(page.locator("#tr-best")).toBeEmpty();
  await expect(page.locator("#feedback")).toBeHidden();
  await expect(page.locator("#tempo")).toHaveValue("90"); // every piece starts at its own speed
  await expect(page.locator("#tr-times")).toHaveValue("3");
});

test("controls can be shown again while the speed trainer runs", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await page.locator("#trainer summary").click();
  await page.click("#tr-go");
  await expect(page.locator("#controls")).toBeHidden();
  await page.click("#mini-show");
  await expect(page.locator("#controls")).toBeVisible();
  await page.locator("#trainer summary").click();
  await expect(page.locator("#tr-go")).toHaveText("Stop trainer");
  await page.click("#tr-go");
  await expect(page.locator("#tr-go")).toHaveText("Start trainer");
});

test("tapping a note plays from it", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await expect(page.locator("#tap-play")).toBeChecked();
  const head = page.locator("#sheet svg .vf-notehead").last();
  await head.scrollIntoViewIfNeeded();
  const box = (await head.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator("#play")).toHaveText("Stop", { timeout: 5000 });
  await page.click("#play");
});

test("tapping a note while it plays pauses there, and the floating button carries on", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await expect(page.locator("#float-play")).toBeHidden(); // the real Play button is in sight
  const heads = page.locator("#sheet svg .vf-notehead");
  const tapHead = async (i: number) => {
    const head = heads.nth(i);
    await head.scrollIntoViewIfNeeded();
    const box = (await head.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await tapHead(0);
  await expect(page.locator("#play")).toHaveText("Stop");
  const float = page.locator("#float-play");
  await expect(float).toBeVisible();
  await expect(float).toHaveAttribute("aria-label", "Pause");
  await tapHead(2); // pause on this note
  await expect(page.locator("#play")).toHaveText("Play");
  await expect(page.locator("#status")).toContainText("Paused at measure");
  await expect(page.locator('#sheet img[id^="cursorImg"]')).toBeVisible(); // the cursor stays on the tapped note
  await expect(float).toHaveAttribute("aria-label", "Play");
  await float.click(); // carry on from the pause
  await expect(page.locator("#play")).toHaveText("Stop");
  await float.click(); // pause again
  await expect(page.locator("#play")).toHaveText("Play");
  await expect(page.locator("#status")).toContainText("Paused at measure");
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  await page.click("#play"); // the real Stop stops for good
  await expect(page.locator("#play")).toHaveText("Play");
  await expect(float).toBeHidden();
});

test("the cursor waits in an empty bar whose rest the file hides, not on the next note", async ({ page }) => {
  const notes = ["C", "D", "E", "F"].map((s) => `<note><pitch><step>${s}</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>`).join("");
  const hidden = '<note print-object="no"><rest/><duration>4</duration><voice>1</voice></note>';
  const start = "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>";
  const bars = [start + notes, hidden, notes].map((b, i) => `<measure number="${i + 1}">${b}</measure>`).join("");
  await openScoreFile(page, `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list><part id="P1">${bars}</part></score-partwise>`);
  await scoreReady(page);
  const left = (e: Element) => e.getBoundingClientRect().left;
  const [before, after] = await page.locator("#sheet .vf-stavenote").evaluateAll((all) => [3, 4].map((i) => all.filter((n) => n.querySelector(".vf-stem"))[i].getBoundingClientRect().left));
  await page.selectOption("#from", { index: 1 });
  await page.click("#play");
  const cursor = page.locator('#sheet img[id^="cursorImg"]');
  await expect.poll(() => cursor.evaluate(left)).toBeGreaterThan(before);
  expect(await cursor.evaluate(left)).toBeLessThan(after - 15); // the cursor is a little wider than a note
});

test("plays repeats with their first and second endings, or straight through", async ({ page }) => {
  await openScoreFile(page, repeatXml(240));
  await scoreReady(page);
  await page.uncheck("#count-in");
  await expect(page.locator("#repeats")).toBeChecked();
  await expectNothingBlocking(page, "Practice with a score that has repeats");
  expect(await barsPlayed(page, () => page.click("#play"))).toBe("1 2 1 3");
  await page.uncheck("#repeats");
  expect(await barsPlayed(page, () => page.click("#play"))).toBe("1 2 3");
});

test("a pause the second time round carries on the second time round", async ({ page }) => {
  await openScoreFile(page, repeatXml(120));
  await scoreReady(page);
  await page.uncheck("#count-in");
  const seen = () => page.evaluate(() => (window as unknown as { barsSeen: string[] }).barsSeen.join(" "));
  const watching = barsPlayed(page, () => page.click("#play")); // ends at the pause, when Play is back
  await expect.poll(seen, { timeout: 15_000, intervals: [100] }).toBe("1 2 1");
  await page.click("#float-play");
  expect(await watching).toBe("1 2 1");
  expect(await barsPlayed(page, () => page.click("#float-play"))).toBe("1 3");
});

test("offers no repeats switch for a score without repeat signs", async ({ page }) => {
  await openScoreFile(page, SOLO_XML);
  await scoreReady(page);
  await expect(page.locator("#repeats-label")).toBeHidden();
});

test("highlights the next 4 bars in the order they're played, once switched on", async ({ page }) => {
  await openScoreFile(page, repeatXml(120));
  await scoreReady(page);
  await page.uncheck("#count-in");
  const next = () => page.locator("#sheet .next-bar:not([hidden])").evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.bar + (e.classList.contains("jump") ? "!" : "")).join(" "));
  await page.click("#play");
  await expect(page.locator("#play")).toHaveText("Stop");
  expect(await next()).toBe(""); // off to begin with
  await page.click("#play");

  await page.locator("#controls summary", { hasText: "Settings" }).click();
  const box = page.getByLabel("Highlight the next 4 bars");
  await box.check();
  await expectNothingBlocking(page, "Practice settings with the next bars highlighted");
  await page.locator("#controls summary", { hasText: "Settings" }).click();
  await page.click("#play");
  await expect.poll(next, { intervals: [50] }).toBe("2 1! 3!"); // in bar 1: the first ending, back to 1, then the second ending
  // each highlight lies on its own bar
  const off = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#sheet .next-bar:not([hidden])")].map((e) => {
      const [a, b] = [e.getBoundingClientRect(), document.querySelector(`#sheet [id^="osmd-m${+e.dataset.bar! - 1}-"]`)!.getBoundingClientRect()];
      return Math.abs((a.left + a.right - b.left - b.right) / 2);
    }),
  );
  expect(Math.max(...off)).toBeLessThan(15);
  await expect.poll(next, { intervals: [50] }).toBe("1! 3!");
  await expect.poll(next, { intervals: [50] }).toBe("3!");
  await expect(page.locator("#play")).toHaveText("Play", { timeout: 15_000 });
  expect(await next()).toBe("");

  await page.reload();
  await openScreen(page, "practice");
  await openScoreFile(page, repeatXml(120));
  await scoreReady(page);
  await page.locator("#controls summary", { hasText: "Settings" }).click();
  await expect(box).toBeChecked(); // remembered
});

/** The bars the brackets are on, "3 ]7" style, checked to be drawn at those bars' own edges. */
async function brackets(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#sheet .range-brackets span")]
      .map((e, i) => {
        if (e.hidden) return "-";
        const bar = document.querySelector(`#sheet [id^="osmd-m${+e.dataset.bar! - 1}-"]`)!.getBoundingClientRect();
        const b = e.getBoundingClientRect();
        const off = i ? b.right - bar.right : b.left - bar.left;
        return `${i ? "]" : "["}${e.dataset.bar}${Math.abs(off) < 15 && b.top < bar.bottom && b.bottom > bar.top ? "" : ` is ${off} px off`}`;
      })
      .join(" "),
  );
}

test("brackets mark the chosen measures and the loop on the score", async ({ page }) => {
  await openScoreFile(page, repeatXml(120));
  await scoreReady(page);
  expect(await brackets(page)).toBe("- -"); // the whole piece
  await page.check("#loop");
  expect(await brackets(page)).toMatch(/^\[1 \]\d+$/);
  await page.uncheck("#loop");
  await page.selectOption("#from", { label: "2" });
  await page.selectOption("#to", { label: "3" });
  expect(await brackets(page)).toBe("[2 ]3");
  await page.selectOption("#from", { label: "3" });
  expect(await brackets(page)).toBe("[3 ]3");

  // holding a note puts up the start at once, and a second one the end
  const hold = async (bar: number) => {
    const m = page.locator(`#sheet [id^="osmd-m${bar - 1}-"]`).first();
    await m.scrollIntoViewIfNeeded();
    const b = (await m.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
  };
  await hold(1);
  expect(await brackets(page)).toBe("[1 -");
  await hold(2);
  expect(await brackets(page)).toBe("[1 ]2");
  await expect(page.locator("#loop")).toBeChecked();

  // still in place after the score is drawn at another size
  await page.locator("#controls summary", { hasText: "Settings" }).click();
  await page.selectOption("#score-size", "120");
  await expect.poll(() => brackets(page)).toBe("[1 ]2");
});

test("a suite in one file: measures are named with their movement, and the Movement menu picks one", async ({ page }) => {
  await openScoreFile(page, suiteXml());
  await scoreReady(page);
  const movement = page.locator("#movement");
  const chosen = () => page.evaluate(() => ["movement", "from", "to"].map((id) => (document.getElementById(id) as HTMLSelectElement).selectedOptions[0]?.text).join(" / "));
  expect(await chosen()).toBe("Whole piece / Prélude m. 1 / Movement 4 m. 2");
  await movement.selectOption("Menuet I");
  expect(await chosen()).toBe("Menuet I / Menuet I m. 1 / Menuet I m. 2");
  expect(await brackets(page)).toBe("[4 ]5");
  await expectNothingBlocking(page, "Practice with a movement chosen");
  await page.selectOption("#to", { label: "Menuet II m. 3" });
  expect(await chosen()).toBe("Several / Menuet I m. 1 / Menuet II m. 3");
  await movement.selectOption("Whole piece");
  expect(await brackets(page)).toBe("- -");

  await openScoreFile(page, SOLO_XML); // one movement: no menu, plain numbers
  await scoreReady(page);
  await expect(movement).toBeHidden();
  expect(await page.locator("#from option").allTextContents()).toEqual(["1", "2"]);
});
