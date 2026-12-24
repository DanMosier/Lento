/**
 * The drone's menus (instrument, note, octave) and its start/stop button, wherever it is offered: the Tuner and the PDF
 * window. The choice is one saved setting, so a note picked in one is there in the other.
 */
import { sharedAudio, store } from "./app";
import { available, Drone, droneSource, midiOf, nearestOctave, OCTAVES, octavesFor, type DroneInstrument } from "./drone";
import { roomOut } from "./room";
import { NOTE_NAMES } from "./score";
import { SoundBank } from "./sounds";

export interface DroneParts {
  instrument: HTMLSelectElement;
  note: HTMLSelectElement;
  octave: HTMLSelectElement;
  toggle: HTMLButtonElement;
  status: HTMLElement;
  more?: HTMLElement; // a note about instruments that need a SoundFont, shown when they are missing
  shown?: (note: string) => void; // told the note chosen ("A4"), each time it may have changed
}

export interface DroneMenu {
  /** Reads the saved choice and the instruments again: either may have changed elsewhere. */
  refresh: () => void;
  /** Plays the note again if it is sounding, after the tuning changed. */
  retune: () => void;
  stop: () => void;
}

interface Choice {
  instrument: string;
  note: number; // 0 = C … 11 = B
  octave: number;
}

const FLATS: Record<number, string> = { 1: "D♭", 3: "E♭", 6: "G♭", 8: "A♭", 10: "B♭" };
const SHARPS: Record<number, string> = { 1: "C♯", 3: "D♯", 6: "F♯", 8: "G♯", 10: "A♯" };
const option = (value: string | number, text: string) => new Option(text, String(value));

let drone: Drone | null = null; // one for the app, so a sound loaded in one place is ready in the other

export function setUpDrone(dr: DroneParts, a4: () => number): DroneMenu {
  let choice: Choice;
  let droning = false;

  dr.note.append(...Array.from({ length: 12 }, (_, n) => option(n, FLATS[n] ? `${SHARPS[n]} / ${FLATS[n]}` : NOTE_NAMES[n])));
  dr.octave.append(...OCTAVES.map((o) => option(o, String(o))));

  const chosen = (): DroneInstrument => {
    const list = available();
    return list.find((i) => i.id === choice.instrument) ?? list.find((i) => i.id === "oboe")!;
  };

  /** Fills the instrument menu with what can sound now: the sound chosen in Settings may have changed. */
  function refresh(): void {
    // starts on the A an orchestra tunes to
    choice = { instrument: "oboe", note: 9, octave: 4, ...store.get<Partial<Choice>>("drone") };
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
    if (dr.more) dr.more.hidden = droneSource() !== "recorded";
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
    dr.shown?.(`${FLATS[choice.note] ?? NOTE_NAMES[choice.note]}${dr.octave.value}`);
  }

  function showDroning(on: boolean): void {
    droning = on;
    dr.toggle.setAttribute("aria-pressed", String(on));
    if (!on) dr.status.textContent = "";
  }

  async function play(): Promise<void> {
    const ctx = sharedAudio();
    drone ??= new Drone(ctx, new SoundBank(ctx), () => roomOut(ctx));
    showDroning(true);
    dr.status.textContent = "Loading the sound…";
    const heard = await drone.start(chosen(), midiOf(+dr.note.value, +dr.octave.value), a4());
    if (!heard) return; // stopped, or changed again, while loading
    dr.status.textContent = heard === "synth" ? "That sound couldn't be loaded, so this is a plain tone." : "";
  }

  function stop(): void {
    if (droning) drone?.stop();
    showDroning(false);
  }

  const retune = () => {
    if (droning) void play();
  };

  dr.toggle.addEventListener("click", () => (droning ? stop() : void play()));
  for (const menu of [dr.instrument, dr.note, dr.octave])
    menu.addEventListener("change", () => {
      choice.instrument = dr.instrument.value;
      choice.note = +dr.note.value;
      // (an octave moved to fit an instrument isn't remembered, so the one you picked comes back with the next)
      if (menu === dr.octave) choice.octave = +dr.octave.value;
      store.set("drone", choice);
      showChoice();
      retune();
    });
  refresh();
  return { refresh, retune, stop };
}
