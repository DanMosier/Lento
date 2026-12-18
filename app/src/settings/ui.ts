/**
 * The Settings screen: options shared by the whole app. Each is a saved value other screens read when they open
 * (tuning "a4", headphone delay "avDelay", count-in length "countInBars", fermata and caesura lengths "holds", instrument sounds "sound", room sound "room", your own note-judging windows, and the
 * Google Drive library connection).
 */
import { $, sharedAudio, store } from "../core/app";
import { auth, clientId, findLibrary, library, libraryChanged, libraryFolder, saveConnection } from "../core/library/connection";
import { SOUND_CACHE } from "../core/sounds";
import { mb, midiOutName, midiSupported, removeSoundFont, saveSoundFont, setMidiOutName, soundFontInfo } from "../core/user-sounds";
import { roomOn } from "../core/room";
import { barsLabel, countInBars, saveCountInBars } from "../core/count-in";
import { holdSettings, saveHolds } from "../core/hold-settings";
import { fermataLabel, pauseLabel } from "../core/holds";
import { customPitch, customTiming, saveCustomPitch, saveCustomTiming } from "../core/tolerance";
import { timeLimit } from "../core/time-limit";
import { publishedVersion, reloadToNewest, VERSION, versionLabel } from "../core/version";
import { clearProblems, problems } from "../core/diag";
import { showAiSettings } from "./ai";
import { engineStatusChanged, showEngineSettings } from "./engines";
import "./fresh";
import "./rename";
import { showBatchDetails } from "./batch-details";
import { FEATURES, LOG_LINES, WHERE_LABEL, ago, lastPc, learningSummary, logTail, pcActivity, pcLanes, pcSummary, type LogLine } from "../core/pc";
import type { PcStatus } from "../core/library/model";

const ui = {
  folder: $<HTMLInputElement>("set-folder"),
  client: $<HTMLInputElement>("set-client"),
  connect: $<HTMLButtonElement>("set-connect"),
  signOut: $<HTMLButtonElement>("set-signout"),
  driveStatus: $("set-drive-status"),
  a4: $<HTMLInputElement>("set-a4"),
  delay: $<HTMLInputElement>("set-delay"),
  delayOut: $<HTMLOutputElement>("set-delay-out"),
  sound: $<HTMLSelectElement>("set-sound"),
  room: $<HTMLInputElement>("set-room"),
  clearSounds: $<HTMLButtonElement>("set-clear-sounds"),
  soundStatus: $("set-sound-status"),
  sfBox: $("set-sf-box"),
  sfFile: $<HTMLInputElement>("set-sf-file"),
  sfPick: $<HTMLButtonElement>("set-sf-pick"),
  sfRemove: $<HTMLButtonElement>("set-sf-remove"),
  sfStatus: $("set-sf-status"),
  midiBox: $("set-midi-box"),
  midiOut: $<HTMLSelectElement>("set-midi-out"),
  midiFind: $<HTMLButtonElement>("set-midi-find"),
  midiTest: $<HTMLButtonElement>("set-midi-test"),
  midiStatus: $("set-midi-status"),
  goodCents: $<HTMLInputElement>("set-good-cents"),
  okCents: $<HTMLInputElement>("set-ok-cents"),
  timingMs: $<HTMLInputElement>("set-timing-ms"),
  countIn: $<HTMLSelectElement>("set-count-in"),
  countInStatus: $("set-count-in-status"),
  fermata: $<HTMLSelectElement>("set-fermata"),
  caesura: $<HTMLSelectElement>("set-caesura"),
  holdsStatus: $("set-holds-status"),
  toleranceStatus: $("set-tolerance-status"),
  version: $("set-version"),
  checkUpdate: $<HTMLButtonElement>("set-check-update"),
  updateStatus: $("set-update-status"),
  problems: $("set-problems"),
  clearProblems: $<HTMLButtonElement>("set-clear-problems"),
  pc: $("set-pc"),
  pcName: $("set-pc-name"),
  pcText: $("set-pc-text"),
  pcBeat: $("set-pc-beat"),
  pcNow: $("set-pc-now"),
  pcLanes: $("set-pc-lanes"),
  logLane: $<HTMLSelectElement>("set-log-lane"),
  pcJob: $("set-pc-job"),
  pcBar: $<HTMLProgressElement>("set-pc-bar"),
  pcStall: $("set-pc-stall"),
  pcStallRestart: $<HTMLButtonElement>("set-pc-stall-restart"),
  pcWaiting: $("set-pc-waiting"),
  pcNext: $("set-pc-next"),
  pcBg: $("set-pc-bg"),
  pcCheck: $<HTMLButtonElement>("set-pc-check"),
  pcRestart: $<HTMLButtonElement>("set-pc-restart"),
  pcRebuild: $<HTMLButtonElement>("set-pc-rebuild"),
  pcAsked: $("set-pc-asked"),
  logOpen: $<HTMLAnchorElement>("set-log-open"),
  log: $("set-log"),
  logWhen: $("set-log-when"),
  logRefresh: $<HTMLButtonElement>("set-log-refresh"),
  where: $("set-where"),
  learn: $("set-learn"),
};

