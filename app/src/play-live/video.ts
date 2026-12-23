/**
 * The video beside the score, and matching the two: the score follows the performance once you've tapped along to it.
 * Three states share the panel: watching (idle), tapping along, and fixing one measure. The sums are in sync.ts, the
 * file in live-file.ts, YouTube's player in youtube-player.ts.
 */
import { $, store } from "./dom";
import { library } from "../core/library/connection";
import { formatTime, parseYouTube, youTubeUrl, type YouTubeLink } from "../core/library/youtube";
import { measureAt } from "../core/tap";
import { emptyLive, mergeLive, packTiming, parseLive, unpackTiming, type LiveFile } from "./live-file";
import { beatLengths, comparePlaces, goTo, hasRepeats, nextPlace, nudgeTap, setTap, shiftTaps, Timeline, writtenRoute, type Place, type Tap, type TapUnit } from "./sync";
import { YouTubeVideo } from "./youtube-player";

export interface VideoHooks {
  showBeat: (beat: number) => void;
  hideCursor: () => void;
  status: (text: string, kind?: "info" | "error") => void;
  /** The chosen measures, by index. */
  range: () => { from: number; to: number; loop: boolean };
  /** How late the sound arrives (headphones), in seconds. */
  delay: () => number;
  /** Playing started or stopped, or the video was switched on or off. */
  changed: () => void;
}

export interface VideoScore {
  score: { measures: string[]; measureStarts: number[]; totalBeats: number; secondsAt(beat: number): number };
  doc: Document; // the whole file, for its repeat signs
  file: string;
  key: string; // what this score's settings are kept under on the device
  pieceId: string | null; // a library piece: its timing is kept beside it in Drive too
  youtube?: string; // the library's recording
}

const LEAD_IN = 4; // seconds heard before the place you're about to tap
const NUDGE = 0.05;
const SPEEDS = [25, 40, 50, 60, 70, 75, 80, 90, 100, 110, 125, 150];

const ui = {
  view: document.getElementById("view-play-live")!,
  stage: $("stage"),
  modeBtn: $<HTMLButtonElement>("mode-btn"),
  video: $("video"),
  frame: $("frame"),
  msg: $("video-msg"),
  form: $<HTMLFormElement>("link-form"),
  link: $<HTMLInputElement>("link"),
  cancel: $<HTMLButtonElement>("link-cancel"),
  idle: $("idle"),
  timed: $("timed"),
  speed: $<HTMLSelectElement>("speed"),
  speedLabel: $("speed-label"),
  idleRow: $("idle-row"),
  unitRow: $("unit-row"),
  start: $<HTMLButtonElement>("start"),
  fix: $<HTMLButtonElement>("fix"),
  repeatsLabel: $("repeats-label"),
  repeats: $<HTMLInputElement>("repeats"),
  tapping: $("tapping"),
  next: $("next"),
  tap: $<HTMLButtonElement>("tap"),
  unit: $<HTMLSelectElement>("unit"),
  undo: $<HTMLButtonElement>("undo"),
  fixing: $("fixing"),
  fixText: $("fix-text"),
  fixTools: $("fix-tools"),
  fixAgain: $<HTMLButtonElement>("fix-again"),
  fixRemove: $<HTMLButtonElement>("fix-remove"),
  fixVisit: $<HTMLButtonElement>("fix-visit"),
  clear: $<HTMLButtonElement>("clear"),
  saved: $("saved"),
};

interface Tapping {
  next: Place;
  last: Tap | null; // the last tap made this time round
  undo: { route: number[]; taps: Tap[]; next: Place; last: Tap | null }[];
}
interface Fixing {
  at: number | null; // the step on the route being fixed
  again: boolean; // waiting for its new tap
}

