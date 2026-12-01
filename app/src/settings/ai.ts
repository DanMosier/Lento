/** Settings → AI feedback: who Practice asks about a take, the Claude API key and model. */
import { $ } from "../core/app";
import {
  aiProvider,
  CLAUDE_MODELS,
  claudeKey,
  claudeModel,
  looksLikeClaudeKey,
  maskKey,
  saveAiProvider,
  saveClaudeKey,
  saveClaudeModel,
  type AiProvider,
} from "../core/ai/settings";

const ui = {
  provider: $<HTMLSelectElement>("set-ai-provider"),
  claudeBox: $("set-ai-claude"),
  key: $<HTMLInputElement>("set-ai-key"),
  model: $<HTMLSelectElement>("set-ai-model"),
  test: $<HTMLButtonElement>("set-ai-test"),
  forget: $<HTMLButtonElement>("set-ai-forget"),
  status: $("set-ai-status"),
};

function say(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

ui.model.replaceChildren(...CLAUDE_MODELS.map((m) => new Option(m.name, m.id)));

function showKey(): void {
  const k = claudeKey();
  ui.key.value = "";
  ui.key.placeholder = k ? `Saved: ${maskKey(k)}` : "sk-ant-…";
  ui.forget.hidden = !k;
}

function showBoxes(): void {
  ui.claudeBox.hidden = ui.provider.value !== "claude";
}

ui.provider.addEventListener("change", () => {
  saveAiProvider(ui.provider.value as AiProvider);
  showBoxes();
  if (ui.provider.value === "off") say("Practice won't offer AI feedback.");
  else if (ui.provider.value === "claude") say(claudeKey() ? "Practice asks Claude." : "Paste your Claude API key below.");
});

ui.key.addEventListener("change", () => {
  if (!ui.key.value.trim()) return;
  if (!looksLikeClaudeKey(ui.key.value)) return say("That doesn't look like a Claude API key. It starts with sk-ant-.", "error");
  saveClaudeKey(ui.key.value);
  showKey();
  say("Key saved on this device. Press Test to check it.");
});

ui.model.addEventListener("change", () => {
  saveClaudeModel(ui.model.value);
  say(`Practice now asks ${ui.model.selectedOptions[0].text.replace(/ \(.*\)$/, "")}.`);
});

ui.forget.addEventListener("click", () => {
  saveClaudeKey("");
  showKey();
  say("Key removed from this device.");
});

ui.test.addEventListener("click", async () => {
  if (ui.key.value.trim()) ui.key.dispatchEvent(new Event("change"));
  if (!claudeKey()) return say("Paste your Claude API key first.", "error");
  ui.test.disabled = true;
  say("Asking Claude for a one-word answer…");
  try {
    const { askClaude } = await import("../core/ai/claude");
    const ans = await askClaude(claudeKey(), claudeModel(), "Answer in one word.", [{ role: "user", content: "Say ready." }], () => {});
    say(`It works: ${ans.model} answered “${ans.text.trim().slice(0, 40)}”.`);
  } catch (e) {
    say((e as Error).message, "error");
  } finally {
    ui.test.disabled = false;
  }
});

/** Called when Settings opens. */
export function showAiSettings(): void {
  ui.provider.value = aiProvider();
  ui.model.value = claudeModel();
  showKey();
  showBoxes();
}
