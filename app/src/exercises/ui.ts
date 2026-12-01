/**
 * The Exercises screen: pick an exercise and a key, then open it in Practice or save its MusicXML. Everything is made
 * on the device in a few milliseconds; nothing is downloaded. Practice is reached only through requestOpenScore.
 */
import { $, requestOpenScore, store } from "../core/app";
import { ALL, MODES, TYPES, makeExercise } from "./catalog";
import type { Exercise } from "./catalog";
import { MODE_NAMES, keysFor } from "./music";
import type { Mode } from "./music";

const ui = {
  type: $<HTMLSelectElement>("ex-type"),
  key: $<HTMLSelectElement>("ex-key"),
  about: $("ex-about"),
  open: $<HTMLButtonElement>("ex-open"),
  save: $<HTMLButtonElement>("ex-save"),
  status: $("ex-status"),
};

const ABOUT: Record<string, string> = {
  scale2: "Up and down two octaves in eighth notes, from the lowest tonic on the cello.",
  arpeggio2: "The tonic triad up and down two octaves in eighth notes.",
  scale3: "Up and down three octaves in eighth notes, from the lowest tonic on the cello.",
  arpeggio3: "The tonic triad up and down three octaves in eighth notes.",
  galamian:
    "About 100 bars: the scale on each string; the three-octave scale with bowings, rhythms and accelerations (Feuillard fingering); " +
    "five arpeggios; the parallel minor (or, for a minor key, the relative major); a chromatic scale; thirds, sixths and octaves.",
};
const ALL_ABOUT = " All twelve keys round the circle of fifths, with a bar of rest after each.";
const MINOR_ARP = " Minor arpeggios are the same in every form of the minor scale.";

for (const t of TYPES) ui.type.add(new Option(t.name, t.id));
for (const m of MODES) {
  const g = document.createElement("optgroup");
  g.label = MODE_NAMES[m][0].toUpperCase() + MODE_NAMES[m].slice(1);
  g.append(new Option(`All 12 keys, ${MODE_NAMES[m]} (circle of fifths)`, `${m}:${ALL}`));
  for (const k of keysFor(m)) g.append(new Option(`${k.name} ${MODE_NAMES[m]}`, `${m}:${k.id}`));
  ui.key.append(g);
}

const saved = store.get<{ type: string; key: string }>("exercises.choice");
if (saved) {
  if (TYPES.some((t) => t.id === saved.type)) ui.type.value = saved.type;
  if ([...ui.key.options].some((o) => o.value === saved.key)) ui.key.value = saved.key;
}

function choice(): { typeId: string; mode: Mode; keyId: string } {
  const [mode, keyId] = ui.key.value.split(":") as [Mode, string];
  return { typeId: ui.type.value, mode, keyId };
}

/** "All 12 keys" is offered only for exercises that can be made that way. */
function update(): void {
  const t = TYPES.find((x) => x.id === ui.type.value)!;
  for (const o of ui.key.options) if (o.value.endsWith(`:${ALL}`)) o.disabled = !t.allKeys;
  const cur = ui.key.selectedOptions[0];
  if (cur?.disabled) ui.key.value = cur.value.replace(`:${ALL}`, `:${keysFor(choice().mode)[0].id}`);
  const { typeId, mode, keyId } = choice();
  ui.about.textContent =
    ABOUT[typeId] + (keyId === ALL ? ALL_ABOUT : "") + (typeId.startsWith("arpeggio") && mode !== "major" ? MINOR_ARP : "");
  ui.status.textContent = "";
  store.set("exercises.choice", { type: ui.type.value, key: ui.key.value });
}
ui.type.addEventListener("change", update);
ui.key.addEventListener("change", update);
update();

function make(): Exercise | null {
  const { typeId, mode, keyId } = choice();
  try {
    const start = performance.now();
    const ex = makeExercise(typeId, mode, keyId);
    performance.measure("lento:make-exercise", { start, end: performance.now() }); // for the speed check
    return ex;
  } catch (e) {
    ui.status.textContent = `Could not make it: ${(e as Error).message}`;
    return null;
  }
}

ui.open.addEventListener("click", () => {
  const ex = make();
  if (!ex) return;
  const data = new TextEncoder().encode(ex.xml).buffer as ArrayBuffer;
  requestOpenScore({ name: ex.fileName, data });
});

ui.save.addEventListener("click", () => {
  const ex = make();
  if (!ex) return;
  const url = URL.createObjectURL(new Blob([ex.xml], { type: "application/vnd.recordare.musicxml+xml" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = ex.fileName;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  ui.status.textContent = `Saved ${ex.fileName}`;
});

export function enterExercises(): void {
  ui.status.textContent = "";
}
