/** The PDF window: reads a PDF inside Lento, over the whole screen, with a metronome and a drone in the corner. */
import { $ } from "./app";
import { awakeWhileOpen } from "./keep-awake";
import { openDoc, pdfjs } from "./pdf";
import { PdfPages } from "./pdf-pages";
import { closePdfTools, openPdfTools } from "./pdf-tools";

export interface PdfToShow {
  title: string;
  name: string; // the file's name, for Download
  load: () => Promise<{ data: ArrayBuffer; link?: string }>;
}

let shown = 0;
let pages: PdfPages | null = null;
let url = "";

export async function showPdf(p: PdfToShow): Promise<void> {
  const d = $<HTMLDialogElement>("pdf-window");
  const box = $("pdf-window-pages");
  const save = $<HTMLAnchorElement>("pdf-window-save");
  const drive = $<HTMLAnchorElement>("pdf-window-drive");
  const say = (text: string) => {
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = text;
    box.replaceChildren(note);
  };
  close();
  const mine = ++shown;
  $("pdf-window-title").textContent = p.title;
  save.hidden = drive.hidden = true;
  say("Loading the PDF…");
  zoomButtons();
  if (!d.open) d.showModal();
  awakeWhileOpen(d);
  openPdfTools(p.name);
  d.onclose = close;
  try {
    const [, got] = await Promise.all([pdfjs(), p.load()]); // load pdf.js while the file downloads
    if (mine !== shown) return;
    url = URL.createObjectURL(new Blob([got.data], { type: "application/pdf" })); // keeps its own copy
    save.href = url;
    save.download = p.name;
    save.hidden = false;
    if (got.link) drive.href = got.link;
    drive.hidden = !got.link;
    const doc = await openDoc(new Uint8Array(got.data.slice(0)));
    if (mine !== shown) return void doc.loadingTask.destroy();
    pages = new PdfPages(box, doc, box);
    await pages.show();
    zoomButtons();
  } catch (e) {
    if (mine === shown) say(`Couldn't show the PDF: ${(e as Error).message}`);
  }
}

function zoomButtons(): void {
  for (const [id, step] of [["pdf-window-out", -1], ["pdf-window-in", 1]] as const) {
    const b = $<HTMLButtonElement>(id);
    b.disabled = !pages || !(step > 0 ? pages.canZoomIn : pages.canZoomOut);
    b.onclick = () => {
      pages?.zoom(step);
      zoomButtons();
    };
  }
}

function close(): void {
  shown++;
  closePdfTools();
  pages?.close();
  pages = null;
  if (url) URL.revokeObjectURL(url);
  url = "";
}
