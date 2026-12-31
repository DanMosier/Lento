/** Play live (alpha): a copy of Practice whose score follows a performance on YouTube, once you've tapped along. */
import { openScoreFile, repeatXml, barsPlayed, expect, expectNothingBlocking, openScreen, scoreReady, SOLO_XML, test } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * A stand-in for YouTube's player, so no test needs YouTube. It behaves as the real one was seen to: the time runs at
 * the chosen speed, a seek lands where asked and starts a video that hasn't begun, and an advert (set __yt.advert)
 * plays with the state "unstarted" and a time of its own. __yt.at(t) puts the running video at a time.
 */
const FAKE_YOUTUBE = `
(() => {
  const yt = (window.__yt = { advert: false, opened: [], seeks: [], p: null });
  class Player {
    constructor(el, o) {
      this.o = o; this.state = 5; this.base = o.playerVars.start || 0; this.since = 0; this.rate = 1;
      this.box = document.createElement("iframe"); this.box.title = "Video"; el.replaceWith(this.box);
      this.box.srcdoc = "<body style='margin:0;height:100vh;background:linear-gradient(#567,#123)'></body>";
      yt.p = this; yt.opened.push(o.videoId);
      if (o.videoId === "blockedvid0") setTimeout(() => { o.events.onReady({}); o.events.onError({ data: 150 }); }, 0);
      else setTimeout(() => o.events.onReady({}), 0);
    }
    set(s) { this.state = s; setTimeout(() => this.o.events.onStateChange({ data: s }), 0); }
    now() { return this.state === 1 ? this.base + ((performance.now() - this.since) / 1000) * this.rate : this.base; }
    mark() { this.base = this.now(); this.since = performance.now(); }
    playVideo() { if (yt.advert) { this.set(-1); return; } if (this.state !== 1) { this.since = performance.now(); this.set(3); this.set(1); } }
    pauseVideo() { this.mark(); this.set(2); }
    seekTo(t) { yt.seeks.push(t); this.base = t; this.since = performance.now(); if (this.state === 5) this.playVideo(); }
    getCurrentTime() { return yt.advert ? 7 : this.now(); }
    getPlayerState() { return this.state; }
    getPlaybackRate() { return this.rate; }
    setPlaybackRate(r) { this.mark(); this.rate = r; setTimeout(() => this.o.events.onPlaybackRateChange({ data: r }), 0); }
    destroy() { this.state = -1; this.box.remove(); }
  }
  yt.at = (t) => { yt.p.base = t; yt.p.since = performance.now(); };
  window.YT = { Player };
  setTimeout(() => window.onYouTubeIframeAPIReady(), 0);
})();`;

const LINK = "https://www.youtube.com/watch?v=aaaaaaaaaaa&t=5";

test.beforeEach(async ({ page }) => {
  await page.route("https://www.youtube.com/iframe_api", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_YOUTUBE }));
});

async function openMinuet(page: Page): Promise<void> {
  await openScreen(page, "practice");
  await page.click("#examples-btn");
  await page.locator("#examples-dialog .ex-card", { hasText: "Minuet in G" }).getByRole("button", { name: "Practice" }).click();
  await scoreReady(page);
  await page.click("#live-open-btn");
  await expect(page.locator("#view-play-live")).toBeVisible();
  await expect(page.locator("#live-sheet svg").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#live-loading")).toBeHidden();
}

async function useLink(page: Page, link = LINK): Promise<void> {
  await page.fill("#live-link", link);
  await page.click('#live-link-form button[type="submit"]');
  await expect(page.locator("#live-frame iframe")).toBeVisible();
  await expect(page.locator("#live-start")).toBeEnabled();
}

const at = (page: Page, t: number) => page.evaluate((x) => (window as unknown as { __yt: { at(t: number): void } }).__yt.at(x), t);
const pause = (page: Page) => page.evaluate(() => (window as unknown as { __yt: { p: { pauseVideo(): void } } }).__yt.p.pauseVideo());
const videoTime = (page: Page) => page.evaluate(() => (window as unknown as { __yt: { p: { getCurrentTime(): number } } }).__yt.p.getCurrentTime());
const cursorX = (page: Page) => page.evaluate(() => {
  const c = document.querySelector<HTMLElement>('#live-sheet img[id^="cursorImg"]');
  const s = document.querySelector("#live-sheet")!.getBoundingClientRect();
  if (!c || !c.getBoundingClientRect().height) return null;
  const r = c.getBoundingClientRect();
  return { x: Math.round(r.left - s.left), y: Math.round(r.top - s.top) };
});

/**
 * Gives the app time to see the video arrive where it sent it. Until then it takes a jump made here for a seek still
 * on its way, and ignores taps.
 */
const arrived = (page: Page) => page.waitForTimeout(300);

/** Taps the start of measures one after another, `every` seconds apart in the video. */
async function tapAlong(page: Page, count: number, first = 10, every = 4): Promise<void> {
  await page.click("#live-start");
  await expect(page.locator("#live-tap")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __yt: { p: { state: number } } }).__yt.p.state)).toBe(1);
  await arrived(page);
  for (let i = 0; i < count; i++) {
    await at(page, first + i * every);
    await page.click("#live-tap");
  }
}

