/** The Practice tab: slowed playback, loops, metronome, recording and note-by-note feedback. */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { movementAt, shortRange } from "../core/movements";
import { $, sharedAudio, store, takeOpenScore } from "../core/app";
import { formatTime, openYouTube, parseYouTube, type YouTubeLink } from "../core/library/youtube";
import { timed } from "../core/perf";
import { LiveMic, type MicFrame } from "../core/live-pitch";
import { defaultPart, listParts, midiName, parseScore, partXml, quickPartList, scoreText, withoutCheckMarks, type Score } from "../core/score";
import { customPitch, customTiming } from "../core/tolerance";
import { barsLabel, countInBars } from "../core/count-in";
import { holdAwake, keepScreenOn, releaseAwake, setKeepScreenOn, watchAwake } from "../core/keep-awake";
import { holdSettings } from "../core/hold-settings";
import { logPractice, logWriter, measuresText, pauseLog, quoted, takeLines } from "../core/practice-log";
import { choiceLabel, cleanChoice, heardOthers, partGain, pickParts, sameLayout, type PartChoice } from "./parts";
import { analyze, DEFAULT_SETTINGS, PITCH_WINDOWS, TIMING_WINDOWS, type Analysis, type NoteResult, type Strictness } from "./analyze";
import { type PitchTrack } from "./pitch";
import { trackPitchAsync } from "./pitch-async";
import { roomOut } from "../core/room";
import { SoundBank } from "../core/sounds";
import { partInstrument, Player } from "../core/player";
import { reportedDelay, TapTest } from "./latency";
import { checkDynamics, overloaded, recordingNotes } from "./dynamics";
import { dynamicsSection } from "./dynamics-view";
import { decodeFile, encodeWav, Recorder, toAnalysisRate } from "./recorder";
import { coloredScore, COLORS, describe, LABELS, problemSpots, summarize, worstPerNote, type Spot } from "./report";
import { aiPanel } from "./ai-panel";
import { celloWhere, stepName, WaitJudge, waitSteps } from "./wait";
import { clearNote, emptyMarks, marksIn, newer, parseMarks, toggleMark, type MarkKind, type MarkSet } from "./marks";
import { colorNotes, drawMarks, nearestNote, notePlaces, type NotePlace } from "./marks-view";
import { library } from "../core/library/connection";
import { openPieceFolder } from "../core/library/library";
import { bpmLimits, scaleTempos, speedFor } from "../core/tempo";
import { DEFAULT_TRAINER, judgePass, passDetails, scoreFormula, SpeedTrainer, unheardPass, type PassSummary, type TrainerConfig } from "./trainer";
import { setUpTrainerCard } from "./trainer-card";
import { pageLayout, parseScoreSize, phoneScreen, SCORE_SIZES } from "./layout";
import { setUpFocus } from "./focus";
import { setUpFloatPlay } from "./float-play";
import { guardRenderer, skippedNote } from "../core/osmd-safety";
import { beatAt, beatPlaces, measureAt, tapPlay, type BeatPlace, type TapPlay } from "../core/tap";
import { hasJumps, hasRepeats, inPlayedOrder, repeatOrder, type PlayedScore } from "../core/repeats";
import { openBeta } from "../core/beta";
import { openPlayLive } from "../core/play-live";
import { droneOn, isExercise, KeyDrone, keyNotes, setDroneOn, type KeyNote } from "./key-drone";
import { NextBars, nextBarsOn, setNextBarsOn } from "./next-bars";
import { drawBrackets } from "./range-brackets";
import { applyView, CLEF_LABELS, cleanView, isPlain, MAX_TRANSPOSE, PLAIN_VIEW, transposeLabel, type ClefChoice, type ScoreView } from "./view";

const ui = {
  scoreFile: $<HTMLInputElement>("score-file"),
  partsBtn: $<HTMLButtonElement>("parts-btn"),
  marksBtn: $<HTMLButtonElement>("marks-btn"),
  title: $("title"),
  controls: $("controls"),
  tempo: $<HTMLInputElement>("tempo"),
  tempoOut: $<HTMLOutputElement>("tempo-out"),
  tempoSlower: $<HTMLButtonElement>("tempo-slower"),
  tempoFaster: $<HTMLButtonElement>("tempo-faster"),
  tempoSave: $<HTMLButtonElement>("tempo-save"),
  movement: $<HTMLSelectElement>("movement"),
  from: $<HTMLSelectElement>("from"),
  to: $<HTMLSelectElement>("to"),
  loop: $<HTMLInputElement>("loop"),
  repeats: $<HTMLInputElement>("repeats"),
  repeatsLabel: $("repeats-label"),
  countIn: $<HTMLInputElement>("count-in"),
  countInBars: $("count-in-bars"),
  click: $<HTMLSelectElement>("click"),
  accomp: $<HTMLInputElement>("accomp"),
  tapPlay: $<HTMLInputElement>("tap-play"),
  accompLabel: $("accomp-label"),
  keyDrone: $<HTMLInputElement>("key-drone"),
  keyDroneLabel: $("key-drone-label"),
  keyDroneText: $("key-drone-text"),
  play: $<HTMLButtonElement>("play"),
  record: $<HTMLButtonElement>("record"),
  wait: $<HTMLButtonElement>("wait"),
  audioFile: $<HTMLInputElement>("audio-file"),
  a4: $<HTMLInputElement>("a4"),
  pitchStrict: $<HTMLSelectElement>("pitch-strict"),
  timingStrict: $<HTMLSelectElement>("timing-strict"),
  transpose: $<HTMLSelectElement>("transpose"),
  clef: $<HTMLSelectElement>("clef"),
  playWhileRecording: $<HTMLInputElement>("play-while-recording"),
  delay: $<HTMLInputElement>("av-delay"),
  delayOut: $<HTMLOutputElement>("av-delay-out"),
  status: $("status"),
  welcome: $("welcome"),
  feedback: $("feedback"),
  sheet: $("sheet"),
  view: $("view-practice"),
  focusBtn: $<HTMLButtonElement>("focus-btn"),
  betaBtn: $<HTMLButtonElement>("beta-btn"),
  liveBtn: $<HTMLButtonElement>("live-open-btn"),
  driveBtn: $<HTMLButtonElement>("drive-btn"),
  ytBtn: $<HTMLButtonElement>("yt-btn"),
  scoreSize: $<HTMLSelectElement>("score-size"),
  fitBtn: $<HTMLButtonElement>("fit-btn"),
  miniFit: $<HTMLButtonElement>("mini-fit"),
  loading: $("loading"),
  loadingText: $("loading-text"),
};

let xml = "";
let plainXml = ""; // the chosen parts only, as drawn
let fullDoc: Document | null = null; // the whole file, parsed once and reused when parts change
let choice: PartChoice | null = null;
const accompParts = new Map<string, Score>(); // the other heard parts, by id, each parsed the first time it plays
let fileName = "";
let pieceId: string | null = null; // the library piece the score came from, if any
/** Whether the open score is one of the example pieces that ship with the app: read-only, never saved anywhere. */
let fromExample = false;
/**
 * The name a score's settings on this device are kept under (parts, transpose and clef, marks, best tempos). An
 * example piece's are kept apart, so a library score with the same file name never shares them.
 */
const prefName = (name: string, example = fromExample): string => (example ? `example:${name}` : name);
let liveVideo: YouTubeLink | null = null; // that piece's YouTube recording, for "Hear it live"
let liveLink: string | undefined;
let view: ScoreView = PLAIN_VIEW; // transposition and clef, saved per score
let score: Score | null = null;
let pdfOf: (() => Promise<ArrayBuffer>) | undefined; // gets the open score's PDF, for the beta practice screen
let ctx: AudioContext | null = null;
let player: Player | null = null;
let sounds: SoundBank | null = null;
let recorder: Recorder | null = null;
let keyDrone: KeyDrone | null = null;
let exerciseKeys: KeyNote[] = []; // the open exercise's keys; none for any other score
let take: Float32Array | null = null; // last recording, at the analysis rate
let track: { take: Float32Array; a4: number; pitch: PitchTrack } | null = null; // its pitch, kept so re-checks are instant
let analysis: Analysis | null = null;
const LOG_SCREEN = "Practice"; // this screen's name in the practice log
let takeId = ""; // the last recording's entry in the practice log: checking it again replaces the entry
let takeKind = "";
let takeNotes: string[] = []; // what can make the take's loudness wrong
let showingColors = false;
// The score renderer is most of the app's code, so it loads only when needed (or once the app is idle).
let osmd: OpenSheetMusicDisplay | null = null;
let osmdLoading: Promise<OpenSheetMusicDisplay> | null = null;
function sheetRenderer(): Promise<OpenSheetMusicDisplay> {
  osmdLoading ??= import("opensheetmusicdisplay").then((m) => {
    guardRenderer(m as unknown as Record<string, unknown>);
    return (osmd = new m.OpenSheetMusicDisplay(ui.sheet, { autoResize: false, backend: "svg", drawTitle: true, drawPartNames: true, followCursor: true }));
  });
  return osmdLoading;
}