/** What runs where: one row per feature with its tags, built once. */
ui.where.replaceChildren(
  ...FEATURES.map((f) => {
    const li = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = f.name;
    const tags = f.needs.map((w) => Object.assign(document.createElement("small"), { className: `where where-${w}`, textContent: w === "pc" ? "Needs your PC" : WHERE_LABEL[w] }));
    const p = document.createElement("p");
    p.textContent = f.text;
    li.append(name, ...tags, p);
    return li;
  }),
);

let pcShown: PcStatus | null = null; // the status on screen, redrawn every second for the live heartbeat line

function showPcStatus(s: PcStatus | null): void {
  pcShown = s;
  const sum = pcSummary(s);
  ui.pc.dataset.state = sum.state;
  ui.pcName.textContent = sum.name || "No PC yet";
  if (ui.pcText.textContent !== sum.text) ui.pcText.textContent = sum.text; // the box is a live region: only real changes
  showBeat(sum.beat, sum.state === "busy" || sum.state === "late");
  showActivity(s);
  const learned = learningSummary(s?.homr_learning);
  if (ui.learn.textContent !== learned) ui.learn.textContent = learned; // redrawn every second with the heartbeat
  ui.learn.hidden = !learned;
}

const setText = (el: HTMLElement, t: string): void => {
  if (el.textContent !== t) el.textContent = t; // redrawn every second: only real changes touch the page
};

/** "What your PC is doing": the job now, its progress, a hint when it looks stuck, and what's waiting. */
function showActivity(s: PcStatus | null): void {
  const a = pcActivity(s);
  ui.pcNow.hidden = !a;
  if (!a) return;
  setText(ui.pcJob, a.now);
  ui.pcBar.hidden = !a.bar;
  if (a.bar && ui.pcBar.value !== a.bar[0] / (a.bar[1] || 1)) ui.pcBar.value = a.bar[0] / (a.bar[1] || 1);
  ui.pcStall.hidden = !a.stalled;
  setText(ui.pcStall.firstElementChild as HTMLElement, a.stalled ?? "");
  showLanes(s);
  setText(ui.pcWaiting, a.waiting);
  setText(ui.pcNext, a.next);
  setText(ui.pcBg, a.background);
}

/** One line per lane (conversions, importing, editing data, housekeeping), redrawn only when a line changes. */
function showLanes(s: PcStatus | null): void {
  const lines = pcLanes(s);
  ui.pcLanes.hidden = !lines.length;
  ui.logLane.hidden = !lines.length && !ui.logLane.value;
  const key = JSON.stringify(lines);
  if (ui.pcLanes.dataset.key === key) return;
  ui.pcLanes.dataset.key = key;
  ui.pcLanes.replaceChildren(...lines.map((l) => {
    const li = document.createElement("li");
    li.dataset.state = l.state;
    const span = document.createElement("span");
    span.append(Object.assign(document.createElement("b"), { textContent: `${l.label}:` }), l.what);
    li.append(span);
    return li;
  }));
}