export function setUpVideo(h: VideoHooks) {
  let on = true; // the video is what plays, rather than Lento's own sound
  let s: VideoScore | null = null;
  let link: YouTubeLink | null = null;
  let video: YouTubeVideo | null = null;
  let loading = 0; // counts videos asked for, so a slow one can't arrive over a newer one
  let file: LiveFile = emptyLive("");
  let written: number[] = [];
  let beatLen: number[] = [];
  let tl: Timeline | null = null;
  let tapping: Tapping | null = null;
  let fixing: Fixing | null = null;
  let editingLink = false;
  let bounds: { first: number; last: number } | null = null; // the steps being played, when it's not the whole piece
  let frame = 0;
  let before: number | null = null; // the video's time at the last frame
  let pushTimer = 0;
  let unsent: (() => Promise<void>) | null = null;

  const name = (m: number) => s!.score.measures[m];
  const place = (at: number, beat = 0): Place => ({ at, beat });
  const taps = (): Tap[] => tl?.taps ?? [];
  const setTimeline = (route: number[], t: Tap[]) => (tl = new Timeline(s!.score, route, t));

  // ---- the panel ----

  /** "measure 9", with which time round it is when it's played more than once. */
  function say(at: number): string {
    const m = tl!.route[at];
    const visits = tl!.visits(m);
    const nth = visits.indexOf(at) + 1;
    return `measure ${name(m)}${visits.length > 1 ? ` (${["1st", "2nd", "3rd"][nth - 1] ?? `${nth}th`} time)` : ""}`;
  }

  function sayTimed(): string {
    const t = taps();
    if (!t.length) return "Not timed yet. Tap along once and the score follows this performance, slowdowns included.";
    const end = t[t.length - 1];
    const next = nextPlace(tl!.route, s!.score, beatLen, end, 4);
    return next ? `Timed up to ${say(end.at)} of ${s!.score.measures.length}. After that the score carries on at the same pace.` : "Timed to the end. Tap a note to jump the video there.";
  }

  function refresh(): void {
    ui.view.classList.toggle("video-mode", on);
    ui.stage.hidden = !on || !s;
    ui.modeBtn.textContent = on ? "Use Lento's sound" : "Use the video";
    ui.modeBtn.hidden = !s;
    ui.view.classList.toggle("live-busy", !!tapping || !!fixing);
    if (s) {
      const ask = !link || editingLink;
      ui.form.hidden = !ask;
      ui.cancel.hidden = !link;
      ui.video.hidden = !link;
      ui.idle.hidden = ask || !!tapping || !!fixing;
      ui.tapping.hidden = ask || (!tapping && !fixing?.again);
      ui.fixing.hidden = ask || !fixing || fixing.again;
      const has = taps().length > 0;
      ui.timed.textContent = tl ? sayTimed() : "";
      ui.start.textContent = has ? "Carry on tapping" : "Tap along";
      ui.start.hidden = has && !nextPlace(tl!.route, s.score, beatLen, taps()[taps().length - 1], 1);
      ui.start.classList.toggle("primary", !has);
      ui.start.disabled = ui.fix.disabled = !video;
      ui.fix.hidden = !has;
      ui.repeatsLabel.hidden = has || !hasRepeats(s.doc);
      if (tapping) {
        const { next } = tapping;
        const beat = Math.round(next.beat / beatLen[tl!.route[next.at]]) + 1;
        ui.next.textContent = `Next tap: ${beat > 1 ? `beat ${beat} of ` : ""}${say(next.at)}`;
        ui.undo.disabled = !tapping.undo.length;
        if (ui.speedLabel.parentElement !== ui.unitRow) ui.unitRow.append(ui.speedLabel); // the speed is wanted here too
      } else if (fixing?.again) ui.next.textContent = `Tap once at the start of ${say(fixing.at!)}.`;
      ui.undo.hidden = ui.unit.parentElement!.hidden = !tapping;
      if (!tapping && ui.speedLabel.parentElement !== ui.idleRow) ui.idleRow.prepend(ui.speedLabel);
      if (fixing && !fixing.again) refreshFixing();
    }
    h.changed();
  }

  function refreshFixing(): void {
    const at = fixing!.at;
    ui.fixTools.hidden = at === null;
    if (at === null) {
      ui.fixText.textContent = "Tap the measure that's off, on the score.";
      return;
    }
    const own = taps().some((t) => comparePlaces(t, place(at)) === 0);
    const t = tl!.timeOf(place(at)) ?? 0;
    const time = `${formatTime(t)}.${String(Math.floor((t % 1) * 100)).padStart(2, "0")}`;
    const text = say(at);
    ui.fixText.textContent = `${text[0].toUpperCase()}${text.slice(1)} starts at ${time}${own ? "" : ", worked out from the taps around it"}.`;
    ui.fixRemove.hidden = !own;
    ui.fixVisit.hidden = tl!.visits(tl!.route[at]).length < 2;
  }

  // ---- the timing: this device's copy, and the library's beside the piece ----

  const localKey = () => `timing:${s!.pieceId ?? "device"}:${s!.key}`;
  const sidecar = () => `${s!.file.replace(/\.[^.]+$/, "")}.live.json`;

  function save(): void {
    if (!s || !link || !tl) return;
    const v = packTiming(tl.route, tl.taps, s.score.measures.length);
    file = { ...file, updated: v.updated, videos: { ...file.videos, [link.id]: v } };
    keep();
  }

  function keep(): void {
    store.set(localKey(), file);
    const lib = s!.pieceId ? library() : null;
    clearTimeout(pushTimer);
    if (!lib) {
      ui.saved.textContent = "Saved on this device.";
      return;
    }
    const [id, n, f] = [s!.pieceId!, sidecar(), file];
    ui.saved.textContent = "Saving…";
    const score = s;
    unsent = async () => {
      unsent = null;
      const say = (text: string) => s === score && (ui.saved.textContent = text);
      try {
        await lib.writeSidecar(id, n, f);
        say("Saved with this piece in your library.");
      } catch {
        say("Saved on this device. It goes to your library the next time you open this piece here online.");
      }
    };
    pushTimer = window.setTimeout(() => void unsent?.(), 2000);
  }

  /** Sends what's waiting now: the score is closing. */
  function flush(): void {
    clearTimeout(pushTimer);
    void unsent?.();
  }

  /** Puts the saved timing of the video on show in place, or a fresh start. */
  function useTiming(): void {
    const v = link ? file.videos[link.id] : undefined;
    ui.saved.textContent = "";
    if (v?.taps.length && v.measures === s!.score.measures.length) {
      const { route, taps } = unpackTiming(v);
      setTimeline(route, taps);
      return;
    }
    setTimeline(written, []);
    if (v?.taps.length) ui.saved.textContent = `This was timed when the score had ${v.measures} measures; it now has ${s!.score.measures.length}, so it needs tapping again.`;
  }

  async function loadTiming(): Promise<void> {
    const mine = s!;
    file = parseLive(store.get(localKey())) ?? emptyLive(mine.file);
    pickLink();
    const lib = mine.pieceId ? library() : null;
    if (!lib) return;
    try {
      const remote = parseLive(await lib.readSidecar(mine.pieceId!, sidecar()));
      if (s !== mine) return;
      const local = file;
      const both = mergeLive(local.updated ? local : null, remote);
      if (!both) return;
      const newer = !remote || JSON.stringify(both) !== JSON.stringify(remote);
      if (JSON.stringify(both) !== JSON.stringify(local)) {
        file = both;
        store.set(localKey(), file);
        if (!tapping && !fixing) pickLink();
      }
      if (newer) keep(); // made here while offline
    } catch {
      /* offline and never synced: this device's copy is all there is */
    }
  }

  /** The video to show: the one chosen here, unless the library's link has changed since. */
  function pickLink(): void {
    const chosen = file.video && (file.insteadOf ?? "") === (s!.youtube ?? "") ? file.video : s!.youtube;
    const next = parseYouTube(chosen);
    const same = next?.id === link?.id && !!video;
    link = next;
    useTiming();
    if (!same) void showVideo();
    refresh();
  }

  // ---- the video ----

  function closeVideo(): void {
    loading++;
    cancelAnimationFrame(frame);
    frame = 0;
    video?.close();
    video = null;
    ui.frame.replaceChildren();
  }

  async function showVideo(): Promise<void> {
    closeVideo();
    if (!link || !on) return;
    const n = loading;
    let failed = false;
    ui.msg.textContent = "Loading the video from YouTube…";
    try {
      const v = await YouTubeVideo.open(ui.frame, link.id, link.start, {
        state: () => n === loading && stateChanged(),
        error: (text) => {
          if (n !== loading) return;
          failed = true;
          ui.msg.textContent = text;
          h.status(text, "error");
        },
        rate: () => n === loading && showSpeed(),
      });
      if (n !== loading) return v.close();
      video = v;
      if (!failed) ui.msg.textContent = "";
      v.setRate(+ui.speed.value / 100);
    } catch (e) {
      if (n !== loading) return;
      ui.msg.textContent = (e as Error).message;
    }
    refresh();
  }

  function stateChanged(): void {
    if (!video) return;
    if (video.playing) ui.msg.textContent = "";
    if (video.running && !frame) {
      before = null;
      frame = requestAnimationFrame(follow);
    }
    h.changed();
  }

  /** The video's time as heard: sound that reaches wireless headphones late is from a moment ago. */
  const heard = (): number | null => {
    const t = video?.time ?? null;
    return t === null ? null : t - h.delay() * video!.rate;
  };

  /** Where in the music the video is now. */
  const here = (): Place | null => {
    const t = heard();
    return t === null || !tl ? null : tl.placeAt(t);
  };

  function follow(): void {
    frame = 0;
    if (!video?.running || !on || !tl) return;
    frame = requestAnimationFrame(follow);
    const t = heard();
    if (t === null || (tapping && tapping.last)) return; // while tapping, the cursor stays on the last tap
    const p = tl.placeAt(t);
    if (p) h.showBeat(tl.beatOf(p));
    if (bounds && !tapping && !fixing) {
      const end = tl.timeOf(place(bounds.last + 1))!;
      const reached = before !== null && before < end && t >= end && t - before < 2;
      if (reached && h.range().loop) seek(tl.timeOf(place(bounds.first))!);
      else if (reached) {
        video.pause();
        seek(tl.timeOf(place(bounds.first))!); // ready to go again
        return;
      }
    }
    before = t;
  }

  function seek(t: number): void {
    before = null;
    video?.seek(t + h.delay() * video.rate);
  }

  /** The steps to play for the chosen measures, starting from `at` if it's among them; null for the whole piece. */
  function chosen(now: number): { first: number; last: number } | null {
    const { from, to, loop } = h.range();
    if (!tl || !taps().length || (!loop && from === 0 && to === s!.score.measures.length - 1)) return null;
    const first = tl.nearestVisit(from, now);
    if (first === null) return null;
    // the nearest time round, from its first measure on; the one before if that has already gone by
    const earlier = tl.visits(from).filter((v) => tl!.timeOf(place(v))! <= now + 0.05).at(-1);
    const start = earlier ?? first;
    const last = tl.route.indexOf(to, start);
    return last < 0 ? null : { first: start, last };
  }

  function play(): void {
    if (!video) return h.status(link ? "The video isn't ready yet." : "Paste a link to a YouTube performance first.");
    const now = heard();
    bounds = tapping || fixing ? null : chosen(now ?? 0);
    if (bounds) {
      const [a, b] = [tl!.timeOf(place(bounds.first))!, tl!.timeOf(place(bounds.last + 1))!];
      if (now === null || now < a - 0.05 || now >= b - 0.05) seek(a);
    } else if (now !== null && video.ended) seek(link!.start);
    video.play();
  }

  function setOn(v: boolean): void {
    if (on === v) return;
    on = v;
    if (!on) {
      stopEditing();
      closeVideo();
      h.hideCursor();
    } else if (s) void showVideo();
    refresh();
  }

  function showSpeed(): void {
    const pct = Math.round((video?.rate ?? 1) * 100);
    if (![...ui.speed.options].some((o) => +o.value === pct)) ui.speed.add(new Option(`${pct}%`, String(pct))); // set in YouTube's own menu
    ui.speed.value = String(pct);
  }

  // ---- tapping along ----

  function startTapping(next: Place, from: number): void {
    fixing = null;
    tapping = { next, last: null, undo: [] };
    bounds = null;
    refresh();
    seek(from);
    video?.play();
    ui.tap.focus({ preventScroll: true });
    h.status("Tap the button (or press Space) as each one starts. If the performer repeats or skips something, tap the measure they go to on the score, then carry on.");
  }

  /** When a tap happened, in the video's time; the event's own clock, so a busy page doesn't make it late. */
  function tapTime(e: Event): number | null {
    const t = heard();
    if (t === null || !video?.playing) return null;
    const late = Math.min(300, Math.max(0, performance.now() - e.timeStamp));
    return Math.max(0, t - (late / 1000) * video.rate);
  }

  function tap(e: Event): void {
    if (!tapping && !fixing?.again) return;
    const t = tapTime(e);
    if (t === null) return h.status("The video isn't playing. Press play, then tap along.");
    ui.tap.classList.add("hit");
    setTimeout(() => ui.tap.classList.remove("hit"), 90);
    if (fixing) {
      const at = fixing.at!;
      setTimeline(tl!.route, setTap(taps(), { at, beat: 0, t }));
      fixing.again = false;
      save();
      h.status(`Got it: ${say(at)} now starts there.`);
      return refresh();
    }
    const { next, last } = tapping!;
    if (last && t < last.t + 0.08) return; // a bounce, not a second tap
    const it = { ...next, t };
    tapping!.undo.push({ route: tl!.route, taps: taps(), next, last });
    // older taps between the last one and this one are being replaced
    const others = last ? taps().filter((x) => comparePlaces(x, last) <= 0 || comparePlaces(x, it) >= 0) : taps();
    setTimeline(tl!.route, setTap(others, it));
    tapping!.last = it;
    h.showBeat(tl!.beatOf(it));
    save();
    const n = nextPlace(tl!.route, s!.score, beatLen, next, unit());
    if (!n) return stopTapping("That was the last one. The score now follows this video.");
    tapping!.next = n;
    refresh();
  }

  const unit = (): TapUnit => (ui.unit.value === "beat" ? "beat" : (+ui.unit.value as TapUnit));

  function stopTapping(message?: string): void {
    const made = !!tapping?.last;
    tapping = null;
    refresh();
    h.status(message ?? (made ? "The score now follows this video as far as you tapped." : "Stopped tapping."));
  }

  function undoTap(): void {
    const u = tapping?.undo.pop();
    if (!u) return;
    const gone = tapping!.last;
    const wasTap = gone !== u.last; // otherwise it only said which measure is next
    setTimeline(u.route, u.taps);
    tapping = { ...tapping!, next: u.next, last: u.last };
    save();
    if (gone && wasTap) {
      seek(Math.max(0, gone.t - LEAD_IN));
      video?.play();
    }
    refresh();
    ui.tap.focus({ preventScroll: true });
  }

  function stopEditing(): void {
    tapping = fixing = null;
    editingLink = false;
  }

  // ---- fixing one measure ----

  function shift(dt: number): void {
    setTimeline(tl!.route, shiftTaps(taps(), dt));
    save();
    refresh();
  }

  function nudge(dt: number): void {
    const at = fixing!.at!;
    let list = taps();
    if (!list.some((t) => comparePlaces(t, place(at)) === 0)) list = setTap(list, { at, beat: 0, t: tl!.timeOf(place(at))! });
    setTimeline(tl!.route, nudgeTap(list, list.findIndex((t) => comparePlaces(t, place(at)) === 0), dt));
    save();
    refresh();
  }

  /** Plays from a little before the measure being fixed. */
  function hear(lead: number): void {
    seek(Math.max(0, tl!.timeOf(place(fixing!.at!))! - lead));
    video?.play();
  }

  let clearTimer = 0;
  const calm = () => {
    clearTimeout(clearTimer);
    clearTimer = 0;
    ui.clear.textContent = "Start over";
  };

  // ---- wiring ----

  ui.speed.append(...SPEEDS.map((p) => new Option(`${p}%`, String(p))));
  ui.speed.value = "100";
  ui.speed.addEventListener("change", () => video?.setRate(+ui.speed.value / 100));
  ui.unit.value = store.get<string>("tapUnit") ?? "1";
  ui.unit.addEventListener("change", () => {
    store.set("tapUnit", ui.unit.value);
    if (tapping?.last) tapping.next = nextPlace(tl!.route, s!.score, beatLen, tapping.last, unit()) ?? tapping.next;
    refresh();
    ui.tap.focus({ preventScroll: true });
  });
  ui.modeBtn.addEventListener("click", () => onMode(!on));
  let onMode = (v: boolean): void => setOn(v);

  $("other").addEventListener("click", () => {
    editingLink = true;
    ui.link.value = link ? youTubeUrl(link) : "";
    refresh();
    ui.link.select();
  });
  ui.cancel.addEventListener("click", () => {
    editingLink = false;
    refresh();
  });
  ui.form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!s) return;
    const v = parseYouTube(ui.link.value);
    if (!v) return h.status("That doesn't look like a YouTube link. Paste the link from YouTube's Share button.", "error");
    editingLink = false;
    link = v;
    file = { ...file, updated: new Date().toISOString(), video: youTubeUrl(v), insteadOf: s.youtube ?? "" };
    useTiming();
    keep();
    h.status("");
    void showVideo();
    refresh();
  });

  ui.start.addEventListener("click", () => {
    const end = taps().at(-1);
    if (!end) return startTapping(place(0), link!.start);
    const next = nextPlace(tl!.route, s!.score, beatLen, end, unit());
    if (next) startTapping(next, end.t - LEAD_IN);
  });
  ui.repeats.addEventListener("change", () => {
    written = writtenRoute(s!.doc, s!.score.measures.length, ui.repeats.checked);
    setTimeline(written, []);
    refresh();
  });
  ui.tap.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    tap(e);
  });
  ui.tap.addEventListener("click", (e) => e.detail === 0 && tap(e)); // Enter, or a screen reader's press
  document.addEventListener("keydown", (e) => {
    if (e.key !== " " || ui.view.hidden || !(tapping || fixing?.again)) return;
    if ((e.target as Element).closest?.("input, select, textarea, dialog")) return;
    e.preventDefault();
    if (!e.repeat) tap(e);
  });
  // a button that has the focus would otherwise also be pressed when Space comes back up
  document.addEventListener("keyup", (e) => {
    if (e.key === " " && !ui.view.hidden && tapping && (e.target as Element).closest?.("button")) e.preventDefault();
  });
  ui.undo.addEventListener("click", undoTap);
  $("done").addEventListener("click", () => {
    if (tapping) return stopTapping();
    if (fixing) fixing.again = false;
    refresh();
  });

  ui.fix.addEventListener("click", () => {
    const p = here();
    fixing = { at: p?.at ?? null, again: false };
    bounds = null;
    refresh();
    h.status("Tap any measure on the score to fix that one.");
  });
  $("fix-hear").addEventListener("click", () => hear(1.5));
  $("fix-early").addEventListener("click", () => nudge(-NUDGE));
  $("fix-late").addEventListener("click", () => nudge(NUDGE));
  ui.fixAgain.addEventListener("click", () => {
    fixing!.again = true;
    refresh();
    hear(LEAD_IN);
    ui.tap.focus({ preventScroll: true });
  });
  $("fix-on").addEventListener("click", () => {
    const at = fixing!.at!;
    startTapping(place(at), tl!.timeOf(place(at))! - LEAD_IN);
  });
  ui.fixRemove.addEventListener("click", () => {
    if (taps().length === 1) return h.status("This is the only tap. Use Start over to clear it.");
    setTimeline(tl!.route, taps().filter((t) => comparePlaces(t, place(fixing!.at!)) !== 0));
    save();
    refresh();
  });
  ui.fixVisit.addEventListener("click", () => {
    const visits = tl!.visits(tl!.route[fixing!.at!]);
    fixing!.at = visits[(visits.indexOf(fixing!.at!) + 1) % visits.length];
    refresh();
  });
  $("all-early").addEventListener("click", () => shift(-NUDGE));
  $("all-late").addEventListener("click", () => shift(NUDGE));
  ui.clear.addEventListener("click", () => {
    if (!clearTimer) {
      ui.clear.textContent = "Clear every tap?";
      clearTimer = window.setTimeout(calm, 4000);
      return;
    }
    calm();
    setTimeline(written, []);
    fixing = null;
    save();
    h.hideCursor();
    refresh();
    h.status("Cleared. Tap along to time this video again.");
  });
  $("fix-done").addEventListener("click", () => {
    fixing = null;
    refresh();
    h.status("");
  });

  // On a narrow screen the video stays at the top while the score scrolls: keep the cursor in the part below it.
  const cover = () => {
    const stuck = !ui.stage.hidden && !ui.view.hidden && getComputedStyle(ui.stage).getPropertyValue("--stuck").trim() === "1";
    ui.view.style.setProperty("--stage-h", stuck ? `${ui.stage.offsetHeight}px` : "0px");
    document.documentElement.style.scrollPaddingTop = stuck ? `${ui.stage.offsetHeight}px` : "";
  };
  new ResizeObserver(cover).observe(ui.stage);
  window.addEventListener("resize", cover);

  ui.view.classList.add("video-mode"); // from the start, so the score is laid out once, for the width it will have

  return {
    get on() {
      return on;
    },
    get playing() {
      return on && !!video?.running;
    },
    /** Is there a place in the video to carry on from? */
    get paused() {
      return on && !!video && !video.running && heard() !== null;
    },
    get busy() {
      return on && (!!tapping || !!fixing);
    },
    setOn,
    /** Asks first (stopping whatever Lento itself is doing) when the switch is pressed. */
    onMode(fn: (v: boolean) => void) {
      onMode = fn;
    },
    play,
    pause: () => video?.pause(),
    /** The chosen measures changed: the next Play starts there. */
    rangeChanged() {
      if (video?.running) bounds = chosen(heard() ?? 0);
    },
    /** The score was drawn again: puts the cursor back. */
    redraw() {
      const p = on && !tapping?.last ? here() : null;
      if (p) h.showBeat(tl!.beatOf(p));
      else if (on && tapping?.last) h.showBeat(tl!.beatOf(tapping.last));
    },
    open(v: VideoScore) {
      const same = s && s.key === v.key && s.pieceId === v.pieceId && s.score.measures.length === v.score.measures.length;
      if (same) {
        // the same piece shown another way (parts, transposed): the video and its timing stay as they are
        s = { ...v, youtube: s!.youtube };
        if (tl) setTimeline(tl.route, tl.taps);
        return refresh();
      }
      if (s) flush();
      stopEditing();
      closeVideo();
      link = null;
      s = v;
      ui.repeats.checked = true;
      written = writtenRoute(v.doc, v.score.measures.length, true);
      beatLen = beatLengths(v.doc, v.score.measures.length);
      void loadTiming();
    },
    close() {
      flush();
      stopEditing();
      calm();
      closeVideo();
      s = tl = link = null;
      on = true; // the next piece opens with its video
      ui.speed.value = "100";
      ui.msg.textContent = ui.saved.textContent = ui.link.value = "";
      refresh();
      cover();
    },
    leave() {
      video?.pause();
      document.documentElement.style.scrollPaddingTop = "";
    },
    enter: cover,
    /** A tap on the score at `beat`: jumps the video there, or says which measure is meant while tapping or fixing. */
    tapScore(beat: number) {
      if (!s || !tl) return;
      const m = measureAt(s.score.measureStarts, beat);
      const now = heard() ?? 0;
      if (tapping) {
        const to = goTo(tl, written, tapping.next, m, now);
        tapping.undo.push({ route: tl.route, taps: taps(), next: tapping.next, last: tapping.last });
        if (to.route !== tl.route) setTimeline(to.route, taps().filter((t) => comparePlaces(t, to.next) < 0));
        tapping.next = to.next;
        refresh();
        return ui.tap.focus({ preventScroll: true });
      }
      const at = tl.nearestVisit(m, now);
      if (at === null) return h.status(`Measure ${name(m)} isn't played in this performance.`);
      if (fixing) {
        if (fixing.again) return;
        fixing.at = at;
        return refresh();
      }
      const t = tl.timeOf(place(at, beat - s.score.measureStarts[m]));
      if (t === null) return h.status("Tap along with the video once, and a tap here will jump to that spot.");
      if (!video) return h.status("The video isn't ready yet.");
      bounds = null;
      const { from, to } = h.range();
      if (m >= from && m <= to) bounds = chosen(t);
      seek(t);
      video.play();
    },
  };
}
