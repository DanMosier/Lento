/**
 * The metronome and drone over a PDF: two round buttons in the bottom corner that start and stop them, and a third that
 * opens their settings. Each PDF keeps its own tempo and beats on this device; the drone's note is the Tuner's.
 */
import { $, sharedAudio, store } from "./app";
import { setUpDrone, type DroneMenu } from "./drone-menu";
import { cleanBpm, DEFAULT_BPM, Metronome, TapTempo } from "./metronome";

interface Beat {
  bpm: number;
  beats: number;
}
const SAVED = "pdfTempo"; // { file name: Beat }

let drone: DroneMenu | null = null;
let metro: Metronome | null = null;
let name = "";
let beat: Beat = { bpm: DEFAULT_BPM, beats: 4 };

const bpm = () => $<HTMLInputElement>("metro-bpm");
const beats = () => $<HTMLSelectElement>("metro-beats");
const button = () => $<HTMLButtonElement>("pdf-metro");

/** The tempo in the box, even if it was typed and the box not left yet. */
const typed = () => cleanBpm(bpm().value, beat.bpm);

function show(): void {
  bpm().value = String(beat.bpm);
  beats().value = String(beat.beats);
  $("pdf-metro-bpm").textContent = String(beat.bpm);
  button().setAttribute("aria-label", `Metronome, ${beat.bpm} beats a minute`);
}

function change(to: Partial<Beat>): void {
  beat = { ...beat, ...to };
  store.set(SAVED, { ...store.get<Record<string, Beat>>(SAVED), [name]: beat });
  metro?.set(beat.bpm, beat.beats);
  show();
}

function stopMetronome(): void {
  metro?.stop();
  button().setAttribute("aria-pressed", "false");
}

function openPanel(open: boolean): void {
  $("pdf-tools-panel").hidden = !open;
  $("pdf-tools-set").setAttribute("aria-expanded", String(open));
}

function setUp(): DroneMenu {
  beats().append(...[1, 2, 3, 4, 5, 6, 7, 8, 9, 12].map((n) => new Option(n === 1 ? "No accent" : String(n), String(n))));
  bpm().addEventListener("change", () => change({ bpm: typed() }));
  beats().addEventListener("change", () => change({ bpm: typed(), beats: +beats().value }));
  $("metro-slower").addEventListener("click", () => change({ bpm: cleanBpm(typed() - 1) }));
  $("metro-faster").addEventListener("click", () => change({ bpm: cleanBpm(typed() + 1) }));
  const taps = new TapTempo();
  $("metro-tap").addEventListener("click", (e) => {
    const tempo = taps.tap(e.timeStamp);
    if (tempo) change({ bpm: tempo });
  });
  button().addEventListener("click", () => {
    if (metro?.running) return stopMetronome();
    metro ??= new Metronome(sharedAudio(), (first) => button().animate([{ opacity: first ? 0.35 : 0.65 }, { opacity: 1 }], 160));
    metro.set(beat.bpm, beat.beats);
    metro.start();
    button().setAttribute("aria-pressed", "true");
  });
  $("pdf-tools-set").addEventListener("click", () => openPanel($("pdf-tools-panel").hidden));
  return setUpDrone(
    {
      instrument: $<HTMLSelectElement>("pdf-drone-instrument"),
      note: $<HTMLSelectElement>("pdf-drone-note"),
      octave: $<HTMLSelectElement>("pdf-drone-octave"),
      toggle: $<HTMLButtonElement>("pdf-drone"),
      status: $("pdf-drone-status"),
      shown: (note) => {
        $("pdf-drone-note-name").textContent = note;
        $("pdf-drone").setAttribute("aria-label", `Drone, ${note}`);
      },
    },
    () => +(store.get<string>("a4") ?? 440) || 440, // the standard tuning set in the Tuner
  );
}

/** Gets them ready for the PDF called `file`, silent, with the settings folded away. */
export function openPdfTools(file: string): void {
  drone ??= setUp();
  drone.refresh();
  name = file;
  beat = { bpm: DEFAULT_BPM, beats: 4, ...store.get<Record<string, Beat>>(SAVED)?.[file] };
  openPanel(false);
  show();
}

/** Silences both, when the PDF closes. */
export function closePdfTools(): void {
  drone?.stop();
  stopMetronome();
}
