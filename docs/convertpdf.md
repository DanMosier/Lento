# Lento_ConvertPDF

**In plain words:** Lento_ConvertPDF reads a sheet music PDF and writes the same music as a MusicXML file, which
Practice can play and check you against. The hard part, recognising notes in a picture of a page ("optical music
recognition"), is done by **[homr](https://github.com/liebharc/homr)**, a separate open-source program that needs an
NVIDIA graphics card. Lento_ConvertPDF finds homr, runs it on each PDF, checks the result and rates it.

Most of the time you don't run it yourself: the PC watcher runs it for PDFs you queue from the app (see
[How Lento works](how-it-works.md#converting-a-pdf)). You can also use its own window for a batch, or its command line.
To install it, follow the [PC setup guide](pc-setup.md).

## How a conversion works

```mermaid
flowchart LR
    PDF[PDF] --> Two{"A full score and a separate part?"}
    Two -- "yes: each on its own, joined at the end" --> Start
    Two -- no --> Start["Start homr in its own Python environment, on the GPU"]
    Start --> Read["homr reads the pages; homr_bridge.py records how sure it was"]
    Read --> Same{"Same instruments in every system?"}
    Same -- yes --> Keep["Use homr's score as it is"]
    Same -- "no, instruments come and go" --> Systems["Read one system at a time (system_reader.py) and join them per instrument (system_merge.py)"]
    Keep --> Quality["Quality check (quality.py)"]
    Systems --> Quality
    Quality --> Out["name.musicxml + name.quality.json: OK, REVIEW or UNRELIABLE"]
```

- There is **no fallback**. If homr can't read a PDF, it is marked failed with homr's reason and nothing is written.
- Multi-bar rests (a bar with "12" above it) count as all their bars. homr usually reads them as one bar of rest,
  so `multirests.py` reads the number above each lone bar of rest with homr's text reader (not one in a frame:
  that is a rehearsal number); and where homr writes
  a multi-bar rest as one measure, `rests.py` adds the missing bars back in every part. Both keep bar numbers in
  line with the printed score.
- Triplets the print stops marking: engravers often print the "3" over the first few groups only. homr reads the
  rest as plain eighths, so those bars come out too long. `tuplets.py` turns such groups into triplets, but only in a
  bar that is too long, only after a marked triplet of the same shape earlier in that voice, and only where exactly
  one choice of groups makes the bar exactly full. It notes how many bars it changed in the quality report. The
  engine benchmark (Dec 2026) found this was the main rhythm mistake left. It also deduces triplets with no "3"
  printed nearby (9 beamed eighths in a 3/4 bar), but only in beamed groups of three, only where the part's other
  bars mostly fit the time signature, and never right after a rest of the same value. `LENTO_TUPLET_CARRY=0` turns
  it all off; `LENTO_TUPLET_DEDUCE=0` only the deducing.
- Missed time signature changes: when homr misses or misreads one, every bar after it has the same wrong length.
  `meters.py` looks for such runs (4 bars with notes in a row, or 3 right after a printed signature that no bar fits)
  and puts the time signature they add up to where the run starts. It leaves runs alone that triplets or misread
  barlines explain as well. The quality report says what it put back and where. `LENTO_METER_RUNS=0` turns it off.
- Before the quality check, `repair.py` fixes marks that start and never end (or end and never start): slurs,
  ties, octave lines (8va), hairpins, tuplet and volta brackets. homr never says when it misses half of one, and a
  single such slur could leave the score blank in the app. Broken ones are left out (a volta bracket is closed),
  the rest are renumbered so readers pair them correctly, and what was done goes into the quality report and shows
  in the Review window. Parts that came out shorter than the others are filled with rests (`rests.py`), because
  the app's renderer stops at the end of the shortest part. Notes an instrument can't play (below a cello's
  open C, say) mark their measures as suspicious. `lento-library recheck` puts earlier conversions through the
  same checks; the PC watcher does that by itself once for each new version of the checks.
- No instrument is assumed. A part with no instrument name printed beside it takes the instrument the file name
  names ("... - Violin.pdf"); otherwise it is called "Part 1", "Part 2"..., and the Review window asks which
  instrument it is. `--instrument NAME` names such parts NAME instead.
- Two staves joined by a brace are taken for one piano (homr decides this itself and writes one "Piano" part with
  two staves). When a label beside **each** staff names an instrument ("Violin", "Cello"), the converter splits
  them into two parts (`staff_split.py`; the labels are read in `homr_bridge.py`/`system_reader.pair_labels`). With
  no labels, a note goes in the quality report if the file name names more instruments than the score has
  one-staff parts ("Duo for violin and cello" read as one piano part). Either way, **Split into two instruments**
  in the Review window's Fix panel does it by hand for the part picked under Staff; then choose each instrument.
- A "system" is one line of music across the page (all the staves played at the same time).
- The quality rating combines homr's own confidence with musical checks (measures that don't add up, empty measures,
  key changes that undo themselves). It catches garbled pages, not every wrong note: always check a converted score.
  Details in [convertpdf-accuracy.md](convertpdf-accuracy.md).

