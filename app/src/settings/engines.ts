/**
 * Settings › PDF conversion engines: the order your PC tries OMR engines in, which ones it uses, and whether it tries
 * the next when a result looks wrong. Saved on this device at once, then to lento-convert.json in the library folder
 * for the PC's watcher. The rules live in core/convert-engines.ts.
 */
import { $ } from "../core/app";
import { auth, library } from "../core/library/connection";
import {
  ENGINE_SETTINGS_FILE,
  ENGINES,
  cleanEngineSettings,
  describeEngines,
  engineFile,
  engineSettings,
  enginesInUse,
  enginesPending,
  moveEngine,
  saveEngineSettings,
  saveEnginesDone,
  setEngineOn,
  takeDriveEngines,
  type EngineSettings,
  type Fallback,
} from "../core/convert-engines";
import { lastPc } from "../core/pc";

const ui = {
  list: $<HTMLOListElement>("set-eng-list"),
  fallback: $<HTMLSelectElement>("set-eng-fallback"),
  cleanup: $<HTMLInputElement>("set-eng-cleanup"),
  cross: $<HTMLInputElement>("set-eng-cross"),
  status: $("set-eng-status"),
  flatToken: $<HTMLInputElement>("set-flat-token"),
  flatSave: $<HTMLButtonElement>("set-flat-save"),
  flatClear: $<HTMLButtonElement>("set-flat-clear"),
  flatStatus: $("set-flat-status"),
};

/** In the library folder, for the PC's watcher only: {"flat_token": "..."} (lento_library/cli.py secret_env). */
export const SECRETS_FILE = "lento-secrets.json";

let current: EngineSettings = engineSettings();

function say(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

const installed = (): Record<string, boolean> | undefined => lastPc.get()?.status?.engines;

function button(text: string, label: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: text, disabled });
  b.setAttribute("aria-label", label);
  b.addEventListener("click", onClick);
  return b;
}

/** Redraws the list (three rows: cheap) and the summary line. */
function render(): void {
  const have = installed();
  const use = enginesInUse(current);
  const frag = document.createDocumentFragment();
  current.order.forEach((id, i) => {
    const info = ENGINES.find((e) => e.id === id)!;
    const on = !current.off.includes(id);
    const li = document.createElement("li");
    li.className = on ? "" : "off";
    li.dataset.engine = id;
    const rank = Object.assign(document.createElement("span"), { className: "eng-rank", textContent: on ? String(use.indexOf(id) + 1) : "–" });
    const name = Object.assign(document.createElement("span"), { className: "eng-name" });
    const label = Object.assign(document.createElement("label"), { className: "inline" });
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: on, disabled: on && use.length <= 1 });
    box.addEventListener("change", () => change(setEngineOn(current, id, box.checked)));
    label.append(box, info.name);
    name.append(label);
    if (have?.[id] === false) name.append(Object.assign(document.createElement("small"), { className: "where eng-missing", textContent: "Not installed on your PC" }));
    const moves = Object.assign(document.createElement("span"), { className: "eng-moves" });
    moves.append(
      button("↑", `Move ${info.name} up`, i === 0, () => change(moveEngine(current, id, -1), id, "up")),
      button("↓", `Move ${info.name} down`, i === current.order.length - 1, () => change(moveEngine(current, id, 1), id, "down")),
    );
    const p = Object.assign(document.createElement("p"), { textContent: info.text });
    li.append(rank, name, moves, p);
    frag.append(li);
  });
  ui.list.replaceChildren(frag);
  ui.fallback.value = current.fallback;
  ui.cleanup.checked = current.cleanup;
  ui.cross.checked = current.crosscheck;
}

let saving: Promise<void> | null = null;
let again = false;

