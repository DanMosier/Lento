/**
 * The Exercises screen: pick an exercise and a key, then open it in Practice or save its MusicXML. Everything is made
 * on the device in a few milliseconds; nothing is downloaded. Practice is reached only through requestOpenScore.
 */
import { $, requestOpenScore, store } from "../core/app";
import { ALL, LONG_TONES, MODES, TYPES, makeExercise } from "./catalog";
import type { Exercise } from "./catalog";
import { PATTERNS, RANDOM, newSeed } from "./longtones";
import { MODE_NAMES, keysFor } from "./music";
import type { Mode } from "./music";

const ui = {
  type: $<HTMLSelectElement>("ex-type"),
  key: $<HTMLSelectElement>("ex-key"),
  patternRow: $("ex-pattern-row"),
  pattern: $<HTMLSelectElement>("ex-pattern"),
  shuffle: $<HTMLButtonElement>("ex-shuffle"),
  about: $("ex-about"),
  drone: $<HTMLInputElement>("ex-drone"),
  open: $<HTMLButtonElement>("ex-open"),
  save: $<HTMLButtonElement>("ex-save"),
  status: $("ex-status"),
};

const ABOUT: Record<string, string> = {
  scale2: "Up and down two octaves in eighth notes, from the lowest tonic on the cello.",
  arpeggio2: "The tonic triad up and down two octaves in eighth notes.",
  scale3: "Up and down three octaves in eighth notes, from the lowest tonic on the cello.",
  arpeggio3: "The tonic triad up and down three octaves in eighth notes.",
  both2: "The scale up and down two octaves in eighth notes, a bar of rest, then the arpeggio of the same key.",
  both3: "The scale up and down three octaves in eighth notes, a bar of rest, then the arpeggio of the same key.",
  galamian:
    "About 100 bars: the scale on each string; the three-octave scale with bowings, rhythms and accelerations (Feuillard fingering); " +
    "five arpeggios; the parallel minor (or, for a minor key, the relative major); a chromatic scale; thirds, sixths and octaves.",
};
let seed = newSeed(); // the random long tones pattern on offer; kept until a new one is asked for, so Open and Save match
const ALL_ABOUT = " All twelve keys round the circle of fifths, with a bar of rest after each.";
const MINOR_ARP = " Minor arpeggios are the same in every form of the minor scale.";

for (const t of TYPES) ui.type.add(new Option(t.name, t.id));
for (const p of PATTERNS) ui.pattern.add(new Option(p.name, p.id));
for (const m of MODES) {
  const g = document.createElement("optgroup");
  g.label = MODE_NAMES[m][0].toUpperCase() + MODE_NAMES[m].slice(1);
  g.append(new Option(`All 12 keys, ${MODE_NAMES[m]} (circle of fifths)`, `${m}:${ALL}`));
  for (const k of keysFor(m)) g.append(new Option(`${k.name} ${MODE_NAMES[m]}`, `${m}:${k.id}`));
  ui.key.append(g);
}

const saved = store.get<{ type: string; key: string; pattern?: string }>("exercises.choice");
if (saved) {
  if (TYPES.some((t) => t.id === saved.type)) ui.type.value = saved.type;
  if ([...ui.key.options].some((o) => o.value === saved.key)) ui.key.value = saved.key;
  if (PATTERNS.some((p) => p.id === saved.pattern)) ui.pattern.value = saved.pattern!;
}

function choice(): { typeId: string; mode: Mode; keyId: string } {
  const [mode, keyId] = ui.key.value.split(":") as [Mode, string];
  return { typeId: ui.type.value, mode, keyId };
}

/** What the chosen long tones pattern is; a random one lists its sections. */
function aboutPattern(): string {
  const about = PATTERNS.find((p) => p.id === ui.pattern.value)!.about;
  if (ui.pattern.value !== RANDOM) return about;
  const { mode, keyId } = choice();
  return `${about} Pattern ${seed}: ${makeExercise(LONG_TONES, mode, keyId, RANDOM, seed).sections!.join("; ")}.`;
}

/** "All 12 keys" is offered only for exercises that can be made that way. */
function update(): void {
  const t = TYPES.find((x) => x.id === ui.type.value)!;
  for (const o of ui.key.options) if (o.value.endsWith(`:${ALL}`)) o.disabled = !t.allKeys;
  const cur = ui.key.selectedOptions[0];
  if (cur?.disabled) ui.key.value = cur.value.replace(`:${ALL}`, `:${keysFor(choice().mode)[0].id}`);
  const { typeId, mode, keyId } = choice();
  const long = typeId === LONG_TONES;
  ui.patternRow.hidden = !long;
  ui.shuffle.hidden = !long || ui.pattern.value !== RANDOM;
  ui.about.textContent =
    (long ? aboutPattern() : ABOUT[typeId]) + (keyId === ALL ? ALL_ABOUT : "") + (typeId.startsWith("arpeggio") && mode !== "major" ? MINOR_ARP : "");
  ui.status.textContent = "";
  store.set("exercises.choice", { type: ui.type.value, key: ui.key.value, pattern: ui.pattern.value });
}
ui.type.addEventListener("change", update);
ui.key.addEventListener("change", update);
ui.pattern.addEventListener("change", update);
ui.shuffle.addEventListener("click", () => {
  seed = newSeed();
  update();
});
update();

function make(): Exercise | null {
  const { typeId, mode, keyId } = choice();
  try {
    const start = performance.now();
    const ex = makeExercise(typeId, mode, keyId, ui.pattern.value, seed);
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

ui.drone.addEventListener("change", () => store.set("exercises.drone", ui.drone.checked));

export function enterExercises(): void {
  ui.drone.checked = store.get<boolean>("exercises.drone") ?? false; // Practice has the same switch
  ui.status.textContent = "";
}
