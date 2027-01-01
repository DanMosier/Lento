# Lento app

The Lento app for a PC, phone or tablet. Each feature is a tab.

**In plain words:** this folder is a website that installs like an app. There is no server: GitHub Pages hosts the
files, your browser downloads them once, and from then on everything (playing, recording, judging your notes) runs on
your own device. The only thing it talks to is your Google Drive, for the score library. For how the app fits with
the PC and Drive, read [How Lento works](../docs/how-it-works.md) first.

**Practice:** practise with your own sheet music. Open a MusicXML score, play it back slowly with loops and a
count-in and a metronome (whole notes down to 16ths) and a moving cursor that can allow for headphone delay, record yourself, and see every note colored by intonation and
timing, judged as strictly as you choose (pitch and timing separately: a preset, or Custom for your own windows set in
Settings, such as ±15 cents and ±80 ms).
**Play repeats** (shown when the score has any) plays repeat signs, 1st and 2nd endings, D.C. and D.S. as written, for
playback, recordings, Wait mode and the speed trainer; untick it to go through the score once.
**Tempo** is in quarter notes a minute where the chosen measures start: type it, or step it with − and +. Beside it is
how that compares with the written tempo (10% to 200%); tempo changes later in the piece keep their proportions.
**Fermatas and caesuras** have no length in MusicXML, so playback holds a fermata 2× as long and pauses 1 beat at a
caesura (half that at a breath mark) by default; both are set in Settings. The cursor and the check of a recording
follow the same timing, and a score that writes its own slower tempo for a fermata plays as written.
**Parts** (for a score with several) picks the part you practise, which others to show, and which to hear, each with
a mute button and a volume slider. Hearing and showing are separate, so other parts can play along without being drawn
(cheaper to open, too). Every part plays when you first open a score. Tick parts' names (or Select all) and use
Mute, Unmute, Show or Hide at the top to change them together; with nothing ticked these act on every part. It's
saved for each score, and works with the built-in sounds, your own SoundFont and Send to
MIDI. The check of a recording only ever judges your part; use headphones so the other parts don't reach the mic.
**Transpose** moves the score up or down by up to an octave (all parts together, respelled for the new key),
and **Clef** shows your part in bass, tenor, alto or treble clef throughout. Both are saved for each score. They
change a copy of the MusicXML before it's read, so playback, wait mode and the check of a recording all use the
pitches you see; a clef change moves no pitch at all. Marks stay on their notes at any transposition.
**Wait mode** is for learning the notes: the cursor stops on each note (showing its name and where it's played)
and moves on only once the microphone hears it held in tune. There's no metronome. After three wrong tries it plays
the note for you. The other parts you hear can follow along, and at the end you get a tally of the notes that needed
several tries.
The **speed trainer** loops the chosen measures and listens to each pass: a clean pass (80, 90 or 100% of notes in
tune and on time, without falling behind) raises the tempo a step toward the target; two passes with mistakes in a
row step it back. After each pass a results card shows the percent right, the kinds of mistakes and the measures that
need work, for 10 seconds or as long as you choose, and the notes on the score take the color of their result. **Hide ▾**
folds the card to one line so you can scroll through the colored notes; the next pass waits until you tap **Next pass**. The score
is right notes ÷ notes checked, where right means in tune or slightly off, and on time. **Times at each speed** asks for that many clean passes before the
tempo goes up (they needn't be in a row). Every piece opens at its written tempo. It remembers the fastest clean pass for each passage. Untick **Listen and
score each pass** to just play along: the microphone stays off and the tempo goes up every time.
**Marks** add fingerings, bowings (down and up bow), string numbers, lifts, circles and short notes on top of the
score: pick a mark and tap notes (tap again to take it off). Marks belong to notes, not page positions, so they
stay put at any size, and they're saved on the device and, for library scores, beside the MusicXML in Drive.
**Dynamics**, under a checked take, says whether the written dynamics came through: marked passages (p, f...) are
compared with the one before, and crescendos with their own start, with a line of how loud you played. It only compares
the take with itself, so the device and where it stands don't matter as long as neither moves, and it doesn't change the
accuracy score. Crescendos are checked where the score's file has them; converting a PDF doesn't read them yet.
**Ask Claude about this take** (optional) sends the checked take's note-by-note report to Claude with your own API
key (Settings → AI feedback; the key stays on the device) and shows written advice on what to practise and how,
with follow-up questions. Claude reads the report, not the recording. Each answer shows its model and cost.

**Play live (alpha):** opens the piece you have in Practice beside a YouTube performance. It starts with the recording set
in Library › piece › Edit, or paste any link. YouTube doesn't let an app hear a video, so you match the two by tapping:
press **Tap along** and tap as each measure starts (or each beat, where the tempo bends a lot; or every 2 or 4 measures
where it's steady). From then on the cursor follows that performance, slowdowns included. A tap on a note jumps the
video there, **Measures** and **Loop** repeat a passage with the performer, and **Speed** slows the video down with the
score in step. **Fix a measure** moves, re-taps or forgets one measure, or taps on from there. Written repeats are
expected to be played; if the performer does something else, tap the measure they go to on the score while tapping
along. The timing is saved for each video, on the device and, for a library piece, beside its MusicXML in Drive.
**Use Lento's sound** switches to everything Practice has. Some videos don't allow playing inside other apps, and it
needs a connection. The Headphone delay setting counts for taps and the cursor alike.

**Library:** browse your score library in Google Drive, open a MusicXML into Practice or read a PDF inside Lento, and
queue PDFs (one or a batch) for MusicXML conversion on your PC.
Scores you've opened work offline. Setup: [docs/library.md](../docs/library.md).

**Split a PDF** (Convert › Split, or "(N pieces?)" in a Library piece's window): a PDF holding several pieces opens as a grid of its pages (the PDF's
own bookmarks are suggested first), or press **Suggest splits** to have the pages read for where pieces start: an
indented first line, a title block, a final barline before it, large text or a tempo word. Suggestions are dashed and
say why; nothing is cut until you save. Tapping a page opens it large: **Split at top of this page** starts a piece
there, a tap between two lines of music starts one partway down the page (it snaps to the gap), ⠿ drags a cut and ✕
removes it. Each piece's tag sits at the top of the page it starts on. ✕ in the list of pieces joins a piece onto the
one before, and **Hide** folds the list down to give the pages more room (remembered on the device). Name the pieces and save them to the library's `inbox/` in
Drive, named the way the PC's splitter names them. A piece that starts or ends partway down a page keeps that page cut
to its part (the page's visible area is made smaller; the music isn't redrawn). It runs on the phone too: pdf.js reads
and copies the pages in the browser, loaded only when the splitter opens, and the page reading for suggestions runs in
a worker. A PDF from the device can be split and downloaded the same way.

**Exercises:** makes practice material in any key, right on the device. Pick an exercise and a key (major, natural minor,
harmonic minor or melodic minor):

- **Long tones:** a slow bow warmup at 60 beats a minute, with a bank of planned patterns (open strings, swells, growing
  bows, slow slurs and more) and a **Random** one; **New random pattern** puts another together.
- **Two- and three-octave scales and arpeggios,** separately or as the scale followed by its arpeggio. These also come as
  all twelve keys round the circle of fifths.
- **Galamian day:** about 100 bars of one-string scales, bowings, rhythms, accelerations, arpeggios, the other mode,
  chromatic and double stops, with Feuillard scale fingering.

Tick **Play a drone on the key note in the background** (also in Practice's controls, for any exercise) and playback holds
the key note under the exercise, C4 for C major, moving to each new key in the circle of fifths ones. It stays silent
while Lento listens to you, unless **Play the part while recording** is on (use headphones).

**Open in Practice** plays it, slows it down and checks your playing like any score; **Save MusicXML** downloads it, to
keep in the Drive library. Nothing is downloaded to make it: `src/exercises/` writes the MusicXML in a few milliseconds.

**Progress:** practice time, accuracy and trouble spots over time, for every piece or one, read from the practice logs in
Drive (see [docs/library.md](../docs/library.md#progress)). Logs are read once and kept on the device.

**Tuner:** live note and cents from the microphone for any instrument (A0 to C8), with an editable standard tuning (A4 = 440 Hz
to start with), and a drone in its own box: pick an instrument, a note and an octave
(numbered as on a piano) and it holds that note, in tune with the tuner's A, until you stop it. It plays the app's recorded
instruments, or every symphonic instrument in your own SoundFont when Settings uses one.

**PDFs without a MusicXML:** the PDF window (Library, a piece's **PDF** button) has a metronome and a drone at the bottom
right. Tap one to start or stop it; the small button beside them sets the tempo (typed, − and +, or tapped), the beats in a
bar and the drone's note. Each PDF keeps its own tempo and beats on the device; the drone is the Tuner's.

It installs as an app (PWA), works offline, and keeps everything on the device.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run e2e      # browser (GUI) tests at phone, tablet and desktop size; npm run e2e:watch to watch them
npm run build    # static site in dist/
```

The microphone needs https (or localhost). To try it on a phone during development, run `npm run dev -- --host` and open
the https site from `npm run build` + GitHub Pages instead, or use a tunnel.

## Layout

```mermaid
flowchart TD
    Main["main.ts: Home screen and switching screens"] -- "loads on first open" --> Practice["practice/"]
    Main -- "loads on first open" --> Library["library/"]
    Main -- "loads on first open" --> Convert["convert/"]
    Convert -- "loads when a splitter opens" --> Split["split/ (and pdf.js)"]
    Main -- "loads on first open" --> Exercises["exercises/"]
    Main -- "loads on first open" --> Progress["progress/"]
    Main -- "loads on first open" --> Tuner["tuner/"]
    Main -- "loads on first open" --> Settings["settings/"]
    Practice --> Core["core/: score reading, sounds, mic pitch, settings, Drive library"]
    Library --> Core
    Convert --> Core
    Progress --> Core
    Tuner --> Core
    Settings --> Core
    Exercises --> Core
    Library -. "requestOpenScore (through core/app.ts)" .-> Practice
    Exercises -. "requestOpenScore" .-> Practice
```

Arrows into `core/` are imports. Features never import each other: the Library asks the core to open a score, and
Practice, which listens for that request, opens it.

The app opens on a home screen with a button per feature; the Home button in the header is always there (leaving
Practice with a score open asks first, then closes the score; swiping down to refresh asks the same way). Each feature is one folder with a `ui.ts` for its
screen. Features never import each other.

- `src/core/` code every feature may use: `score.ts` (MusicXML reading), `app.ts` (saved settings, one shared
  AudioContext, the open-score hand-off), `sounds.ts` (recorded instrument sounds), `player.ts` (score playback and metronome, used by Practice and the Review window), `live-pitch.ts` (microphone pitch for the tuner and wait mode), `perf.ts` (timing marks), `tolerance.ts` (your own judging windows, shared by Settings and Practice),
  `keep-awake.ts` (keeps the screen on while music is open; any window that shows music calls `awakeWhileOpen(dialog)`), and
  `library/` (the Google Drive library: `model.ts`, `drive.ts`, `library.ts`, `auth.ts`, and `connection.ts`, the one
  connection Library, Convert and Settings share).
- `src/core/pdf-pages.ts` and `pdf-window.ts` show a PDF inside Lento (each page drawn as it comes near the screen).
  `pdf-tools.ts` is the metronome and drone in its corner, built on `metronome.ts`, `click.ts` (the click Practice uses too),
  `drone.ts` (the drone and its instruments) and `drone-menu.ts` (its menus and button, shared with the Tuner).
- `src/practice-beta/` the alpha practice screen (called beta at first, so its code and saved settings say that), opened by **Open in new practice screen (alpha)** on a score open in
  Practice. It is a copy of `src/practice/`, on purpose: the two share nothing but `core/`, so work on one can't break
  the other. Its markup is `view.html` and its settings are kept apart (`dom.ts`); it never writes to the library. It
  can play along on the piece's original PDF. Once it has proved itself, it replaces `src/practice/` and the copy goes.
- `src/core/pdf-sheet.ts` shows a score on its own PDF, for the alpha practice screen and for **Both** in the Review
  window: `pdf-follow/barlines.ts` finds the lines of music and
  their barlines in a page's picture, and `match.ts` fits the MusicXML's bars to them, on the device, in a worker.
  `match-all.ts`
  checks each bar against the notes printed there, so the highlight can't slip a bar. Where a line can't be read surely, the whole line is highlighted. `score-notes.ts` reads
  what the MusicXML would print, `place-notes.ts` finds where its note heads are on the page, `draw-notes.ts` fits
  everything else to the print (stems, beams, rests, accidentals, slurs, ties, clefs, keys and times; the outlines in
  `glyphs.ts` are from the Bravura font, SIL Open Font License), and `note-overlay.ts` draws it over the page in the
  chosen color. `read-bars.ts` keeps what it read of the pages, so a fix in the Review window is matched again at once, and after an edited note only its page is placed again (`renote`).
- `src/play-live/` Play live (alpha), opened by **Play live (alpha)** on a score open in Practice. Like that one it is a
  copy of `src/practice/` on purpose, sharing only `core/`, with its own markup (`view.html`) and settings (`dom.ts`).
  What it adds: `video.ts` (the video panel: watching, tapping along, fixing a measure), `sync.ts` (the sums: the order
  the measures are played in, taps, and video time to score place and back), `youtube-player.ts` (YouTube's IFrame
  player, fetched from YouTube only when a video is shown) and `live-file.ts` (the saved `<score>.live.json`).
- `src/practice/` Practice: `pitch.ts` (YIN pitch tracking, in a worker), `align.ts` and `analyze.ts` (ports of
  `lento_practice` in Python, which stays the reference), `report.ts`, `dynamics.ts` and `dynamics-view.ts` (did the written dynamics come through), `ai-prompt.ts` (the take report and
  instructions an AI model reads) and `ai-panel.ts` (the Ask Claude box),
  `parts.ts` (the part picker: practise, show, and hear each part with its own volume), `wait.ts` (wait mode's judging), `trainer.ts` (the speed trainer's rules), `trainer-card.ts` (its results card), `marks.ts` and `marks-view.ts` (score marks), `layout.ts` (score size for the screen), `view.ts` (transpose and clef), `next-bars.ts` (the highlight on the next 4 bars), `range-brackets.ts` (the brackets round the chosen measures), `bar-box.ts` (where a bar lies on the page, for both), `focus.ts` (the Hide controls mode), `recorder.ts`, `latency.ts` (headphone delay), `ui.ts`.
- `src/library/` Library: browse and open scores. It hands a score to Practice with `requestOpenScore` from core.
- `src/convert/` Import: queue PDFs for the PC's watcher and show its status; `review.ts` is the Review window (**Both** draws the MusicXML's notes over the PDF with `core/pdf-sheet.ts`; **Edit notes** there is `note-panel.ts`, the buttons and keys, and `note-edit.ts`, the changes to the MusicXML),
  and `review-play.ts` plays the score being reviewed (loaded only when Play is pressed).
- `src/split/` the PDF splitter: `plan.ts` (cuts, pieces and file names, like `lento_convertpdf/pdf_splitter.py`),
  `pdf.ts` (pdf.js: page pictures, bookmarks, copying pages), `crop.ts` (cutting a page partway down), `detect.ts`
  (finding lines of music and where pieces start, run in `detect.worker.ts`), `scan.ts` (reads the pages for it),
  `ui.ts` (the window and its page view).
- `src/exercises/` Exercises: `music.ts` (spelling notes in a key, clefs, MusicXML pieces), `circle.ts` (scales and
  arpeggios, one key or the circle of fifths), `galamian.ts` (the Galamian day), `longtones.ts` (the slow bow
  patterns; add one to `PATTERNS` and `planned()`), `catalog.ts` (the menu of types and
  keys), `ui.ts`. Ported from the Python generators (`lento_library/exercises.py` writes the same Galamian days on the PC);
  unit tests in `test/exercises.test.ts` make every exercise in every key and check every bar adds up.
- `src/progress/` Progress: `data.ts` (reads the practice logs back and adds them up), `charts.ts`, and its screen.
- `src/tuner/` Tuner: `tuner.ts` (listening) and its screen; the drone is in `core/`. `src/settings/` Settings (library connection, tuning, headphone delay, judging windows, sounds).
- `src/main.ts` the shell. Each feature's code loads the first time its screen opens (or, for Practice, when the
  Library sends it a score), so the app starts with about 2 KB of script however many features there are. To add a
  feature, add a folder, a home card, a view in `index.html` and a line in `LOAD` in `main.ts`.

## Instrument sounds

`public/sounds/` holds one small Opus file per instrument and loudness layer, built from VS Chamber Orchestra:
Community Edition (CC0) by `scripts/build_sounds.py` (see its header to rebuild). VSCO records about every third
semitone; the app pitch-shifts the notes between and loops a crossfaded stretch of sustained instruments. Packs
download only when an open score needs them, in the background, and stay in Cache Storage for offline use; playback
uses the synth until they arrive. Phones get one layer (about 80-460 KB per instrument), desktops two.

Playback is shaped to sound less mechanical: back-to-back notes of different pitch in a sustained part are joined
legato (the next note skips its attack and fades in under the last one's tail), every note differs very slightly in
tuning and loudness, and a short room reverb (`core/room.ts`, generated, nothing to download) is mixed in. Room
sound can be turned off in Settings.

**Your own sounds.** Settings > Instrument sounds can also use **your own SoundFont** (.sf2 / .sf3, picked from the
device and kept in Cache Storage) or **send the notes to MIDI** (Web MIDI, Chrome and Edge: a hardware keyboard or
module, or on a PC a virtual cable such as loopMIDI into a VST host, since VST plugins can't run in a browser).
`core/midi-voice.ts` turns notes into MIDI messages timed on the audio clock (one channel per part, the practised
part on channel 1); `core/soundfont.ts` plays them with SpessaSynth (Apache-2.0) in an AudioWorklet, and
`core/midi-out.ts` sends them out. Both load only when chosen, so nobody else downloads them: the SoundFont
synthesizer (~300 KB gz) isn't precached with the app and has its own perf budget (`soundfont-js-kb`).
The same goes for Ask Claude's code, `core/ai/claude.ts` and `practice/ai-ask.ts` (~90 KB gz, budget `claude-js-kb`): it loads the
first time someone presses Ask Claude or Test the key. `core/ai/settings.ts` holds the AI settings Practice and
Settings share.

## Speed

Responsiveness comes first: a feature that makes the app noticeably slower gets reworked or dropped.
`npm run build && npm run perf` drives the built app in Chromium with the CPU slowed 4x (about a mid-range phone)
and checks startup, bundle size, tab switching, opening scores, starting playback and checking a 3-minute recording
against `perf/budgets.json`. CI runs it on every pull request, and main only deploys when it passes.
Heavy parts load late: the score renderer loads when you press Open score, sound packs when a score needs them, and
pitch tracking runs in a Web Worker so the page keeps responding. `node perf/score.mjs <file> [part] [other parts]`
times any real score.

## Publishing

`.github/workflows/app.yml` tests and builds on every pull request that touches `app/`, and publishes `main` to
https://danmosier.github.io/Lento/ (Settings > Pages > Source: GitHub Actions).
