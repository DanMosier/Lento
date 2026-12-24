/** The Tuner tab: live note and cents from the microphone, and a drone to play against in its own box. */
import { $, sharedAudio, store } from "../core/app";
import { setUpDrone } from "../core/drone-menu";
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
  drone.retune();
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

const drone = setUpDrone(
  {
    instrument: $<HTMLSelectElement>("drone-instrument"),
    note: $<HTMLSelectElement>("drone-note"),
    octave: $<HTMLSelectElement>("drone-octave"),
    toggle: $<HTMLButtonElement>("drone-toggle"),
    status: $("drone-status"),
    more: $("drone-more"),
  },
  a4,
);

/** Called when the user opens the tab: pick up a tuning change made in another tab. */
export function enterTuner(): void {
  const v = store.get<string>("a4");
  if (v) ui.a4.value = v;
  showReset();
  drone.refresh();
}

/** Called when the user leaves the tab: release the microphone and silence the drone. */
export function leaveTuner(): void {
  drone.stop();
  if (!tuner) return;
  tuner.stop();
  setListening(false);
  ui.readout.textContent = "Not listening";
  ui.panel.dataset.state = "idle";
}
