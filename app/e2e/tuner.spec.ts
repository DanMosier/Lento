/** Tuner: listens to the (stand-in) microphone, stops, and plays a drone. */
import type { Page } from "@playwright/test";
import { openScreen, test, expect } from "./fixtures";

test("starts and stops listening", async ({ page }) => {
  await openScreen(page, "tuner");
  await expect(page.locator("#tuner-readout")).toHaveText("Not listening");
  await page.click("#tuner-toggle");
  await expect(page.locator("#tuner-toggle")).toHaveText("Stop listening");
  await expect(page.locator("#tuner-readout")).not.toHaveText("Not listening");
  await expect(page.locator("#tuner-readout")).not.toContainText("Could not use the microphone");
  await page.click("#tuner-toggle");
  await expect(page.locator("#tuner-readout")).toHaveText("Not listening");
});

/** Hears what the page plays: the strongest pitch, in Hz, or null when it is quiet. */
async function listenToPage(page: Page): Promise<() => Promise<number | null>> {
  await page.evaluate(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => unknown;
    const w = window as unknown as { tap?: AnalyserNode };
    AudioNode.prototype.connect = function (this: AudioNode, ...a: unknown[]) {
      if (a[0] === this.context.destination) {
        w.tap ??= new AnalyserNode(this.context, { fftSize: 32768, smoothingTimeConstant: 0 });
        connect.call(this, w.tap);
      }
      return connect.apply(this, a);
    } as typeof AudioNode.prototype.connect;
  });
  return () =>
    page.evaluate(() => {
      const { tap } = window as unknown as { tap?: AnalyserNode };
      if (!tap) return null;
      const x = new Float32Array(tap.frequencyBinCount);
      tap.getFloatFrequencyData(x);
      let k = 1;
      for (let i = 2; i < x.length - 1; i++) if (x[i] > x[k]) k = i;
      if (x[k] < -60) return null;
      const [a, b, c] = [x[k - 1], x[k], x[k + 1]];
      return ((k + (0.5 * (a - c)) / (a - 2 * b + c)) * tap.context.sampleRate) / tap.fftSize;
    });
}

test("the drone holds the chosen note, follows the menus and the tuning, and stops", async ({ page }) => {
  const heard = await listenToPage(page);
  const near = async (hz: number) => {
    await expect.poll(async () => Math.abs(1200 * Math.log2(((await heard()) ?? 1) / hz)), { timeout: 15_000 }).toBeLessThan(12);
  };
  await openScreen(page, "tuner");
  const button = page.locator("#drone-toggle");
  await page.selectOption("#drone-instrument", "clarinet");
  await page.selectOption("#drone-note", "9");
  await page.selectOption("#drone-octave", "4");
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await near(440);
  await page.fill("#tuner-a4", "415");
  await page.locator("#tuner-a4").blur();
  await near(415);
  await expect(page.locator("#tuner-a4-reset")).toBeVisible();
  await page.selectOption("#drone-note", "0"); // C4, a sixth lower
  await near(415 * 2 ** (-9 / 12));
  await page.click("#tuner-a4-reset");
  await expect(page.locator("#tuner-a4")).toHaveValue("440");
  await near(440 * 2 ** (-9 / 12));
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect.poll(heard).toBeNull();
});

test("the drone offers only octaves the instrument has", async ({ page }) => {
  await openScreen(page, "tuner");
  await page.selectOption("#drone-instrument", "cello");
  await page.selectOption("#drone-note", "0");
  await page.selectOption("#drone-octave", "2");
  await expect(page.locator('#drone-octave option[value="1"]')).toHaveAttribute("disabled", "");
  await page.selectOption("#drone-instrument", "violin");
  await expect(page.locator("#drone-octave")).toHaveValue("4");
  await page.selectOption("#drone-instrument", "cello");
  await expect(page.locator("#drone-octave")).toHaveValue("2");
});

test("the drone stops when you leave the Tuner", async ({ page }) => {
  await openScreen(page, "tuner");
  await page.click("#drone-toggle");
  await page.click("#home-btn");
  await page.click('.home-card[data-go="tuner"]');
  await expect(page.locator("#drone-toggle")).toHaveAttribute("aria-pressed", "false");
});

test("stops listening when you leave the Tuner", async ({ page }) => {
  await openScreen(page, "tuner");
  await page.click("#tuner-toggle");
  await expect(page.locator("#tuner-toggle")).toHaveText("Stop listening");
  await page.click("#home-btn");
  await page.click('.home-card[data-go="tuner"]');
  await expect(page.locator("#tuner-toggle")).toHaveText("Start listening");
});
