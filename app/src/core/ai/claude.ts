/**
 * Asks Claude through the Anthropic API, straight from this device with the user's own API key.
 * Loaded only when someone presses "Ask Claude", so the SDK never slows the app's start.
 */
import Anthropic from "@anthropic-ai/sdk";
import { answerCost } from "./settings";
import type { Answer, Turn } from "./types";

export async function askClaude(
  key: string,
  model: string,
  system: string,
  turns: Turn[],
  onText: (soFar: string) => void,
  signal?: AbortSignal,
): Promise<Answer> {
  // The key belongs to the person using this device and stays on it, so calling from the browser is intended here.
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2 });
  const haiku = model.startsWith("claude-haiku");
  const stream = client.beta.messages.stream(
    {
      model,
      max_tokens: 4000,
      system,
      output_config: { effort: "medium" },
      messages: turns.map((t) => ({ role: t.role, content: t.content })),
      // If a safety check wrongly declines a practice question, another model answers instead of nothing.
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    },
    { signal },
  );
  let text = "";
  stream.on("text", (delta) => {
    text += delta;
    onText(text);
  });
  try {
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("Claude declined to answer this one. Try asking in a different way.");
    const u = msg.usage;
    const inTokens = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    return { text, model: msg.model, cost: answerCost(model, inTokens, u.output_tokens) };
  } catch (e) {
    throw new Error(friendly(e));
  }
}

/** Plain-language reasons, for the messages people actually run into. */
function friendly(e: unknown): string {
  if (e instanceof Anthropic.APIUserAbortError) return "Stopped.";
  if (e instanceof Anthropic.AuthenticationError) return "The API key was refused. Check it in Settings → AI feedback (it starts with sk-ant-).";
  if (e instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use that model. Pick another model in Settings → AI feedback.";
  if (e instanceof Anthropic.NotFoundError) return "That model isn't available to this API key. Pick another one in Settings → AI feedback.";
  if (e instanceof Anthropic.RateLimitError) return "Too many requests just now (or the account's spending limit was reached). Wait a minute and try again.";
  if (e instanceof Anthropic.BadRequestError && /credit|balance|billing/i.test(e.message))
    return "The API account is out of credit. Add some at platform.claude.com → Billing.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check the internet connection and try again.";
  if (e instanceof Anthropic.APIError) return `Claude returned an error (${e.status ?? "no status"}): ${e.message}`;
  return (e as Error)?.message ?? String(e);
}