/**
 * The live heartbeat: under the PC's name, and as the last line of the log box ("● Ready, waiting for work · last
 * check 4 s ago"). The watcher renews it every 10 s while idle; this device fetches it every 10 s while Settings is
 * open and counts the seconds up in between.
 */
function showBeat(beat: string | undefined, busy: boolean): void {
  ui.pcBeat.hidden = !beat;
  if (beat && ui.pcBeat.textContent !== beat) ui.pcBeat.textContent = beat;
  let live = ui.log.querySelector<HTMLLIElement>("li.live");
  if (!beat || ui.log.querySelector("li.empty")) return live?.remove();
  if (!live) {
    live = document.createElement("li");
    live.setAttribute("aria-hidden", "true"); // counts every second: kept out of screen readers' way
    const pinned = ui.log.scrollHeight - ui.log.scrollTop - ui.log.clientHeight < 24;
    ui.log.append(live);
    if (pinned) ui.log.scrollTop = ui.log.scrollHeight;
  }
  live.className = busy ? "live busy" : "live";
  if (live.textContent !== beat) live.textContent = beat;
}

const BEAT_FETCH_MS = 10_000;
let beatTimer = 0;
let beatFetched = 0;
/** While Settings is on screen: redraw the heartbeat each second and fetch _status.json again every 10 s. */
function startBeat(): void {
  if (beatTimer) return;
  beatFetched = Date.now();
  beatTimer = window.setInterval(() => {
    if ($("view-settings").hidden) {
      clearInterval(beatTimer);
      beatTimer = 0;
      return;
    }
    if (document.hidden) return;
    showPcStatus(pcShown);
    if (Date.now() - beatFetched >= BEAT_FETCH_MS) {
      beatFetched = Date.now();
      void checkPc(false);
    }
  }, 1000);
}

let pcChecking = false;
const RECHECK_MS = 4000;
const CHECK_LIMIT_MS = 25_000; // a Drive read (or a Google sign-in window) that never answers gives up after this
/**
 * Reads requests/_status.json from Drive, past any cache. Quietly skipped when not signed in, unless asked from the
 * button. From the button, a PC that doesn't look on is checked once more a few seconds later: Google Drive on the PC
 * may just be finishing an upload.
 */
async function checkPc(fromClick: boolean): Promise<void> {
  const lib = library();
  if (!lib) {
    ui.pc.dataset.state = "none";
    ui.pcName.textContent = "No PC yet";
    ui.pcText.textContent = "Connect your Google Drive library above first: your PC reports itself there.";
    ui.pcNow.hidden = true;
    return;
  }
  if (pcChecking || (!fromClick && !auth.signedIn)) return;
  pcChecking = true;
  if (fromClick) {
    ui.pcCheck.disabled = true; // not for the quiet fetch every 10 s, or the button would flicker
    ui.pcCheck.textContent = "Checking…";
  }
  try {
    const read = () => timeLimit(lib.pcStatus(), CHECK_LIMIT_MS, "no answer from Google Drive");
    let s = await read();
    if (fromClick && s && pcSummary(s).state !== "on" && pcSummary(s).state !== "busy") {
      showPcStatus(s);
      await new Promise((r) => setTimeout(r, RECHECK_MS));
      s = await read();
    }
    lastPc.save(s);
    showPcStatus(s);
    engineStatusChanged();
  } catch {
    if (fromClick) {
      ui.pc.dataset.state = "none";
      ui.pcText.textContent = "Couldn't check on your PC: Google Drive didn't answer (offline, or not signed in). Press Check now to try again.";
    }
  } finally {
    pcChecking = false;
    ui.pcCheck.disabled = false;
    ui.pcCheck.textContent = "Check now";
  }
}
ui.pcCheck.addEventListener("click", () => {
  void checkPc(true);
  void loadLog(true);
});

