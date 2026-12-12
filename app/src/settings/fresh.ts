/**
 * Settings › Start fresh: asks the PC to clear every approval in Import (PDF review, Convert › Review) and every
 * details lock, and, if ticked, to delete the MusicXML Lento's own engines made, after backing it all up
 * (lento_library/reset.py). Two taps, because it undoes a lot of approving; this device forgets its own
 * not-yet-synced verdicts too, so nothing old comes back from here.
 */
import { $ } from "../core/app";
import { library, reviewedHere } from "../core/library/connection";
import { lentoConverted } from "../import/stage";

export const FRESH_ANSWERS = "_reset.json";
export const freshRequest = (id: string): string => `reset__${id}.json`;

const ui = {
  go: $<HTMLButtonElement>("set-fresh"),
  cancel: $<HTMLButtonElement>("set-fresh-cancel"),
  status: $("set-fresh-status"),
  xml: $<HTMLInputElement>("set-fresh-xml"),
  xmlText: $("set-fresh-xml-text"),
};


let count: number | null = null;
async function loadCount(): Promise<void> {
  const lib = library();
  if (!lib) return;
  try {
    count = lentoConverted(await lib.cachedIndex());
    ui.xmlText.textContent = `Also delete the ${count.toLocaleString()} MusicXML file${count === 1 ? "" : "s"} Lento converted itself (homr, Legato, Audiveris)`;
  } catch {
    /* no saved index: the plain words stay */
  }
}
window.setTimeout(() => void loadCount(), 500);

let armed = false;

function say(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function arm(on: boolean): void {
  armed = on;
  ui.go.textContent = on ? (ui.xml.checked ? `Yes, clear everything${count != null ? ` and delete ${count.toLocaleString()} MusicXML` : ""}` : "Yes, clear all approvals and locks") : "Start fresh…";
  ui.go.classList.toggle("danger", on);
  ui.cancel.hidden = !on;
}

ui.xml.addEventListener("change", () => {
  if (armed) arm(true); // the button says what it will do
});

ui.cancel.addEventListener("click", () => {
  arm(false);
  say("Nothing changed.");
});

ui.go.addEventListener("click", async () => {
  const lib = library();
  if (!lib) return say("Connect your Google Drive library above first.", "error");
  if (!armed) {
    arm(true);
    await loadCount();
    arm(true);
    return say(
      "Every approval and lock will be cleared on your PC, after it saves a backup" +
        (ui.xml.checked ? `, and ${count != null ? `${count.toLocaleString()} MusicXML file${count === 1 ? "" : "s"}` : "the MusicXML"} Lento converted will be deleted (kept in the backup)` : "") +
        ". Tap again to go ahead.",
    );
  }
  arm(false);
  ui.go.disabled = true;
  try {
    const id = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
    const musicxml = ui.xml.checked;
    await lib.sendRequest(freshRequest(id), { id, step: "start-fresh", verdicts: true, locks: true, musicxml, asked: new Date().toISOString() });
    reviewedHere.save({});
    const { approvedHere } = await import("../import/approved");
    approvedHere.save({});
    say(
      "Asked your PC. It backs up, clears them" + (musicxml ? ", deletes Lento's MusicXML" : "") +
        " and rebuilds the library list within a minute or two while it's on. Everything then waits in Import › PDF review again.",
    );
  } catch {
    say("Couldn't reach Google Drive. Nothing changed; try again.", "error");
  } finally {
    ui.go.disabled = false;
  }
});
