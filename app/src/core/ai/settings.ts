/**
 * AI feedback settings, shared by Settings (where they are changed) and Practice (where they are used).
 * Everything is kept on this device only: the API key never goes anywhere except to the AI service itself.
 */
import { store } from "../app";

/** Where "Ask AI about this take" sends the take report. "pc" is a model running on your own PC. */
export type AiProvider = "off" | "claude" | "pc";

export interface ClaudeModel {
  id: string;
  name: string;
  /** US dollars per million input and output tokens, for the cost shown under each answer. */
  price: [number, number];
}

export const CLAUDE_MODELS: ClaudeModel[] = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5 (best feedback)", price: [4, 20] },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5 (faster, about half the price)", price: [2, 10] },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5 (quickest, a fraction of a cent)", price: [0.1, 0.5] },
];
export const DEFAULT_CLAUDE_MODEL = CLAUDE_MODELS[0].id;

/** The local model the PC is asked to use, by its Ollama name. */
export const DEFAULT_PC_MODEL = "gemma4:26b-a4b-qat";

export function aiProvider(): AiProvider {
  const p = store.get<AiProvider>("ai.provider");
  if (p === "claude" || p === "pc" || p === "off") return p;
  return claudeKey() ? "claude" : "off";
}
/** True once someone chose "Nobody (off)" in Settings: Practice then shows no AI box at all. */
export const aiTurnedOff = (): boolean => store.get<AiProvider>("ai.provider") === "off";
export const saveAiProvider = (p: AiProvider): void => store.set("ai.provider", p);

export const claudeKey = (): string => store.get<string>("ai.claudeKey") ?? "";
export function saveClaudeKey(key: string): string {
  const k = key.trim();
  store.set("ai.claudeKey", k || null);
  return k;
}
/** Shows a saved key without giving it away: the first part and the last four characters. */
export const maskKey = (key: string): string => (key.length > 16 ? `${key.slice(0, 10)}…${key.slice(-4)}` : key ? "…" : "");
/** A rough check that catches a pasted wrong thing (an empty field, a sentence, a Google client ID). */
export const looksLikeClaudeKey = (key: string): boolean => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key.trim());

export function claudeModel(): string {
  const m = store.get<string>("ai.claudeModel");
  return CLAUDE_MODELS.some((c) => c.id === m) ? m! : DEFAULT_CLAUDE_MODEL;
}
export const saveClaudeModel = (id: string): void => store.set("ai.claudeModel", id);

export const pcModel = (): string => store.get<string>("ai.pcModel") || DEFAULT_PC_MODEL;
export const savePcModel = (name: string): void => store.set("ai.pcModel", name.trim() || null);

/** Cost of one answer in US dollars, from the token counts the service reports. */
export function answerCost(modelId: string, inputTokens: number, outputTokens: number): number | null {
  const m = CLAUDE_MODELS.find((c) => c.id === modelId);
  return m ? (inputTokens * m.price[0] + outputTokens * m.price[1]) / 1e6 : null;
}

export function costLabel(dollars: number): string {
  if (dollars < 0.01) return "under 1 cent";
  return `about ${Math.round(dollars * 100)} cents`;
}