function status(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function audio(): AudioContext {
  if (!ctx) {
    ctx = sharedAudio();
    sounds = new SoundBank(ctx);
    player = new Player(ctx, roomOut(ctx), sounds);
    player.onEnd = () => {
      stopPlayback();
      if (trainer && !trainer.cfg.listen) playedPass();
    };
    recorder = new Recorder(ctx);
  }
  return ctx;
}

function writtenTempo(): number {
  if (!score) return 90;
  const start = score.measureStarts[+ui.from.value] ?? 0;
  return [...score.tempos].reverse().find((t) => t[0] <= start)?.[1] ?? score.tempos[0][1];
}

/**
 * How fast it plays, as a share of the written tempo (1: as written), so tempo changes in the piece keep their
 * proportions. The box shows it, and takes it, as beats a minute where the chosen measures start.
 */
let speed = 1;
const speedPct = (): number => Math.round(speed * 100);
const shownBpm = (): number => Math.round(writtenTempo() * speed);

function showTempo(): void {
  const written = writtenTempo();
  const { min, max } = bpmLimits(written);
  const bpm = shownBpm();
  ui.tempo.min = String(min);
  ui.tempo.max = String(max);
  ui.tempo.value = String(bpm);
  ui.tempoOut.textContent = speed === 1 ? "as written" : `${speedPct()}% of ${Math.round(written)}`;
  ui.tempoSlower.disabled = bpm <= min;
  ui.tempoFaster.disabled = bpm >= max;
  ui.tempoSave.disabled = !score || speed === 1 || savingTempo;
}

function setSpeed(to: number): void {
  speed = to;
  showTempo();
  scoreFocus.refresh();
}

/** Takes the tempo in the box, `step` beats a minute faster or slower. Anything that isn't a number puts the last one back. */
function takeTempo(step = 0): void {
  setSpeed(speedFor((+ui.tempo.value || shownBpm()) + step, writtenTempo()) ?? speed);
}

/** The pitch and timing windows chosen: a preset, or "Custom" for the ones set in Settings. */
function windows(): { goodCents: number; okCents: number; timingMs: number } {
  const p = ui.pitchStrict.value === "custom" ? customPitch() : null;
  const [good, ok] = p ? [p.good, p.ok] : (PITCH_WINDOWS[ui.pitchStrict.value as Strictness] ?? PITCH_WINDOWS.standard);
  const timingMs = ui.timingStrict.value === "custom" ? customTiming() : (TIMING_WINDOWS[ui.timingStrict.value as Strictness] ?? TIMING_WINDOWS.standard);
  return { goodCents: good, okCents: ok, timingMs };
}

/** Shows the custom windows' current values in the Pitch and Timing menus. */
function labelCustom(): void {
  const p = customPitch();
  ui.pitchStrict.querySelector<HTMLOptionElement>('option[value="custom"]')!.textContent = `Custom (±${p.good} cents)`;
  ui.timingStrict.querySelector<HTMLOptionElement>('option[value="custom"]')!.textContent = `Custom (±${customTiming()} ms)`;
}

function settings() {
  return {
    ...DEFAULT_SETTINGS,
    a4: +ui.a4.value || 440,
    ...windows(),
    measures: [score!.measures[+ui.from.value], score!.measures[+ui.to.value]] as [string, string],
    strict: false,
  };
}

// ---- fitting the score to the screen ----

let drawnWidth = 0; // the score area's width when the score was last laid out
let rendering = false; // a score is being loaded and drawn; it measures the width itself
let layoutMs = 0; // how long the last layout took on this device

/** Sizes the page for the score area's width (smaller notes and margins on a phone) before a layout. */
function fitPage(sheet: OpenSheetMusicDisplay): void {
  drawnWidth = ui.sheet.clientWidth;
  const l = pageLayout(drawnWidth, parseScoreSize(ui.scoreSize.value), choice?.shown.length ?? 1, phoneScreen());
  sheet.Zoom = l.zoom;
  sheet.EngravingRules.PageLeftMargin = sheet.EngravingRules.PageRightMargin = l.margin;
  sheet.EngravingRules.RenderPartNames = l.partNames;
}

/** Runs one layout of the score and remembers how long it took. */
function layOut(sheet: OpenSheetMusicDisplay, name: string): void {
  const t = performance.now();
  timed(name, () => sheet.render());
  sheet.EngravingRules.CursorIgnoreRepetitions = true; // the cursor goes where playback says (see core/repeats), never back by itself
  sheet.cursor.SkipInvisibleNotes = false; // some files hide the rest in an empty bar: the cursor waits there, not on the next note
  layoutMs = performance.now() - t;
  showFitOffer();
}

/**
 * Drawing a score holds the page (seconds for a long one, longer on a phone), so a loading panel covers the screen
 * first: buttons that don't answer then look busy, not broken. Its spinner is a CSS animation, which keeps turning
 * while the page is held.
 */
async function withLoading<T>(text: string, fn: () => Promise<T> | T): Promise<T> {
  ui.loadingText.textContent = text;
  ui.loading.hidden = false;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let the panel show first
  try {
    return await fn();
  } finally {
    ui.loading.hidden = true;
  }
}

async function render(text: string, label = "Loading score…"): Promise<void> {
  return withLoading(label, () => renderNow(text));
}

async function renderNow(text: string): Promise<void> {
  ui.sheet.hidden = false; // OSMD measures the container, so it must be visible first
  rendering = true;
  try {
    const sheet = await sheetRenderer();
    await timed("render-score", async () => {
      await timed("load-sheet", () => sheet.load(text));
      fitPage(sheet);
      layOut(sheet, "draw-sheet");
    });
  } finally {
    rendering = false;
  }
  clearPause(); // the score was drawn again, so the cursor is back at the start
  drawScoreMarks();
  showRange();
}

/** Lays the loaded score out again (after the width or the size setting changed), keeping the scroll position. */
function relayout(): void {
  if (rendering || !osmd || !score || ui.sheet.hidden || ui.sheet.clientWidth <= 0 || !osmd.IsReadyToRender()) return;
  const at = window.scrollY / Math.max(1, document.body.scrollHeight);
  fitPage(osmd);
  layOut(osmd, "relayout-score");
  window.scrollTo({ top: document.body.scrollHeight * at, behavior: "instant" });
  clearPause();
  drawScoreMarks();
  showRange();
}

/** Is the user playing, recording, in wait mode or training? A new layout then waits until they stop. */
const busy = (): boolean => !!player?.playing || !!recorder?.recording || waiting() || training();
const widthChanged = (): boolean =>
  !!score && !ui.sheet.hidden && ui.sheet.clientWidth > 0 && Math.abs(ui.sheet.clientWidth - drawnWidth) >= 2;

/**
 * Laying out a long score again holds the page for seconds on a phone (every tap waits), so it is never done
 * behind the user's back. A score that lays out quickly is refitted by itself once the width has settled (turning
 * the phone or full screen can resize the page several times) and the user isn't playing, recording, waiting or
 * training. A slower one keeps its layout (centred, or scrolling sideways) and a "Fit to screen" button appears, so
 * the pause comes only when the user asks for it.
 */
const AUTO_FIT_MS = 600;
let fitTimer = 0;
function scheduleFit(delay = 700): void {
  clearTimeout(fitTimer);
  showFitOffer();
  if (!widthChanged() || document.hidden || layoutMs > AUTO_FIT_MS) return;
  fitTimer = window.setTimeout(() => {
    if (!widthChanged() || document.hidden) return;
    if (busy() || rendering) return scheduleFit(1000);
    void refit();
  }, delay);
}

function showFitOffer(): void {
  const offer = widthChanged() && layoutMs > AUTO_FIT_MS;
  ui.fitBtn.hidden = ui.miniFit.hidden = !offer;
}

async function refit(): Promise<void> {
  const before = ui.status.textContent ?? "";
  const kind = (ui.status.dataset.kind as "info" | "error") ?? "info";
  const secs = Math.round(layoutMs / 1000);
  await withLoading(secs >= 2 ? `Fitting the score to the screen (about ${secs} seconds)…` : "Fitting the score to the screen…", () => {
    if (widthChanged() && !document.hidden) relayout();
  });
  status(before, kind);
  showFitOffer();
}

for (const b of [ui.fitBtn, ui.miniFit])
  b.addEventListener("click", () => {
    if (busy()) return status("Stop first, then fit the score to the screen.");
    void refit();
  });

// Only a change of width needs a new layout. (The renderer's own auto-resize redrew the whole score on every
// resize, including the phone's address bar sliding in and out while scrolling.)
new ResizeObserver(() => {
  scheduleFit();
  if (!rendering) showRange(); // a layout that is kept moves sideways to stay in the middle
}).observe(ui.sheet);
document.addEventListener("visibilitychange", () => scheduleFit());

ui.scoreSize.replaceChildren(...SCORE_SIZES.map((v) => new Option(v === "auto" ? "Fit the screen" : `${v}%`, String(v))));
ui.scoreSize.value = String(parseScoreSize(store.get<string>("scoreSize")));
ui.scoreSize.addEventListener("change", () => {
  store.set("scoreSize", ui.scoreSize.value);
  relayout();
});

const scoreFocus = setUpFocus({
  view: ui.view,
  play: ui.play,
  record: ui.record,
  info: () => (training() ? trainerInfo : score ? `${shownBpm()} BPM · ${shortRange(score.measures[+ui.from.value], score.measures[+ui.to.value])}` : ""),
});
for (const el of [ui.from, ui.to]) el.addEventListener("change", scoreFocus.refresh);

async function openScore(name: string, text: string, picked?: PartChoice): Promise<void> {
  return timed("open-score", () => openScoreNow(name, text, picked));
}

/**
 * Starts downloading the recorded sounds for the parts that can play (cached after the first time). Playback
 * doesn't wait for them: it uses the synth until each one is ready.
 */
function loadSounds(): void {
  if (!score || !choice || !fullDoc) return;
  const insts = [partInstrument(score), ...heardOthers(score.parts, choice).map((id) => {
    const p = score!.parts.find((x) => x.id === id)!;
    return partInstrument({ ...score!, partId: id, partName: p.name });
  })];
  audio();
  setTimeout(() => void sounds?.want(insts), 0);
}

/** A piece always opens at its own speed, never the last one used. The same goes for switching to the beta and back. */
function resetTempo(): void {
  setSpeed(1);
}

/** Opens a file the user just picked: for a score with several parts, asks which parts first. */
async function openFile(name: string, text: string, from: string | null = null, youtube?: string, example = false, pdf?: () => Promise<ArrayBuffer>): Promise<void> {
  text = withoutCheckMarks(text); // the converter's notes for the Review window
  const parts = quickPartList(text);
  let picked: PartChoice | undefined;
  if (parts.length > 1) {
    const first = defaultPart(parts).id;
    const saved = store.get<PartChoice>(`parts:${prefName(name, example)}`);
    const c = await pickParts(parts, (saved && cleanChoice(parts, saved)) ?? { practise: first, shown: [first] });
    if (!c) {
      status(score ? "Kept the score you had open." : "Open a score to start.");
      return;
    }
    picked = c;
  }
  pieceId = from;
  fromExample = example;
  liveVideo = parseYouTube(youtube);
  liveLink = youtube;
  pdfOf = pdf;
  await openScore(name, text, picked);
  resetTempo();
  ui.accomp.checked = !!score && !!choice && heardOthers(score.parts, choice).length > 0; // as set in the picker
}

/**
 * Reads the practised part of `doc` as the score is to be shown. With the score as written that's the file
 * itself; transposed or in another clef, it's a changed copy of just the shown parts, so playback, wait mode and
 * the check of a recording all use the same pitches the sheet shows.
 */
function readScore(doc: Document, v: ScoreView, title: string, picked?: PartChoice): Score & { full: Document } {
  const parts = doc.documentElement?.localName === "score-partwise" && !doc.getElementsByTagName("parsererror").length ? listParts(doc) : [];
  if (isPlain(v) || !parts.length) return Object.assign(parseScore(doc, picked?.practise, title, holdSettings()), { full: doc }); // explains a bad file
  const first = defaultPart(parts).id;
  const c = (picked && cleanChoice(parts, picked)) ?? { practise: first, shown: [first] };
  const copy = new DOMParser().parseFromString(partXml(doc, c.shown), "application/xml");
  applyView(copy, v, c.shown, c.practise);
  const s = parseScore(copy, c.practise, title, holdSettings(), doc); // tempo marks from the whole score
  s.parts = parts; // the part picker still offers every part
  return Object.assign(s, { full: doc });
}

async function openScoreNow(name: string, text: string, picked?: PartChoice): Promise<void> {
  const title = name.replace(/\.[^.]+$/, "");
  const reuse = text === xml && fullDoc !== null;
  const keep = reuse && score ? [+ui.from.value, +ui.to.value] : null; // same score again: keep the chosen measures
  const v = cleanView(store.get<ScoreView>(`view:${prefName(name)}`));
  const s = await timed("parse-score", () => readScore(reuse ? fullDoc! : new DOMParser().parseFromString(text, "application/xml"), v, title, picked));
  fullDoc = s.full;
  view = v;
  showView();
  choice = (picked && cleanChoice(s.parts, picked)) ?? { practise: s.partId, shown: [s.partId] };
  accompParts.clear();
  xml = text;
  fileName = name;
  score = s;
  syncAwake();
  syncLog();
  analysis = null;
  take = null;
  showingColors = false;
  ui.feedback.hidden = true;
  ui.welcome.hidden = true;
  ui.controls.hidden = false;
  ui.focusBtn.hidden = false;
  ui.betaBtn.hidden = ui.liveBtn.hidden = false;
  ui.title.textContent = s.title;
  ui.partsBtn.hidden = s.parts.length < 2;
  ui.marksBtn.hidden = false;
  ui.driveBtn.hidden = !pieceId; // only a score from the library has a folder in Drive
  ui.tempoSave.hidden = fromExample; // an example piece is read-only: its tempo is never written back
  ui.ytBtn.hidden = !liveVideo;
  if (liveVideo) ui.ytBtn.title = `Hear this piece played on YouTube${liveVideo.start ? `, from ${formatTime(liveVideo.start)}` : ""} (set in Library › piece › Edit)`;
  ui.partsBtn.textContent = choiceLabel(s.parts, choice);
  ui.accompLabel.hidden = !heardOthers(s.parts, choice).length;
  ui.repeatsLabel.hidden = !hasRepeats(s.full) && !hasJumps(s.full);
  exerciseKeys = isExercise(s.full) ? keyNotes(s) : [];
  ui.keyDroneLabel.hidden = !exerciseKeys.length;
  if (exerciseKeys.length) showKey(exerciseKeys[0]);
  ui.keyDrone.checked = droneOn();
  const opts = () => s.measures.map((m, i) => new Option(m, String(i)));
  listMovements(s);
  ui.from.replaceChildren(...opts());
  ui.to.replaceChildren(...opts());
  ui.to.value = String(s.measures.length - 1);
  if (keep && keep[1] < s.measures.length) [ui.from.value, ui.to.value] = keep.map(String);
  if (!reuse) forgetTrainer(); // another piece
  showTempo();
  plainXml = partXml(s.doc, choice.shown); // only the chosen parts are drawn
  await render(plainXml, `Loading ${s.title}…`);
  loadSounds();
  showBest();
  void loadMarks();
  const shown = isPlain(v) ? "" : ` Shown ${[v.transpose ? transposeLabel(v.transpose).toLowerCase() : "", v.clef !== "written" ? `in ${CLEF_LABELS[v.clef].toLowerCase()} clef` : ""].filter(Boolean).join(", ")}.`;
  const skipped = skippedNote();
  status(s.notes.length ? `${s.partName}: ${s.notes.length} notes in ${s.measures.length} measures.${shown}${skipped}` : "This part has no notes.");
  if (s.parts.length > 1) store.set(`parts:${prefName(name)}`, choice);
}

ui.scoreFile.addEventListener("change", async () => {
  const f = ui.scoreFile.files?.[0];
  if (!f) return;
  if (waiting()) stopWait();
  if (training()) stopTrainer();
  try {
    status(`Opening ${f.name}…`);
    await openFile(f.name, scoreText(f.name, await f.arrayBuffer()));
  } catch (e) {
    status(`Could not open ${f.name}: ${(e as Error).message}`, "error");
  }
  ui.scoreFile.value = "";
});

takeOpenScore(async ({ name, data, pieceId: from, youtube, pdf }) => {
  if (training()) stopTrainer();
  if (player?.playing) stopPlayback();
  if (waiting()) stopWait();
  try {
    status(`Opening ${name}…`);
    await openFile(name, scoreText(name, data), from ?? null, youtube, false, pdf);
  } catch (e) {
    status(`Could not open ${name}: ${(e as Error).message}`, "error");
  }
});

/** Example pieces: the free scores that come with the app. Their code loads the first time the window opens. */
$("examples-btn").addEventListener("click", () => {
  void import("./examples")
    .then((m) => m.showExamples(async (name, data, pdf) => {
      if (training()) stopTrainer();
      if (player?.playing) stopPlayback();
      if (waiting()) stopWait();
      try {
        status(`Opening ${name}…`);
        await openFile(name, scoreText(name, data), null, undefined, true, pdf);
      } catch (e) {
        status(`Could not open ${name}: ${(e as Error).message}`, "error");
      }
    }))
    .catch((e: unknown) => status(`Couldn't open Example pieces: ${(e as Error).message}`, "error"));
});

/** Stops what this screen is doing, before another one takes the open score. False when it can't now. */
function readyToHandOver(): boolean {
  if (!score || !choice) return false;
  if (recorder?.recording) {
    status("Stop the recording first.");
    return false;
  }
  if (training()) stopTrainer();
  if (player?.playing) stopPlayback();
  if (waiting()) stopWait();
  return true;
}

/** Hands the open score to the beta practice screen, a separate copy of this one. This screen keeps it open too. */
ui.betaBtn.addEventListener("click", () => {
  if (!readyToHandOver()) return;
  openBeta({ name: fileName, xml, parts: choice!, pieceId, youtube: liveLink, example: fromExample, pdf: pdfOf, from: ui.from.value, to: ui.to.value });
  resetTempo(); // for coming back
});

/** Likewise to Play live, where the score follows a performance on video. */
ui.liveBtn.addEventListener("click", () => {
  if (!readyToHandOver()) return;
  openPlayLive({ name: fileName, xml, parts: choice!, pieceId, youtube: liveLink, example: fromExample, from: ui.from.value, to: ui.to.value, tempo: String(speedPct()) });
});

ui.ytBtn.addEventListener("click", () => liveVideo && openYouTube(liveVideo));

ui.driveBtn.addEventListener("click", async () => {
  const lib = library();
  if (!lib || !pieceId) return;
  if (await openPieceFolder(lib, pieceId)) status("Opened this piece's folder in Google Drive.");
  else status("Couldn't find this piece's folder in Drive (offline?).", "error");
});

ui.partsBtn.addEventListener("click", async () => {
  if (!score || !choice) return;
  if (training()) stopTrainer();
  if (player?.playing) stopPlayback();
  if (waiting()) stopWait();
  const picked = await pickParts(score.parts, choice);
  const c = picked && cleanChoice(score.parts, picked);
  if (!c) return;
  if (sameLayout(c, choice)) setMix(c); // only what you hear changed: no need to lay the score out again
  else await openScore(fileName, xml, c).catch((e) => status((e as Error).message, "error"));
  if (score && choice) ui.accomp.checked = heardOthers(score.parts, choice).length > 0;
});

/** Takes a new choice of which parts are heard, and how loud, keeping the score as it's drawn. */
function setMix(c: PartChoice): void {
  if (!score) return;
  choice = c;
  store.set(`parts:${prefName(fileName)}`, c);
  ui.partsBtn.textContent = choiceLabel(score.parts, c);
  ui.accompLabel.hidden = !heardOthers(score.parts, c).length;
  loadSounds();
  const others = heardOthers(score.parts, c).length;
  status(partGain(c, c.practise) > 0 ? `Playback: your part${others ? ` and ${others} other${others > 1 ? "s" : ""}` : " only"}.` : others ? `Playback: ${others} other part${others > 1 ? "s" : ""}, not yours.` : "Playback: every part is muted.");
}
ui.tempo.addEventListener("change", () => takeTempo());
ui.tempoSlower.addEventListener("click", () => takeTempo(-1));
ui.tempoFaster.addEventListener("click", () => takeTempo(1));

// ---- save as default tempo: the speed chosen written into the score, so it opens at that speed next time ----

let savingTempo = false;

ui.tempoSave.addEventListener("click", () => void saveDefaultTempo());

async function saveDefaultTempo(): Promise<void> {
  if (!score || !fullDoc || !choice || savingTempo || fromExample) return;
  if (speed === 1) return;
  const pct = speedPct();
  if (training()) stopTrainer();
  if (player?.playing) stopPlayback();
  if (waiting()) stopWait();
  const before = shownBpm();
  const doc = fullDoc.cloneNode(true) as Document;
  scaleTempos(doc, speed, score.tempos[0][1]);
  const body = new XMLSerializer().serializeToString(doc);
  const text = body.startsWith("<?xml") ? body : `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
  savingTempo = true;
  ui.tempoSave.disabled = true;
  ui.tempoSave.textContent = "Saving…";
  let where: string;
  try {
    const lib = pieceId ? library() : null;
    if (lib && pieceId) {
      try {
        await lib.saveScore(pieceId, fileName, text);
        where = "Saved to your library; your PC puts it into the MusicXML.";
      } catch (e) {
        where = `Couldn't reach your library (${(e as Error).message}), so only this session uses it. Press Save again when you're online.`;
      }
    } else {
      download(new Blob([text], { type: "application/vnd.recordare.musicxml+xml" }), fileName.replace(/\.mxl$/i, ".musicxml") || "score.musicxml");
      where = "This score isn't from your library, so the changed MusicXML was downloaded.";
    }
    // Use it here now. The page is drawn again only when that is quick, to show the new ♩ mark; a long score keeps
    // its drawing (the mark updates next time it opens) rather than freezing for seconds.
    const keep = [ui.from.value, ui.to.value];
    xml = text;
    fullDoc = doc;
    if (layoutMs <= AUTO_FIT_MS) await openScore(fileName, text, choice);
    else {
      const s = readScore(doc, view, score.title, choice);
      s.parts = score.parts;
      score = s;
      plainXml = partXml(s.doc, choice.shown);
      accompParts.clear(); // the other heard parts are read again, at the new tempo
      analysis = null;
    }
    [ui.from.value, ui.to.value] = keep;
    speed = 1;
    status(`Default tempo saved: ${before} bpm here, with every tempo change in the piece scaled by ${pct}%. ${where}`);
  } catch (e) {
    status(`Couldn't save the tempo: ${(e as Error).message}`, "error");
  } finally {
    savingTempo = false;
    ui.tempoSave.textContent = "Save as default tempo";
    showTempo();
  }
}
ui.from.addEventListener("change", () => {
  clearPause();
  if (+ui.to.value < +ui.from.value) ui.to.value = ui.from.value;
  showTempo();
  choseRange();
});
ui.to.addEventListener("change", () => {
  clearPause();
  if (+ui.to.value < +ui.from.value) ui.from.value = ui.to.value;
  choseRange();
});
ui.loop.addEventListener("change", choseRange);

