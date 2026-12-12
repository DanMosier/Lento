/**
 * Watch live, in the Queue: the page your PC is reading now and, for engines that read line by line (Legato), the
 * bars read so far. The PC writes requests/_live.json, requests/_live/page.jpg and requests/_live/bars.musicxml
 * (lento_library/live.py). Nothing is fetched until you press Watch live, then only when the Queue checks on the
 * PC (every 15 s) and only files that changed; the bars are drawn with the score renderer, loaded on first use.
 */
import { $ } from "../core/app";
import { library } from "../core/library/connection";
import type { PcStatus } from "../core/library/model";
import { lastBars, parseLive, type LiveState } from "./live-model";
import type { NowItem } from "./queue";

const ui = {
  box: $("cv-live"),
  toggle: $<HTMLButtonElement>("cv-live-toggle"),
  body: $("cv-live-body"),
  text: $("cv-live-text"),
  page: $<HTMLImageElement>("cv-live-page"),
  bars: $("cv-live-bars"),
};

let watching = false;
let busy = false;
let shownImage = ""; // Drive modified time of the page image on screen
let shownBars = "";
let pageUrl = "";
let osmd: import("opensheetmusicdisplay").OpenSheetMusicDisplay | null = null;

/** Called each time the Queue is drawn: shows the box while something converts, and refreshes it when watching. */
export function renderLive(pc: PcStatus | null, now: NowItem | null): void {
  ui.box.hidden = !now || pc?.state !== "converting";
  if (ui.box.hidden || !watching) return;
  void refresh(now!);
}

async function refresh(now: NowItem): Promise<void> {
  const lib = library();
  if (!lib || busy) return;
  busy = true;
  try {
    const state = parseLive(await lib.readRequestsJson("_live.json"));
    if (!state || state.pdf !== now.name) {
      ui.text.textContent = `Waiting for your PC to start reading ${now.title}…`;
      return;
    }
    ui.text.textContent = state.pages ? `Reading page ${state.page} of ${state.pages} of ${now.title}.` : `Starting on ${now.title}…`;
    await showPage(state);
    await showBars(state);
  } catch {
    ui.text.textContent = "Couldn't reach your library just now. Trying again in a moment.";
  } finally {
    busy = false;
  }
}

async function showPage(state: LiveState): Promise<void> {
  const lib = library();
  if (!lib || !state.image) {
    ui.page.hidden = true;
    return;
  }
  const f = await lib.fileAt(state.image);
  if (!f) return;
  const stamp = `${f.id}@${f.modifiedTime ?? ""}`;
  if (stamp === shownImage) return;
  const data = await lib.downloadId(f.id);
  if (pageUrl) URL.revokeObjectURL(pageUrl);
  pageUrl = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
  ui.page.src = pageUrl;
  ui.page.alt = `Page ${state.page} of the PDF your PC is reading`;
  ui.page.hidden = false;
  shownImage = stamp;
}

async function showBars(state: LiveState): Promise<void> {
  const lib = library();
  if (!lib || !state.bars) {
    ui.bars.hidden = true;
    return;
  }
  const f = await lib.fileAt(state.bars);
  if (!f) return;
  const stamp = `${f.id}@${f.modifiedTime ?? ""}`;
  if (stamp === shownBars) return;
  const text = new TextDecoder().decode(await lib.downloadId(f.id));
  const { xml, total } = lastBars(text);
  if (!total) return;
  ui.bars.hidden = false;
  const m = await import("opensheetmusicdisplay");
  if (!osmd) {
    const { guardRenderer } = await import("../core/osmd-safety");
    guardRenderer(m as unknown as Record<string, unknown>);
    ui.bars.replaceChildren();
    osmd = new m.OpenSheetMusicDisplay(ui.bars, { autoResize: false, backend: "svg", drawTitle: false, drawPartNames: false, drawingParameters: "compacttight", disableCursor: true });
  }
  await osmd.load(xml);
  osmd.zoom = window.matchMedia("(max-width: 760px)").matches ? 0.5 : 0.7;
  osmd.render();
  ui.bars.setAttribute("aria-label", `The last bars read so far (${total} in all)`);
  shownBars = stamp;
}

ui.toggle.addEventListener("click", () => {
  watching = !watching;
  ui.toggle.setAttribute("aria-pressed", String(watching));
  ui.toggle.textContent = watching ? "Stop watching" : "Watch live";
  ui.body.hidden = !watching;
  if (watching) ui.text.textContent = "Looking at your PC…";
  else {
    shownImage = shownBars = "";
    ui.page.hidden = ui.bars.hidden = true;
  }
  // the next Queue check (within 15 s) fills it in; a first look now so it doesn't wait
  document.dispatchEvent(new CustomEvent("lento:live-now"));
});
