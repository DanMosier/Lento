# The OMR engine benchmark

This compares PDF-to-MusicXML engines (homr as Lento runs it, plain homr and its forks, Clarity-OMR, copista-28m,
PartiScan, Sheet Music Scanner, and later others) on the same test pages, each with a known right answer. It answers
one question: is any engine better than what Lento uses today, and on what kind of page?

It lives apart from the converter. Nothing here changes how the watcher converts your scores.

## What you need

- The Lento `.venv` (see [pc-setup.md](pc-setup.md)), `uv` and `git`.
- Google Drive for Desktop running (the imported pieces are copied from your library once).
- About 25 GB free on D: for the engines and their models.
- The graphics card. Everything also runs on the CPU (`-Cpu`), only slower.

## Step by step

Open PowerShell in `D:\Coding\Lento`.

1. **Install the engines** (once, 20 to 40 minutes):

   ```powershell
   .\install-engines.ps1          # the quick-round engines
   .\install-engines.ps1 -All     # all of them
   ```

   Each engine goes to `D:\Coding\omr-engines\<name>` with its own venv, at the exact commit in
   `lento_bench\engines.json`. The summary at the end says which are ready. Check any time with:

   ```powershell
   .\.venv\Scripts\python -m lento_bench.cli engines
   ```

2. **Build the benchmark** (once; `run-tests.ps1 engines` does this for you the first time):

   ```powershell
   .\.venv\Scripts\python -m lento_bench.cli build
   .\.venv\Scripts\python -m lento_bench.cli list
   ```

   This copies every test page and its answer key into `D:\Coding\datasets\lento-benchmark` and writes
   `manifest.json` with a fingerprint (sha256) of each file. After that the folder is frozen: building again only adds
   what is missing, and tells you if a source changed instead of replacing it. That way a result from today can be
   compared with one from next year.

3. **Run the quick round** (a few hours on the graphics card, as a first guess):

   ```powershell
   .\run-tests.ps1 engines
   ```

   Or the whole thing (days, at about 20,000 page readings): `.\run-tests.ps1 engines-full`. Better: after the quick round, run the full sets on only the best engines with `lento-bench run --engines homr-lento <best> <second>`. If the PC sleeps or you stop it, run the same
   command with `--name` of the old run and it carries on where it stopped:

   ```powershell
   .\.venv\Scripts\python -m lento_bench.cli run --quick --name 2026-12-17_2100
   ```

4. **Read the report**: `D:\Coding\datasets\lento-benchmark\runs\<date>\summary.md`. Print it again with
   `.\.venv\Scripts\python -m lento_bench.cli report`.

## Pausing

The benchmark waits by itself, between pages, while:
- a game runs: any program from a Steam, Epic, GOG or Xbox games folder. To add other folders, put
  `{"game_folders": ["D:\\Games"]}` in `pause.json` in the benchmark folder.
- the watcher has conversions waiting, so your scores always come first.
- something else is using the graphics card.
- it is outside the hours you gave with `--hours 23-7`.

To pause it yourself, run `.\pause-benchmark.ps1`, and `.\resume-benchmark.ps1` to go on. From the phone, create
`bench-pause.json` in the library's `requests` folder on Google Drive, and delete it to go on. A pause by you, from
the phone, or a game starting stops the page being read within a few seconds. That page is read again later. Going on
takes up to half a minute.

An abrupt stop is fine too: Ctrl+C, closing the window, a crash or a power cut. It loses at most the page being read.
Run `.\run-tests.ps1 engines --continue` (or `engines-full --continue`) and it carries on with the last run.

Outside engines run at low priority, so the desktop stays responsive.

## The test sets

| Set | What | Answer key |
|---|---|---|
| fixtures | 2 synthetic scores from the repo (a smoke test) | the MusicXML they were made from |
| imported | 20 pieces you added as MusicXML, drawn as PDFs by the PC (`lento_bench\picks.json`) | your MusicXML |
| imported-scan | the same PDFs made to look scanned (tilt, blur, grain, specks, JPEG) | your MusicXML |
| photos | hand-checked phone photos (github.com/liebharc/sheet-music-photos) | page.musicxml |
| quartet-cello | quartet cello parts in `D:\Coding\datasets\quartet-cello` (if there) | its MusicXML |
| gregology-photos | 114 iPhone photos of 18 printed pages (CC BY 4.0) | the printed sheet's MusicXML |
| gregology-survey | OpenScore string quartet cello part pages (CC BY 4.0) | OpenScore's MusicXML |
| corrections-heldout | scores you corrected by hand that retraining never learns from | your corrected MusicXML |

