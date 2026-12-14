/**
 * The part picker: which part to practise, which others to show, and which to hear and how loud. Showing a part
 * and hearing it are separate: a part can play along without being drawn (cheaper to open, and less to read).
 */
import { $ } from "../core/app";
import type { PartInfo } from "../core/score";

/** How one part sounds in playback. */
export interface PartMix {
  muted?: boolean;
  volume?: number; // percent, 0..MAX_VOLUME; 100 = the usual level
}

export interface PartChoice {
  practise: string; // part id
  shown: string[]; // part ids to draw, in score order; includes `practise`
  mix?: Record<string, PartMix>; // by part id; a part with no entry is heard (see `heard`)
}

export const MAX_VOLUME = 150;

/** Whether a part sounds in playback: as set in the picker, or else yes (a new score plays every part). */
export function heard(c: PartChoice, id: string): boolean {
  return !c.mix?.[id]?.muted;
}

/** A part's volume as a gain, 1 = the usual level (0 when muted). */
export function partGain(c: PartChoice, id: string): number {
  if (!heard(c, id)) return 0;
  const v = c.mix?.[id]?.volume;
  return v === undefined ? 1 : Math.max(0, Math.min(MAX_VOLUME, v)) / 100;
}

/** The parts other than the practised one that sound in playback, in score order. */
export function heardOthers(parts: PartInfo[], c: PartChoice): string[] {
  return parts.filter((p) => p.id !== c.practise && partGain(c, p.id) > 0).map((p) => p.id);
}

/** Whether two choices draw the same thing (so only the sound changed, and the score needn't be laid out again). */
export function sameLayout(a: PartChoice, b: PartChoice): boolean {
  return a.practise === b.practise && a.shown.length === b.shown.length && a.shown.every((id, i) => b.shown[i] === id);
}

const SPEAKER =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/>' +
  '<path class="on" d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '<path class="off" d="M16 9l6 6M22 9l-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

/** Shows the picker. Resolves with the choice, or null if the user cancels. */
export function pickParts(parts: PartInfo[], initial: PartChoice): Promise<PartChoice | null> {
  const dialog = $<HTMLDialogElement>("parts-dialog");
  const list = $("parts-list");
  const shown = new Set(initial.shown);
  let practise = initial.practise;
  const rows = parts.map((p) => {
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "practise", value: p.id, checked: p.id === practise });
    const box = Object.assign(document.createElement("input"), { type: "checkbox", value: p.id, checked: shown.has(p.id) || p.id === practise });
    const sel = Object.assign(document.createElement("input"), { type: "checkbox", className: "parts-sel" });
    sel.setAttribute("aria-label", `Select ${p.name}`);
    radio.setAttribute("aria-label", `Practise ${p.name}`);
    box.setAttribute("aria-label", `Show ${p.name}`);
    const hear = Object.assign(document.createElement("button"), { type: "button", className: "parts-hear", innerHTML: SPEAKER, title: "Hear this part in playback" });
    hear.setAttribute("aria-label", `Hear ${p.name}`);
    const vol = Object.assign(document.createElement("input"), { type: "range", min: "0", max: String(MAX_VOLUME), step: "5", className: "parts-vol" });
    vol.value = String(initial.mix?.[p.id]?.volume ?? 100);
    vol.setAttribute("aria-label", `${p.name} volume`);
    const pct = document.createElement("output");
    pct.className = "parts-pct";
    const row = document.createElement("div");
    row.className = "parts-row";
    const name = document.createElement("label");
    name.className = "parts-name";
    name.append(sel, p.name);
    row.append(name, radio, box, hear, vol, pct);
    const r = {
      p, sel, radio, box, vol, row, on: heard(initial, p.id),
      setOn(on: boolean) {
        r.on = on;
        hear.setAttribute("aria-pressed", String(on));
        row.classList.toggle("muted", !on);
        pct.textContent = on ? `${vol.value}%` : "Muted";
      },
    };
    hear.addEventListener("click", () => r.setOn(!r.on));
    vol.addEventListener("input", () => r.setOn(true)); // moving the slider of a muted part turns it back on
    sel.addEventListener("change", () => bulkLabel());
    r.setOn(r.on);
    return r;
  });
  // Bulk buttons act on the ticked parts, or on every part when none is ticked
  const selBtn = $("parts-sel");
  const picked = () => (rows.some((r) => r.sel.checked) ? rows.filter((r) => r.sel.checked) : rows);
  const bulkLabel = () => {
    const n = rows.filter((r) => r.sel.checked).length;
    selBtn.textContent = n === rows.length ? "Clear" : "Select all";
    $("parts-sel-n").textContent = n ? `${n} selected` : "All parts";
  };
  selBtn.onclick = () => {
    const all = rows.every((r) => r.sel.checked);
    rows.forEach((r) => (r.sel.checked = !all));
    bulkLabel();
  };
  $("parts-mute").onclick = () => picked().forEach((r) => r.setOn(false));
  $("parts-unmute").onclick = () => picked().forEach((r) => r.setOn(true));
  $("parts-show").onclick = () => picked().forEach((r) => (r.box.checked = true));
  $("parts-hide").onclick = () => picked().forEach((r) => (r.box.checked = r.p.id === practise)); // yours stays shown
  bulkLabel();
  const sync = () => {
    for (const r of rows) {
      if (r.p.id === practise) r.box.checked = true;
      r.box.disabled = r.p.id === practise; // the practised part is always shown
    }
  };
  for (const r of rows)
    r.radio.addEventListener("change", () => {
      practise = r.p.id;
      sync();
    });
  sync();
  list.replaceChildren(...rows.map((r) => r.row));

  return new Promise((resolve) => {
    dialog.returnValue = "";
    dialog.addEventListener(
      "close",
      () => {
        if (dialog.returnValue !== "ok") return resolve(null);
        const mix: Record<string, PartMix> = {};
        for (const r of rows) mix[r.p.id] = { muted: !r.on, volume: +r.vol.value };
        resolve({ practise, shown: rows.filter((r) => r.box.checked).map((r) => r.p.id), mix });
      },
      { once: true },
    );
    dialog.showModal();
    rows.find((r) => r.p.id === practise)?.radio.focus();
  });
}

/** A short label for the Parts button, like "Violoncello + 2" (parts shown or heard besides yours). */
export function choiceLabel(parts: PartInfo[], c: PartChoice): string {
  const name = parts.find((p) => p.id === c.practise)?.name ?? c.practise;
  const extra = parts.filter((p) => p.id !== c.practise && (c.shown.includes(p.id) || heard(c, p.id))).length;
  return extra > 0 ? `${name} + ${extra}` : name;
}

/** Keep only ids that exist in this score, in score order, with the practised part always included. */
export function cleanChoice(parts: PartInfo[], c: PartChoice): PartChoice | null {
  if (!parts.some((p) => p.id === c.practise)) return null;
  const want = new Set([...c.shown, c.practise]);
  const out: PartChoice = { practise: c.practise, shown: parts.filter((p) => want.has(p.id)).map((p) => p.id) };
  if (c.mix && typeof c.mix === "object") {
    const mix: Record<string, PartMix> = {};
    for (const p of parts) {
      const m = c.mix[p.id];
      if (!m || typeof m !== "object") continue;
      mix[p.id] = {};
      if (typeof m.muted === "boolean") mix[p.id].muted = m.muted;
      if (typeof m.volume === "number" && Number.isFinite(m.volume)) mix[p.id].volume = Math.max(0, Math.min(MAX_VOLUME, Math.round(m.volume)));
    }
    out.mix = mix;
  }
  return out;
}