## Code files

| File | What it does |
| --- | --- |
| `cli.py`, `__main__.py`, `app.py` | Starting points: `python -m lento_convertpdf` opens the window; with arguments it runs on the command line |
| `gui.py` | The desktop window (Tkinter): pick PDFs, convert, view and play the result |
| `omr_engines.py` | Finds the PDFs in a folder and converts them one by one |
| `repair.py` | Finds slurs, ties and lines that start and never end, leaves them out, and says what it did |
| `homr_runner.py` | Finds homr, checks the GPU, and runs homr as a separate program |
| `audiveris_runner.py` | Finds and runs Audiveris, the second engine (CPU, installed separately) |
| `legato_runner.py`, `legato_bridge.py` | Finds and runs Legato, the third engine; the bridge runs inside Legato's environment and turns its ABC into MusicXML |
| `homr_bridge.py` | Runs inside homr's environment, starts homr and records its confidence for the quality check |
| `system_reader.py`, `system_merge.py`, `instruments.py` | Reading orchestral scores one system at a time, using the instrument labels beside the staves |
| `pages.py`, `rests.py`, `multirests.py` | Leaving out pages without staves (title pages, blank pages); putting back the bars of multi-bar rests |
| `tuplets.py`, `meters.py` | Bars of the wrong length: triplets the print stopped marking, and time signature changes homr missed |
| `quality.py` | Rates each converted score OK, REVIEW or UNRELIABLE |
| `learned_fixes.py`, `score_diff.py`, `homr_training.py` | Learning from your corrections: automatic fixes for homr's usual mistakes, and retraining homr ([homr-learning.md](homr-learning.md)) |
| `musicxml_parser.py`, `audio_player.py`, `vst_catalog.py`, `models.py` | The window's MusicXML player and its instrument sounds |
| `pdf_splitter.py`, `split_tool.py`, `split_window.py`, `staff_detection.py` | The PDF splitter (one PDF with several pieces into one PDF per piece) |
| `build_exe.py` | Builds a standalone `Lento_ConvertPDF.exe` |