// ---- the Movement menu, for a score whose bar numbers start again in each ----

const SOME = "some"; // the menu's value when the chosen measures aren't one movement or the whole piece

function listMovements(s: Score): void {
  $("movement-group").hidden = !s.movements.length;
  const some = new Option("Several", SOME);
  some.hidden = some.disabled = true; // shown when that's what is chosen, never offered
  ui.movement.replaceChildren(new Option("Whole piece", ""), ...s.movements.map((m, i) => new Option(m.name, String(i))), some);
}

/** Shows the movement the chosen measures are in. */
function showMovement(s: Score): void {
  const [from, to] = [+ui.from.value, +ui.to.value];
  const m = movementAt(s.movements, from);
  ui.movement.value = m === movementAt(s.movements, to) ? String(m) : from === 0 && to === s.measures.length - 1 ? "" : SOME;
}

ui.movement.addEventListener("change", () => {
  if (!score) return;
  const m = ui.movement.value;
  const next = m && score.movements[+m + 1];
  ui.from.value = String(m ? score.movements[+m].start : 0);
  ui.to.value = String((next ? next.start : score.measures.length) - 1);
  ui.from.dispatchEvent(new Event("change")); // everything that follows the measures hears of it
});

/** Puts the brackets on the score round the chosen measures. */
function showRange(): void {
  if (score) showMovement(score);
  if (ui.sheet.hidden) return;
  drawBrackets(ui.sheet, osmd, score && { from: +ui.from.value, to: +ui.to.value, last: score.measures.length - 1, loop: ui.loop.checked, pending: loopStartAt });
}

/** The measures or Loop were set: that replaces a loop half chosen by holding notes. */
function choseRange(): void {
  loopStartAt = null;
  showRange();
}

// ---- playback and the moving cursor ----

let frame = 0;
let lastBeat = -1;
/** Where playback was paused (a tap on a note, or the floating Pause), in beats; Play carries on from here. */
let pausedAt: number | null = null;
/** The score as it's being played when that takes repeats (see core/repeats), or null when it goes straight through. */
let played: PlayedScore | null = null;
/** Where the last playback started and was paused, in `played`'s beats: which time round it was. */
let startedIn = 0;
let pausedIn = 0;

/** `s` with the repeats inside these measures taken, or null: there are none, or "Play repeats" is off. */
function withRepeats(s: Score, from = +ui.from.value, to = +ui.to.value): PlayedScore | null {
  if (!ui.repeats.checked || !fullDoc) return null;
  const order = repeatOrder(fullDoc, s.measures.length, from, to);
  return order && inPlayedOrder(s, order);
}

const nextBars = new NextBars(ui.sheet, () => osmd);

function hideCursor(): void {
  osmd?.cursor.hide();
  nextBars.follow(null);
}

/** Tells the next-bars highlight which measures are about to play, in what order (`played`'s, when it takes repeats). */
function showNextBars(from: number, to: number, loop: boolean): void {
  const order = played?.route ?? Array.from({ length: to - from + 1 }, (_, i) => from + i);
  nextBars.follow({ order, starts: played?.measureStarts ?? order.map((m) => score!.measureStarts[m]), loop });
}

