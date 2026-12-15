/**
 * Settings › Readable names: asks the PC to rename every piece folder and its files from the id
 * (bach-js_cello-suite-no-1…) to "Composer - Title" from the catalog, carrying setlists, reviews and every other record
 * over (lento_library/rename.py). "Make the plan" changes nothing and writes rename-plan.csv to look over first;
 * renaming and undoing take two taps.
 */
import { $ } from "../core/app";
import { library } from "../core/library/connection";

export const RENAME_ANSWERS = "_rename.json";
export const RENAME_PLAN = "rename-plan.csv";
export const renameRequest = (id: string): string => `rename__${id}.json`;
export type RenameStep = "plan" | "apply" | "undo";

export interface RenameAnswer {
  id: string;
  step: RenameStep;
  ok: boolean;
  at: string;
  message: string;
}

/** The newest answer from the PC, or null. */
export function latestAnswer(data: unknown): RenameAnswer | null {
  const recent = (data as { recent?: unknown })?.recent;
  if (!Array.isArray(recent)) return null;
  const last = recent[recent.length - 1] as Partial<RenameAnswer> | undefined;
  return last && typeof last.message === "string" ? (last as RenameAnswer) : null;
}

const ui = {
  plan: $<HTMLButtonElement>("set-rn-plan"),
  apply: $<HTMLButtonElement>("set-rn-apply"),
  undo: $<HTMLButtonElement>("set-rn-undo"),
  cancel: $<HTMLButtonElement>("set-rn-cancel"),
  open: $<HTMLAnchorElement>("set-rn-open"),
  status: $("set-rn-status"),
};

const LABEL: Record<"apply" | "undo", string> = { apply: "Rename now…", undo: "Undo last rename…" };
let armed: "apply" | "undo" | null = null;

function say(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function arm(step: "apply" | "undo" | null): void {
  armed = step;
  ui.apply.textContent = step === "apply" ? "Yes, rename every piece" : LABEL.apply;
  ui.undo.textContent = step === "undo" ? "Yes, put the old names back" : LABEL.undo;
  ui.apply.classList.toggle("danger", step === "apply");
  ui.undo.classList.toggle("danger", step === "undo");
  ui.cancel.hidden = !step;
}

async function showLatest(): Promise<void> {
  const lib = library();
  if (!lib) return;
  try {
    const last = latestAnswer(await lib.readRequestsJson(RENAME_ANSWERS));
    if (last && !armed) say(`Last from your PC (${new Date(last.at).toLocaleString()}): ${last.message}`, last.ok ? "info" : "error");
    const plan = await lib.fileAt(RENAME_PLAN);
    ui.open.hidden = !plan?.webViewLink;
    if (plan?.webViewLink) ui.open.href = plan.webViewLink;
  } catch {
    /* offline: nothing to show */
  }
}

async function send(step: RenameStep): Promise<void> {
  const lib = library();
  if (!lib) return say("Connect your Google Drive library above first.", "error");
  for (const b of [ui.plan, ui.apply, ui.undo]) b.disabled = true;
  try {
    const id = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 17);
    await lib.sendRequest(renameRequest(id), { id, step, asked: new Date().toISOString() });
    say(
      step === "plan"
        ? `Asked your PC for the plan. Within a minute or two while it's on, ${RENAME_PLAN} in your library folder lists every new name and the pieces skipped (no composer or title). Nothing is renamed.`
        : step === "apply"
          ? "Asked your PC to rename. It saves a backup, renames the folders and files, updates setlists, reviews and the rest, and rebuilds the library list. Press Refresh in the Library afterwards."
          : "Asked your PC to put the old names back. Press Refresh in the Library afterwards.",
    );
  } catch {
    say("Couldn't reach Google Drive. Nothing changed; try again.", "error");
  } finally {
    for (const b of [ui.plan, ui.apply, ui.undo]) b.disabled = false;
  }
}

function twoTaps(step: "apply" | "undo"): void {
  if (armed !== step) {
    arm(step);
    say(
      step === "apply"
        ? `Every piece with a composer and title in the catalog gets a "Composer - Title" folder and file names. Look over ${RENAME_PLAN} first. Tap again to go ahead.`
        : "The last rename is undone: folders, files and records go back to the old names. Tap again to go ahead.",
    );
    return;
  }
  arm(null);
  void send(step);
}

ui.plan.addEventListener("click", () => {
  arm(null);
  void send("plan");
});
ui.apply.addEventListener("click", () => twoTaps("apply"));
ui.undo.addEventListener("click", () => twoTaps("undo"));
ui.cancel.addEventListener("click", () => {
  arm(null);
  say("Nothing changed.");
});
window.setTimeout(() => void showLatest(), 800);
