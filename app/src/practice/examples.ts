/**
 * Example pieces: a small library of free scores that ships with the app (app/public/examples/), so anyone can try
 * Practice without a Google Drive library, a PC, or a score of their own. Every piece has a MusicXML to practise and a
 * PDF to read. Nothing here loads until the Example pieces window opens, and each file loads only when it's asked for;
 * the service worker keeps what was opened (and everything, after "Keep all offline") for use without a connection.
 */
import { $ } from "../core/app";
import { showPdf } from "../core/pdf-window";
import { scoreSize } from "../core/score-size";
import { openPublicInFlat } from "../core/flat";

export interface ExamplePiece {
  id: string;
  title: string;
  composer: string;
  level: string;
  blurb: string;
  parts: string[];
  /** How many parts the score has, and how many bars, so a big score is plain before it is opened. */
  instruments?: number;
  bars?: number;
  techniques: string[];
  musicxml: string;
  pdf: string;
  bytes: number;
  source: string;
  license: string;
}

const BASE = "examples/";
const CACHE = "lento-examples"; // the service worker's cache for these files (see vite.config.ts)

let list: Promise<ExamplePiece[]> | null = null;

/** The pieces, from examples/index.json. */
export function examplePieces(): Promise<ExamplePiece[]> {
  list ??= fetch(`${BASE}index.json`)
    .then((r) => {
      if (!r.ok) throw new Error(`the list didn't load (${r.status})`);
      return r.json() as Promise<{ pieces: ExamplePiece[] }>;
    })
    .then((d) => d.pieces)
    .catch((e: unknown) => {
      list = null; // try again next time
      throw e;
    });
  return list;
}

async function fetchFile(file: string): Promise<ArrayBuffer> {
  const r = await fetch(BASE + file);
  if (!r.ok) throw new Error(`${file} didn't load (${r.status})`);
  return r.arrayBuffer();
}

export const sizeLabel = (bytes: number): string =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;

/** Whether every file of a piece is already kept on this device. */
async function kept(p: ExamplePiece): Promise<boolean> {
  try {
    const c = await caches.open(CACHE);
    const hits = await Promise.all([p.musicxml, p.pdf].map((f) => c.match(new URL(BASE + f, location.href).href)));
    return hits.every(Boolean);
  } catch {
    return false;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

export type OpenExample = (name: string, data: ArrayBuffer, pdf: () => Promise<ArrayBuffer>) => Promise<void>;

/** Opens the Example pieces window. `open` gets the chosen piece's MusicXML, to open in Practice. */
export async function showExamples(open: OpenExample): Promise<void> {
  const d = $<HTMLDialogElement>("examples-dialog");
  const box = $("examples-list");
  const note = $("examples-note");
  note.textContent = "";
  if (!d.open) d.showModal();
  if (!box.childElementCount) box.replaceChildren(el("p", "Loading the pieces…", "hint"));
  let pieces: ExamplePiece[];
  try {
    pieces = await examplePieces();
  } catch (e) {
    box.replaceChildren(el("p", `Couldn't load the example pieces: ${(e as Error).message}. Connect to the internet once to get them.`, "hint"));
    return;
  }
  box.replaceChildren(...pieces.map((p) => pieceCard(p, open, d)));
  const keepBtn = $<HTMLButtonElement>("examples-keep");
  const total = pieces.reduce((n, p) => n + p.bytes, 0);
  keepBtn.textContent = `Keep all offline (${sizeLabel(total)})`;
  keepBtn.onclick = () => void keepAll(pieces, keepBtn);
  void Promise.all(pieces.map(kept)).then((k) => {
    if (k.every(Boolean)) {
      keepBtn.disabled = true;
      keepBtn.textContent = "All kept offline";
    }
  });
}

function pieceCard(p: ExamplePiece, open: OpenExample, d: HTMLDialogElement): HTMLElement {
  const card = el("article", "", "ex-card");
  const head = el("div", "", "ex-head");
  head.append(el("strong", p.title), el("span", p.level, `ex-level ex-${p.level.toLowerCase()}`));
  // the part names only while they are few: a symphony's forty would fill the card
  const names = p.parts.length <= 3 ? p.parts.join(", ") : "";
  const facts = el("p", [p.composer, scoreSize(p.instruments ?? p.parts.length, p.bars), names].filter(Boolean).join(" · "), "ex-facts");
  const blurb = el("p", p.blurb, "ex-blurb");
  const actions = el("div", "", "ex-actions");
  const practise = el("button", "Practice", "button primary");
  practise.type = "button";
  practise.addEventListener("click", async () => {
    practise.disabled = true;
    practise.textContent = "Loading…";
    try {
      const data = await fetchFile(p.musicxml);
      d.close();
      await open(p.musicxml, data, () => fetchFile(p.pdf));
    } catch (e) {
      $("examples-note").textContent = `Couldn't open ${p.title}: ${(e as Error).message}.`;
    } finally {
      practise.disabled = false;
      practise.textContent = "Practice";
    }
  });
  const flat = el("button", "Open in Flat", "button");
  flat.type = "button";
  flat.title = "Open this score in Flat's online editor (flat.io)";
  flat.addEventListener("click", () => openPublicInFlat(BASE + p.musicxml, p.title));
  const pdf = el("button", "PDF", "button");
  pdf.type = "button";
  pdf.addEventListener("click", () => void showPdf({ title: p.title, name: p.pdf, load: async () => ({ data: await fetchFile(p.pdf) }) }));
  const about = el("details", "", "ex-about");
  about.append(el("summary", "Source and license"), el("p", p.source), el("p", p.license));
  actions.append(practise, flat, pdf, el("span", sizeLabel(p.bytes), "ex-size"));
  card.append(head, facts, blurb, actions, about);
  return card;
}

async function keepAll(pieces: ExamplePiece[], btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  const files = pieces.flatMap((p) => [p.musicxml, p.pdf]);
  let done = 0;
  try {
    for (const f of files) {
      btn.textContent = `Keeping… ${done}/${files.length}`;
      await fetchFile(f); // the service worker keeps each file as it passes
      done++;
    }
    btn.textContent = "All kept offline";
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Keep all offline";
    $("examples-note").textContent = `Stopped after ${done} of ${files.length} files: ${(e as Error).message}.`;
  }
}