/** The place on the page of a beat of playback. */
const onPage = (beat: number): number => (played ? played.writtenBeat(beat) : beat);

function moveCursorTo(beat: number): void {
  if (!osmd) return;
  const c = osmd.cursor;
  if (beat < lastBeat - 0.01) c.reset();
  lastBeat = beat;
  for (let guard = 0; guard < 10000; guard++) {
    const it = c.Iterator.clone();
    it.moveToNext();
    if (it.EndReached || it.currentTimeStamp.RealValue * 4 > beat + 1e-3) break;
    c.next();
  }
}

function follow(): void {
  const beat = player?.currentBeat(+ui.delay.value / 1000);
  if (beat !== null && beat !== undefined) {
    moveCursorTo(onPage(beat));
    nextBars.moveTo(beat);
  }
  frame = requestAnimationFrame(follow);
}

/**
 * The other parts that are heard (set in the part picker, shown or not), when "Play other parts" is ticked. Each
 * is parsed the first time it plays, transposed with the practised part when the view is.
 */
function accompaniment(): Score[] {
  if (!ui.accomp.checked || !choice || !fullDoc || !score) return [];
  return heardOthers(score.parts, choice).map((id) => {
    let p = accompParts.get(id);
    if (!p) {
      let doc: Document = score!.doc ?? fullDoc!; // a shown part is in the score as shown
      if (!isPlain(view) && !choice!.shown.includes(id)) {
        // a part that's heard but not shown: a copy of just that part, changed the same way
        doc = new DOMParser().parseFromString(partXml(fullDoc!, [id]), "application/xml");
        applyView(doc, view, [id], choice!.practise);
      }
      p = parseScore(doc, id, undefined, holdSettings(), fullDoc!);
      accompParts.set(id, p);
    }
    return p;
  });
}

/** Each part's volume from the part picker, for these parts (the practised one first). */
function gainsFor(parts: Score[]): number[] {
  return parts.map((p) => (choice ? partGain(choice, p.partId) : 1));
}

async function startPlayback(mute = false, tap?: TapPlay, near?: number): Promise<void> {
  return timed("start-playback", () => startPlaybackNow(mute, tap, near));
}

/**
 * Plays the chosen measures, or what a tapped note plays (see tapPlay). In a repeated passage a tapped note starts
 * the first time round, or the time nearest `near` (a beat of `played`).
 */
async function startPlaybackNow(mute = false, tap?: TapPlay, near = 0): Promise<void> {
  if (!score) return;
  audio();
  roomOut(ctx!); // picks up the Room sound setting
  const [from, to] = [+ui.from.value, +ui.to.value];
  const startBeat = tap?.fromBeat ?? score.measureStarts[from] ?? 0;
  // a note tapped outside the chosen measures plays on to the end of the score, with the whole score's repeats
  played = !tap || (tap.fromMeasure === from && tap.toMeasure === to) ? withRepeats(score) : withRepeats(score, 0, score.measures.length - 1);
  const at = played && (tap ? played.playedBeat(startBeat, near) : 0);
  if (at === null) played = null; // a tapped ending that this passage leaves out: straight through from there
  startedIn = at ?? 0;
  const order = played?.route;
  const parts = [score, ...accompaniment()].map((p) => (order ? inPlayedOrder(p, order, score!) : p));
  const holds = holdSettings(); // Settings may have changed since the score opened
  for (const p of parts) p.setHolds(holds);
  pausedAt = null;
  await player!.play({
    parts,
    fromMeasure: played ? 0 : (tap?.fromMeasure ?? from),
    toMeasure: played ? played.measures.length - 1 : (tap?.toMeasure ?? to),
    fromBeat: played ? startedIn : tap?.fromBeat,
    tempoFactor: speed,
    countIn: ui.countIn.checked,
    countInBars: countInBars(),
    loop: (tap ? tap.loop : ui.loop.checked) && !recorder!.recording && !training(),
    click: +ui.click.value,
    mute,
    gains: gainsFor(parts),
  });
  followKeys(startBeat, mute);
  osmd?.cursor.show();
  osmd?.cursor.reset();
  lastBeat = -1;
  moveCursorTo(startBeat);
  showNextBars(tap?.fromMeasure ?? from, tap?.toMeasure ?? to, (tap ? tap.loop : ui.loop.checked) && !recorder!.recording);
  nextBars.moveTo(played ? startedIn : startBeat);
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(follow);
  ui.play.textContent = "Stop";
  floatPlay.refresh();
}

/** Holds the drone on the exercise's key note while it plays, if its box is ticked. */
function followKeys(startBeat: number, mute: boolean): void {
  keyDrone?.stop();
  if (!exerciseKeys.length || mute) return; // muted: the microphone is listening, and would hear the drone as your playing
  keyDrone ??= new KeyDrone(ctx!, roomOut(ctx!), showKey);
  keyDrone.follow(exerciseKeys, startBeat, { get playing() { return player!.playing; }, currentBeat: heardBeat }, () => ui.keyDrone.checked);
}
/** The beat on the page being heard now (see Player.currentBeat). */
function heardBeat(delay?: number): number | null {
  const beat = player!.currentBeat(delay);
  return beat === null ? null : onPage(beat);
}
const showKey = (key: KeyNote): void => void (ui.keyDroneText.textContent = `Key drone (${key.name})`);

ui.keyDrone.addEventListener("change", () => {
  setDroneOn(ui.keyDrone.checked);
  if (ui.keyDrone.checked && recorder?.recording && !ui.playWhileRecording.checked)
    status("The drone stays silent while the microphone listens. With headphones, turn on “Play the part while recording” in Settings to hear it.");
});

function stopPlayback(): void {
  player?.stop();
  cancelAnimationFrame(frame);
  hideCursor();
  pausedAt = null;
  ui.play.textContent = "Play";
  floatPlay.refresh();
  if (recorder?.recording) void finishRecording();
}

/** The beat of the note the cursor is on, or null when it isn't showing. */
function cursorBeat(): number | null {
  if (!osmd || lastBeat < 0) return null;
  const ts = osmd.cursor.Iterator?.currentTimeStamp;
  return ts ? ts.RealValue * 4 : lastBeat;
}

/**
 * Stops the sound but leaves the cursor on the page, at `beat` (a tapped note) or where it is now. Play then carries
 * on from there. While recording, a pause would cut the take short, so it stops (and checks the take) instead.
 */
function pausePlayback(beat?: number): void {
  if (recorder?.recording) return stopPlayback();
  const at = beat ?? cursorBeat();
  const now = player?.currentBeat(+ui.delay.value / 1000) ?? startedIn;
  player?.stop();
  cancelAnimationFrame(frame);
  ui.play.textContent = "Play";
  if (at === null || !score) {
    stopPlayback();
    return;
  }
  moveCursorTo(at);
  pausedAt = cursorBeat() ?? at;
  // Play carries on the same time round; a tapped note in a repeat is the time nearest to what was playing
  if (played) pausedIn = beat === undefined ? now - (onPage(now) - pausedAt) : (played.playedBeat(pausedAt, now) ?? 0);
  nextBars.moveTo(played ? pausedIn : pausedAt);
  floatPlay.refresh();
  status(`Paused at measure ${score.measures[measureAt(score.measureStarts, pausedAt)]}. Play carries on from here; tap a note to play from it.`);
}

/** Drops a pause (the range changed, the score was drawn again): the next Play starts from the first chosen measure. */
function clearPause(): void {
  if (pausedAt === null) return;
  pausedAt = null;
  if (!player?.playing) hideCursor();
  floatPlay.refresh();
}

/** Play, or carry on from a pause. */
function playOrResume(): void {
  const tap = pausedAt !== null && score ? tapPlay(score.measureStarts, +ui.from.value, +ui.to.value, pausedAt, ui.loop.checked) : undefined;
  startPlayback(false, tap, played && tap ? pausedIn : undefined).catch((e) => status((e as Error).message, "error"));
}

ui.repeats.checked = store.get<boolean>("playRepeats") ?? true;
ui.repeats.addEventListener("change", () => {
  store.set("playRepeats", ui.repeats.checked);
  if (waiting()) stopWait();
  if (player?.playing && !recorder?.recording && !training()) stopPlayback(); // Play starts again with the new choice
  clearPause();
});

ui.play.addEventListener("click", () => {
  if (player?.playing) stopPlayback();
  else playOrResume();
});

const floatPlay = setUpFloatPlay({
  play: ui.play,
  hasScore: () => !!score && !ui.sheet.hidden,
  playing: () => !!player?.playing,
  paused: () => pausedAt !== null,
  pause: () => pausePlayback(),
  resume: playOrResume,
});

// ---- tap a note to play from it; hold a note to set where a loop starts, and another where it ends ----

let tapPlaces: BeatPlace[] | null = null; // found on the first tap after a render, cleared by the next render
let loopStartAt: number | null = null; // measure picked by the first hold, waiting for the second
let hold: { x: number; y: number; timer: number; fired: boolean } | null = null;
const HOLD_MS = 550;

/** The beat under a tap on the score, or null (no score, or not near a staff). */
function beatUnder(clientX: number, clientY: number): number | null {
  if (!osmd || !score || ui.sheet.hidden) return null;
  if (!tapPlaces) {
    const t0 = performance.now();
    tapPlaces = beatPlaces(osmd, ui.sheet);
    try {
      performance.measure("lento:find-tapped-note", { start: t0, end: performance.now() });
    } catch {
      /* timing is optional */
    }
  }
  const c = ui.sheet.getBoundingClientRect();
  return beatAt(tapPlaces, clientX - c.left + ui.sheet.scrollLeft, clientY - c.top + ui.sheet.scrollTop);
}

/** Taps work only when nothing else is using the score. While playing, a tap pauses on the tapped note. */
const tapsAllowed = (): boolean => ui.tapPlay.checked && !!score && !marking && !recorder?.recording && !waiting() && !training();

function holdNote(x: number, y: number): void {
  const beat = beatUnder(x, y);
  if (beat === null || !score) return;
  navigator.vibrate?.(15);
  const m = measureAt(score.measureStarts, beat);
  if (loopStartAt === null) {
    loopStartAt = m;
    showRange();
    status(`Loop starts at measure ${score.measures[m]}. Now hold the last note of the loop.`);
    return;
  }
  const [from, to] = loopStartAt <= m ? [loopStartAt, m] : [m, loopStartAt];
  ui.from.value = String(from);
  ui.to.value = String(to);
  ui.loop.checked = true;
  choseRange();
  showTempo();
  showBest();
  status(`Looping measures ${score.measures[from]} to ${score.measures[to]}. Tap a note in it, or press Play.`);
}

ui.sheet.addEventListener("pointerdown", (e) => {
  if (!tapsAllowed() || e.button > 0 || (e.target as Element).closest?.("button, a, input, select, label")) return;
  clearTimeout(hold?.timer);
  const h = { x: e.clientX, y: e.clientY, fired: false, timer: 0 };
  h.timer = window.setTimeout(() => {
    h.fired = true;
    holdNote(h.x, h.y);
  }, HOLD_MS);
  hold = h;
});
ui.sheet.addEventListener("pointermove", (e) => {
  if (hold && !hold.fired && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) {
    clearTimeout(hold.timer); // scrolling, not holding
    hold = null;
  }
});
for (const ev of ["pointerup", "pointercancel", "pointerleave"])
  ui.sheet.addEventListener(ev, () => {
    if (hold && !hold.fired) clearTimeout(hold.timer);
  });
