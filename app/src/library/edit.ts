/**
 * Library › piece › Edit: change a piece's details (composer, title, year, style, instruments, level, a YouTube
 * recording with where to start it...), ask your PC
 * to look it up online again ("Import data"), or delete its MusicXML or the whole piece. Loaded only when Edit is
 * pressed, so the Library opens as fast as before.
 *
 * The app can't change the PC's files, so this sends the same requests as Import › PDF review: details go as a "lock"
 * (requests/details__<id>.json), so the PC's online check never changes them back; a lookup is a "lookup" request
 * whose answer (requests/_details.json) carries what was found; deletes are "Deleted (recoverable)" moves
 * (requests/original__<id>.json), with Undo.
 */
import { library } from "../core/library/connection";
import { ANSWERS_FILE, current, EDIT_FIELDS, LABELS, newRequest, requestFile, toWrite, type Answers, type Check, type Details, type EditField } from "../core/library/details";
import type { Piece } from "../core/library/model";
import { formatTime, linkFromForm, parseYouTube } from "../core/library/youtube";

export interface EditHost {
  /** The library changed on the PC (after a save or delete): look for the new library.json. */
  refresh(): void;
  /** Every piece in the library, for suggestions while typing. */
  pieces(): Piece[];
}

/** Fields that suggest what the library already has while typing (not titles: those are each piece's own). */
const SUGGESTED: readonly EditField[] = ["composer", "catalog_no", "key", "year", "genre", "instrumentation", "level"];
const MAX_SUGGESTIONS = 400;

/** The values a field already has in the library, the most used first (so "Johann Sebastian Bach" comes up after
 * "Joh"). */
