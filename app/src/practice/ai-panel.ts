/**
 * "Ask AI about this take": a box under the feedback that sends the take report to Claude (or, later, a model on
 * your own PC) and shows the answer as it is written, with room for follow-up questions.
 * The AI code itself loads only when the button is pressed.
 */
import type { Analysis } from "./analyze";
import type { Answer, Turn } from "../core/ai/types";
import {
  aiProvider,
  aiTurnedOff,
  CLAUDE_MODELS,
  claudeKey,
  claudeModel,
  costLabel,
  looksLikeClaudeKey,
  saveAiProvider,
  saveClaudeKey,
} from "../core/ai/settings";

interface Talk {
  turns: Turn[];
  answers: Answer[]; // one per assistant turn
  busy: AbortController | null;
  error: string;
  partial: string;
  redraw: () => void; // the newest box's, since the feedback can be redrawn while an answer is coming in
}
const talks = new WeakMap<Analysis, Talk>(); // the conversation survives the feedback being redrawn (Show colors)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** Bold text inside a line: **like this**. Everything else stays plain text (never HTML). */
function inline(parent: HTMLElement, text: string): void {
  text.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) parent.append(el("strong", part.slice(2, -2)));
    else if (part) parent.append(document.createTextNode(part.replace(/(^|\s)\*([^*\s][^*]*)\*/g, "$1$2")));
  });
}

/** Paragraphs and lists from the little Markdown models write. */
export function renderAnswer(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let list: HTMLOListElement | HTMLUListElement | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^#+\s*/, "");
    const num = /^\d+[.)]\s+(.*)$/.exec(line);
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    if (num || bullet) {
      const tag = num ? "ol" : "ul";
      if (!list || list.localName !== tag) {
        list = el(tag);
        frag.append(list);
      }
      const li = el("li");
      inline(li, (num ?? bullet)![1]);
      list.append(li);
    } else if (line) {
      list = null;
      const p = el("p");
      inline(p, line);
      frag.append(p);
    } else list = null;
  }
  return frag;
}

const modelName = (id: string) => CLAUDE_MODELS.find((m) => id.startsWith(m.id))?.name.replace(/ \(.*\)$/, "") ?? id;

/** Stands for the first question, which is the take report: it's written by code that loads with the button press. */
const FIRST = Symbol("first question");