ui.sheet.addEventListener("contextmenu", (e) => {
  if (hold?.fired || tapsAllowed()) e.preventDefault(); // a hold sets the loop; no menu over the score
});
ui.sheet.addEventListener("click", (e) => {
  if (hold?.fired) {
    hold = null; // the end of a hold, not a tap
    return;
  }
  hold = null;
  if (!tapsAllowed() || !score || (e.target as Element).closest?.("button, a, input, select, label")) return;
  const beat = beatUnder(e.clientX, e.clientY);
  if (beat === null) return;
  if (player?.playing) return pausePlayback(beat); // so you can scroll back up without the score running away
  const tap = tapPlay(score.measureStarts, +ui.from.value, +ui.to.value, beat, ui.loop.checked);
  startPlayback(false, tap).catch((err) => status((err as Error).message, "error"));
});
ui.tapPlay.addEventListener("change", () => store.set("tapPlay", ui.tapPlay.checked));
ui.tapPlay.checked = store.get<boolean>("tapPlay") ?? true;

// ---- headphone delay: hold the cursor back by however late the sound arrives ----

function setDelay(ms: number): void {
  const v = Math.max(+ui.delay.min, Math.min(+ui.delay.max, Math.round(ms / 5) * 5));
  ui.delay.value = String(v);
  ui.delayOut.textContent = `${v > 0 ? "+" : ""}${v} ms`;
  store.set("avDelay", v);
}
setDelay(store.get<number>("avDelay") ?? 0);
ui.delay.addEventListener("input", () => setDelay(+ui.delay.value));
$("av-minus").addEventListener("click", () => setDelay(+ui.delay.value - 10));
$("av-plus").addEventListener("click", () => setDelay(+ui.delay.value + 10));

const avTest = $("av-test");
const avTap = $<HTMLButtonElement>("av-tap");
const avDot = $("av-dot");
const avResult = $("av-result");
let tapTest: TapTest | null = null;
let tapTimer = 0;

function endTapTest(): void {
  tapTest?.stop();
  tapTest = null;
  clearTimeout(tapTimer);
  avTap.disabled = true;
}

$("av-measure").addEventListener("click", () => {
  if (training()) stopTrainer();
  if (player?.playing) stopPlayback();
  endTapTest();
  const ctx = audio();
  void ctx.resume();
  avTest.hidden = false;
  avTap.disabled = false;
  avTap.focus();
  const reported = reportedDelay(ctx);
  avResult.textContent = reported !== null ? `Your browser reports about ${reported} ms; tapping will tell us what you actually hear.` : "";
  const test = (tapTest = new TapTest(ctx));
  const end = test.start();
  // flash the dot in time with each click, shifted by the current setting, so you can see whether it matches
  const flash = () => {
    if (tapTest !== test) return;
    const now = ctx.currentTime - +ui.delay.value / 1000;
    avDot.classList.toggle("on", test.clicks.some((c) => now >= c && now < c + 0.1));
    if (ctx.currentTime < end + 0.8) requestAnimationFrame(flash);
  };
  requestAnimationFrame(flash);
  tapTimer = window.setTimeout(() => {
    const r = test.result();
    endTapTest();
    avDot.classList.remove("on");
    if (!r) {
      avResult.textContent = "Not enough taps landed near the clicks. Press Measure to try again.";
      return;
    }
    setDelay(r.ms);
    avResult.textContent =
      `Measured ${r.ms} ms from ${r.taps} taps (give or take ${r.spreadMs} ms). The cursor now waits that long. ` +
      (r.spreadMs > 40 ? "Your taps were spread out, so try once more for a steadier number. " : "") +
      "Fine-tune with − and + if the cursor still looks early or late.";
  }, (end - ctx.currentTime + 0.8) * 1000);
});

avTap.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  tapTest?.tap(e);
  avTap.classList.add("hit");
  setTimeout(() => avTap.classList.remove("hit"), 80);
});
document.addEventListener("keydown", (e) => {
  if (!tapTest || avTest.hidden || e.repeat || (e.key !== " " && e.key !== "Enter")) return;
  e.preventDefault();
  tapTest.tap(e);
});
$("av-close").addEventListener("click", () => {
  endTapTest();
  avTest.hidden = true;
});

// ---- recording and analysis ----

let recordStartedAt = 0;

ui.record.addEventListener("click", async () => {
  if (!score) return;
  if (recorder?.recording) return stopPlayback();
  try {
    const c = audio();
    await recorder!.start();
    recordStartedAt = c.currentTime;
    await startPlayback(!ui.playWhileRecording.checked);
    ui.record.textContent = "Stop and check";
    ui.record.classList.add("on");
    ui.play.disabled = true;
    const noDrone = exerciseKeys.length && ui.keyDrone.checked && !ui.playWhileRecording.checked ? " The drone is off so the microphone hears only you." : "";
    status((ui.countIn.checked ? "Recording. Start after the count-in." : "Recording…") + noDrone);
  } catch (e) {
    status(`Could not record: ${(e as Error).message}`, "error");
  }
});

async function finishRecording(): Promise<void> {
  const c = audio();
  const raw = recorder!.stop();
  ui.record.textContent = "Record";
  ui.record.classList.remove("on");
  ui.play.disabled = training();
  // drop the count-in, so its clicks are not taken for notes
  const skip = Math.max(0, Math.floor((player!.firstBeatTime - recordStartedAt - 0.25) * c.sampleRate));
  const samples = raw.subarray(Math.min(skip, raw.length));
  if (samples.length < c.sampleRate * 0.5 && training()) return passUnheard("the recording was too short");
  if (samples.length < c.sampleRate * 0.5) return status("The recording was too short to check.", "error");
  status("Checking your playing…");
  const run = trainer;
  const t = await toAnalysisRate(samples, c.sampleRate);
  if (run) return trainer === run ? trainerPass(t) : undefined; // stopped meanwhile: another piece may be open
  take = t;
  takeNotes = recordingNotes({ levelled: recorder!.levelled, overloaded: overloaded(samples), playedAlong: ui.playWhileRecording.checked });
  newTake("Recording");
  await check();
}

ui.audioFile.addEventListener("change", async () => {
  const f = ui.audioFile.files?.[0];
  ui.audioFile.value = "";
  if (!f || !score) return;
  try {
    status(`Reading ${f.name}…`);
    take = await timed("decode-audio", async () => decodeFile(audio(), await f.arrayBuffer()));
    takeNotes = recordingNotes({ levelled: false, overloaded: overloaded(take), playedAlong: false });
    newTake("Recording from a file");
    await check();
  } catch (e) {
    status(`Could not read ${f.name}: ${(e as Error).message}`, "error");
  }
});

function newTake(kind: string): void {
  takeId = `take-${Date.now()}`;
  takeKind = kind;
}

/** Puts a checked take, with the feedback shown for it, in the practice log. */
function logTake(a: Analysis): void {
  const s = summarize(a);
  const issues = a.results
    .filter((r) => r.status !== "not_played" && r.status !== "double_stop" && (r.status !== "in_tune" || r.timing))
    .map((r) => `Measure ${r.measure}, beat ${+(r.beatInMeasure + 1).toFixed(2)}, ${r.written}: ${whatHappened(r)}`);
  const dyn = checkDynamics(a);
  const dynamics = dyn?.checks.length ? [dyn.headline, ...dyn.checks.map((c) => c.text), ...takeNotes] : [];
  logWriter().entry(takeId, `${takeKind} checked: ${s.span}`, takeLines({ right: judgePass(a, 100, 0, 0), summary: s, warnings: a.warnings, spots: problemSpots(a), issues, dynamics }));
}

/** Checks a take against the chosen measures of a fresh copy of the shown parts (to color), with their repeats. */
function analyzeTake(pitch: PitchTrack, s: ReturnType<typeof settings>): Analysis {
  const fresh = parseScore(plainXml, score!.partId, score!.title, holdSettings(), fullDoc ?? undefined);
  const inOrder = withRepeats(fresh);
  if (!inOrder) return analyze(fresh, pitch, s);
  inOrder.setHolds(holdSettings());
  // the repeats are laid out for the chosen measures alone, so there's no range left to pick; results are shown on the page
  return { ...analyze(inOrder, pitch, { ...s, measures: undefined }), score: fresh };
}

async function check(): Promise<void> {
  return timed("check", checkNow);
}