/** Sends the settings to Drive; a change made while a save is under way goes out right after it. */
async function saveToDrive(): Promise<void> {
  const lib = library();
  const summary = describeEngines(current, installed());
  if (!lib) return say(`${summary} Saved on this device: connect your Google Drive library above so your PC gets it.`, "error");
  if (saving) {
    again = true;
    return;
  }
  say(`${summary} Saving to your library…`);
  saving = (async () => {
    try {
      await lib.writeRootJson(ENGINE_SETTINGS_FILE, engineFile(current));
      saveEnginesDone();
      say(`${summary} Saved: your PC uses this from its next conversion.`);
    } catch {
      say(`${summary} Saved on this device, but couldn't reach Google Drive. It's sent the next time Settings opens.`, "error");
    }
  })();
  await saving;
  saving = null;
  if (again) {
    again = false;
    await saveToDrive();
  }
}

function change(next: EngineSettings, focusId?: string, dir?: "up" | "down"): void {
  if (next === current) return;
  current = saveEngineSettings(next);
  render();
  if (focusId && dir) {
    // keep the keyboard on the button just pressed, which has moved with its row (or the other one at an end)
    const row = ui.list.querySelector<HTMLLIElement>(`li[data-engine="${focusId}"]`);
    const buttons = row?.querySelectorAll<HTMLButtonElement>(".eng-moves button");
    const b = buttons?.[dir === "up" ? 0 : 1];
    (b && !b.disabled ? b : buttons?.[dir === "up" ? 1 : 0])?.focus();
  }
  void saveToDrive();
}

ui.fallback.addEventListener("change", () => change({ ...current, fallback: ui.fallback.value as Fallback }));
ui.cleanup.addEventListener("change", () => change({ ...current, cleanup: ui.cleanup.checked }));
ui.cross.addEventListener("change", () => change({ ...current, crosscheck: ui.cross.checked }));

function sayFlat(text: string, kind: "info" | "error" = "info"): void {
  ui.flatStatus.textContent = text;
  ui.flatStatus.dataset.kind = kind;
}

/** The token goes straight to the library folder (never kept on this device), for the PC to use. */
async function saveFlatToken(token: string): Promise<void> {
  const lib = library();
  if (!lib) return sayFlat("Connect your Google Drive library above first.", "error");
  ui.flatSave.disabled = ui.flatClear.disabled = true;
  try {
    await lib.writeRootJson(SECRETS_FILE, token ? { flat_token: token, updated: new Date().toISOString() } : { updated: new Date().toISOString() });
    ui.flatToken.value = "";
    sayFlat(token ? "Saved. Turn Flat on in the list above to use it as an engine; Send to Flat in Review works now." : "Token removed. Your PC can no longer use Flat.");
  } catch {
    sayFlat("Couldn't reach Google Drive. Try again.", "error");
  } finally {
    ui.flatSave.disabled = ui.flatClear.disabled = false;
  }
}

ui.flatSave.addEventListener("click", () => {
  const t = ui.flatToken.value.trim();
  if (!t) return sayFlat("Paste the token first.", "error");
  void saveFlatToken(t);
});
ui.flatClear.addEventListener("click", () => void saveFlatToken(""));

let syncing = false;
/**
 * Called as Settings opens: shows this device's settings at once, then (signed in only) sends a change still waiting
 * for Drive, or takes the copy in Drive if another device changed it. One small file, in the background.
 */
export function showEngineSettings(): void {
  current = engineSettings();
  render();
  if (!ui.status.textContent) say(describeEngines(current, installed()));
  const lib = library();
  if (!lib || !auth.signedIn || syncing) return;
  syncing = true;
  void (async () => {
    try {
      if (enginesPending()) return await saveToDrive();
      const remote = await lib.readRootJson(ENGINE_SETTINGS_FILE);
      if (!remote) return;
      const theirs = cleanEngineSettings(remote);
      if (JSON.stringify(theirs) !== JSON.stringify(current)) {
        current = takeDriveEngines(remote);
        render();
        say(`${describeEngines(current, installed())} (as saved in your library)`);
      }
    } catch {
      /* offline: this device's copy stands */
    } finally {
      syncing = false;
    }
  })();
}

/** After a PC status check: redraws the "Not installed" tags and the summary. */
export function engineStatusChanged(): void {
  render();
  if (!saving) say(describeEngines(current, installed()));
}
