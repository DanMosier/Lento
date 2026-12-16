# How homr learns from your corrections

**In plain words:** every time you fix a homr reading (in the app's Review window, in MuseScore, or by swapping in a
Soundslice reading) or approve one as it is, your PC compares it with what homr first wrote. That shows exactly what
homr got wrong. Lento counts those mistakes across your whole library, fixes the ones it safely can in every new
conversion, and keeps the corrected scores so that homr itself can later be retrained on your own editions.

There are two parts. The first runs by itself on your PC; the second you start by hand once there is enough to learn
from.

## 1. The corrections log (automatic)

The PC watcher does this in the background, between other jobs. Nothing to install.

```mermaid
flowchart LR
    Fix["You fix or approve a score"] --> Keep["homr's first reading is kept as name.musicxml.orig"]
    Keep --> Diff["Compared bar by bar (score_diff.py)"]
    Diff --> Rec["corrections/piece/name.json + both scores"]
    Rec --> Sum["corrections/summary.md: homr's most common mistakes"]
    Rec --> Rules["corrections/rules.json: which automatic fixes are on"]
    Rules --> Next["Every new conversion"]
```

What is saved, all in your library folder on Google Drive (never in the public repository):

| File | What it is |
| --- | --- |
| `corrections/<piece>/<score>.json` | Every difference, with the bar, page and line of music it is on |
| `corrections/<piece>/<score>.reading.musicxml` | homr's reading before you corrected it |
| `corrections/<piece>/<score>.corrected.musicxml` | Your corrected score (kept even if the PDF is converted again) |
| `corrections/summary.md` | The mistakes homr makes most, and which fixes are on. Open it in Drive. |
| `corrections/rules.json` | The automatic fixes, written by the watcher |
| `corrections/overrides.json` | Optional: force a fix on or off (see below) |

The app shows a short version in **Settings › PDF conversion engines**.

Kinds of mistake it tells apart: a barline where there is none (a dashed line), a missed barline, a whole line of music
left out, bars left out or added, wrong clef, key or time signature, a note in the wrong octave, a wrong sharp or flat,
a wrong note, a wrong note length, and notes too many or too few. Tempo and instrument names you change are counted as
edits, not mistakes.

A MuseScore correction: open the converted `.musicxml` in MuseScore, fix it, and save it as a `.mscz` with the same
name in the same folder. The watcher keeps homr's reading, exports your corrected MusicXML over it, and leaves the
scanned PDF beside it alone.

## 2. Automatic fixes

Applied to every new homr reading before it is checked, and listed in Review ("fixed homr's usual mistakes: ...").

- **Tenor clef read as alto** (cello, double bass, bassoon, trombone). homr then writes every note a third too high.
  The clef is put right and the notes move with it, keeping the key's sharps and flats and any written accidental.
  Skipped where the notes would end up below what the instrument can play.
- **Dashed line read as a barline.** Two short bars in a row that together make one full bar, in every part, with an
  ordinary line between them, are joined.

They learn from you: if you undo a fix in two scores (and in at least a quarter of the scores it was used in), it is
turned off. A clef mistake you correct the same way in three scores, for an instrument none of your corrected
scores really writes in that clef, becomes a new automatic fix.

To force a fix on or off, on the PC:

```powershell
.\.venv\Scripts\lento-library.exe corrections --root "G:\My Drive\Sheet Music\Cello" --fix merge_bars off
.\.venv\Scripts\lento-library.exe corrections --root "G:\My Drive\Sheet Music\Cello" --fix merge_bars auto   # back to what your corrections say
```

`lento-library corrections` on its own prints the summary.

## 3. Retraining homr (by hand, on the PC's GPU)

homr reads each line of each instrument with a neural network (a "transformer"). Retraining continues homr's own
training a little further on your staff pictures and their corrected notes, so it gets better at your editions.
It is worth a try once about **300 staff lines** are collected: Settings and `summary.md` show how many there are.
Only scores you approved in Review, or corrected in MuseScore, are used.

Once, install homr's training packages (several GB) in homr's folder:

```powershell
cd D:\Coding\homr
poetry install --with dev --extras cuda
```

Then, from the Lento folder:

```powershell
.\.venv\Scripts\lento-library.exe homr-train status --root "G:\My Drive\Sheet Music\Cello"
.\.venv\Scripts\lento-library.exe homr-train all --root "G:\My Drive\Sheet Music\Cello"
```

`all` runs four steps (each can also be run on its own):

1. **dataset**: homr reads each corrected PDF again and saves every staff picture. Its reading is lined up with your
   corrected score, and each line of music that lines up cleanly gets its right answer. One piece in five (always the
   same ones) is held out and never trained on. Scores where instruments come and go, piano grand staves and lines
   under multi-bar rests are skipped for now.
2. **train**: continues from homr's published weights, gently (a few passes, small steps), and saves the new model.
   About an hour per few hundred staves on the RTX 4080 SUPER.
3. **evaluate**: reads the held-out scores and Lento's test scores with the current model and the new one, and counts
   each one's mistakes against the right answers.
4. **promote**: only if the new model makes at least 5% fewer mistakes on your held-out scores, and no more on the
   test scores. New conversions then use it, and Review says "read with homr retrained on your corrections".

`homr-train unpromote` goes back to homr's own model at once. Models and pictures stay on the PC in
`D:\Coding\models\homr-lento`.

## Code

| File | What it does |
| --- | --- |
| `lento_convertpdf/score_diff.py` | Compares a reading with its corrected score and sorts the differences into kinds |
| `lento_convertpdf/learned_fixes.py` | The automatic fixes |
| `lento_library/corrections.py` | Records, summary and rules in `corrections/`; run by the watcher |
| `lento_convertpdf/homr_training.py` | `lento-library homr-train`: dataset, train, evaluate, promote |
| `lento_convertpdf/homr_bridge.py` | Inside homr: saves staff pictures (`LENTO_STAFF_DUMP`) and reads with a retrained model (`LENTO_HOMR_MODEL`) |
| `lento_convertpdf/homr_tokens.py`, `homr_finetune.py` | Run inside homr's environment, with homr's own training code |

Tests: `tests/convertpdf/test_learned_fixes.py`, `tests/convertpdf/test_homr_training.py`,
`tests/library/test_corrections.py` (run with `.\run-tests.ps1` as usual, see [TESTING.md](TESTING.md)).

## Stray pieces from corrections/ (fixed in PR #128)

Before PR #128, Import › Import new PDFs read the `corrections/` folder too, so homr's learning copies
(`<stem>.reading.musicxml`, `<stem>.corrected.musicxml`) were listed as new pieces and, when a plan was applied,
filed into `pieces/` as "… score reading" / "… score corrected". Import now skips `corrections/`.

To clean up the ones already filed (`lento_library/strays.py`):

- The PC watcher writes the list by itself: `requests/stray-pieces-plan.csv` in the library folder. Nothing moves.
  Strays whose names don't say "reading" or "corrected" are listed first, flagged in the `check` column.
- `lento-library strays --apply` (or a `requests/strays__<id>.json` file with `{"step": "apply"}`) moves what that
  list holds, and only that, to `Deleted (recoverable)`, the same place a delete in the app goes. homr's learning
  records made from the strays go to `Deleted (recoverable)/corrections/`. The real `corrections/` copies stay.
- `lento-library strays --undo` (or `{"step": "undo"}`) puts it all back.
