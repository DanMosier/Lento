/** The Tuner tab: live note and cents from the microphone, and a drone to play against in its own box. */
import { $, sharedAudio, store } from "../core/app";
import { NOTE_NAMES } from "../core/score";
import { roomOut } from "../core/room";
import { SoundBank } from "../core/sounds";
import { available, Drone, droneSource, midiOf, nearestOctave, OCTAVES, octavesFor, type DroneInstrument } from "./drone";
import { Tuner } from "./tuner";

const ui = {
  panel: $("tuner"),
  name: $("tuner-name"),
  octave: $("tuner-octave"),
  needle: $("tuner-needle"),
  readout: $("tuner-readout"),
  toggle: $<HTMLButtonElement>("tuner-toggle"),
  a4: $<HTMLInputElement>("tuner-a4"),
  a4Reset: $<HTMLButtonElement>("tuner-a4-reset"),
};
let tuner: Tuner | null = null;

const a4 = () => Math.max(400, Math.min(480, +ui.a4.value || 440));
const saved = store.get<string>("a4"); // the same tuning setting the Practice tab uses
if (saved) ui.a4.value = saved;
const showReset = () => (ui.a4Reset.hidden = a4() === 440);
showReset();
ui.a4Reset.addEventListener("click", () => {
  ui.a4.value = "440";
  ui.a4.dispatchEvent(new Event("change"));
  ui.a4.focus();
});
ui.a4.addEventListener("change", () => {
  ui.a4.value = String(a4()); // an empty or out-of-range entry becomes the nearest that works
  showReset();
  store.set("a4", ui.a4.value);
  if (tuner) tuner.a4 = a4();
  if (droning) void playDrone();
});

function get(): Tuner {
  if (!tuner) {
    tuner = new Tuner(sharedAudio(), a4());
    tuner.onReading = (r) => {
      if (!r) {
        ui.readout.textContent = "Play a note";
        ui.needle.style.left = "50%";
        ui.panel.dataset.state = "idle";
        return;
      }
      ui.name.textContent = r.name;
      ui.octave.textContent = String(r.octave);
      const c = Math.max(-50, Math.min(50, r.cents));
      ui.needle.style.left = `${50 + c}%`;
      ui.readout.textContent = `${r.cents > 0 ? "+" : ""}${r.cents.toFixed(0)} cents · ${r.hz.toFixed(1)} Hz`;
      ui.panel.dataset.state = Math.abs(r.cents) <= 5 ? "good" : Math.abs(r.cents) <= 15 ? "close" : "off";
    };
  }
  tuner.a4 = a4();
  return tuner;
}

function setListening(on: boolean): void {
  ui.toggle.textContent = on ? "Stop listening" : "Start listening";
  ui.toggle.setAttribute("aria-pressed", String(on));
}

ui.toggle.addEventListener("click", async () => {
  const t = get();
  if (t.running) {
    t.stop();
    setListening(false);
    ui.readout.textContent = "Not listening";
    ui.panel.dataset.state = "idle";
    return;
  }
  try {
    await t.start();
    setListening(true);
    ui.readout.textContent = "Play a note";
  } catch (e) {
    ui.readout.textContent = `Could not use the microphone: ${(e as Error).message}`;
  }
});

const dr = {
  instrument: $<HTMLSelectElement>("drone-instrument"),
  note: $<HTMLSelectElement>("drone-note"),
  octave: $<HTMLSelectElement>("drone-octave"),
  toggle: $<HTMLButtonElement>("drone-toggle"),
  status: $("drone-status"),
  more: $("drone-more"),
};
interface Choice {
  instrument: string;
  note: number; // 0 = C … 11 = B
  octave: number;
}
// starts on the A an orchestra tunes to
const choice: Choice = { instrument: "oboe", note: 9, octave: 4, ...store.get<Partial<Choice>>("drone") };
let drone: Drone | null = null;
let droning = false;

const FLATS: Record<number, string> = { 1: "D♭", 3: "E♭", 6: "G♭", 8: "A♭", 10: "B♭" };
const SHARPS: Record<number, string> = { 1: "C♯", 3: "D♯", 6: "F♯", 8: "G♯", 10: "A♯" };
const option = (value: string | number, text: string) => new Option(text, String(value));
dr.note.append(...Array.from({ length: 12 }, (_, n) => option(n, FLATS[n] ? `${SHARPS[n]} / ${FLATS[n]}` : NOTE_NAMES[n])));
dr.octave.append(...OCTAVES.map((o) => option(o, String(o))));

const chosen = (): DroneInstrument => {
  const list = available();
  return list.find((i) => i.id === choice.instrument) ?? list.find((i) => i.id === "oboe")!;
};

/** Fills the instrument menu with what can sound now: the sound chosen in Settings may have changed. */
function listInstruments(): void {
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const i of available()) {
    let g = groups.get(i.group);
    if (!g) {
      groups.set(i.group, (g = document.createElement("optgroup")));
      g.label = i.group;
    }
    g.append(option(i.id, i.label));
  }
  dr.instrument.replaceChildren(...groups.values());
  dr.more.hidden = droneSource() !== "recorded";
  showChoice();
}

/** Shows the choice, with octaves the instrument can't play greyed out and the nearest one it can picked. */
function showChoice(): void {
  const i = chosen();
  const can = octavesFor(i, choice.note);
  for (const o of dr.octave.options) o.disabled = !can.includes(+o.value);
  dr.instrument.value = i.id;
  dr.note.value = String(choice.note);
  dr.octave.value = String(nearestOctave(i, choice.note, choice.octave));
}

function showDroning(on: boolean): void {
  droning = on;
  dr.toggle.setAttribute("aria-pressed", String(on));
  if (!on) dr.status.textContent = "";
}

async function playDrone(): Promise<void> {
  const ctx = sharedAudio();
  drone ??= new Drone(ctx, new SoundBank(ctx), () => roomOut(ctx));
  showDroning(true);
  dr.status.textContent = "Loading the sound…";
  const heard = await drone.start(chosen(), midiOf(+dr.note.value, +dr.octave.value), a4());
  if (!heard) return; // stopped, or changed again, while loading
  dr.status.textContent = heard === "synth" ? "That sound couldn't be loaded, so this is a plain tone." : "";
}

function stopDrone(): void {
  drone?.stop();
  showDroning(false);
}

dr.toggle.addEventListener("click", () => (droning ? stopDrone() : void playDrone()));
for (const menu of [dr.instrument, dr.note, dr.octave])
  menu.addEventListener("change", () => {
    choice.instrument = dr.instrument.value;
    choice.note = +dr.note.value;
    // (an octave moved to fit an instrument isn't remembered, so the one you picked comes back with the next)
    if (menu === dr.octave) choice.octave = +dr.octave.value;
    store.set("drone", choice);
    showChoice();
    if (droning) void playDrone();
  });
listInstruments();

/** Called when the user opens the tab: pick up a tuning change made in another tab. */
export function enterTuner(): void {
  const v = store.get<string>("a4");
  if (v) ui.a4.value = v;
  showReset();
  listInstruments();
}

/** Called when the user leaves the tab: release the microphone and silence the drone. */
export function leaveTuner(): void {
  stopDrone();
  if (!tuner) return;
  tuner.stop();
  setListening(false);
  ui.readout.textContent = "Not listening";
  ui.panel.dataset.state = "idle";
}
