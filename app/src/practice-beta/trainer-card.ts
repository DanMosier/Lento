/**
 * The speed trainer's results card: how the last pass went, over the bottom of the score, with a countdown to the next
 * pass. "Next pass now" skips the wait and "Keep open" stops the countdown. The arrow at the top folds the card down to
 * one line, so the colored notes can be looked over; that stops the countdown too.
 */
import { $ } from "./dom";
import type { PassDetails, PassSummary } from "./trainer";

export interface CardResult {
  pass: PassSummary;
  details: PassDetails;
  need: number;
  /** How the percent is worked out (scoreFormula). */
  formula: string;
  /** What the pass means for the tempo, e.g. "Clean: 2 of 3 at 60%." */
  verdict: string;
  /** The pass before this one, to compare with. */
  before: PassSummary | null;
}

const line = (tag: string, text: string, cls = ""): HTMLElement => {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  return e;
};

function changeFrom(before: PassSummary | null, now: PassSummary): string {
  if (!before) return "";
  const d = now.percent - before.percent;
  return d === 0 ? " Same as the pass before." : ` ${Math.abs(d)} points ${d > 0 ? "better" : "lower"} than the pass before.`;
}

export function setUpTrainerCard(next: () => void, onFold: () => void) {
  const card = $("tr-card");
  const body = $("tr-card-body");
  const go = $<HTMLButtonElement>("tr-next");
  const keep = $<HTMLButtonElement>("tr-keep");
  const fold = $<HTMLButtonElement>("tr-fold");
  const foldText = $("tr-fold-text");
  let short = ""; // the pass in one line, for the folded card
  let timer = 0;

  const hide = (): void => {
    clearTimeout(timer);
    card.hidden = true;
  };
  const start = (): void => {
    hide();
    next();
  };
  const count = (left: number): void => {
    if (left <= 0) return start();
    go.textContent = `Next pass now (${left})`;
    timer = window.setTimeout(() => count(left - 1), 1000);
  };
  const hold = (): void => {
    clearTimeout(timer);
    go.textContent = "Next pass";
    keep.hidden = true;
  };
  const setFolded = (folded: boolean): void => {
    card.classList.toggle("folded", folded);
    body.hidden = folded;
    fold.setAttribute("aria-expanded", String(!folded));
    foldText.textContent = folded ? short : "Results";
  };
  fold.addEventListener("click", () => {
    const folded = !card.classList.contains("folded");
    if (folded) hold(); // looking at the score: no pass starts by itself
    setFolded(folded);
    if (folded) onFold();
  });
  go.addEventListener("click", start);
  keep.addEventListener("click", hold);

  return {
    hide,
    /** Shows a pass's results for `seconds`, or until "Next pass" when that is 0. */
    show(r: CardResult, seconds: number): void {
      const p = r.pass;
      const top = line("div", "", "tr-card-top");
      const words = line("div", "");
      words.append(
        line("strong", r.verdict),
        line("span", `Clean means ${r.need}% right or more.${changeFrom(r.before, p)}`),
      );
      top.append(line("span", `${p.percent}%`, `tr-card-percent ${p.clean ? "clean" : "miss"}`), words);
      body.replaceChildren(top, line("p", r.formula, "hint"), line("p", r.details.mistakes.length ? `Mistakes: ${r.details.mistakes.join(", ")}.` : "No mistakes."));
      if (r.details.spots.length) {
        const list = line("ul", "");
        for (const s of r.details.spots) {
          const li = line("li", "");
          li.append(line("strong", `${s.where}: `), s.what);
          list.append(li);
        }
        body.append(list);
      }
      short = `${p.percent}% right`;
      setFolded(false);
      card.hidden = false;
      card.scrollTop = 0;
      clearTimeout(timer);
      keep.hidden = false;
      if (seconds > 0) count(seconds);
      else hold();
    },
  };
}