ui.pcRestart.addEventListener("click", async () => {
  const lib = library();
  if (!lib) return say(ui.pcAsked, "Connect your Google Drive library above first.");
  ui.pcRestart.disabled = true;
  try {
    await lib.askPcRestart();
    say(ui.pcAsked, "Asked. Your PC restarts its watcher within a minute of Google Drive bringing the request over, then reports in. If the PC is off or the watcher isn't running at all, nothing happens: see “PC looks off?” below.");
  } catch {
    say(ui.pcAsked, "Couldn't send the request (offline, or not signed in to Google Drive).");
  } finally {
    ui.pcRestart.disabled = false;
  }
});

ui.pcStallRestart.addEventListener("click", () => ui.pcRestart.click()); // the same request, right by the hint

ui.pcRebuild.addEventListener("click", async () => {
  const lib = library();
  if (!lib) return say(ui.pcAsked, "Connect your Google Drive library above first.");
  ui.pcRebuild.disabled = true;
  try {
    await lib.askRebuild();
    say(ui.pcAsked, "Asked. Your PC rebuilds the library within seconds of Google Drive bringing the request over, even mid-conversion; the Library tab picks it up on its next Refresh (or use Rebuild now there, which waits for it).");
  } catch {
    say(ui.pcAsked, "Couldn't send the request (offline, or not signed in to Google Drive).");
  } finally {
    ui.pcRebuild.disabled = false;
  }
});

function logNote(text: string): void {
  ui.log.replaceChildren(Object.assign(document.createElement("li"), { className: "empty", textContent: text }));
}

let logLoading = false;
/**
 * Fetches the end of requests/_watch.log (a few tens of KB at most) and shows its last 200 lines in the small box,
 * scrolled to the newest. Only runs while Settings is open, and quietly skipped when not signed in unless asked.
 */
async function loadLog(fromClick: boolean): Promise<void> {
  const lib = library();
  if (!lib) return logNote("Connect your Google Drive library above to see your PC's log.");
  if (logLoading || (!fromClick && !auth.signedIn)) return;
  logLoading = true;
  ui.logRefresh.disabled = true;
  ui.logWhen.textContent = "Loading…";
  try {
    const got = await timeLimit(lib.watchLog(), CHECK_LIMIT_MS, "no answer from Google Drive");
    if (!got) {
      ui.logOpen.hidden = true;
      ui.logWhen.textContent = "";
      return logNote("No log yet. Your PC writes one once its watcher has been installed and started.");
    }
    if (got.link) ui.logOpen.href = got.link;
    ui.logOpen.hidden = !got.link;
    logLines = logTail(got.text, LOG_LINES * 4, got.cut); // four lanes write it: enough left for one lane's 200
    ui.logWhen.textContent = got.modifiedTime ? `last written ${ago(got.modifiedTime)}` : "";
    if (logLines.some((l) => l.lane)) ui.logLane.hidden = false;
    drawLog();
  } catch {
    ui.logWhen.textContent = "";
    if (fromClick || !ui.log.childElementCount) logNote("Couldn't fetch the log (offline, or not signed in to Google Drive).");
  } finally {
    logLoading = false;
    ui.logRefresh.disabled = false;
  }
}
ui.logRefresh.addEventListener("click", () => void loadLog(true));
ui.logLane.addEventListener("change", () => drawLog());

let logLines: LogLine[] = []; // the log as last fetched, so choosing a lane needs no new fetch