/** The box for one checked take. Call again to redraw it (it keeps the conversation). `answered` gets each answer. */
export function aiPanel(a: Analysis, answered: (question: string | null, answer: string) => void = () => {}, caveats: string[] = []): HTMLElement {
  let talk = talks.get(a);
  if (!talk) {
    talk = { turns: [], answers: [], busy: null, error: "", partial: "", redraw: () => {} };
    talks.set(a, talk);
  }
  const t = talk;
  const box = el("section", undefined, "ai-box");
  box.setAttribute("aria-label", "AI feedback");

  const draw = (): void => {
    box.hidden = aiTurnedOff() && !t.turns.length;
    box.replaceChildren(el("h3", "Ask Claude about this take"));
    if (aiProvider() === "off" || !claudeKey()) return drawSetup();

    // the conversation so far: questions after the first are shown, the first (the report) is not
    t.turns.forEach((turn, i) => {
      if (turn.role === "user") {
        if (i > 0) box.append(el("p", turn.content, "ai-q"));
        return;
      }
      const ans = el("div", undefined, "ai-answer");
      ans.append(renderAnswer(turn.content));
      const info = t.answers[(i - 1) / 2];
      if (info) box.append(ans, el("small", `${modelName(info.model)}${info.cost !== null ? ` · ${costLabel(info.cost)}` : ""}`, "ai-meta"));
      else box.append(ans);
    });
    if (t.busy) {
      const live = el("div", undefined, "ai-answer ai-live");
      live.setAttribute("aria-live", "polite");
      if (t.partial) live.append(renderAnswer(t.partial));
      else live.append(el("p", "Thinking about your take…", "ai-wait"));
      box.append(live);
      const stop = el("button", "Stop");
      stop.type = "button";
      stop.addEventListener("click", () => t.busy?.abort());
      const tools = el("div", undefined, "tools");
      tools.append(stop);
      box.append(tools);
      return;
    }
    if (t.error) {
      const err = el("p", t.error, "status ai-error");
      err.dataset.kind = "error";
      box.append(err);
      if (/API key/.test(t.error)) {
        const change = el("button", "Change API key");
        change.type = "button";
        change.addEventListener("click", () => {
          saveClaudeKey("");
          t.error = "";
          draw();
        });
        const tools = el("div", undefined, "tools");
        tools.append(change);
        box.append(tools);
      }
    }

    if (!t.turns.length) {
      box.append(
        el("p", "Claude reads the report above (it doesn't hear the recording) and suggests what to practise and how. Costs a few cents on your API account.", "hint"),
      );
      const go = el("button", "Ask Claude about this take", "primary");
      go.type = "button";
      go.addEventListener("click", () => void send(FIRST));
      const tools = el("div", undefined, "tools");
      tools.append(go);
      box.append(tools);
    } else {
      const form = el("form", undefined, "ai-follow");
      const input = el("input");
      input.type = "text";
      input.placeholder = "Ask a follow-up, e.g. how do I practise that shift?";
      input.setAttribute("aria-label", "Follow-up question");
      input.enterKeyHint = "send";
      const b = el("button", "Ask");
      b.type = "submit";
      form.append(input, b);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (q) void send(q);
      });
      box.append(form);
    }
  };

  const drawSetup = (): void => {
    box.append(
      el(
        "p",
        "Get written advice from Claude on this take. It needs your own Claude API key, from platform.claude.com → API keys; each answer costs a few cents there. The key is kept on this device only.",
        "hint",
      ),
    );
    const form = el("form", undefined, "ai-follow");
    const input = el("input");
    input.type = "password";
    input.autocomplete = "off";
    input.placeholder = "sk-ant-…";
    input.setAttribute("aria-label", "Claude API key");
    const b = el("button", "Save and ask", "primary");
    b.type = "submit";
    form.append(input, b);
    const msg = el("p", undefined, "status");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!looksLikeClaudeKey(input.value)) {
        msg.textContent = "That doesn't look like a Claude API key. It starts with sk-ant-.";
        msg.dataset.kind = "error";
        return;
      }
      saveClaudeKey(input.value);
      saveAiProvider("claude");
      void send(FIRST);
    });
    box.append(form, msg, el("p", "The model and key can be changed later in Settings → AI feedback.", "hint"));
  };

  let frame = 0;
  const send = async (question: string | typeof FIRST): Promise<void> => {
    if (t.busy) return;
    const turn: Turn = { role: "user", content: typeof question === "string" ? question : "" };
    t.turns.push(turn);
    t.busy = new AbortController();
    t.error = "";
    t.partial = "";
    t.redraw();
    try {
      const { ask, firstQuestion } = await import("./ai-ask");
      if (question === FIRST) turn.content = firstQuestion(a, caveats);
      const answer = await ask(
        t.turns,
        (soFar) => {
          t.partial = soFar;
          if (!frame) frame = requestAnimationFrame(() => ((frame = 0), t.redraw())); // at most one redraw per frame
        },
        t.busy.signal,
      );
      t.turns.push({ role: "assistant", content: answer.text });
      t.answers.push(answer);
      answered(question === FIRST ? null : turn.content, answer.text);
    } catch (e) {
      t.turns.pop(); // ask again later without a dangling question
      t.error = (e as Error).message;
    } finally {
      cancelAnimationFrame(frame);
      frame = 0;
      t.busy = null;
      t.partial = "";
      t.redraw();
    }
  };

  t.redraw = draw;
  draw();
  return box;
}