A standalone desktop tool to batch-transcribe sheet music PDFs into `.musicxml` files using **[homr](https://github.com/liebharc/homr)**, and preview the converted scores with an integrated **MusicXML Player** powered by the most popular open-source `.vst` / `.vst3` instrument plugins.

## Features

1. **Batch Folder Import & Per-File Selection**:
   - Imports all `.pdf` sheet music files from any chosen directory (with optional recursive subfolder scanning).
   - Interactive **`☑` / `☐` checkbox column** (plus *Select All*, *Deselect All*, *Invert Selection*, and *Select Unconverted Only* buttons) to choose which PDFs in the folder to convert.
2. **homr transcription on the GPU**:
   - Runs the real homr from its own environment, one call per PDF, with CUDA required by default.
   - No fallback: if homr cannot read a PDF, the file is marked failed with homr's reason and nothing is written.
3. **Integrated MusicXML Preview Player**:
   - Toggle between **5-Line Grand Staff Notation View** and **Multi-Instrument Color Piano-Roll View**.
   - Full transport controls: **Play ▶**, **Pause ⏸**, **Stop ⏹**, **Interactive Seek Slider**, **Tempo (BPM) override**, **Live Playhead Cursor**, and **Export to WAV**.
4. **Open-Source `.VST` / `.VST3` Instrument Sourcing & Rack**:
   - Automatically detects each instrument part in the converted MusicXML and assigns the top-recommended open-source VST plugin:
     - **Piano**: *Sfizz VST3 + Salamander Grand Piano V3* / *Dexed FM Synth VST3*
     - **Strings**: *Sfizz VST3 + Sonatina Symphonic / Virtual Playing Orchestra Strings* / *String Machine VST3*
     - **Woodwinds**: *Sfizz VST3 + Sonatina Symphonic Woodwinds*
     - **Brass**: *Sfizz VST3 + Virtual Playing Orchestra Brass* / *Odin 2 Hybrid Synth VST3*
     - **Guitar & Harp**: *Sfizz VST3 + FreePats Spanish Classical Guitar & Concert Harp*
     - **Organ & Harpsichord**: *setBfree Tonewheel & Pipe Organ VST3*
     - **Choir / Voice**: *Sfizz VST3 + Sonatina Symphonic Choir (SATB)*
     - **Percussion & Timpani**: *Geonkick Percussion & Timpani Synthesizer VST3*
     - **Universal Synth**: *Surge XT Open-Source Hybrid Synthesizer VST3*

## Setup

The step-by-step version, with every tool to install first, is the [PC setup guide](pc-setup.md). In short: Lento_ConvertPDF expects homr in a sibling folder (`..\homr`). To use another location, set `HOMR_PYTHON` or the path in the GUI.

```powershell
# homr, from the parent folder of this project (needs Git, uv and Poetry)
git clone https://github.com/liebharc/homr
cd homr
$env:POETRY_VIRTUALENVS_IN_PROJECT = 'true'
poetry env use (uv python find 3.12)
poetry install --only main --extras cuda
poetry run homr --gpu force --init      # downloads the models

# this project
cd ..\Lento
uv venv --python 3.12
uv pip install -e ".[dev]"
uv pip install winrt-runtime winrt-Windows.Foundation winrt-Windows.Foundation.Collections winrt-Windows.Globalization winrt-Windows.Graphics.Imaging winrt-Windows.Media.Ocr winrt-Windows.Storage.Streams
```

No CUDA toolkit is needed: the `cuda` extra installs the CUDA and cuDNN libraries.

## Running

```powershell
.venv\Scripts\python.exe -m lento_convertpdf                              # GUI
.venv\Scripts\Lento_ConvertPDF.exe "C:\path\to\pdfs" --output-dir "C:\out"  # command line
.venv\Scripts\python.exe -m lento_convertpdf.build_exe                    # build dist\Lento_ConvertPDF.exe
```

`--gpu force` (default) fails unless CUDA is really in use. `--gpu auto` and `--gpu no` allow the CPU.

## Audiveris, the second engine

[Audiveris](https://github.com/Audiveris/audiveris) is an older, actively maintained open-source OMR program. It runs
on the CPU, so it needs no graphics card and can work while homr has the GPU. Install it from its
[releases](https://github.com/Audiveris/audiveris/releases): on Windows the `windowsConsole` .msi is the better pick,
because it shows Audiveris's log (Java is included). Lento finds it in Program Files, on PATH, or in an `Audiveris` folder beside Lento (such as `D:\Coding\Audiveris`). Then choose **Audiveris** under *Engine* in the window, or:

```powershell
.\.venv\Scripts\Lento_ConvertPDF.exe "C:\path\to\pdfs" --engine audiveris               # finds it in Program Files
.\.venv\Scripts\Lento_ConvertPDF.exe "C:\path\to\pdfs" --engine audiveris --audiveris "D:\Apps\Audiveris\Audiveris.exe"
```

Its exports get the same OK / REVIEW / UNRELIABLE rating, but only from the musical consistency checks: Audiveris
reports no per-note confidence. Where it splits a PDF into movements, the first movement is kept and the export is
flagged. The PC watcher still uses homr.

## Legato, the third engine

[LEGATO](https://github.com/guang-yng/legato) is a 2025-26 research model (ICLR 2026) that reads a page with a
vision-language transformer and writes ABC notation; Lento turns that into MusicXML with the `abc2xml.py` in
Legato's repository. Its authors report Legato-2 beating Audiveris on every test set they tried, string quartets
included. Like homr it has its own Python environment, and it wants an NVIDIA GPU (the model is 0.9B parameters).

Set-up, once, beside Lento (needs Git and uv):

```powershell
cd D:\Coding
git clone https://github.com/guang-yng/legato
cd legato
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe torch==2.6.0 --index-url https://download.pytorch.org/whl/cu124
uv pip install --python .venv\Scripts\python.exe accelerate==1.8.0 transformers==4.54.0 numpy==1.26.4 pillow pyparsing tqdm fire Levenshtein huggingface_hub pypdfium2 ultralytics
```

The models are gated: sign in at huggingface.co, accept the terms on
[guang-yang/legato-2](https://huggingface.co/guang-yang/legato-2) (approved by hand by its author), make a read
token under Settings > Access Tokens, and run `.\.venv\Scripts\hf.exe auth login` in the legato folder. Keep the
Legato code up to date (`git pull` in the legato folder): Legato-2's pipeline (`legato.pipeline`) arrived in
December 2026.

The first conversion downloads Legato-2 (1.9 GB) as plain files into `D:\Coding\models\legato-2`, beside the
legato folder. Plain files, because Hugging Face's usual cache links files together, which Windows refuses without
Developer Mode (`WinError 1314`). To download it by hand:
`.\.venv\Scripts\hf.exe download guang-yang/legato-2 --local-dir D:\Coding\models\legato-2`. Legato's own
loader also fetches a vision encoder from Meta's gated Llama-3.2-11B-Vision; Lento skips that, because Legato-2's
file already holds the encoder.

Measured on this PC (RTX 4080 SUPER, December 2026), on the 7 hand-checked sheet-music-photos pages and their
photos: Legato-2 82.5% pitch / 80.2% strict F1 at about 90 s a page, homr 98.9% / 96.8% at about 14 s. homr stays
the default; Legato-2 is a second opinion. A system Legato-2 loses its way on (an annotation that never closes,
often at a rehearsal letter) is read again with 4 beams, cut back to its last bar line, or left out, and the
status line says which.

Then choose **Legato** under *Engine*, or `--engine legato`. Lento finds `D:\Coding\legato\.venv` by itself
(`--legato-python` or `LEGATO_PYTHON` point elsewhere). Legato-2's detector finds the systems on each page and each
system is read with the music so far as context; the pages are read one at a time (the detector shrinks its image
to 640 pixels, so a whole score stacked into one image, as the authors read it, loses its systems). Without the
pipeline, Lento reads each page with the first Legato model instead, and the status line says which. Licences: the
code is MIT, the Legato-2 weights are under the Llama 3.2 Community License plus AGPL-3.0 for its detector; fine
for personal use.

## Engine order and trying the next engine

In the app, **Settings › PDF conversion engines** sets which engines your PC uses, in what order, and whether it
tries the next one when a result looks wrong. The app saves this as `lento-convert.json` in the library folder;
the watcher reads it before each batch and passes it to the converter, so a change applies from the next
conversion. Without that file the converter uses homr only, as before.

| Setting | What happens |
|---|---|
| Keep it (no second engine) | Only the first engine reads each PDF. |
| Try the next if likely wrong (<80%) | When the first result is *unreliable* (under 80% of bars look right, or the layout was lost), or the engine fails or isn't installed, the next engine reads the PDF too. |
| Try the next if flagged at all (<95%) | The same, for any result flagged for checking. |

When more than one engine has read a PDF, the converter keeps the best reading: the better level first (good,
then review, then unreliable), then the higher estimate; on a tie, the engine higher in the list. The quality report
(`name.quality.json`, shown in Review) lists every engine tried under `engines_tried`, and the watcher log says
"trying Legato-2 next" and "engine used: ...". Each engine writes into a scratch folder, so the score in the library
is only replaced once, by the winner. If every engine fails, the earlier score is kept.

The same from the command line:

```powershell
.\.venv\Scripts\Lento_ConvertPDF.exe "C:\path\to\pdfs" --engines homr,legato --fallback unreliable
.\.venv\Scripts\Lento_ConvertPDF.exe --list-engines    # which engines this PC has (the app shows "Not installed")
```

Tests: `python -m pytest tests/convertpdf/test_engine_order.py tests/library/test_engine_settings.py -v`.
Adding an engine later: its runner here, its name in `VALID_ENGINES` (`models.py`) and `run_engine`
(`omr_engines.py`), and one line in `ENGINES` in `app/src/core/convert-engines.ts`.

## Cleanup, cross-check and the missing-line check

- **Cleanup** (on by default; Settings › Clean poor scans first, or `--cleanup off`): before a poor scan is read, a
  cleaned copy is made in a temporary folder. Pages lying sideways are turned upright (told by the clefs, which stand
  at the left), grey, shadowed or crooked pages get white paper, empty side margins are cropped so the music is drawn
  larger, small print is enlarged and blurry print sharpened. The original PDF is never changed. Review says what was
  done. Crooked pages are not straightened: homr follows each line's own slant.
- **Lines kept apart**: when no two staves anywhere in the PDF are joined by a line at the left, it is a part for one
  instrument, and homr isn't allowed to read two of its lines as instruments playing together. Review says when it
  tried to.
- **Missing lines**: after homr reads a PDF, the staves it read on each page are compared with the staves counted on
  the page. When a line of music was left out, the score is flagged for review and the note names the page.
- **Cross-check** (off by default; Settings, or `--cross-check`): a second engine reads every PDF too and the two
  readings are compared bar by bar. Bars they read differently get check marks, and a run of bars only one engine read
  means a line is probably missing. It takes about twice as long.

## Crop score area (reading only part of a PDF)

In the app, **Crop** beside a PDF in Convert (and **Crop score area** under
More in the Review window) opens the PDF's pages the way the splitter does. Cut between lines of music, untick the
sections to skip and press **Save crop**. That saves a small note beside the PDF, `<pdf stem>.crop.json`. When it
converts the PDF, the converter (`crop.py`) reads a temporary copy holding only the ticked sections, cut the same way
the splitter cuts a page (smaller page boxes, so nothing is redrawn). The PDF in the library is never changed. Page
numbers in the quality report are put back to the original PDF's, and the report starts with "read only the cropped
area: pages ...". Clear crop (or ticking every section) reads the whole PDF again. A crop on a PDF that already has
MusicXML applies when you Reconvert it.

## Fixing single notes on the PDF

In the Review window, press **Both** and then **Edit notes**. Tap a note (or rest) that the converter drew over the PDF; the
page zooms in on a phone, and **‹ ›** step from note to note. Then:

| Button | Key | What it does |
| --- | --- | --- |
| ▲ ▼ | ↑ ↓ (Shift: an octave) | Moves the note one line or space. Notes tied to it move too |
| ♭ ♮ ♯ | - = + | Makes it flat, natural or sharp, also for later notes in the bar that follow it |
| Note pictures, • | 7 to 2 (whole to 32nd), . | Changes its length, with its whole chord. What follows in the bar moves along |
| Rest / Note | 0 | Makes the note a rest, or a rest a note |
| Add note | N | Then tap each missing note where it is printed. Press it again to stop |
| Delete | Delete | Takes the note out. What follows in the bar moves up, so no gap is left |
| Bar | | Shows **+ Bar before**, **+ Bar after** and **Delete bar**, for the chosen note's bar. They change every part |
| Undo | Ctrl+Z | Takes back the last fix |
| Done | Esc | Leaves editing. **Approve** then saves all fixes |

The line above the buttons says how many beats the bar has, in yellow when that isn't what the time signature asks for.

An added note takes its pitch from the staff line or space it is printed on (with the key and earlier accidentals in the
bar), and its length from the notes beside it, so check the length. Tapped above or below another note, it joins that
chord. A bar the converter left out: choose a note in the bar before it, press **+ Bar after**, wait a few seconds while
the notes are lined up with the PDF again, then add its notes from left to right.

Bars with no red notes over them couldn't be found on the PDF for certain. Reach them with **‹ ›**: the bar, or its whole
line, is highlighted instead of the note. A note added there goes after the chosen one.

The fixes are saved like any other in Review, so they count as corrections homr can learn from
([homr-learning.md](homr-learning.md)).

## A full score and a separate part in one PDF

Many cello and piano PDFs hold the full score (the piano with the cello line printed small above it) and then, or first,
the cello part on pages of its own. Read from start to end, the music would come out twice. So the converter
(`score_and_part.py`) counts the staves on each page and, when all the score's pages are together and all the part's
pages are together, reads the two on their own and joins them into one MusicXML: the cello line from its own part, the
piano from the full score.

- A PDF with two pieces, each a score and its part, is read whole: split it first.
- They are lined up bar by bar (`lento_library/join.py`), by the score's own cello line when it was read (the same notes,
  even if printed for an instrument in another key), else by the shape of the bars.
- A bar only one of them has gets a bar of rest in the other, a check mark, and puts the score up for review.
- A reading that left music out (Audiveris keeps only the first movement) is joined only when its cello line has the
  same notes as the part.
- The small cello line in the score is easy to miss. When homr finds it in some lines of music and not in others, the
  score is read again with the piano's two staves alone (`piano_only.py`); the cello comes from its own part anyway.
- When the best readings of the two don't line up, the readings by the other engines tried are joined instead, if they do.
- When still more than a quarter of the bars don't line up, the two are probably not the same music: the PDF is read whole, as
  is any other mix of pages (several pieces, each with its part: split those first).
- The quality report says which pages were which. The MusicXML keeps them too (`lento-part-pages`,
  `lento-score-pages`), so the alpha practice screen follows along on the part's pages.
- `--score-and-part off` reads every PDF from start to end.

## Flat, the paid online engine

Flat (flat.io) reads PDFs online; each page costs a Flat credit (about 10 to 33 cents). Put your Flat API token in
Settings › Flat API token: it is saved in `lento-secrets.json` in the library folder for the PC only, never on the phone
and never on the command line (the watcher passes it as the `FLAT_API_TOKEN` environment variable). Then either turn Flat
on in the engine list (best last, with "try the next engine" on, so it only rescues PDFs the free engines got wrong) or
press Review › More › Send to Flat for one PDF. The PC uploads the PDF, waits for Flat, deletes the job on Flat, and runs
the same checks as for the other engines.

## Comparing engines (and homr on GPU vs CPU)

```powershell
.\.venv\Scripts\python.exe tests\convertpdf\compare_engines.py --keep out\engines
.\.venv\Scripts\python.exe tests\convertpdf\compare_engines.py --scores "G:\My Drive\Sheet Music\Cello\pieces" --limit 20 --keep out\engines
```

Runs every PDF that has a reference MusicXML beside it (the test fixtures by default, or any folder, such as
MuseScore files the library exported to both PDF and MusicXML) through homr on the GPU, homr on the CPU and
Audiveris, and writes `engine-comparison.md` and `.csv`: pitch and strict F1 against the reference, time taken, and
how closely homr's CPU reading matches its GPU reading. `--variants homr-gpu audiveris` runs only some.
Page images (.png, .jpg, …) work as well as PDFs. For the free [sheet-music-photos](https://github.com/liebharc/sheet-music-photos)
dataset, point `--scores` at its `scans` folder: each hand-checked page (`page.pdf` + `page.musicxml`) and each photo
of it is scored; pages with only homr's own reading (`reference.musicxml`) are left out because they favour homr.

Measured 2026-11-25 on the fixtures: homr is as accurate on the CPU as on the GPU (97.4% pitch and 92.9% strict
F1 on average for both; the two readings agree 99.6%), but takes about 1.8 times as long.

## Splitting a PDF of several pieces

A quick tool of its own (no homr or GPU needed). It proposes the pieces beside a preview of the pages; nothing is
written until you press Split, and the original is never changed. Check the proposals: scans are often cut wrongly.

```powershell
.venv\Scripts\python.exe -m lento_convertpdf.split_tool "C:\path\to\album.pdf"  # or no file, to browse for one
.venv\Scripts\python.exe -m lento_convertpdf.split_tool --install                 # right-click > Send to, and a desktop icon to drop PDFs on
```

The pieces go to a new folder beside the PDF, or to `inbox/` for a PDF in a Lento library's `pieces/`.

The app can split a PDF too, on a phone as well as the PC: in Convert, press Split on a
PDF (or "(N pieces?)" in a Library piece's window). It names the pieces and folder the same way and saves them to the library's `inbox/` in Drive. It can
suggest where pieces start (Suggest splits) and cut a page partway down, between two lines of music, like this tool.
Within about a minute and a half the PC's watcher files the saved pieces in the library by itself, one batch per split PDF
(`inbox/<name> (split)`), with the names it gives them.

## Tests

```powershell
.venv\Scripts\python.exe -m pytest -m "not homr_gpu"                 # fast
.venv\Scripts\python.exe -m pytest -m homr_gpu -s -W ignore          # real homr, prints accuracy
.venv\Scripts\python.exe tests\convertpdf\compare_musicxml.py reference.mxl output.musicxml
```

Any `name.pdf` with a matching `name.mxl` or `name.musicxml` under `tests/fixtures` becomes an accuracy test.
Export flags, measured accuracy and orchestral limits are described in [convertpdf-accuracy.md](convertpdf-accuracy.md).
Minimum scores go in `tests/fixtures/baselines.json`, for example `{"name": {"pitch_f1": 0.9, "strict_f1": 0.85}}`.
Scores without a baseline are measured and printed, then skipped.
