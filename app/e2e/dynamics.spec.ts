/** The Dynamics section of the take feedback: a take whose forte doesn't come through, and one bar line of a crescendo that does. */
import { expect, expectNothingBlocking, openScreen, test } from "./fixtures";

const NOTES: [string, number, number][] = [["C", 3, 130.81], ["D", 3, 146.83], ["E", 3, 164.81], ["F", 3, 174.61]];
const BARS = 8;
const dir = (x: string) => `<direction><direction-type>${x}</direction-type></direction>`;
const AT: Record<number, string> = {
  1: dir("<dynamics><p/></dynamics>"),
  3: dir("<dynamics><f/></dynamics>"),
  5: dir("<dynamics><p/></dynamics>") + dir('<wedge type="crescendo"/>'),
  7: dir('<wedge type="stop"/>') + dir("<dynamics><f/></dynamics>"),
};
const XML = `<?xml version="1.0"?><score-partwise version="4.0"><work><work-title>Loud and soft</work-title></work><part-list><score-part id="P1"><part-name>Violoncello</part-name></score-part></part-list><part id="P1">${Array.from(
  { length: BARS },
  (_, i) =>
    `<measure number="${i + 1}">${i ? "" : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes><direction><sound tempo="120"/></direction>'}${AT[i + 1] ?? ""}${NOTES.map(([s, o]) => `<note><pitch><step>${s}</step><octave>${o}</octave></pitch><duration>1</duration><type>quarter</type></note>`).join("")}</measure>`,
).join("")}</part></score-partwise>`;

/** Loudness in dB at each beat: bars 1-4 all alike (so the first f is missing), then a real crescendo into a loud end. */
const level = (beat: number): number => (beat < 16 ? -12 : beat < 24 ? -14 + ((beat - 16) / 8) * 14 : 0);

function wav(): Buffer {
  const rate = 22050;
  const n = Math.round((BARS * 4 * 0.5 + 1) * rate);
  const out = Buffer.alloc(44 + n * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + n * 2, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate - 0.4;
    const beat = Math.floor(t / 0.5);
    if (t < 0 || beat >= BARS * 4) continue;
    const into = t - beat * 0.5;
    const env = Math.max(0, Math.min(1, into / 0.03, (0.47 - into) / 0.03));
    const f = NOTES[beat % 4][2];
    let s = 0;
    for (let k = 1; k <= 6; k++) s += Math.sin(2 * Math.PI * f * k * into) / k;
    out.writeInt16LE(Math.round(s * env * 10 ** (level(t / 0.5) / 20) * 14000), 44 + i * 2);
  }
  return out;
}

test("says which dynamics came through, and loops one that didn't", async ({ page }) => {
  await openScreen(page, "practice");
  await page.setInputFiles("#score-file", { name: "loud.musicxml", mimeType: "application/xml", buffer: Buffer.from(XML) });
  await expect(page.locator("#controls")).toBeVisible({ timeout: 20_000 });
  await page.setInputFiles("#audio-file", { name: "take.wav", mimeType: "audio/wav", buffer: wav() });
  const box = page.locator("#feedback .dyn");
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(box.locator(".dyn-head")).toHaveText("1 of 2 changes in dynamics came through clearly.");
  await expect(box.locator(".spots li")).toHaveCount(1);
  await expect(box.locator(".spots li")).toContainText("The f in measures 3–4 was about as loud as the p before it (measures 1–2).");
  await expect(box.locator("svg .dyn-mark").first()).toHaveText("p");
  await box.scrollIntoViewIfNeeded();
  await expectNothingBlocking(page, "dynamics feedback");
  // the line fits or scrolls inside its own box: the page itself never scrolls sideways
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await box.getByText("The one that came through").click();
  await expect(box).toContainText("The crescendo in measures 5–6 grew by");
  if (process.env.SHOTS) await box.screenshot({ path: `${process.env.SHOTS}/${test.info().project.name}.png` });

  await box.getByRole("button", { name: "Loop it" }).click();
  await expect(page.locator("#from")).toHaveValue("0");
  await expect(page.locator("#to")).toHaveValue("3");
  await expect(page.locator("#loop")).toBeChecked();

  await box.locator("summary").first().click(); // folds away
  await expect(box.locator("svg")).toBeHidden();
});