test("tap along once, and the score follows the video, jumps it and loops it", async ({ page }) => {
  await openMinuet(page);
  await expect(page.locator("#live-record")).toBeHidden(); // Lento's own playback is put away while the video plays
  await useLink(page);
  await tapAlong(page, 1);
  await expect(page.locator("#live-next")).toContainText("Next tap: measure 2");
  await at(page, 14);
  await page.keyboard.press("Space"); // Space taps too
  await expect(page.locator("#live-next")).toHaveText("Next tap: measure 3");
  await at(page, 18);
  await page.click("#live-tap");
  await page.click("#live-undo");
  await expect(page.locator("#live-next")).toHaveText("Next tap: measure 3");
  await arrived(page); // Undo sends the video back a little
  await at(page, 18);
  await page.click("#live-tap");
  await at(page, 30); // a big slowdown in measure 3
  await page.click("#live-tap");
  await page.click("#live-done");
  await expect(page.locator("#live-timed")).toContainText("Timed up to measure 4 of 32");

  // the cursor is where the performer is
  const lastTap = JSON.stringify(await cursorX(page));
  await at(page, 10.1);
  await expect.poll(async () => JSON.stringify(await cursorX(page))).not.toBe(lastTap);
  const m1 = await cursorX(page);
  await at(page, 24); // halfway through the slow measure 3
  await expect.poll(async () => JSON.stringify(await cursorX(page))).not.toBe(JSON.stringify(m1));

  // choosing measures and Loop: the video goes back to the first one
  await page.selectOption("#live-from", { index: 1 });
  await page.selectOption("#live-to", { index: 1 });
  await page.check("#live-loop");
  await at(page, 17.8);
  await expect.poll(() => videoTime(page)).toBeLessThan(15.5);
  expect(await videoTime(page)).toBeGreaterThanOrEqual(14);

  // pause and slow down
  await page.click("#live-play");
  await expect(page.locator("#live-play")).toHaveText("Play");
  await page.selectOption("#live-speed", "60");
  expect(await page.evaluate(() => (window as unknown as { __yt: { p: { rate: number } } }).__yt.p.rate)).toBe(0.6);

  // a tap on the first note jumps the video to it
  await page.uncheck("#live-loop");
  // clicked through the sheet, which waits until the page has stopped scrolling after the cursor
  await page.locator("#live-sheet").click({ position: { x: m1!.x + 6, y: m1!.y + 20 } });
  await expect(page.locator("#live-play")).toHaveText("Pause");
  expect(await videoTime(page)).toBeLessThan(13.9);
});