export function fieldValues(pieces: Piece[], field: EditField, max = MAX_SUGGESTIONS): string[] {
  const n = new Map<string, number>();
  for (const p of pieces) {
    const v = (p as unknown as Record<string, unknown>)[field];
    if (typeof v === "string" && v.trim()) n.set(v.trim(), (n.get(v.trim()) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([v]) => v);
}

/** Gives an input the library's values for its field as suggestions (the browser's own autocomplete list). */
function suggest(input: HTMLInputElement, field: EditField, pieces: Piece[], owner: HTMLElement): void {
  if (!SUGGESTED.includes(field)) return;
  const id = `lib-dl-${field}-${Math.random().toString(36).slice(2, 7)}`;
  const list = el("datalist");
  list.id = id;
  for (const v of fieldValues(pieces, field)) list.append(new Option(v));
  owner.append(list);
  input.setAttribute("list", id);
}

const POLL_MS = 5000;
const WAIT_MS = 5 * 60_000;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function btn(text: string, fn: () => void, cls = "", title = ""): HTMLButtonElement {
  const b = el("button", text, cls);
  b.type = "button";
  b.title = title;
  b.addEventListener("click", fn);
  return b;
}

/** Waits for the PC's answer to a request, every few seconds, for a few minutes at most. */
async function answerTo(id: string, gone: () => boolean): Promise<NonNullable<Answers["recent"]>[number] | null> {
  const end = Date.now() + WAIT_MS;
  while (Date.now() < end && !gone()) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    try {
      const a = (await library()?.readRequestsJson(ANSWERS_FILE)) as Answers | null;
      const mine = a?.recent?.find((r) => r.id === id);
      if (mine) return mine;
    } catch {
      /* offline for a moment: try again */
    }
  }
  return null;
}

/** MusicXML files of the piece, by name. */
export const musicxmlNames = (p: Piece): string[] => [...new Set(p.files.flatMap((f) => (f.kind === "musicxml" ? [f.name] : f.musicxml ? [f.musicxml] : [])))];

/** The Edit panel for a piece, drawn into its window. With `found` (Settings › Batch import data), what the PC found
 * is offered at once, with Use / Use all, as after Import data. */
export function editPanel(p: Piece, host: EditHost, found?: Check): HTMLElement {
  const box = el("div", "", "org-edit lib-edit");
  box.setAttribute("aria-label", "Edit details");
  const note = el("p", "", "hint lib-edit-note");
  note.setAttribute("role", "status");
  const say = (t: string, error = false) => {
    note.textContent = t;
    note.dataset.kind = error ? "error" : "info";
  };
  const gone = () => !box.isConnected;
  const now = current(p, EDIT_FIELDS);
  const all = host.pieces();
  const inputs = new Map<string, HTMLInputElement>();
  const hints = new Map<string, HTMLElement>();
  for (const f of EDIT_FIELDS) {
    const lab = el("label", "", "org-field");
    const input = el("input");
    input.value = now[f] ?? "";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.dataset.field = f;
    suggest(input, f, all, box);
    const hint = el("small");
    hint.hidden = true;
    lab.append(el("span", LABELS[f]), input, hint);
    inputs.set(f, input);
    hints.set(f, hint);
    box.append(lab);
  }
  const values = (): Details => Object.fromEntries([...inputs].map(([f, i]) => [f, i.value]));

  // A recording to hear it: the link as pasted from YouTube's Share button, and where to start (which also comes from
  // a link with ?t= in it). Saved as a short youtu.be link; "Hear it live" opens it.
  const had = parseYouTube(p.youtube);
  const ytLab = el("label", "", "org-field lib-yt-field");
  const ytInput = el("input");
  ytInput.type = "url";
  ytInput.inputMode = "url";
  ytInput.placeholder = "Paste a YouTube link";
  ytInput.value = p.youtube ?? "";
  ytInput.spellcheck = false;
  ytInput.autocomplete = "off";
  ytInput.dataset.field = "youtube";
  const startLab = el("label", "", "org-field lib-yt-start");
  const startInput = el("input");
  startInput.inputMode = "numeric";
  startInput.placeholder = "0:00";
  startInput.value = had?.start ? formatTime(had.start) : "";
  startInput.autocomplete = "off";
  startInput.dataset.field = "youtube-start";
  const ytHint = el("small", "Opens YouTube at this time, to hear the piece played.");
  ytLab.append(el("span", "YouTube recording"), ytInput, ytHint);
  startLab.append(el("span", "Start at"), startInput);
  ytInput.addEventListener("change", () => {
    const v = parseYouTube(ytInput.value); // a pasted link with ?t= fills in Start at
    if (v?.start) startInput.value = formatTime(v.start);
    ytHint.textContent = !ytInput.value.trim() || v ? "Opens YouTube at this time, to hear the piece played." : "That doesn't look like a YouTube link.";
  });
  const ytRow = el("div", "", "lib-yt-row");
  ytRow.append(ytLab, startLab);
  box.append(ytRow);

  const tools = el("div", "", "org-edit-tools");
  // Edit MusicXML: a new tempo from a bar, or split it into new pieces at chosen bars (its own window, loaded then)
  for (const x of musicxmlNames(p))
    tools.append(btn(musicxmlNames(p).length > 1 ? `Edit ${x}` : "Edit MusicXML", () => void (async () => {
      try {
        const { editMusicXml } = await import("../split/xml-open");
        await editMusicXml(p, x);
      } catch (e) {
        say(`Couldn't open it: ${(e as Error).message}`, true);
      }
    })(), "lib-xml-edit", "Change the tempo from a bar, or split the MusicXML into new pieces at bars you choose"));
  const lookBtn = btn("Import data", () => void lookUp(), "", "Ask your PC to look this piece up on IMSLP (or MusicBrainz) now; nothing changes until you save");
  const saveBtn = btn("Save", () => void save(), "primary", "Save these details and lock them, so your PC's online check never changes them back");
  tools.append(lookBtn, saveBtn);

  const lib = () => {
    const l = library();
    if (!l) say("Connect your library first (Settings).", true);
    return l;
  };

  async function save(): Promise<void> {
    const l = lib();
    if (!l) return;
    const d = toWrite(p, values(), EDIT_FIELDS);
    const yt = linkFromForm(ytInput.value, startInput.value);
    if ("error" in yt) return say(yt.error, true);
    if (yt.url !== (p.youtube ?? "")) d.youtube = yt.url;
    if (p.locked && !Object.keys(d).length) return say("Nothing changed.");
    saveBtn.disabled = true;
    try {
      const req = newRequest("lock", { [p.id]: d });
      await l.sendRequest(requestFile(req), req);
      say("Saved. Your PC writes it into your library (and locks it) next…");
      const a = await answerTo(req.id, gone);
      if (!a) return say("Sent. Your PC hasn't answered yet; it goes through when it's on.");
      if (!a.ok || a.problems?.length) return say(`Your PC: ${[a.message, ...(a.problems ?? [])].filter(Boolean).join(" · ")}`, true);
      say("Saved and locked.");
      host.refresh();
    } catch (e) {
      say(`Couldn't save: ${(e as Error).message}`, true);
    } finally {
      saveBtn.disabled = false;
    }
  }

  /** "Import data": the PC looks the piece up now; what it finds is offered beside each box. */
  async function lookUp(): Promise<void> {
    const l = lib();
    if (!l) return;
    lookBtn.disabled = true;
    try {
      const req = newRequest("lookup", { [p.id]: {} });
      await l.sendRequest(requestFile(req), req);
      say("Asked your PC to look it up online. This takes a few seconds once it sees the request…");
      const a = await answerTo(req.id, gone);
      if (!a) return say("Your PC hasn't answered yet. Is it on? Try again later.", true);
      offer(a.results?.[p.id], a.problems?.[0]);
    } catch (e) {
      say(`Couldn't ask your PC: ${(e as Error).message}`, true);
    } finally {
      lookBtn.disabled = false;
    }
  }

  function offer(c: Check | undefined, problem?: string): void {
    if (!c?.found) return say(problem ? `Your PC: ${problem}` : "Your PC found nothing online for this piece.", !!problem);
    let n = 0;
    for (const [f, input] of inputs) {
      const v = c.found[f as keyof Details]?.trim();
      const hint = hints.get(f)!;
      hint.replaceChildren();
      hint.hidden = !v || v === input.value.trim();
      if (hint.hidden || !v) continue;
      n++;
      hint.append(`Found: ${v} `, btn("Use", () => {
        input.value = v;
        hint.hidden = true;
      }, "link lib-use"));
    }
    say(n ? `${c.source ?? "Online"}${c.page ? `: ${c.page}` : ""}${c.sure ? "" : " (a likely match, check it)"}. Tap Use on what you want, then Save.` : "Found it online, with nothing new.");
    if (n > 1) note.append(" ", btn("Use all", () => {
      for (const [f, input] of inputs) {
        const v = c.found?.[f as keyof Details]?.trim();
        if (v) input.value = v;
        hints.get(f)!.hidden = true;
      }
    }, "link lib-use"));
  }

  // ---- deleting (recoverable) ----
  const del = el("div", "", "org-edit-tools lib-edit-del");
  const ask = el("div", "", "lib-edit-ask");
  ask.hidden = true;
  const xmls = musicxmlNames(p);
  function confirm(text: string, yes: string, then: () => Promise<void>): void {
    ask.replaceChildren(el("p", text), btn("Cancel", () => (ask.hidden = true)), btn(yes, () => {
      ask.hidden = true;
      void then();
    }, "danger"));
    ask.hidden = false;
  }
  async function move(step: "delete" | "delete-piece", what: string, file?: string): Promise<void> {
    const l = lib();
    if (!l) return;
    try {
      await l.originalRequest(step, p.id, file);
      say(`Deleted ${what}. Your PC moves it to "Deleted (recoverable)" in your library folder within a minute or so. `);
      note.append(btn("Undo", () => void undo(step, what, file), "link"));
      del.hidden = true;
      host.refresh();
    } catch (e) {
      say(`Couldn't delete ${what}: ${(e as Error).message}. Nothing changed.`, true);
    }
  }
  async function undo(step: "delete" | "delete-piece", what: string, file?: string): Promise<void> {
    const l = lib();
    if (!l) return;
    try {
      await l.originalRequest(step === "delete" ? "undelete" : "undelete-piece", p.id, file);
      say(`${what[0].toUpperCase()}${what.slice(1)} is back. If your PC had already moved it, it puts it back within a minute or so.`);
      del.hidden = false;
      host.refresh();
    } catch (e) {
      say(`Couldn't undo: ${(e as Error).message}`, true);
    }
  }
  const madeFrom = (x: string): boolean => p.files.some((f) => f.rendered && f.musicxml === x); // its PDF was drawn from it on the PC
  for (const x of xmls)
    del.append(btn(xmls.length > 1 ? `Delete ${x}…` : "Delete MusicXML…", () =>
      confirm(`Are you sure you want to delete the MusicXML${xmls.length > 1 ? ` ${x}` : ""} of "${p.title}"? ${madeFrom(x) ? "The PDF was made from it, so it goes too" : "The PDF stays"}. Your PC moves the MusicXML (with ${madeFrom(x) ? "that PDF and " : ""}its review files) to "Deleted (recoverable)" in your library folder, so you can still get it back.`,
        "Yes, delete", () => move("delete", xmls.length > 1 ? x : "the MusicXML", x)), "danger"));
  del.append(btn("Delete whole piece…", () =>
    confirm(`Are you sure you want to delete "${p.title}", with ${p.files.length === 1 ? "its file" : `all ${p.files.length} of its files`}? Your PC moves the whole folder to "Deleted (recoverable)" in your library folder, so you can still get it back.`,
      "Yes, delete it all", async () => {
        await move("delete-piece", `"${p.title}"`);
      }), "danger"));

  box.append(tools, note, el("hr"), del, ask);
  if (found) offer(found);
  return box;
}

/** The fields Edit details shows for several pieces at once (titles stay each piece's own). */
const BATCH_FIELDS = EDIT_FIELDS.filter((f) => f !== "title");

/** What the pieces share in each field ("" where they differ or none says). */
export function shared(pieces: Piece[]): Partial<Record<EditField, string>> {
  const out: Partial<Record<EditField, string>> = {};
  for (const f of BATCH_FIELDS) {
    const vals = new Set(pieces.map((p) => current(p, EDIT_FIELDS)[f] ?? ""));
    if (vals.size === 1) out[f] = [...vals][0];
  }
  return out;
}

/** The lock request's pieces for a batch edit: for each piece, the changed fields that differ from what it has. */
export function batchWrites(pieces: Piece[], changed: Details): Record<string, Details> {
  const out: Record<string, Details> = {};
  for (const p of pieces) {
    const d = toWrite(p, changed, EDIT_FIELDS);
    if (Object.keys(d).length) out[p.id] = d;
  }
  return out;
}

/** What the batch Delete asks before deleting the pieces. */
export function deleteQuestion(pieces: Piece[]): string {
  const files = pieces.reduce((n, p) => n + p.files.length, 0);
  return `Are you sure you want to delete these ${pieces.length} pieces, with ${files === 1 ? "1 file" : `${files} files`} in all? Your PC moves each piece's whole folder to "Deleted (recoverable)" in your library folder, so you can still get them back. A work loses only the movements deleted here.`;
}

/** Sends one recoverable delete (or undo) request per piece, each on its own: what went and what didn't. */
export async function sendAll(pieces: Piece[], step: "delete-piece" | "undelete-piece", send: (step: "delete-piece" | "undelete-piece", id: string) => Promise<void>): Promise<{ done: string[]; failed: string[]; error: string }> {
  const done: string[] = [];
  const failed: string[] = [];
  let error = "";
  for (const p of pieces) {
    try {
      await send(step, p.id);
      done.push(p.id);
    } catch (e) {
      failed.push(p.id);
      error ||= (e as Error).message;
    }
  }
  return { done, failed, error };
}

/** Edit details of several pieces at once (ticked in Select mode, or a work's movements): only the boxes you change
 * are written, to every piece, and they are locked like a single Edit. */
export function batchPanel(pieces: Piece[], host: EditHost): HTMLElement {
  const box = el("div", "", "org-edit lib-edit lib-batch");
  box.setAttribute("aria-label", "Edit details of several pieces");
  box.append(el("h2", `Edit ${pieces.length} pieces`, "lib-work-h"));
  const names = el("details", "", "lib-batch-names");
  names.append(el("summary", pieces.slice(0, 3).map((p) => p.title).join(", ") + (pieces.length > 3 ? ` and ${pieces.length - 3} more` : "")));
  const ul = el("ul");
  for (const p of pieces) ul.append(el("li", [p.title, p.composer].filter(Boolean).join(" · ")));
  names.append(ul);
  box.append(names, el("p", "Change only what should be the same for all of them; boxes you leave alone keep each piece's own.", "hint"));
  const same = shared(pieces);
  const all = host.pieces();
  const inputs = new Map<EditField, HTMLInputElement>();
  for (const f of BATCH_FIELDS) {
    const lab = el("label", "", "org-field");
    const input = el("input");
    input.value = same[f] ?? "";
    if (same[f] === undefined) input.placeholder = "Mixed: each keeps its own";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.dataset.field = f;
    suggest(input, f, all, box);
    lab.append(el("span", LABELS[f]), input);
    inputs.set(f, input);
    box.append(lab);
  }
  const note = el("p", "", "hint lib-edit-note");
  note.setAttribute("role", "status");
  const say = (t: string, error = false) => {
    note.textContent = t;
    note.dataset.kind = error ? "error" : "info";
  };
  const saveBtn = btn(`Save to all ${pieces.length}`, () => void save(), "primary", "Write these details into every ticked piece and lock them, so your PC's online check never changes them back");
  const tools = el("div", "", "org-edit-tools");
  tools.append(saveBtn);
  box.append(tools, note);

  // ---- deleting all of them (recoverable, like a single piece's "Delete whole piece") ----
  const del = el("div", "", "org-edit-tools lib-edit-del");
  const ask = el("div", "", "lib-edit-ask");
  ask.hidden = true;
  const delBtn = btn(`Delete all ${pieces.length} pieces…`, () => {
    ask.replaceChildren(el("p", deleteQuestion(pieces)), btn("Cancel", () => (ask.hidden = true)), btn(`Yes, delete all ${pieces.length}`, () => {
      ask.hidden = true;
      void remove();
    }, "danger"));
    ask.hidden = false;
    ask.scrollIntoView({ block: "nearest" }); // on a phone it opens below the fold
  }, "danger", "Move every ticked piece's folder to \"Deleted (recoverable)\" in your library folder");
  del.append(delBtn);
  box.append(el("hr"), del, ask);

  async function remove(): Promise<void> {
    const l = library();
    if (!l) return say("Connect your library first (Settings).", true);
    delBtn.disabled = saveBtn.disabled = true;
    const r = await sendAll(pieces, "delete-piece", (step, id) => l.originalRequest(step, id));
    if (!r.done.length) {
      delBtn.disabled = saveBtn.disabled = false;
      return say(`Couldn't delete them: ${r.error}. Nothing changed.`, true);
    }
    const n = r.done.length;
    say(`Deleted ${n} ${n === 1 ? "piece" : "pieces"}${r.failed.length ? ` (${r.failed.length} couldn't be: ${r.error})` : ""}. Your PC moves them to "Deleted (recoverable)" in your library folder within a minute or so. `, r.failed.length > 0);
    note.append(btn("Undo", () => void undo(r.done), "link"));
    del.hidden = true;
    host.refresh();
  }
  async function undo(ids: string[]): Promise<void> {
    const l = library();
    if (!l) return say("Connect your library first (Settings).", true);
    const back = pieces.filter((p) => ids.includes(p.id));
    const r = await sendAll(back, "undelete-piece", (step, id) => l.originalRequest(step, id));
    if (r.failed.length) {
      say(`Couldn't undo ${r.failed.length} of them: ${r.error}. `, true);
      note.append(btn("Try Undo again", () => void undo(r.failed), "link"));
      return;
    }
    say(`All ${r.done.length} are back. If your PC had already moved them, it puts them back within a minute or so.`);
    host.refresh();
  }

  async function save(): Promise<void> {
    const changed: Details = {};
    for (const [f, i] of inputs) if (i.value.trim() && i.value.trim() !== (same[f] ?? "")) changed[f] = i.value.trim();
    const writes = batchWrites(pieces, changed);
    if (!Object.keys(writes).length) return say("Nothing changed.");
    const l = library();
    if (!l) return say("Connect your library first (Settings).", true);
    saveBtn.disabled = true;
    try {
      const req = newRequest("lock", writes);
      await l.sendRequest(requestFile(req), req);
      const n = Object.keys(writes).length;
      say(`Saved ${n} ${n === 1 ? "piece" : "pieces"}. Your PC writes it into your library (and locks them) next…`);
      const a = await answerTo(req.id, () => !box.isConnected);
      if (!a) return say("Sent. Your PC hasn't answered yet; it goes through when it's on.");
      if (!a.ok || a.problems?.length) return say(`Your PC: ${[a.message, ...(a.problems ?? [])].filter(Boolean).join(" · ")}`, true);
      say(`Saved and locked ${n} ${n === 1 ? "piece" : "pieces"}.`);
      host.refresh();
    } catch (e) {
      say(`Couldn't save: ${(e as Error).message}`, true);
    } finally {
      saveBtn.disabled = false;
    }
  }
  return box;
}
