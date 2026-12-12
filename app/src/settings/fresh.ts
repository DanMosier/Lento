/**
 * Settings › Start fresh: asks the PC to clear every Review verdict and every Library › Details lock, after backing
 * them up (lento_library/reset.py). Two taps, because it undoes a lot of approving; this device forgets its own
 * not-yet-synced verdicts too, so nothing old comes back from here.
 */
import { $ } from "../core/app";
import { library, reviewedHere } from "../core/library/connection";

export const FRESH_ANSWERS = "_reset.json";
export const freshRequest = (id: string): string => `reset__${id}.json`;

const ui = {
  go: $<HTMLButtonElement>("set-fresh"),
  cancel: $<HTMLButtonElement>("set-fresh-cancel"),
  status: $("set-fresh-status"),
};

let armed = false;

function say(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function arm(on: boolean): void {
  armed = on;
  ui.go.textContent = on ? "Yes, clear all approvals and locks" : "Start fresh…";
  ui.go.classList.toggle("danger", on);
  ui.cancel.hidden = !on;
}

ui.cancel.addEventListener("click", () => {
  arm(false);
  say("Nothing changed.");
});

ui.go.addEventListener("click", async () => {
  const lib = library();
  if (!lib) return say("Connect your Google Drive library above first.", "error");
  if (!armed) {
    arm(true);
    return say("Every Approve, Reject and lock will be cleared on your PC, after it saves a backup. Tap again to go ahead.");
  }
  arm(false);
  ui.go.disabled = true;
  try {
    const id = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
    await lib.sendRequest(freshRequest(id), { id, step: "start-fresh", verdicts: true, locks: true, asked: new Date().toISOString() });
    reviewedHere.save({});
    say("Asked your PC. It backs up, clears them and rebuilds the library list within a minute or two while it's on; Review then shows everything as to review.");
  } catch {
    say("Couldn't reach Google Drive. Nothing changed; try again.", "error");
  } finally {
    ui.go.disabled = false;
  }
});
