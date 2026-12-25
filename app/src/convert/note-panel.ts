/**
 * The buttons under the score while notes are edited in Review's Both, and the same by keyboard. It shows the note chosen
 * on the PDF and hands on what is pressed; review.ts changes the score (note-edit.ts) and draws it again.
 */
import { $ } from "../core/app";
import { addBar, alterNote, deleteBar, deleteNote, dotNote, LENGTHS, moveNote, setNoteLength, toggleRest, type Done, type Length, type NoteInfo } from "./note-edit";

/** Changes the score at a note, and says what it did and, where that isn't the same one, which note to go on with. */
export type Edit = (doc: Document, note: number) => string | Done;

interface Told {
  edit: (what: Edit) => void;
  beside: (step: 1 | -1) => void;
  undo: () => void;
  adding: () => void; // the Add note button
}

const box = $("rv-ed");
const title = $("rv-ed-title");
const beats = $("rv-ed-beats");
const say = $("rv-ed-say");
const rest = $<HTMLButtonElement>("rv-ed-rest");
const undo = $<HTMLButtonElement>("rv-ed-undo");
const add = $<HTMLButtonElement>("rv-ed-add");
const bars = $<HTMLButtonElement>("rv-ed-bars");
const barRow = $("rv-ed-bar-row");
const dot = $<HTMLButtonElement>("rv-ed-dot");
const lengths = new Map<Length, HTMLButtonElement>();
const alters = new Map<number, HTMLButtonElement>();

/** A small note: hollow or filled, with its stem and flags. */
function picture(type: number): string {
  const head = `<ellipse cx="8" cy="19" rx="4.6" ry="3.2" transform="rotate(-20 8 19)" ${type < 2 ? 'fill="none" stroke="currentColor" stroke-width="1.8"' : 'fill="currentColor"'}/>`;
  const flags = Array.from({ length: Math.max(0, type - 2) }, (_, k) => `M12.2 ${3 + k * 4}c1 3 4.6 3.4 4 8`).join("");
  return `<svg viewBox="0 0 20 24" width="20" height="24" aria-hidden="true">${head}${type ? `<path d="M12.2 18V3${flags}" fill="none" stroke="currentColor" stroke-width="1.6"/>` : ""}</svg>`;
}

const KEYS_OF: Record<Length, string> = { whole: "7", half: "6", quarter: "5", eighth: "4", "16th": "3", "32nd": "2" }; // as in MuseScore

let told: Told | null = null;
const does = (what: Edit) => told?.edit(what);
const to = {
  up: () => does((d, n) => moveNote(d, n, 1)),
  down: () => does((d, n) => moveNote(d, n, -1)),
  rest: () => does(toggleRest),
  delete: () => does(deleteNote),
  dot: () => does(dotNote),
  undo: () => told?.undo(),
  add: () => told?.adding(),
  "bar-before": () => does((d, n) => addBar(d, n, "before")),
  "bar-after": () => does((d, n) => addBar(d, n, "after")),
  "bar-delete": () => does(deleteBar),
  prev: () => told?.beside(-1),
  next: () => told?.beside(1),
};

for (const [name, act] of Object.entries(to)) $(`rv-ed-${name}`).addEventListener("click", act);
bars.addEventListener("click", () => {
  bars.setAttribute("aria-expanded", String(barRow.toggleAttribute("data-open")));
});
for (const b of box.querySelectorAll<HTMLButtonElement>("[data-alter]")) {
  const alter = Number(b.dataset.alter);
  alters.set(alter, b);
  b.addEventListener("click", () => does((d, n) => alterNote(d, n, alter)));
}
$("rv-ed-lengths").prepend(
  ...LENGTHS.map((type, i) => {
    const b = Object.assign(document.createElement("button"), { type: "button", title: `${type[0].toUpperCase()}${type.slice(1)} (${KEYS_OF[type]})`, innerHTML: picture(i) });
    b.setAttribute("aria-label", type);
    b.addEventListener("click", () => does((d, n) => setNoteLength(d, n, type)));
    lengths.set(type, b);
    return b;
  }),
);

/** What a key does while editing, or null when it isn't one of ours. */
function keyed(e: KeyboardEvent): (() => void) | null {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") return to.undo;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const length = LENGTHS.find((l) => KEYS_OF[l] === e.key);
  if (length) return () => does((d, n) => setNoteLength(d, n, length));
  switch (e.key) {
    case "ArrowUp":
      return () => does((d, n) => moveNote(d, n, e.shiftKey ? 7 : 1));
    case "ArrowDown":
      return () => does((d, n) => moveNote(d, n, e.shiftKey ? -7 : -1));
    case "ArrowLeft":
      return to.prev;
    case "ArrowRight":
      return to.next;
    case "+":
    case "#":
      return () => does((d, n) => alterNote(d, n, 1));
    case "-":
      return () => does((d, n) => alterNote(d, n, -1));
    case "=":
      return () => does((d, n) => alterNote(d, n, 0));
    case "n":
    case "N":
      return to.add;
    case ".":
      return to.dot;
    case "0":
      return to.rest;
    case "Delete":
    case "Backspace":
      return to.delete;
  }
  return null;
}

function onKey(e: KeyboardEvent): void {
  if (e.target instanceof HTMLElement && e.target.closest("input, select, textarea")) return;
  const act = keyed(e);
  if (!act) return;
  e.preventDefault();
  act();
}

/** Shows the buttons and listens to the keyboard, or with null puts them away. */
export function openPanel(with_: Told | null): void {
  told = with_;
  box.hidden = !with_;
  document.removeEventListener("keydown", onKey);
  if (with_) document.addEventListener("keydown", onKey);
}

const count = (n: number): string => String(Math.round(n * 100) / 100);

/** Shows the chosen note, or with null asks for one. */
export function showNote(note: NoteInfo | null, canUndo: boolean): void {
  title.textContent = note?.title ?? "Tap a note on the PDF";
  const off = !!note?.beats && Math.abs(note.beats.has - note.beats.wants) > 0.01;
  beats.textContent = note?.beats ? `${count(note.beats.has)} of ${note.beats.wants} beats in the bar` : "";
  beats.toggleAttribute("data-off", off);
  for (const b of box.querySelectorAll<HTMLButtonElement>(".rv-ed-row button")) b.disabled = !note && !["rv-ed-next", "rv-ed-add", "rv-ed-bars"].includes(b.id);
  undo.disabled = !canUndo;
  for (const [type, b] of lengths) b.setAttribute("aria-pressed", String(note?.type === type));
  dot.setAttribute("aria-pressed", String(!!note?.dotted));
  rest.textContent = note?.rest ? "Note" : "Rest";
  rest.title = note?.rest ? "Make this rest a note (0)" : "Make this note a rest (0)";
  if (!note) return;
  for (const [alter, b] of alters) {
    b.disabled = note.rest;
    b.setAttribute("aria-pressed", String(!note.rest && note.alter === alter));
  }
  $<HTMLButtonElement>("rv-ed-up").disabled = $<HTMLButtonElement>("rv-ed-down").disabled = note.rest;
  if (note.grace) rest.disabled = true;
}

/** Whether taps on the PDF add notes now. */
export function showAdding(on: boolean): void {
  add.setAttribute("aria-pressed", String(on));
}

export function tell(text: string): void {
  say.textContent = text;
}