/** The log box: the last 200 lines, of one lane when one is chosen, newest at the bottom. */
function drawLog(): void {
  const lane = ui.logLane.value;
  // the launcher's own lines (restarts, a lane that stopped) show with every lane
  const lines = (lane ? logLines.filter((l) => l.lane === lane || !l.lane) : logLines).slice(-LOG_LINES);
  if (!lines.length) return logNote(lane ? `No lines from ${lane} in the last part of the log.` : "The log is empty.");
  const frag = document.createDocumentFragment();
  let day = "";
  for (const l of lines) {
    const d = l.time.slice(0, 10);
    if (d && d !== day) {
      frag.append(Object.assign(document.createElement("li"), { className: "day", textContent: new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) }));
      day = d;
    }
    const li = document.createElement("li");
    if (l.problem) li.className = "problem";
    if (l.time) li.append(Object.assign(document.createElement("time"), { dateTime: l.time.replace(" ", "T"), textContent: l.time.slice(11) }));
    if (l.lane && !lane) li.append(Object.assign(document.createElement("span"), { className: "lane", textContent: l.lane }));
    li.append(l.text);
    frag.append(li);
  }
  ui.log.replaceChildren(frag);
  showPcStatus(pcShown); // the live heartbeat line goes back at the bottom
  ui.log.scrollTop = ui.log.scrollHeight;
}