Some engines learned from some of these sets (OpenScore quartets in particular). Those pages carry a
`trained-on:openscore` flag so their numbers can be read with care.

## The columns

- **Strict F1**: share of notes right in both pitch and length, from 0 to 1 (1 = perfect). A failed page counts 0.
- **Pitch F1**: the same, pitch only.
- **Cello strict**: strict F1 of the cello part alone (what matters most for practice).
- **+Lento strict**: the engine's reading after Lento's own clean-up (part names, multirests, repairs).
- **Bars right / Parts right**: pages where the number of bars / parts matches the answer key.
- **s/page**: seconds per page.
- **Flagged**: pages Lento's own check would send to Review.

## How sure can we be? (the 95% range)

Each average comes with a 95% range. The range is worked out by piece, not by page: every page, photo or scan-like
copy that shares one answer key counts as one piece, because an engine that trips over a piece usually trips over all
of it. So 114 photos of 18 printed pages count as 18 pieces. With a handful of pieces the range is wide, which is the
honest answer. It narrows as pieces are added, and fastest when they are added at every difficulty level. Adding
more easy pieces narrows it without saying anything about the hard ones.

The section **Better or worse than homr-lento** compares each engine with what Lento uses today on the same pages.
"Clearly better" means the whole range is above 0. Worth switching means above +0.02.

## How hard is each page to read?

`lento-bench difficulty` lists the test pages from easiest to hardest to *read*. This is not how hard they are to
play, and scan quality is left out. It uses the ladder from OMR research:

1. **monophonic**: one voice per staff
2. **homophonic**: chords, but every note of a chord starts and ends together
3. **polyphonic**: two or more voices on one staff
4. **pianoform**: voices across a grand staff

On top of the level, a 0-100 score adds points for notes per bar, number of parts, tuplets, accidentals outside the
key, ledger lines, grace notes, clef changes and hidden staves. The weights are in `lento_bench/difficulty.py`.
They are a first guess. Once there are enough results, check which of them really predict engine mistakes, using
`difficulty.csv` and `pages.csv`, and reweight them. The report's **By difficulty** table shows strict F1 at each
level and in three bands (easy, medium, hard), so you can see where each engine starts to fail.

`pages.csv` in the run folder has one line per page and engine, and every reading is kept beside it
(`<engine>\<set>\<name>.musicxml` plus `.log.txt`), so you can open any one in MuseScore.

## Adding an engine

Add an entry to `lento_bench\engines.json` (copy one of the `cli` ones: its repo, a pinned commit, how to install it
and the command that reads one PDF or page). For a quick local change without editing the repo, put
`engines.local.json` in `D:\Coding\omr-engines` with only the fields to override. Then
`.\install-engines.ps1 <name>` and `lento-bench run --engines <name> homr-lento`.

## The homr testbed

`homr-testbed` is a second copy of homr for trying ideas, in its own folder (`D:\Coding\omr-engines\homr-testbed`).
The converter never uses it, and a benchmark run includes it only when you name it. The idea in it now: homr finds the
note heads on a page separately from reading the notes, so `lento_bench/homr_testbed.py` compares the two, reads the
lines that disagree again from a slightly changed picture, and keeps the new reading only if it disagrees less. Three
passes at most. `homr-testbed-1` is the same copy with one pass, so the two differ only in the repeats:

```powershell
.\install-engines.ps1 homr-testbed homr-testbed-1
.\.venv\Scripts\python -m lento_bench.cli run --engines homr-testbed-1 homr-testbed homr-lento
```

Each page's log ends with how many lines were read again and how many got a better reading.

## When a new engine wins

The rule from the plan: an engine becomes the default only if it beats homr-lento by at least 0.02 strict F1 on
imported-scan, photos and the quartet sets, the cello part is not worse, and it is at most twice as slow. It becomes the
fallback (tried when homr's reading gets flagged) if it rescues at least a quarter of homr's flagged pages.