test("one measure can be fixed, and the timing is there next time, for that video", async ({ page }) => {
  await openMinuet(page);
  await useLink(page);
  await tapAlong(page, 4);
  await page.click("#live-done");
  await at(page, 15);
  await pause(page); // while it plays the page scrolls after the score, and a click can land beside the button
  await page.click("#live-fix");
  await expect(page.locator("#live-fix-text")).toContainText("Measure 2 starts at 0:1");
  await page.click("#live-fix-late");
  await page.click("#live-fix-again");
  await arrived(page);
  await at(page, 16);
  await page.click("#live-tap");
  await expect(page.locator("#live-fix-text")).toContainText("Measure 2 starts at 0:16");
  await pause(page); // so the score holds still
  // the page may still be gliding after the cursor: wait until it has stood still for a while
  await page.evaluate(async () => {
    for (let y = scrollY, still = 0; still < 20; still++) {
      await new Promise((r) => requestAnimationFrame(r));
      if (scrollY !== y) [y, still] = [scrollY, 0];
    }
  });
  await expectNothingBlocking(page, "Play live, fixing a measure");
  await page.click("#live-fix-done");

  const other = "https://youtu.be/bbbbbbbbbbb";
  await page.click("#live-other");
  await useLink(page, other);
  await expect(page.locator("#live-timed")).toContainText("Not timed yet");
  await page.click("#live-other");
  await useLink(page, LINK);
  await expect(page.locator("#live-timed")).toContainText("Timed up to measure 4");

  await page.click("#live-back-btn");
  await expect(page.locator("#view-practice")).toBeVisible();
  await expect(page.locator("#live-frame iframe")).toHaveCount(0);
  await page.click("#live-open-btn");
  await expect(page.locator("#live-frame iframe")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#live-timed")).toContainText("Timed up to measure 4");
});

test("a library piece opens with its own recording, and its timing is saved beside it", async ({ page }) => {
  await openScreen(page, "library");
  await page.locator(".lib-row", { hasText: "Bach Suite" }).first().click();
  await page.locator("dialog[open]").getByRole("button", { name: "Practice", exact: true }).first().click();
  await scoreReady(page);
  await page.click("#live-open-btn");
  await expect(page.locator("#live-frame iframe")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#live-start")).toBeEnabled();
  await tapAlong(page, 2, 92);
  await expect(page.locator("#live-timed")).toContainText("Timed to the end");
  await expect(page.locator("#live-saved")).toHaveText("Saved with this piece in your library.", { timeout: 8000 });
});

test("adverts, videos that can't be shown and wrong links are handled, and Practice is untouched", async ({ page }) => {
  await openScreen(page, "practice");
  await page.setInputFiles("#score-file", { name: "own.musicxml", mimeType: "application/xml", buffer: Buffer.from(SOLO_XML) });
  await scoreReady(page);
  const settings = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith("lento.") && !k.startsWith("lento.live."))));
  const before = await settings();
  await page.click("#live-open-btn");
  await expect(page.locator("#live-link")).toBeVisible({ timeout: 20_000 });
  await expectNothingBlocking(page, "Play live, no video yet");
  await page.fill("#live-link", "https://youtu.be/nope");
  await page.click('#live-link-form button[type="submit"]');
  await expect(page.locator("#live-status")).toContainText("doesn't look like a YouTube link");
  await useLink(page, "https://youtu.be/blockedvid0");
  await expect(page.locator("#live-video-msg")).toContainText("doesn't let it play inside other apps");

  await page.click("#live-other");
  await page.evaluate(() => ((window as unknown as { __yt: { advert: boolean } }).__yt.advert = true));
  await useLink(page);
  await page.click("#live-start");
  await page.click("#live-tap"); // during the advert: its time isn't the video's
  await expect(page.locator("#live-status")).toContainText("isn't playing");
  await expect(page.locator("#live-next")).toHaveText("Next tap: measure 1");
  await expectNothingBlocking(page, "Play live, tapping");
  await page.click("#live-done");

  // Lento's own playback, with everything Practice has
  await page.click("#live-mode-btn");
  await expect(page.locator("#live-frame iframe")).toHaveCount(0);
  await page.uncheck("#live-count-in");
  await page.click("#live-play");
  await expect(page.locator("#live-play")).toHaveText("Stop");
  await page.click("#live-play");
  // beside no video the score has more room, and is fitted to it once nothing plays
  await expect.poll(() => page.evaluate(() => Math.abs(document.querySelector("#live-sheet svg")!.getBoundingClientRect().width - document.querySelector("#live-sheet")!.clientWidth))).toBeLessThan(4);
  await expectNothingBlocking(page, "Play live, Lento's own sound");
  await page.goBack();
  await expect(page.locator("#view-practice")).toBeVisible();
  expect(await settings()).toEqual(before);
});

test("plays repeats in Play live, or straight through", async ({ page }) => {
  await openScreen(page, "practice");
  await openScoreFile(page, repeatXml(240));
  await scoreReady(page);
  await page.click("#live-open-btn");
  await expect(page.locator("#live-sheet svg").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#live-loading")).toBeHidden();
  await expect(page.locator("#live-play-repeats")).toBeHidden(); // it is about Lento's sound, not the video's
  await page.click("#live-mode-btn");
  await page.uncheck("#live-count-in");
  // on a wide screen the score gets wider without the video, and is fitted to that before the cursor lines up
  await expect.poll(() => page.evaluate(() => {
    const sheet = document.querySelector("#live-sheet")!;
    return Math.abs(sheet.clientWidth - sheet.querySelector("svg")!.getBoundingClientRect().width);
  }), { timeout: 10_000 }).toBeLessThan(40);
  await expect(page.locator("#live-play-repeats")).toBeChecked();
  expect(await barsPlayed(page, () => page.click("#live-play"), "live-")).toBe("1 2 1 3");
  await page.uncheck("#live-play-repeats");
  expect(await barsPlayed(page, () => page.click("#live-play"), "live-")).toBe("1 2 3");
});