function showProblems(): void {
  const list = problems().reverse();
  ui.problems.replaceChildren(
    ...list.map((p) => {
      const li = document.createElement("li");
      const when = new Date(p.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
      li.textContent = p.text;
      const small = document.createElement("small");
      small.textContent = `${when} · version ${p.version}`;
      li.append(small);
      return li;
    }),
  );
  if (!list.length) ui.problems.replaceChildren(Object.assign(document.createElement("li"), { textContent: "Nothing so far." }));
  ui.clearProblems.hidden = !list.length;
}

ui.version.textContent = versionLabel();
ui.checkUpdate.addEventListener("click", async () => {
  ui.checkUpdate.disabled = true;
  say(ui.updateStatus, "Checking…");
  const v = await publishedVersion();
  ui.checkUpdate.disabled = false;
  if (!v) return say(ui.updateStatus, "Couldn't check (offline?).", "error");
  if (v.commit === VERSION.commit) return say(ui.updateStatus, "This is the newest version.");
  say(ui.updateStatus, `Version ${versionLabel(v)} is out. Reloading…`);
  void reloadToNewest();
});
ui.clearProblems.addEventListener("click", () => {
  clearProblems();
  showProblems();
});

function say(el: HTMLElement, text: string, kind: "info" | "error" = "info"): void {
  el.textContent = text;
  el.dataset.kind = kind;
}

ui.connect.addEventListener("click", async () => {
  saveConnection(ui.folder.value, ui.client.value);
  if (!ui.folder.value.trim()) {
    // no link given: sign in and look for the library in Drive
    ui.connect.disabled = true;
    say(ui.driveStatus, "Looking for your library in Google Drive…");
    try {
      if (!(await findLibrary())) {
        ui.connect.disabled = false;
        return say(ui.driveStatus, "Couldn't find a library (a folder with library.json) in your Drive. Paste the folder's link above.", "error");
      }
      ui.folder.value = libraryFolder();
    } catch (e) {
      ui.connect.disabled = false;
      return say(ui.driveStatus, (e as Error).message, "error");
    }
  }
  const lib = library();
  if (!lib) return say(ui.driveStatus, "That doesn't look like a Google Drive folder link.", "error");
  ui.connect.disabled = true;
  say(ui.driveStatus, "Connecting…");
  try {
    const index = await lib.loadIndex();
    say(ui.driveStatus, `Connected: ${index.pieces.length} pieces in the library.`);
    libraryChanged();
    void checkPc(false);
    void loadLog(false);
  } catch (e) {
    say(ui.driveStatus, (e as Error).message, "error");
  } finally {
    ui.connect.disabled = false;
    ui.signOut.hidden = !(auth.signedIn || auth.remembered);
  }
});
ui.signOut.addEventListener("click", () => {
  auth.signOut();
  ui.signOut.hidden = true;
  say(ui.driveStatus, "Signed out. Scores saved on this device still open offline.");
});

ui.a4.addEventListener("change", () => {
  const v = Math.max(415, Math.min(466, Math.round(+ui.a4.value || 440)));
  ui.a4.value = String(v);
  store.set("a4", String(v));
});

function showDelay(): void {
  const v = +ui.delay.value;
  ui.delayOut.value = v === 0 ? "off" : `${v > 0 ? "+" : ""}${v} ms`;
}
ui.delay.addEventListener("input", () => {
  showDelay();
  store.set("avDelay", +ui.delay.value);
});

function showTolerance(): void {
  const p = customPitch();
  ui.goodCents.value = String(p.good);
  ui.okCents.value = String(p.ok);
  ui.okCents.min = String(p.good + 1);
  ui.timingMs.value = String(customTiming());
}
for (const input of [ui.goodCents, ui.okCents])
  input.addEventListener("change", () => {
    const p = saveCustomPitch({ good: +ui.goodCents.value, ok: +ui.okCents.value });
    showTolerance();
    say(ui.toleranceStatus, `Practice now judges pitch as in tune within ±${p.good} cents and slightly off within ±${p.ok}.`);
  });
ui.timingMs.addEventListener("change", () => {
  const ms = saveCustomTiming(+ui.timingMs.value);
  showTolerance();
  say(ui.toleranceStatus, `Practice now flags notes more than ${ms} ms early or late.`);
});

ui.countIn.addEventListener("change", () => {
  const bars = saveCountInBars(ui.countIn.value);
  ui.countIn.value = String(bars);
  say(ui.countInStatus, `Practice now counts in ${barsLabel(bars)}.`);
});

for (const input of [ui.fermata, ui.caesura])
  input.addEventListener("change", () => {
    const h = saveHolds({ fermata: +ui.fermata.value, caesura: +ui.caesura.value });
    showHolds();
    say(ui.holdsStatus, `Fermatas are now ${fermataLabel(h.fermata)}; caesuras get ${pauseLabel(h.caesura)}.`);
  });

function showHolds(): void {
  const h = holdSettings();
  ui.fermata.value = String(h.fermata);
  ui.caesura.value = String(h.caesura);
}

ui.sound.addEventListener("change", () => {
  store.set("sound", ui.sound.value);
  showOwnSound();
});

/** Shows the SoundFont or MIDI options under the menu when one of them is chosen. */
function showOwnSound(): void {
  ui.sfBox.hidden = ui.sound.value !== "soundfont";
  ui.midiBox.hidden = ui.sound.value !== "midi";
  if (!ui.sfBox.hidden) showSoundFont();
  if (!ui.midiBox.hidden) showMidi();
}

function showSoundFont(): void {
  const info = soundFontInfo();
  ui.sfRemove.hidden = !info;
  ui.sfPick.textContent = info ? "Choose a different SoundFont…" : "Choose a SoundFont…";
  if (!ui.sfStatus.textContent || ui.sfStatus.dataset.kind !== "error")
    say(ui.sfStatus, info ? `Using ${info.name} (${mb(info.bytes)}).` : "No SoundFont chosen yet: playback uses the synth until you pick one.");
}

ui.sfPick.addEventListener("click", () => ui.sfFile.click());
ui.sfFile.addEventListener("change", async () => {
  const file = ui.sfFile.files?.[0];
  ui.sfFile.value = "";
  if (!file) return;
  ui.sfPick.disabled = true;
  say(ui.sfStatus, `Saving ${file.name}…`);
  try {
    const info = await saveSoundFont(file);
    say(ui.sfStatus, `Using ${info.name} (${mb(info.bytes)}). It loads the next time you press Play.`);
  } catch (e) {
    const full = e instanceof DOMException && e.name === "QuotaExceededError";
    say(ui.sfStatus, full ? "There isn't enough free space on this device for that file. Try a smaller (.sf3) one." : (e as Error).message, "error");
  } finally {
    ui.sfPick.disabled = false;
    ui.sfRemove.hidden = !soundFontInfo();
  }
});
ui.sfRemove.addEventListener("click", async () => {
  await removeSoundFont();
  say(ui.sfStatus, "SoundFont removed. Playback uses the synth until you pick another.");
  showSoundFont();
});

function showMidi(): void {
  ui.midiFind.disabled = ui.midiTest.disabled = !midiSupported();
  if (!midiSupported()) say(ui.midiStatus, "This browser can't send MIDI. Open Lento in Chrome or Edge to use this.", "error");
  else if (ui.midiOut.options.length <= 1 && !ui.midiOut.value) {
    const name = midiOutName();
    if (name) ui.midiOut.replaceChildren(new Option(name, name, true, true));
  }
}

async function findMidi(): Promise<void> {
  ui.midiFind.disabled = true;
  say(ui.midiStatus, "Looking for MIDI outputs…");
  try {
    const { midiOutputs } = await import("../core/midi-out");
    const outs = await midiOutputs();
    const saved = midiOutName();
    ui.midiOut.replaceChildren(...outs.map((o) => new Option(o.name ?? "MIDI output", o.name ?? "", false, o.name === saved)));
    if (!outs.length) {
      ui.midiOut.replaceChildren(new Option("No MIDI outputs found", ""));
      say(ui.midiStatus, "No MIDI outputs found. Start loopMIDI (or plug in your MIDI device) and press Find again.", "error");
    } else {
      if (!outs.some((o) => o.name === saved)) setMidiOutName(ui.midiOut.value);
      say(ui.midiStatus, `Found ${outs.length} MIDI output${outs.length > 1 ? "s" : ""}. Notes go to ${ui.midiOut.value}.`);
    }
  } catch {
    say(ui.midiStatus, "MIDI access was blocked. Allow MIDI for this site in the browser's site settings, then press Find again.", "error");
  } finally {
    ui.midiFind.disabled = false;
  }
}
ui.midiFind.addEventListener("click", () => void findMidi());
ui.midiOut.addEventListener("change", () => {
  setMidiOutName(ui.midiOut.value);
  say(ui.midiStatus, `Notes go to ${ui.midiOut.value}.`);
});
ui.midiTest.addEventListener("click", async () => {
  try {
    const { midiOutVoice } = await import("../core/midi-out");
    const voice = await midiOutVoice(sharedAudio(), midiOutName());
    if (!voice) return say(ui.midiStatus, "No MIDI output to test. Press Find MIDI outputs first.", "error");
    voice.test();
    say(ui.midiStatus, `Sent a middle C to ${voice.port.name}. If you heard nothing, check that your plugin host is listening to it.`);
  } catch {
    say(ui.midiStatus, "MIDI access was blocked. Allow MIDI for this site in the browser's site settings.", "error");
  }
});
ui.room.addEventListener("change", () => store.set("room", ui.room.checked));
ui.clearSounds.addEventListener("click", async () => {
  try {
    await caches.delete(SOUND_CACHE);
    say(ui.soundStatus, "Downloaded sounds removed. They download again the next time a score needs them.");
  } catch {
    say(ui.soundStatus, "Nothing to remove.");
  }
});

/** Called when the screen opens: show the current values (another screen may have changed them). */
export function enterSettings(): void {
  ui.folder.value = libraryFolder();
  ui.client.value = clientId();
  ui.signOut.hidden = !(auth.signedIn || auth.remembered);
  ui.a4.value = store.get<string>("a4") ?? "440";
  ui.delay.value = String(store.get<number>("avDelay") ?? 0);
  showDelay();
  ui.sound.value = store.get<string>("sound") ?? "auto";
  showOwnSound();
  ui.room.checked = roomOn();
  ui.countIn.value = String(countInBars());
  showHolds();
  showTolerance();
  showProblems();
  showAiSettings();
  showEngineSettings();
  showBatchDetails();
  const seen = lastPc.get();
  if (seen) showPcStatus(seen.status);
  void checkPc(false);
  void loadLog(false);
  startBeat();
  if (!ui.driveStatus.textContent) say(ui.driveStatus, library() ? "A library folder is set." : "No library folder yet.");
}
