/** "Ask Claude about this take": set-up, a streamed answer, a follow-up, and the Settings section. No real API calls. */
import type { Page, Route } from "@playwright/test";
import { openScreen, test, expect } from "./fixtures";
// @ts-expect-error plain JavaScript test data shared with the performance check
import { scoreXml, takeWav } from "../perf/fixtures.mjs";

const KEY = "sk-ant-api03-" + "x".repeat(40);

/** Answers like the Anthropic API's streaming endpoint, and records what was asked. */
async function fakeClaude(page: Page, answers: string[]): Promise<{ bodies: any[]; headers: Record<string, string>[] }> {
  const seen = { bodies: [] as any[], headers: [] as Record<string, string>[] };
  await page.route("https://api.anthropic.com/**", async (route: Route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const body = req.postDataJSON();
    seen.bodies.push(body);
    seen.headers.push(await req.allHeaders());
    const text = answers[Math.min(seen.bodies.length - 1, answers.length - 1)];
    const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const msg = { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 0 } };
    const sse =
      ev("message_start", { message: msg }) +
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
      text.split(/(?<= )/).map((w) => ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: w } })).join("") +
      ev("content_block_stop", { index: 0 }) +
      ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 300 } }) +
      ev("message_stop", {});
    await route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: sse });
  });
  return seen;
}
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };

async function checkATake(page: Page): Promise<void> {
  await openScreen(page, "practice");
  await page.setInputFiles("#score-file", { name: "take.musicxml", mimeType: "application/xml", buffer: Buffer.from(scoreXml(8, 120, "Etude")) });
  await expect(page.locator("#controls")).toBeVisible({ timeout: 20_000 });
  await page.setInputFiles("#audio-file", { name: "take.wav", mimeType: "audio/wav", buffer: Buffer.from(takeWav(8)) });
  await expect(page.locator("#feedback")).toBeVisible({ timeout: 30_000 });
}

test("asks Claude about a take, after pasting a key, and takes a follow-up question", async ({ page }) => {
  const seen = await fakeClaude(page, ["You kept a **steady tempo**. Work on:\n\n1. Measure 3: the shift.\n2. Measure 5: the F.", "Practise the shift slowly, on one string."]);
  await checkATake(page);
  const box = page.locator(".ai-box");
  await expect(box).toBeVisible();
  await box.locator('input[type="password"]').fill("not a key");
  await box.getByRole("button", { name: "Save and ask" }).click();
  await expect(box).toContainText("doesn't look like a Claude API key");
  expect(seen.bodies.length).toBe(0);

  await box.locator('input[type="password"]').fill(KEY);
  await box.getByRole("button", { name: "Save and ask" }).click();
  await expect(box.locator(".ai-answer ol li")).toHaveCount(2);
  await expect(box.locator(".ai-answer strong")).toHaveText("steady tempo");
  await expect(box.locator(".ai-meta")).toContainText("Claude Opus 5.5");
  const first = seen.bodies[0];
  expect(first.model).toBe("claude-opus-5-5");
  expect(first.system).toContain("string teacher");
  expect(first.messages[0].content).toContain("Piece: Etude");
  expect(seen.headers[0]["authorization"]).toBe(`Bearer ${KEY}`); // the SDK sends the key this way
  expect(seen.headers[0]["anthropic-dangerous-direct-browser-access"]).toBe("true");

  await box.getByLabel("Follow-up question").fill("How do I practise the shift?");
  await box.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(box.locator(".ai-q")).toContainText("How do I practise the shift?");
  await expect(box.locator(".ai-answer").nth(1)).toContainText("on one string");
  expect(seen.bodies[1].messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);

  // the conversation stays when the feedback is redrawn
  await page.locator("#feedback").getByRole("button", { name: /colors/ }).click();
  await expect(page.locator(".ai-box .ai-answer")).toHaveCount(2);
});

test("Settings: key, model and Off", async ({ page }) => {
  const seen = await fakeClaude(page, ["Ready."]);
  await openScreen(page, "settings");
  await page.locator("#set-ai-provider").selectOption("claude");
  await page.fill("#set-ai-key", KEY);
  await page.locator("#set-ai-key").blur();
  await expect(page.locator("#set-ai-status")).toContainText("Key saved");
  await expect(page.locator("#set-ai-key")).toHaveAttribute("placeholder", /Saved: sk-ant-api…xxxx/);
  await page.locator("#set-ai-model").selectOption("claude-haiku-5-5");
  await page.click("#set-ai-test");
  await expect(page.locator("#set-ai-status")).toContainText("It works");
  expect(seen.bodies[0].model).toBe("claude-haiku-5-5");
  expect(seen.bodies[0].fallbacks).toBeUndefined(); // Haiku has no server-side fallback

  await page.locator("#set-ai-provider").selectOption("off");
  await page.reload();
  await checkATake(page);
  await expect(page.locator(".ai-box")).toBeHidden();
});
