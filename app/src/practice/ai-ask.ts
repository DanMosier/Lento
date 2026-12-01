/**
 * The part of Ask Claude that loads only when the button is pressed: the take report, Claude's instructions and
 * the API library (bundled together as the "claude" chunk, see vite.config.ts).
 */
import { askClaude } from "../core/ai/claude";
import { claudeKey, claudeModel } from "../core/ai/settings";
import type { Answer, Turn } from "../core/ai/types";
import { AI_SYSTEM } from "./ai-prompt";

export { firstQuestion } from "./ai-prompt";

export function ask(turns: Turn[], onText: (t: string) => void, signal: AbortSignal): Promise<Answer> {
  return askClaude(claudeKey(), claudeModel(), AI_SYSTEM, turns, onText, signal);
}
