/**
 * Previews for the To file and Details windows: the PDF (Google Drive's own viewer) or the first bars of the MusicXML, so you can
 * see which piece a badly named download is before you name it. Nothing loads until a preview is asked for, and the
 * score renderer is loaded the first time a MusicXML preview opens.
 */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { library } from "../core/library/connection";
import { guardRenderer } from "../core/osmd-safety";
import { scoreText } from "../core/score";

/** Bars shown in a MusicXML preview: enough to recognise a piece, quick to draw on a phone. */
export const PREVIEW_BARS = 8;

/** The score cut to its first `bars` measures in every part (the title and parts stay), as text. */
export function firstBars(xml: string, bars = PREVIEW_BARS): { xml: string; total: number } {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("it isn't valid MusicXML");
  let total = 0;
  for (const part of Array.from(doc.getElementsByTagName("part"))) {
    const measures = Array.from(part.children).filter((c) => c.localName === "measure");
    total = Math.max(total, measures.length);
    for (const m of measures.slice(bars)) m.remove();
  }
  return { xml: total > bars ? new XMLSerializer().serializeToString(doc) : xml, total };
}

/** Drive's embeddable viewer for a file (works for PDFs without downloading them into the app). */
export const drivePreviewUrl = (id: string): string => `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;

let osmd: OpenSheetMusicDisplay | null = null;
let osmdHost: HTMLElement | null = null;
let shown = 0; // the latest preview asked for; an older one that finishes late is dropped

/** Shows the file at `path` (inside the library folder) in `box`. */
export async function preview(box: HTMLElement, path: string, kind: "pdf" | "musicxml", gone = "This file isn't in Drive any more (filed or moved since?). Press Look for new files."): Promise<void> {
  const mine = ++shown;
  const msg = (text: string) => {
    if (mine === shown) box.replaceChildren(Object.assign(document.createElement("p"), { className: "hint org-prev-msg", textContent: text }));
  };
  msg("Loading the preview…");
  const lib = library();
  if (!lib) return msg("Connect your library first.");
  try {
    const f = await lib.fileAt(path);
    if (mine !== shown) return;
    if (!f) return msg(gone);
    if (kind === "pdf") {
      const frame = document.createElement("iframe");
      frame.className = "org-prev-pdf";
      frame.title = "The PDF";
      frame.referrerPolicy = "no-referrer";
      frame.src = drivePreviewUrl(f.id);
      box.replaceChildren(frame);
      return;
    }
    const data = await lib.downloadId(f.id);
    if (mine !== shown) return;
    const { xml, total } = firstBars(scoreText(f.name, data));
    const host = document.createElement("div");
    host.className = "org-prev-xml";
    const note = Object.assign(document.createElement("p"), {
      className: "hint org-prev-msg",
      textContent: total > PREVIEW_BARS ? `The first ${PREVIEW_BARS} of ${total} bars.` : `All ${total} bars.`,
    });
    box.replaceChildren(host, note);
    if (!osmd || osmdHost !== host) {
      const m = await import("opensheetmusicdisplay");
      if (mine !== shown) return;
      guardRenderer(m as unknown as Record<string, unknown>);
      osmd = new m.OpenSheetMusicDisplay(host, { autoResize: false, backend: "svg", drawTitle: true, drawPartNames: true, drawingParameters: "compacttight", disableCursor: true });
      osmdHost = host;
    }
    await osmd.load(xml);
    if (mine !== shown) return;
    osmd.zoom = window.matchMedia("(max-width: 760px)").matches ? 0.5 : 0.7;
    osmd.render();
  } catch (e) {
    msg(`Couldn't show it: ${(e as Error).message}`);
  }
}

/** Stops a preview on its way (the row closed). */
export function cancelPreview(): void {
  shown++;
}