async function checkNow(): Promise<void> {
  if (!take || !score) return;
  await new Promise((r) => setTimeout(r, 30)); // let the status paint
  try {
    const s = settings();
    if (!track || track.take !== take || track.a4 !== s.a4) {
      const t = take;
      const pitch = await timed("track-pitch", () =>
        trackPitchAsync(t, s.a4, (done) => status(`Listening to the recording… ${Math.round(done * 100)}%`)),
      );
      track = { take: t, a4: s.a4, pitch };
    }
    const pitch = track.pitch;
    analysis = await timed("analyze", () => analyzeTake(pitch, s));
    coloredScore(analysis);
    await render(new XMLSerializer().serializeToString(analysis.score.doc));
    showingColors = true;
    showFeedback(analysis);
    logTake(analysis);
    status("Done. Colored notes show how each one went.");
  } catch (e) {
    status(`Could not check the recording: ${(e as Error).message}`, "error");
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function download(blob: Blob, name: string): void {
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function loopSpot(sp: Spot): void {
  loopMeasures(sp.fromIndex, sp.toIndex);
  if (sp.loopBpm) setSpeed(speedFor(sp.loopBpm, writtenTempo()) ?? speed);
}

function loopMeasures(from: number, to: number): void {
  ui.from.value = String(from);
  ui.to.value = String(to);
  ui.loop.checked = true;
  choseRange();
  showTempo();
  ui.controls.scrollIntoView({ behavior: "smooth" });
  status(`Looping measures ${score!.measures[from]} to ${score!.measures[to]}. Press Play, or Wait mode.`);
}

/** `pass`: the speed trainer pass this take was, to explain how its score differs from the numbers here. */
function showFeedback(a: Analysis, pass?: PassSummary): void {
  const s = summarize(a);
  const box = ui.feedback;
  box.replaceChildren();
  const head = el("div", undefined, "cards");
  const card = (big: string, small: string) => {
    const c = el("div", undefined, "card");
    c.append(el("strong", big), el("span", small));
    head.append(c);
  };
  card(s.inTunePercent !== null ? `${s.inTunePercent}%` : "–", `notes in tune (±${a.settings.goodCents} cents)`);
  card(a.tempoBpm ? `${Math.round(a.tempoBpm)}` : "–", "bpm played");
  card(String(s.counts.missed + s.counts.wrong_note), "missed or wrong");
  card(String(a.results.filter((r) => r.timing).length), "early or late");
  box.append(el("h2", `Feedback · ${s.span}`), head);
  const lines = el("ul", undefined, "lines");
  const passLine = pass && `Speed trainer score: ${scoreFormula(pass, a)} "In tune" above is stricter on pitch (within ${a.settings.goodCents} cents) and leaves timing out.`;
  for (const t of [passLine, s.tempo, s.pitch, s.timing, s.scoreCheck, s.doubleStops, ...a.warnings]) if (t) lines.append(el("li", t));
  box.append(lines);

  const spots = problemSpots(a);
  if (spots.length) {
    box.append(el("h3", "Spots to practise"));
    const list = el("ol", undefined, "spots");
    for (const sp of spots) {
      const li = el("li");
      const where = sp.fromMeasure === sp.toMeasure ? `Measure ${sp.fromMeasure}` : `Measures ${sp.fromMeasure}–${sp.toMeasure}`;
      li.append(el("strong", where), el("span", ` ${sp.notes.slice(0, 5).join("; ")}`));
      const b = el("button", sp.loopBpm ? `Loop at ${sp.loopBpm} bpm` : "Loop it");
      b.type = "button";
      b.addEventListener("click", () => loopSpot(sp));
      li.append(b);
      list.append(li);
    }
    box.append(list);
  }
  const dyn = checkDynamics(a);
  box.hidden = false; // shown first, so its width is known
  if (dyn) box.append(dynamicsSection(dyn, takeNotes, a.score, box.clientWidth - 34, loopMeasures));
  const [log, id] = [logWriter(), takeId]; // the answer can come after another piece is open
  box.append(aiPanel(a, (q, answer) => log.add(`${id}-ai`, "Claude's advice on this take", ["", ...(q ? [`Question: ${q.replace(/\s+/g, " ")}`, ""] : []), ...quoted(answer)]), takeNotes));

  const issues = a.results.filter((r) => r.status !== "not_played" && r.status !== "double_stop" && (r.status !== "in_tune" || r.timing));
  if (issues.length) {
    const det = el("details");
    det.append(el("summary", `All ${issues.length} notes that need attention`));
    const table = el("table");
    table.append(rowOf(["Measure", "Beat", "Written", "What happened"], "th"));
    for (const r of issues) table.append(rowOf([r.measure, String(r.beatInMeasure + 1), r.written, whatHappened(r)], "td", r.status));
    det.append(table);
    box.append(det);
  }

  const legend = el("p", undefined, "legend");
  for (const [k, cls] of [["in_tune", "in_tune"], ["slightly_off", "slightly_off"], ["out_of_tune", "out_of_tune"], ["missed", "missed"], ["score_suspect", "score_suspect"]] as const) {
    legend.append(el("span", LABELS[k], `dot ${cls}`));
  }
  box.append(legend);

  const tools = el("div", undefined, "tools");
  const btn = (text: string, fn: () => void) => {
    const b = el("button", text);
    b.type = "button";
    b.addEventListener("click", fn);
    tools.append(b);
  };
  btn(showingColors ? "Hide colors" : "Show colors", async () => {
    showingColors = !showingColors;
    await render(showingColors && analysis ? new XMLSerializer().serializeToString(analysis.score.doc) : plainXml);
    showFeedback(a, pass);
  });
  if (take) btn("Save recording", () => download(encodeWav(take!, 22050), `${a.score.title} take.wav`));
  btn("Download colored score", () =>
    download(new Blob([new XMLSerializer().serializeToString(a.score.doc)], { type: "application/vnd.recordare.musicxml+xml" }), `${a.score.title} feedback.musicxml`),
  );
  box.append(tools);
  box.hidden = false;
}

function whatHappened(r: NoteResult): string {
  if (r.status === "in_tune") return r.timing ? `in tune, ${Math.abs(r.timingMs!)} ms ${r.timing}` : "in tune";
  if (r.status === "score_suspect") return `heard ${r.heard}: the score may be wrong here`;
  return describe(r).slice(r.written.length + 1);
}

function rowOf(cells: string[], tag: "td" | "th", cls?: string): HTMLTableRowElement {
  const tr = el("tr", undefined, cls);
  for (const c of cells) tr.append(el(tag, c));
  return tr;
}

// ---- wait mode: the cursor waits on each note until you play it ----

const wp = {
  panel: $("wait-panel"),
  note: $("wait-note"),
  where: $("wait-where"),
  progress: $("wait-progress"),
  heard: $("wait-heard"),
};
let mic: LiveMic | null = null;
let judge: WaitJudge | null = null;
let waitAccomp: Score[] = [];
let waitStarted = 0;
let quietUntil = 0; // the mic is ignored while the app plays a hint, so it doesn't hear itself
let wrongInRow = 0;
let heardShown = "";

const waiting = (): boolean => judge !== null;

async function startWait(): Promise<void> {
  if (!score) return;
  if (player?.playing) stopPlayback();
  played = withRepeats(score);
  const order = played?.route;
  const steps = waitSteps(played ?? score, +ui.from.value, +ui.to.value);
  if (!steps.length) return status("There are no notes in these measures.", "error");
  const s = settings();
  const c = audio();
  const m = new LiveMic(c);
  try {
    await m.start();
  } catch (e) {
    return status(`Could not use the microphone: ${(e as Error).message}`, "error");
  }
  mic = m;
  judge = new WaitJudge(steps, { cents: s.okCents, holdMs: 150 });
  waitAccomp = accompaniment().map((p) => (order ? inPlayedOrder(p, order, score!) : p));
  for (const p of [played ?? score, ...waitAccomp]) p?.setHolds(holdSettings());
  mic.onFrame = (f) => onMicFrame(f, s.a4);
  waitStarted = performance.now();
  wrongInRow = 0;
  ui.wait.textContent = "Stop waiting";
  ui.wait.classList.add("on");
  ui.play.disabled = ui.record.disabled = true;
  wp.panel.hidden = false;
  osmd?.cursor.show();
  osmd?.cursor.reset();
  lastBeat = -1;
  showNextBars(+ui.from.value, +ui.to.value, ui.loop.checked);
  showStep();
  status(
    waitAccomp.length
      ? "Play each note when you're ready; the other parts follow you. Use headphones so the microphone hears only you."
      : "Play each note when you're ready. The cursor waits for you.",
  );
}

function showStep(): void {
  const st = judge?.current;
  if (!st || !score) return;
  wp.note.textContent = stepName(st);
  wp.note.classList.remove("ok");
  wp.where.textContent = celloWhere(Math.min(...st.midis));
  wp.progress.textContent = `${judge!.index + 1} of ${judge!.steps.length}`;
  moveCursorTo(onPage(st.beat));
  nextBars.moveTo(st.beat);
}

function onMicFrame(f: MicFrame, a4: number): void {
  if (!judge || f.time < quietUntil) return;
  const midi = f.hz ? 69 + 12 * Math.log2(f.hz / a4) : null;
  const heard = midi === null ? "" : `heard ${midiName(Math.round(midi))}`;
  if (heard !== heardShown) {
    wp.heard.textContent = heardShown = heard;
    wp.heard.classList.remove("wrong");
  }
  const ev = judge.feed(midi, f.rms, f.time);
  if (ev === "wrong") {
    wp.heard.classList.add("wrong");
    if (++wrongInRow === 3) playHint();
  } else if (ev) advanced(ev === "done");
}

function advanced(done: boolean): void {
  const prev = judge!.steps[judge!.index - 1];
  wrongInRow = 0;
  if (waitAccomp.length && score) {
    // the other parts play from the note you just found up to your next one
    const next = judge!.current?.beat ?? played?.totalBeats ?? score.measureStarts[+ui.to.value + 1] ?? score.totalBeats;
    player!.playSpan(waitAccomp, prev.beat, next, speed, undefined, gainsFor(waitAccomp));
  }
  if (done) finishWait(true);
  else showStep();
}

/** Plays the note you're looking for, at a comfortable length. */
function playHint(): void {
  const st = judge?.current;
  if (!st || !score || !player) return;
  const n = st.notes[0];
  const part = played ?? score;
  const secs = part.secondsAt(n.beat + n.duration) - part.secondsAt(n.beat);
  const factor = Math.max(1, secs / 1.2);
  player.playSpan([part], st.beat, st.beat + 1e-3, factor, 0.9);
  quietUntil = performance.now() + (secs / factor) * 1000 + 350;
  status(`Listen: ${stepName(st)}. Then play it.`);
}

function stopWait(): void {
  mic?.stop();
  mic = null;
  judge = null;
  player?.stop();
  ui.wait.textContent = "Wait mode";
  ui.wait.classList.remove("on");
  ui.play.disabled = ui.record.disabled = false;
  wp.panel.hidden = true;
  hideCursor();
}

function finishWait(completed: boolean): void {
  const j = judge;
  if (!j || !score) return stopWait();
  const secs = Math.round((performance.now() - waitStarted) / 1000);
  stopWait();
  if (j.index === 0) return status("Wait mode stopped.");
  const found = j.steps.slice(0, j.index);
  const hard = j.hardest();
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  logWriter().entry(`wait-${Date.now()}`, `Wait mode: ${measuresText(found[0].measure, found[found.length - 1].measure)}`, [
    `- Found ${found.length} of ${j.steps.length} notes in ${time}, ${found.filter((s) => s.tries === 0).length} of them first time`,
    ...hard.slice(0, 8).map((st) => `- Work on measure ${st.measure}, beat ${Math.floor(st.beatInMeasure) + 1}, ${stepName(st)}: ${st.tries} wrong tries`),
  ]);
  const box = ui.feedback;
  box.replaceChildren();
  const head = el("div", undefined, "cards");
  for (const [big, small] of [
    [`${found.length}`, completed ? "notes found" : `of ${j.steps.length} notes found`],
    [time, "time taken"],
    [`${found.filter((s) => s.tries === 0).length}`, "found first time"],
    [`${hard.length}`, "needed several tries"],
  ]) {
    const c = el("div", undefined, "card");
    c.append(el("strong", big), el("span", small));
    head.append(c);
  }
  box.append(el("h2", `Wait mode · Measures ${found[0].measure} to ${found[found.length - 1].measure}`), head);
  if (hard.length) {
    box.append(el("h3", "Notes to work on"));
    const list = el("ol", undefined, "spots");
    for (const st of hard.slice(0, 8)) {
      const li = el("li");
      li.append(el("strong", `Measure ${st.measure}, beat ${Math.floor(st.beatInMeasure) + 1}`), el("span", ` ${stepName(st)}: ${st.tries} wrong tries`));
      const b = el("button", "Loop this measure");
      b.type = "button";
      b.addEventListener("click", () => loopMeasures(st.measureIndex, st.measureIndex));
      li.append(b);
      list.append(li);
    }
    box.append(list);
  } else box.append(el("p", "Every note came within two tries.", "hint"));
  box.hidden = false;
  if (completed && ui.loop.checked) {
    status("Done. Going round again; press Stop waiting to finish.");
    void startWait();
  } else status(completed ? "Done: you found every note. Switch to Play to bring it up to tempo." : "Wait mode stopped.");
}

ui.wait.addEventListener("click", () => (waiting() ? finishWait(false) : void startWait()));
$("wait-stop").addEventListener("click", () => finishWait(false));
$("wait-hint").addEventListener("click", playHint);
$("wait-skip").addEventListener("click", () => {
  const ev = judge?.skip(performance.now());
  if (ev) advanced(ev === "done");
});

// ---- speed trainer: loop a passage, raising the tempo after clean passes (or after every pass, without listening) ----

const tr = {
  box: $<HTMLDetailsElement>("trainer"),
  start: $<HTMLSelectElement>("tr-start"),
  target: $<HTMLSelectElement>("tr-target"),
  step: $<HTMLSelectElement>("tr-step"),
  need: $<HTMLSelectElement>("tr-need"),
  times: $<HTMLSelectElement>("tr-times"),
  pause: $<HTMLSelectElement>("tr-pause"),
  listen: $<HTMLInputElement>("tr-listen"),
  go: $<HTMLButtonElement>("tr-go"),
  best: $("tr-best"),
  log: $("tr-log"),
  miniStop: $<HTMLButtonElement>("mini-trainer"),
  miniPlay: $<HTMLButtonElement>("mini-play"),
  miniRecord: $<HTMLButtonElement>("mini-record"),
};
let trainer: SpeedTrainer | null = null;
let trainerTimer = 0;
/** What the slim bar says while the trainer runs (the status line is hidden then). */
let trainerInfo = "";
/** True when starting the trainer hid the controls, so stopping it brings them back. */
let trainerHidControls = false;

function setTrainerInfo(text: string): void {
  trainerInfo = text;
  scoreFocus.refresh();
}

/** While the trainer runs, the slim bar shows Stop trainer instead of Play/Record (they're disabled anyway). */
function showTrainerBar(on: boolean): void {
  tr.miniStop.hidden = !on;
  tr.miniPlay.hidden = tr.miniRecord.hidden = on;
  tr.miniStop.parentElement!.classList.toggle("training", on);
}

for (const sel of [tr.start, tr.target]) for (let p = 10; p <= 200; p += 5) sel.append(new Option(`${p}%`, String(p)));
{
  const saved = { ...DEFAULT_TRAINER, ...(store.get<Partial<TrainerConfig>>("trainer") ?? {}) };
  tr.start.value = String(saved.start);
  tr.target.value = String(saved.target);
  tr.step.value = String(saved.step);
  tr.need.value = String(saved.need);
  tr.times.value = String(saved.times);
  tr.pause.value = String(saved.pause);
  tr.listen.checked = saved.listen;
}
function trainerConfig(): TrainerConfig {
  const c = {
    start: +tr.start.value,
    target: +tr.target.value,
    step: +tr.step.value,
    need: +tr.need.value,
    times: +tr.times.value,
    listen: tr.listen.checked,
    pause: +tr.pause.value,
  };
  store.set("trainer", c);
  return c;
}
/** What counts as clean, and how long results stay, only matter when passes are listened to. */
function showListenChoices(): void {
  tr.need.parentElement!.hidden = tr.pause.parentElement!.hidden = !tr.listen.checked;
}
showListenChoices();

/** The fastest clean pass saved for these measures of this score. */
const bestKey = () => `trainer:${prefName(fileName)}:${ui.from.value}-${ui.to.value}`;
function showBest(): void {
  const b = score ? store.get<number>(bestKey()) : null;
  tr.best.textContent = b ? `Fastest clean pass for these measures so far: ${b}%.` : "";
}

/** Another piece, or none: drops the last one's passes and best speed. The trainer's own choices stay. */
function forgetTrainer(): void {
  tr.log.replaceChildren();
  tr.best.textContent = "";
  loopStartAt = null;
}

const training = (): boolean => trainer !== null;
const trainerCard = setUpTrainerCard(() => void runPass());

/** "2 of 3" for the pass being played, or nothing when one pass is enough. */
const passOf = (t: SpeedTrainer): string => (t.cfg.times > 1 ? `, ${t.cfg.listen ? "clean " : ""}${t.cfg.listen ? t.cleanHere : t.cleanHere + 1} of ${t.cfg.times}` : "");

let trainerId = ""; // this run's entry in the practice log

/** One pass, in the trainer's list (newest first) and in the practice log. */
function trainerLine(text: string, cls?: string): void {
  tr.log.prepend(el("li", text, cls));
  logWriter().add(trainerId, `Speed trainer: ${measuresText(score!.measures[+ui.from.value], score!.measures[+ui.to.value])}`, [`- ${text}`]);
}

function startTrainer(): void {
  if (!score) return;
  if (player?.playing) stopPlayback();
  if (waiting()) stopWait();
  trainer = new SpeedTrainer(trainerConfig());
  trainerId = `trainer-${Date.now()}`;
  tr.log.replaceChildren();
  tr.go.textContent = "Stop trainer";
  tr.go.classList.add("on");
  ui.play.disabled = ui.record.disabled = ui.wait.disabled = true;
  // Get the panel out of the way of the passage: fold it and give the score the screen. "Show controls" or
  // "Stop trainer" in the slim bar bring everything back.
  tr.box.open = false;
  trainerHidControls = !scoreFocus.on;
  trainerInfo = "Speed trainer";
  showTrainerBar(true);
  scoreFocus.set(true);
  void runPass();
}

async function runPass(): Promise<void> {
  if (!trainer || !score) return;
  setSpeed(trainer.tempo / 100);
  const { listen } = trainer.cfg;
  try {
    const c = audio();
    if (listen) {
      await recorder!.start();
      recordStartedAt = c.currentTime;
    }
    await startPlayback(listen && !ui.playWhileRecording.checked);
    if (!trainer) return;
    const pass = `Pass ${trainer.passes.length + 1} at ${trainer.tempo}%${passOf(trainer)}`;
    status(`${pass}. ${ui.countIn.checked ? "Start after the count-in." : "Play now."}`);
    setTrainerInfo(pass);
  } catch (e) {
    stopTrainer();
    status(`Could not ${listen ? "record" : "play"}: ${(e as Error).message}`, "error");
  }
}

/** A pass that couldn't be judged: it doesn't count, and the same tempo comes round again. */
function passUnheard(why: string): void {
  if (!trainer) return;
  trainerLine(`${trainer.tempo}%: couldn't hear this pass (${why}), trying again`, "miss");
  status(`Couldn't hear that pass (${why}). Trying again…`);
  setTrainerInfo("Couldn't hear that pass. Trying again…");
  trainerTimer = window.setTimeout(() => void runPass(), 3000);
}

/** Called at the end of each pass when nothing is recorded: it always counts. */
function playedPass(): void {
  if (!trainer) return;
  const { tempo } = trainer;
  const { times } = trainer.cfg;
  const verdict = trainer.next(unheardPass(tempo));
  const loop = times > 1 ? `loop ${verdict === "again" ? trainer.cleanHere : times} of ${times}` : "played";
  trainerLine(`${tempo}%: ${loop}${verdict === "up" ? `, up to ${trainer.tempo}%` : ""}`);
  if (verdict === "done") return finishTrainer(`Done: you reached ${tempo}%.`);
  status(`Pass ${trainer.passes.length} done. Next pass at ${trainer.tempo}%…`);
  setTrainerInfo(`Next: ${trainer.tempo}%${passOf(trainer)}`);
  trainerTimer = window.setTimeout(() => void runPass(), ui.countIn.checked ? 1000 : 2000); // a moment to get ready
}

/** Called with each finished pass's recording. */
async function trainerPass(t: Float32Array): Promise<void> {
  if (!trainer || !score) return;
  const run = trainer;
  const { tempo } = run;
  const { need, times, pause } = run.cfg;
  status(`Listening to pass ${run.passes.length + 1}…`);
  setTrainerInfo(`Listening to pass ${run.passes.length + 1}…`);
  try {
    const s = settings();
    const pitch = await timed("track-pitch", () => trackPitchAsync(t, s.a4));
    const a = await timed("analyze", () => analyzeTake(pitch, s));
    if (trainer !== run) return; // stopped while listening
    analysis = a;
    take = t;
    takeNotes = recordingNotes({ levelled: recorder!.levelled, overloaded: overloaded(t), playedAlong: ui.playWhileRecording.checked });
    coloredScore(a);
    showingColors = true;
    timed("color-notes", async () => showNoteColors()).catch(() => {}); // colors are a bonus: the pass still counts
    const p = judgePass(a, tempo, (writtenTempo() * tempo) / 100, need);
    const before = run.passes.at(-1) ?? null;
    const verdict = run.next(p);
    const details = passDetails(a);
    const fellBehind = p.dragged ? ", but fell behind the tempo" : "";
    const result = `${p.percent}% right${fellBehind}`;
    const count = `clean ${run.cleanHere} of ${times}`;
    const then = { up: `clean, up to ${run.tempo}%`, again: count, same: "again at this tempo", down: `back to ${run.tempo}%`, done: "clean at the target!" }[verdict];
    trainerLine(`${tempo}%: ${result}${details.mistakes.length ? ` (${details.mistakes.join(", ")})` : ""}, ${then}`, p.clean ? "clean" : "miss");
    if (p.clean && tempo > (store.get<number>(bestKey()) ?? 0)) store.set(bestKey(), tempo);
    showBest();
    if (verdict === "done") return finishTrainer(`Done: ${times > 1 ? `${times} clean passes` : "a clean pass"} at ${tempo}%, the last one ${p.percent}% right.`);
    status(`Pass ${run.passes.length}: ${result}. Next pass at ${run.tempo}%.`);
    setTrainerInfo(`${tempo}%: ${result}. Next: ${run.tempo}%${passOf(run)}`);
    const why = p.dragged ? "Fell behind the tempo" : "Not clean yet";
    const soFar = times > 1 ? ` (${count} so far)` : "";
    const words = {
      up: `Clean! Up to ${run.tempo}%.`,
      again: `Clean: ${run.cleanHere} of ${times} at ${tempo}%.`,
      same: `${why}: again at ${tempo}%${soFar}.`,
      down: `${why} twice in a row: back to ${run.tempo}%.`,
    }[verdict];
    trainerCard.show({ pass: p, details, need, formula: scoreFormula(p, a), verdict: words, before }, pause);
  } catch (e) {
    if (trainer === run) passUnheard((e as Error).message);
  }
}

function stopTrainer(): void {
  trainer = null;
  clearTimeout(trainerTimer);
  trainerCard.hide();
  if (recorder?.recording) recorder.stop(); // discard the unfinished pass
  player?.stop();
  cancelAnimationFrame(frame);
  hideCursor();
  ui.play.textContent = "Play";
  tr.go.textContent = "Start trainer";
  tr.go.classList.remove("on");
  ui.play.disabled = ui.record.disabled = ui.wait.disabled = false;
  showTrainerBar(false);
  if (trainerHidControls) scoreFocus.set(false);
  trainerHidControls = false;
  scoreFocus.refresh();
}

function finishTrainer(message: string): void {
  const best = trainer?.best;
  const last = trainer?.passes.at(-1);
  const listened = trainer?.cfg.listen;
  const showResults = trainerHidControls;
  stopTrainer();
  if (showResults) tr.box.open = true; // the pass list, where the trainer was started
  status(best ? `${message} Fastest clean pass: ${best}%.` : message);
  if (!listened || !analysis) return;
  if (last) newTake("Speed trainer's last pass"); // without a pass, the analysis is of an earlier recording
  showFeedback(analysis, last); // the last pass, in detail
  if (last) logTake(analysis);
  // Draw the score again with the cents and timing under the notes, like a check does, if that's quick. A long score
  // keeps the colors it has; Hide colors and Show colors draws it with them.
  if (showingColors && layoutMs <= AUTO_FIT_MS) render(new XMLSerializer().serializeToString(analysis.score.doc)).catch(() => {});
}

tr.go.addEventListener("click", () => (training() ? finishTrainer("Trainer stopped.") : startTrainer()));
tr.miniStop.addEventListener("click", () => training() && finishTrainer("Trainer stopped."));
for (const box of [tr.start, tr.target, tr.step, tr.need, tr.times, tr.pause, tr.listen]) box.addEventListener("change", trainerConfig);
tr.listen.addEventListener("change", showListenChoices);
ui.from.addEventListener("change", showBest);
ui.to.addEventListener("change", showBest);

// ---- score marks: fingerings, bowings and notes on top of the score, saved beside it ----

const mk = {
  btn: $<HTMLButtonElement>("marks-btn"),
  bar: $("marks-bar"),
  text: $<HTMLInputElement>("marks-text"),
  show: $<HTMLInputElement>("marks-show"),
  saved: $("marks-saved"),
  tools: [...document.querySelectorAll<HTMLButtonElement>("#marks-bar [data-kind]")],
};
let marks: MarkSet | null = null;
let places = new Map<string, NotePlace>();
let tool: { kind: MarkKind | "erase"; value?: string } | null = null;
let marking = false;
let pushTimer = 0;
let lastTouched: string | null = null;

const sidecarName = () => `${fileName.replace(/\.[^.]+$/, "")}.marks.json`;
const localKey = () => `marks:${pieceId ?? "device"}:${prefName(fileName)}`;

/** Loads this score's marks: this device's copy and the library's, whichever was changed last. */
async function loadMarks(): Promise<void> {
  const name = fileName;
  const local = store.get<MarkSet & { pending?: boolean }>(localKey());
  marks = local ?? emptyMarks(name);
  drawScoreMarks();
  const lib = pieceId ? library() : null;
  if (!lib || !pieceId) return;
  try {
    const remote = parseMarks(JSON.stringify(await lib.readSidecar(pieceId, sidecarName())));
    if (name !== fileName) return; // another score was opened meanwhile
    const best = newer(local, remote) ?? emptyMarks(name);
    marks = best;
    store.set(localKey(), best);
    drawScoreMarks();
    if (local?.pending || (local && best === local && remote && local.updated !== remote.updated)) pushMarks(0);
  } catch {
    /* offline and never synced: this device's copy is all there is */
  }
}

/** Saves on this device now, and to the library a moment later (so a run of taps is one upload). */
function saveMarks(): void {
  if (!marks) return;
  store.set(localKey(), { ...marks, pending: !!pieceId });
  pushMarks(1500);
}

function pushMarks(delay: number): void {
  clearTimeout(pushTimer);
  const lib = pieceId ? library() : null;
  if (!lib || !pieceId || !marks) {
    mk.saved.textContent = marks?.marks.length ? "Saved on this device." : "";
    return;
  }
  const [id, set, key] = [pieceId, marks, localKey()];
  pushTimer = window.setTimeout(async () => {
    try {
      const { pending: _, ...clean } = set as MarkSet & { pending?: boolean };
      await lib.writeSidecar(id, sidecarName(), clean);
      if (store.get<MarkSet>(key)?.updated === set.updated) store.set(key, clean);
      mk.saved.textContent = "Saved to your library.";
    } catch {
      mk.saved.textContent = "Saved on this device. It goes to your library the next time this score opens online.";
    }
  }, delay);
}

/** Colors the drawn notes by the last check, if its colors are on show. Quick at any length: nothing is laid out again. */
function showNoteColors(): void {
  if (!showingColors || !analysis || !osmd || !score || !choice) return;
  const colors = new Map(worstPerNote(analysis).flatMap((r) => (COLORS[r.status] ? [[r.note.writtenIndex ?? r.index, COLORS[r.status]!] as const] : [])));
  colorNotes(osmd, score, Math.max(0, choice.shown.indexOf(choice.practise)), colors);
}

/** Redraws the marks over the score; call after every render. */
function drawScoreMarks(): void {
  tapPlaces = null; // the score was drawn again, so notes may have moved
  showNoteColors();
  if (!osmd || !score || !choice || ui.sheet.hidden) return;
  if (!marking && !marks?.marks.length) {
    // nothing to draw: skip finding every note on the page (it takes a moment on a big score)
    ui.sheet.querySelector(".marks-layer")?.replaceChildren();
    return;
  }
  // marks belong to the written notes, so they stay on the same notes when the score is transposed
  places = notePlaces(osmd, ui.sheet, score, Math.max(0, choice.shown.indexOf(choice.practise)), view.transpose);
  drawMarks(ui.sheet, places, marks ? marksIn(marks, score, view.transpose) : new Map(), marking ? lastTouched : null);
  ui.sheet.querySelector(".marks-layer")?.classList.toggle("off", !mk.show.checked);
}

function setMarking(on: boolean): void {
  marking = on && !!score;
  mk.bar.hidden = !marking;
  ui.controls.hidden = marking || !score; // more room for the score while marking
  mk.btn.setAttribute("aria-pressed", String(marking));
  ui.sheet.classList.toggle("marking", marking);
  lastTouched = null;
  if (marking) {
    if (!mk.show.checked) mk.show.checked = true;
    status(tool ? "Tap notes to mark them. Tap again to take a mark off." : "Pick a mark, then tap notes.");
  }
  drawScoreMarks();
}

for (const b of mk.tools)
  b.addEventListener("click", () => {
    const kind = b.dataset.kind as MarkKind | "erase";
    const same = tool && tool.kind === kind && tool.value === b.dataset.value;
    tool = same ? null : { kind, value: b.dataset.value };
    for (const x of mk.tools) x.setAttribute("aria-pressed", String(x === b && !same));
    mk.text.hidden = tool?.kind !== "text";
    if (tool?.kind === "text") mk.text.focus();
    status(tool ? "Tap notes to mark them. Tap again to take a mark off." : "Pick a mark, then tap notes.");
  });

ui.sheet.addEventListener("click", (e) => {
  if (!marking || !marks || !score) return;
  const c = ui.sheet.getBoundingClientRect();
  const hit = nearestNote(places, e.clientX - c.left + ui.sheet.scrollLeft, e.clientY - c.top + ui.sheet.scrollTop);
  if (!hit) return;
  lastTouched = hit.key;
  if (!tool) return status("Pick a mark first.");
  if (tool.kind === "erase") marks = clearNote(marks, hit.key);
  else if (tool.kind === "text") {
    const v = mk.text.value.trim();
    if (!v) return status("Type the text first, then tap a note.");
    marks = toggleMark(marks, { note: hit.key, kind: "text", value: v });
  } else marks = toggleMark(marks, { note: hit.key, kind: tool.kind, value: tool.value });
  saveMarks();
  drawScoreMarks();
});

mk.btn.addEventListener("click", () => setMarking(!marking));
$("marks-done").addEventListener("click", () => setMarking(false));
mk.show.addEventListener("change", () => {
  store.set("marks.show", mk.show.checked);
  drawScoreMarks();
});
mk.show.checked = store.get<boolean>("marks.show") ?? true;

// ---- transpose and clef: how the score is shown, saved for each score ----

for (let t = MAX_TRANSPOSE; t >= -MAX_TRANSPOSE; t--) ui.transpose.append(new Option(transposeLabel(t), String(t)));
for (const [k, label] of Object.entries(CLEF_LABELS)) ui.clef.append(new Option(label, k));

function showView(): void {
  ui.transpose.value = String(view.transpose);
  ui.clef.value = view.clef;
}

async function changeView(): Promise<void> {
  if (!score || !choice) return;
  const next = cleanView({ transpose: +ui.transpose.value, clef: ui.clef.value as ClefChoice });
  if (training()) stopTrainer();
  if (player?.playing) stopPlayback();
  if (waiting()) stopWait();
  store.set(`view:${prefName(fileName)}`, next);
  status(next.transpose !== view.transpose ? "Transposing…" : "Changing the clef…");
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let the message show first
  await openScore(fileName, xml, choice).catch((e) => status((e as Error).message, "error"));
}
ui.transpose.addEventListener("change", () => void changeView());
ui.clef.addEventListener("change", () => void changeView());

// ---- restore the last session ----

labelCustom();
for (const [input, key] of [[ui.a4, "a4"], [ui.pitchStrict, "pitch"], [ui.timingStrict, "timing"], [ui.click, "click"]] as const) {
  const v = store.get<string>(key);
  if (v) input.value = v;
  input.addEventListener("change", () => {
    store.set(key, input.value);
    if (analysis && take) void check(); // re-judge the same take with the new windows
  });
}
{
  // Load the renderer when the user reaches for "Open score", so it loads while the file picker is open.
  // (Loading it in the background at startup froze taps for about a quarter second on a phone.)
  const warm = () => void sheetRenderer();
  const opener = document.querySelector<HTMLElement>('label[for="score-file"]');
  for (const ev of ["pointerdown", "focus", "keydown"]) opener?.addEventListener(ev, warm, { once: true });
}

/** Is a score open? The app asks before going home, since that closes it. */
export function hasScore(): boolean {
  return score !== null;
}

/** Closes the score and anything about it (playback, a recording in progress, feedback), freeing its memory. */
export function closeScore(): void {
  if (waiting()) stopWait();
  if (training()) stopTrainer();
  if (recorder?.recording) recorder.stop(); // discard: the user chose to leave
  player?.stop();
  cancelAnimationFrame(frame);
  ui.play.textContent = "Play";
  ui.record.textContent = "Record";
  ui.record.classList.remove("on");
  ui.play.disabled = false;
  score = null;
  syncAwake();
  syncLog();
  xml = plainXml = fileName = "";
  fullDoc = null;
  choice = null;
  accompParts.clear();
  analysis = null;
  forgetTrainer();
  tapPlaces = null;
  pausedAt = null;
  take = null;
  track = null;
  showingColors = false;
  osmd?.clear();
  ui.sheet.hidden = true;
  ui.feedback.hidden = true;
  ui.feedback.replaceChildren();
  showFitOffer();
  ui.controls.hidden = true;
  scoreFocus.set(false);
  ui.focusBtn.hidden = true;
  ui.betaBtn.hidden = ui.liveBtn.hidden = true;
  pdfOf = undefined;
  ui.partsBtn.hidden = true;
  ui.marksBtn.hidden = true;
  ui.driveBtn.hidden = true;
  ui.ytBtn.hidden = true;
  ui.tempoSave.hidden = false;
  fromExample = false;
  liveVideo = null;
  setMarking(false);
  marks = null;
  pieceId = null;
  view = PLAIN_VIEW;
  ui.sheet.querySelector(".marks-layer")?.replaceChildren();
  ui.title.textContent = "";
  ui.welcome.hidden = false;
  status("Open a score to start.");
}

const nextBarsBox = $<HTMLInputElement>("next-bars");
nextBarsBox.checked = nextBarsOn();
nextBarsBox.addEventListener("change", () => {
  setNextBarsOn(nextBarsBox.checked);
  nextBars.draw();
});

// ---- keep the screen on while a score is open ----

const keepAwake = $<HTMLInputElement>("keep-awake");
keepAwake.addEventListener("change", () => setKeepScreenOn(keepAwake.checked));
watchAwake((s) => {
  const note = $("keep-awake-note");
  keepAwake.checked = keepScreenOn(); // the beta practice screen has the same switch
  keepAwake.disabled = s === "unsupported";
  note.textContent =
    s === "unsupported" ? "This browser can't keep the screen on."
    : s === "refused" ? "Your device isn't allowing this right now, often because battery saver is on."
    : "";
  note.hidden = !note.textContent;
});

/** Holds the screen on only while this screen is showing a score (one can finish opening after you've left). */
function syncAwake(): void {
  if (score && !ui.view.hidden) holdAwake("practice");
  else releaseAwake("practice");
}

/** Tells the practice log what is open here, and what is playing. */
function syncLog(): void {
  if (!score || ui.view.hidden) return pauseLog(LOG_SCREEN);
  logPractice({
    name: LOG_SCREEN,
    piece: { id: pieceId, title: score.title, file: fileName },
    playing: () => {
      if (!score) return null;
      const how = waiting() ? "wait mode" : training() && player?.playing ? "speed trainer" : recorder?.recording ? "recording" : player?.playing ? "playback" : null;
      if (!how) return null;
      const bar = measureAt(score.measureStarts, Math.max(0, judge?.current ? onPage(judge.current.beat) : lastBeat));
      const pct = waiting() ? null : speedPct();
      return { how, range: `${ui.from.value}-${ui.to.value}`, bar, name: score.measures[bar], pct, bpm: pct && shownBpm() };
    },
    say: (text) => ($("log-note").textContent = text),
  });
}

/** Called when the user goes to another screen. */
export function leavePractice(): void {
  pauseLog(LOG_SCREEN);
  releaseAwake("practice");
}

/** Shows the count-in length from Settings beside the box, when it's more than one bar. */
function showCountInBars(): void {
  const bars = countInBars();
  ui.countInBars.textContent = bars > 1 ? ` (${barsLabel(bars)})` : "";
}
showCountInBars();

/**
 * Called when the user opens the screen: pick up count-in length, tuning, headphone delay and judging windows changed in Settings
 * or the Tuner.
 */
export function enterPractice(): void {
  syncAwake();
  syncLog();
  ui.keyDrone.checked = droneOn();
  showCountInBars();
  const d = store.get<number>("avDelay");
  if (d !== null && d !== +ui.delay.value) setDelay(d);
  const before = JSON.stringify([ui.a4.value, windows()]);
  const v = store.get<string>("a4");
  if (v) ui.a4.value = v;
  for (const [sel, key] of [[ui.pitchStrict, "pitch"], [ui.timingStrict, "timing"]] as const) {
    const s = store.get<string>(key);
    if (s) sel.value = s;
  }
  labelCustom();
  if (analysis && take && JSON.stringify([ui.a4.value, windows()]) !== before) void check(); // re-judge the same take
}
