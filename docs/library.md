# Score library (Google Drive)

**In plain words:** all your sheet music lives in one Google Drive folder with a fixed layout. A PC program,
`lento-library`, keeps that folder tidy and writes `library.json`, a list of every piece that the app reads to show
your Library. The same program's **watcher** converts PDFs you queue from the app. New here? Read
[How Lento works](how-it-works.md) for the big picture and [PC setup](pc-setup.md) to install it.

Your scores live in one Google Drive folder. You organize it on your PC (Google Drive for Desktop shows it as a normal
folder), and the app's **Library** tab reads it on your phone, tablet or PC.

## Layout

```
Lento Library/                      the folder you connect in the app
  library.json                      index the app reads; made by `lento-library build`, don't edit by hand
  catalog.csv                       one row per PDF: composer, title, edition, technique tags (edit in Excel)
  tags.md                           the allowed technique tags
  inbox/                            new downloads waiting to be filed
  requests/                         "Make MusicXML" requests left by the app
  Originals (pre-split)/            whole book PDFs after they were split; Lento doesn't read this folder
  pieces/
    bach_cello-suite-1-prelude_bwv1007/
      bach_cello-suite-1-prelude_bwv1007__barenreiter.pdf
      bach_cello-suite-1-prelude_bwv1007__barenreiter.musicxml        same name as its PDF
      bach_cello-suite-1-prelude_bwv1007__barenreiter.quality.json    Lento_ConvertPDF's rating, if converted
      bach_cello-suite-1-prelude_bwv1007__barenreiter.marks.json      your fingerings, bowings and notes (made by the app)
```

### Lento App Data

To keep the library folder down to the music, Lento's own files live in a folder of their own, `Lento App Data`:
`library.json`, `catalog.csv`, the other `.json` and `.csv` files, `requests/`, `_cleaned/`, `corrections/`,
`Deleted (recoverable)/`, `Originals (pre-split)/` and `Lento Example Pieces/`. Wherever this page or a record names
one of them, it is in there. `pieces/`, `inbox/`, `Practice log/` and the Cello Master Repertoire List stay outside.

A library from before 2026-12-25 is moved by the watcher (`lento_library/app_data.py`), once, after an updated app has
opened the library (it leaves `requests/_app_data.json`). The watcher's lanes stop for it, the conversion after the
PDF it is on. If a file is in use, everything goes back and it is tried again 15 minutes later; the log says so. An app
that hasn't updated yet may still leave a file in the old place: the watcher carries it over within a minute, and keeps
it in `Lento App Data/Older copies` when there is already one of that name. (`Lento app data` in My Drive is something
else: the copy of `library.json` the PC uploads itself.)


- **piece_id** (the folder name): `composer_short-title[_catalog]`, lowercase, hyphens inside a part,
  e.g. `saint-saens_the-swan`, `faure_elegie_op24`. The practice list uses the same id.
- **Readable names** (optional, `lento-library rename` or Settings › Readable names): the folder becomes
  `Composer - Title` from catalog.csv, the score `Composer - Title.pdf` and other variants `Composer - Title [cello].pdf`.
  That name is then the piece's id everywhere (catalog, setlists, works, requests). Both kinds of folder work side by
  side. See "Readable names" below.
- **One PDF and one MusicXML per piece.** A cello part and a piano part are two pieces, kept together in a work. The PC files
  every new score that way; see "One PDF per piece" below for pieces that hold more.
- **Files:** `<piece_id>__<variant>.pdf` (variant = edition or part, e.g. `imslp-grutzmacher`, `cello-part`).
  MusicXML sits right beside its PDF with the same name (`.musicxml` or `.mxl`). That pairing is how the library
  knows which PDFs have MusicXML: `library.json` marks each PDF with its MusicXML, and each piece with `"musicxml": true/false`.
- Each MusicXML's size goes in too: `"instruments"` (how many parts) and `"bars"`, shown in the Library list and a piece's
  window. They are counted once per score and remembered in `requests/_sizes.json`, so rebuilding the index stays quick.
- Each file also gets `"discovered"`: when the library first found it (UTC; a PDF's MusicXML has `"musicxml_discovered"`),
  and each piece the earliest of its files. It shows as **Imported** in the Library list (sortable, newest first) and in a
  piece's window. The dates are remembered in `requests/_discovered.json`. A file found for the first time gets its
  creation time on the PC (on Windows and Drive for Desktop, a move keeps that and a copy resets it), so files that were
  already there got the day they arrived in Drive. A file renamed or moved to another piece keeps its date.
- **Last played** in the Library list (just before Imported, sortable, newest first) and in a piece's window is the last time
  the piece was opened from the Library, in Practice or as a PDF to read. A work shows its latest movement's date. It is
  kept in `lento-lists.json` with favorites and setlists, so all your devices share it.
- A piece with no catalog row still shows up, named from its id.

## On the PC

```powershell
cd "G:\My Drive\Lento Library"                      # wherever Drive for Desktop shows the folder
lento-library add inbox\download.pdf faure_elegie_op24 imslp   # file a new PDF and add its catalog row
lento-library check                                 # find misnamed files, missing catalog rows, unknown tags
lento-library build                                 # rewrite library.json; run after any change
lento-library convert                               # make MusicXML for the PDFs requested from the app
lento-library convert --missing                     # ...or for every PDF that has none yet
lento-library convert faure_elegie_op24             # ...or for named pieces
lento-library watch --install                       # convert queued PDFs automatically whenever this PC is on
                                                    # (convert and watch also export MuseScore files: see below)
```

**The watcher.** `lento-library watch` keeps running and looks at `requests/` every 30 seconds (`--interval` to
change). When the app queues a PDF, the watcher converts it and rebuilds `library.json`, so it shows up on the phone
after a Refresh. It also rebuilds `library.json` when it starts and whenever score files, `catalog.csv` or `tags.md`
change by hand (added, moved or renamed in Drive), so `lento-library build` is never needed while it runs. It writes `requests/_status.json` on every look; the app's Import screen reads it to show
whether the PC is on, what it is converting and what finished. A PDF that fails is set aside as
`requests/failed__<name>.json` (shown in the app as "last try failed"), so it isn't retried forever; queueing it again
tries once more. `--install` starts the watcher hidden at every Windows sign-in (a small file in your Startup folder,
logging to `requests/_watch.log`); `--uninstall` removes it. If Google Drive isn't running yet when you sign in, the
watcher waits for the library folder to appear (the tray icon is grey meanwhile) and starts once Drive mounts it. Run `--install` from the library folder, with the same
Python that has Lento_ConvertPDF installed.

**The tray icon.** On Windows the installed watcher shows a small round icon with a note in the system tray (next to
the clock; Windows may tuck it under the ^ arrow, and you can drag it out to keep it in view). It is teal while the
watcher waits and amber while homr converts (or MuseScore exports). Hovering shows the piece being converted, how far
the batch is and about how long is left, and a notification pops up as each piece finishes or fails. Its menu opens
the library folder, the log and the app; **Quit watcher** stops the watcher, ending a conversion under way (that PDF
stays queued and converts the next time the watcher starts). The icon is fed the watcher's status directly, so it
reads no files and does no work between updates. Run `lento-library watch --tray` to get it in a window you started
yourself, or `--install --no-tray` to start at sign-in without it.

**Page progress and failure reasons.** While homr converts a PDF it reports each page it starts, so the tray's hover
text and the app's Queue tab show "page 3 of 8" and a better time estimate. When a PDF fails, the reason homr gave
(for example "homr could not read page 3: No staffs found") goes into the log, the tray notification,
`_status.json` (`results[].error`), the set-aside request file, and `library.json` (`convert_error`).

**Updating itself.** The installed watcher runs with `--auto-update`: every five minutes while it is idle it checks
GitHub, and when a pull request has been merged it fast-forwards the repository it runs from, reinstalls if
`pyproject.toml` changed, and restarts with the new code (the tray says so). It never merges or overwrites local edits:
a repository with uncommitted changes is left alone (the log says why). Needs `git` on the PATH. Install with
`--no-auto-update` to turn it off.

**MuseScore files.** Put a MuseScore file (`.mscz`, or the older `.mscx`) in a piece folder, named like the others
(`<piece_id>__<variant>.mscz`; `lento-library add` files it from the inbox too). `convert` and the watcher export it to
a MusicXML and a PDF of the same name beside it, using MuseScore itself without opening its window, add a catalog row
for the PDF, and rebuild `library.json`. These exports are exact, so the app shows a green **MuseScore** badge instead of
"check". Changing the MuseScore file exports it again. MuseScore 4 (or 3) must be installed on the PC; it is found in
the usual install folder, or give `--musescore "C:\path\to\MuseScore4.exe"` (or set `LENTO_MUSESCORE`). If it isn't
installed, the app's Import screen says so. All the files go in one MuseScore run, because it is slow to start.

**PDFs made from MusicXML.** Any piece that has a MusicXML but no PDF beside it (a generated exercise, a MusicXML
you downloaded or added by hand) gets one automatically: the watcher makes it while the PC is idle, a few files at a
time, named like the MusicXML (`<piece_id>__<variant>.pdf`). It uses MuseScore if it is installed (best looking);
otherwise **Verovio**, a free engraver that comes with Lento, draws the pages and Microsoft Edge (already on every
Windows PC) or Chrome prints them to PDF, hidden. Nothing to set up.

- It **never overwrites a PDF it didn't make**. If a PDF of that name is there, that MusicXML is skipped.
- Each PDF it makes has a small record beside it, `<name>.rendered.json`. That is how Lento knows the PDF is a drawing
  of the MusicXML and not a scan: it is never graded, read for splitting, cleaned or converted (a conversion asked for
  anyway is set aside with "This PDF was made from its MusicXML"), and the app's PDF button says "Made on your PC from
  the MusicXML" when you hover it.
- If the MusicXML changes later (a fix from the Review window, an exercise written again), the PDF is made again, but
  only if it is still exactly the PDF Lento made. Replace it with your own PDF and Lento leaves it alone from then on
  (delete the `.rendered.json` too if you like).
- Deleting or rejecting the MusicXML takes the PDF Lento made from it along to "Deleted (recoverable)", and undo brings
  both back. A scan, or a PDF you put in its place, stays.
- Pieces with a MuseScore file are skipped: MuseScore's export makes their PDF.
- MuseScore draws scores even when a bar's notes don't add up to its time signature. One it can't draw at all is tried
  with Verovio.
- A MusicXML that neither can draw is listed in `requests/_make_pdfs.json` with the reason, and tried again only once
  it changes. The watcher log (Settings) shows a `made PDF:` line for each PDF.

By hand, in PowerShell in the library folder:

```powershell
lento-library make-pdfs --dry-run          # list what it would make, make nothing
lento-library make-pdfs                    # make them all now
lento-library make-pdfs bach_suite-1-g     # only these pieces
lento-library make-pdfs --engine verovio   # use Verovio even if MuseScore is installed
```

The code is `lento_library/make_pdfs.py`; the tests are `tests/library/test_make_pdfs.py`
(`python -m pytest tests/library/test_make_pdfs.py -v`).

**Score headers that match the library.** Each MusicXML's title, composer and year are set to the piece's details in
`catalog.csv` (what Library > piece > Edit saves), so every score says the same as the library. The watcher does it
while idle, and again whenever you edit a piece's details.

- The title is printed centred at the top of the first page at **20 pt**, and "Composer (year)" on the right under it
  at **11 pt** (MuseScore's own defaults are 22 and 11). Old title and composer text in the file goes, so it isn't
  printed twice; other text (copyright, editor) stays.
- Inside the file: `<work-title>` is the title (a `<movement-title>` is taken out, as the app would show it as a
  second title), `<creator type="composer">` the composer, and the year goes in
  `<miscellaneous-field name="year">`, since MusicXML has no field of its own for it.
- Only what the catalog has is used: a piece with no title in the catalog keeps the title its MusicXML has.
- Only the header changes; the notes are left byte for byte. It is not a correction, so there is no `.orig`, but the
  header each file had before is kept in `requests/_headers.json`, and `lento-library headers --undo` puts it back.
- PDFs Lento drew from the MusicXML are drawn again with the new header. (Verovio draws every header line at one size,
  so Lento makes the title 1.5 times bigger on its pages, the size Verovio gives a title of its own.)

```powershell
lento-library headers --dry-run          # list what would change, change nothing
lento-library headers                    # do them all now
lento-library headers bach_suite-1-g     # only these pieces
lento-library headers --undo             # put the old headers back (stop the watcher first, or it syncs them again)
```

The code is `lento_library/headers.py`; the tests are `tests/library/test_headers.py`.

`convert` runs Lento_ConvertPDF (homr on the GPU) as a separate program, saves each MusicXML beside its PDF, keeps any
MusicXML that already exists, clears the finished requests and rebuilds `library.json`. You can still use
Lento_ConvertPDF's own window for a batch; run `lento-library build` afterwards so the app sees the results.

## Generated practice days (scales and arpeggios)

Lento can write a full Galamian-style practice day for any major key straight into the library, on your own PC, with
no notation program needed. Open PowerShell in the library folder and run:

```powershell
cd "G:\My Drive\Lento Library"            # wherever Drive for Desktop shows the folder
lento-library exercise --key g              # one key: G major
lento-library exercise --key d-flat f       # several keys
lento-library exercise                      # all 12 keys
lento-library exercise --key c --overwrite  # write one again (for example after Lento updates the exercise)
```

Keys are written `c g d a e b f-sharp d-flat a-flat e-flat b-flat f`. Each day goes into
`pieces/exercises_galamian-day-<key>-major/` as `..._score.musicxml`, gets a catalog row (composer "Exercises",
genre "Exercises, scales and arpeggios", so searching **exercises** in the app's Library finds it), and
`library.json` is rebuilt, so it shows up on the phone after a Refresh. A day that is already there is left alone
unless you add `--overwrite`; its catalog row is never duplicated.

What's in a day (about 100 bars): one-octave scales on each string; the three-octave scale détaché, martelé,
spiccato, dotted, reversed dotted and with a moving accent, then accelerating from 2 to 24 notes per beat (with
Feuillard's No. 19 fingering); five arpeggios (major, 6, 6/4, dominant 7th, diminished 7th); the parallel melodic
minor with its arpeggio in three positions; a two-octave chromatic scale; and thirds, sixths and octaves.

**PDFs.** A PDF is made beside each MusicXML, with MuseScore if it is installed (found in the usual install folder, or
give `--musescore "C:\path\to\MuseScore4.exe"`), otherwise with Verovio and Edge; see "PDFs made from MusicXML" above.
`--overwrite` makes the PDF again too. If neither works you get no PDF, but the app still shows and plays the day from
its MusicXML, and `lento-library check` only notes the missing PDF.

The code is `lento_library/exercises.py`; the tests are `tests/library/test_exercises.py`
(`python -m pytest tests/library/test_exercises.py`).

## Piece details: genre, era, year, instrumentation, level

`catalog.csv` has columns for `year`, `genre`, `instrumentation` and `level`, which the app's Library table shows,
sorts and filters by. Fill them by hand, or from a spreadsheet saved as CSV (for a Google Sheet: File > Download >
Comma-separated values):

```powershell
lento-library details "Cello Sheet Music Library Catalog.csv"            # matches pieces, writes catalog-import-report.csv
lento-library details "Cello Sheet Music Library Catalog.csv" --apply    # then fills catalog.csv and rebuilds library.json
```

The sheet needs a composer and a title column (`Composer` and `Score Name`/`Title`, or one `Composer & Piece Title`
column like "J.S. Bach - Minuet in C"). It reads `Year Written`, `Genre / Era`, `Instrumentation / Ensemble` and
`Phase / Level` (and similar names). Each piece is matched by the composer's surname and the closest title, ignoring
"(Cello Part)" and "(Piano Score)"; only empty fields are filled (`--overwrite` replaces them), and "Unknown" is
left empty. The report lists every piece, what it matched and what was filled, so you can check before `--apply`.
A piece you have locked in the app (see below) is never changed by `details`, even with `--overwrite`.

## A recording to hear: YouTube link

`catalog.csv`'s `youtube` column holds a recording of the piece, as `https://youtu.be/<video id>` with `?t=<seconds>`
when it should start partway in. Set it in the app: Library → tap a piece → **Edit** → **YouTube recording** (paste
any YouTube link, from the Share button or the address bar; a `t=` in it fills **Start at**, which you can change, as
`1:30` or `90`). Save locks it like the other details; an empty box takes it off. The piece's window and Practice then
show **▶ Hear it live**, which opens YouTube at that time (the YouTube app on a phone). Nothing is loaded from YouTube
until you press it.

## Checking pieces' details online, and locking them

Your PC looks every piece in the library up on [IMSLP](https://imslp.org) (and on
[MusicBrainz](https://musicbrainz.org) when IMSLP doesn't have it, like works still in copyright), the same way it
names new downloads in the filing plan. From the work's IMSLP page it suggests a fuller title and the other details:

| Now | Suggested |
| --- | --- |
| Cello Sonata 3 · Beethoven | **Cello Sonata No.3 in A major, Op.69** · Ludwig van Beethoven · Op.69 · A major · 1808 · Romantic · cello, piano |
| Cello Suite 1 Prelude · Bach | **Cello Suite No.1 in G major, BWV 1007: Prélude** (a movement keeps its name) |

**Nothing changes by itself.** You take each suggestion in the app: Library › a piece › **Edit** › Import data, or Settings › Batch import data.

- **Review**: pieces with something new. Tap one to see the suggestion beside what it has now ("Now: …" under each
  field), change any field, then **Use these, lock**. **Keep mine, lock** keeps what it has. "IMSLP · sure" means a
  close match; "less sure, check it" means look before you lock (the link opens the IMSLP page).
  **Tick sure ones** then **Lock ticked** does many at once.
- **Same**: what was found says nothing new. Tick all and lock them so they aren't checked again.
- **Not found**: fill in what you know and **Lock**, or **Check again**.
- **🔒 Locked**: the check never looks at these again, so edits you make later stay. Change a locked piece's details
  here (**Save**), or **Unlock** it to have it checked afresh (it comes back on Review; still nothing changes until
  you lock it again).

Locking writes the details into `catalog.csv` with `locked` set to `yes`. You can also lock or unlock a piece by
editing that column by hand.

**How long it takes.** IMSLP is a volunteer site, so the PC asks it one thing a second: about 5 seconds a piece.
The first run over a big library takes a few hours of PC time. The watcher does it by itself, 20 seconds at a time
while it is idle (new downloads in the filing plan are looked up first), and carries on where it stopped after a restart or
a night off. After that, only new pieces, unlocked pieces and ones you asked to check again are looked up. The
Details window shows how far it has got.

To run it from a terminal instead (Ctrl+C stops it; the next run carries on):

```powershell
lento-library check-details --root "G:\My Drive\Sheet Music\Cello"             # everything not checked yet
lento-library check-details --limit 20 --root "G:\My Drive\Sheet Music\Cello"  # just 20, to try it
lento-library check-details --again none --root "..."                            # look again for the ones not found
```

What was found is kept in `details-check.json` in the library folder (written by the PC, read by the app). Exercises
and excerpts (`exercises_…`, `excerpts_…`) are skipped: there's nothing on IMSLP to name them. Piece ids (folder
names) are never renamed by the check, only the details shown in the app.

## Batch import data (Settings)

**Settings › Batch import data** asks your PC to look many pieces up at once: every piece missing its composer, year,
style or instruments, or every piece. It is the same lookup as **Edit › Import data** in the Library, so it finds the
same things. Locked pieces are looked up too, because a batch never writes anything: Settings shows a progress bar
while your PC works, and **Review results** lists the pieces it found something new for. **Open** one to see what
was found beside each box, tap **Use** or **Use all**, then **Save** (which locks it, like any Edit). **Skip** leaves
it as it is.

Your PC does it while it's on, a little at a time, before its background jobs and after any conversions. IMSLP is
asked one thing a second, as everywhere else, so a piece takes a few seconds and a batch of 1,000 takes over an hour.
Pieces the background details check has already looked up are not asked again: its answer is used.

From a terminal (Ctrl+C stops it; `--resume` carries on):

```powershell
lento-library batch-details --root "G:\My Drive\Sheet Music\Cello"              # pieces missing details
lento-library batch-details --which all --root "G:\My Drive\Sheet Music\Cello"  # every piece
```

The batch and what it found are kept in `details-batch.json` in the library folder, and its progress in
`requests/_details_batch.json`. Nothing in `catalog.csv` changes until you Save a piece.

## Grading each PDF before it is converted

The watcher looks at every PDF in the library while it is idle, 20 seconds at a time, newest first, and grades the
scan: **Good**, **Check** or **Poor**, with how likely it is to convert well (0 to 100%) and why ("very small print",
"crooked", "faint", "blurry", "low resolution scan", "full score"). Import shows the grade beside each PDF waiting
to convert and in Review. It also reads part names from the first page (Violoncello, Piano...) and fills in the
piece's instrumentation when the catalog has none. A big library takes a few hours the first time; after that only
new or changed PDFs are read. The automatic "Find PDFs to split" scan runs the same way, unless you stopped it.

```powershell
lento-library scan-check --root "G:\My Drive\Sheet Music\Cello"            # grade the PDFs not graded yet
lento-library scan-check --limit 20 --root "..."                              # just 20, to try it
lento-library scan-check --again --root "..."                                 # grade every PDF again
lento-library scan-check --calibrate --root "..."                             # tune the % to your past conversions
```

`--calibrate` compares the grades with how earlier conversions actually came out (their `.quality.json`) and tunes the
percentage to your library; it needs at least 10 good and 5 flagged conversions. Results are in
`requests/_scan_check.json`.

## Start fresh: clearing every approval and lock

Settings › Start fresh (two taps) asks the PC to clear every Approve/Reject in Import › Convert › Review and every lock in
Import › PDF review, so every score goes through the new checks again. The PC first saves a zip of everything it changes
in `requests/backups/approvals-<date>.zip`. From a terminal:

```powershell
lento-library start-fresh --root "..."                       # asks before clearing; --yes skips the question
lento-library start-fresh --verdicts-only --root "..."       # only Review verdicts (or --locks-only)
lento-library start-fresh --restore "...\requests\backups\approvals-2026-12-12_120000.zip" --root "..."   # undo
```

Start fresh also deletes the MusicXML that Lento's own engines read from a PDF (homr, Legato, Audiveris), so those
PDFs can be converted again with the new checks. Settings shows how many first, with a tick box (on by default) to keep
them. It never deletes a MusicXML from Flat, MuseScore, Soundslice or one you added by hand, and every deleted file is in
the backup zip first. From a terminal, add `--musicxml`.

## Readable names: "Composer - Title"

Piece folders and files can be renamed from the id to "Composer - Title", built from catalog.csv's composer and title
with the same helper the PDF splitter names pieces with (characters Windows refuses become spaces; names are kept
under 90 characters so paths fit). Pieces with no composer or title in catalog.csv are skipped and listed; two pieces
that would get the same name get the catalog number added, and if they still clash both are skipped.

```
lento-library rename --root "G:\My Drive\Sheet Music\Cello"           # the plan only: rename-plan.csv, nothing renamed
lento-library rename --apply --root "G:\My Drive\Sheet Music\Cello"   # rename (quit the watcher first, or use the app)
lento-library rename --undo --root "G:\My Drive\Sheet Music\Cello"    # put the last rename back
```

In the app, Settings › Readable names asks the watcher for the same three steps. Renaming renames every file beside
a score with it (reviews, quality reports, fixes, crops, Soundslice readings), the piece's cleaned copies and
pre-split originals, and swaps the new names into catalog.csv, setlists and favorites, works, the splitter list,
details checks, the organize log and the watcher's records in requests/. Every record it rewrites is zipped to
`requests/backups/rename-<time>.zip` first, and each rename is logged in `rename-log.json`; undo uses the log and
keeps changes made since under the new names. Files in a folder not named after the piece (say `notes.txt`) are left
as they are. New pieces filed later still get ids; run the rename again to give them readable names.

## New PDFs and Convert: from a new PDF to MusicXML

There is no review step for new PDFs any more (December 2026):

1. **Intake, by itself.** Put new downloads in the library's `inbox/` folder or in `New downloads (to file)/` (the
   splitter saves its pieces in `inbox/` too). About every 30 seconds the PC's watcher files each file that has been
   left alone for a minute (so Drive has finished writing it) into `pieces/`, with the name the filing plan gives it,
   and logs every move. A name that is already taken, a second download (`x (1).pdf`) or a scan with no name is filed
   beside the others with a numbered variant (`score-2`) instead of waiting for you. Then the PC grades the scan,
   checks whether it holds several pieces and makes a cleaned copy of a poor one, while it is idle.
2. **The Library shows it.** A new piece appears at once with **Importing** beside its Imported date until those checks
   are done. In its window, a light beside the **PDF** button gives the scan grade (green good, yellow check, red bad;
   hover or long-press for the reason), and **(N pieces?)** when the PDF seems to hold several. Tap that to open the
   splitter.
3. **Convert** (it was Import): every PDF without MusicXML is offered, nothing to approve first. Poor scans are always
   cleaned before reading (the old "Clean poor scans first" setting is gone). The Queue has **Prioritize** and **Watch
   live**; Review is the MusicXML review, as before. **Split a PDF from this device** sits beside Queue for my PC.

Files the PC writes for Import:

| File | What it is |
| --- | --- |
| `<pdf name>.import.json` | Approved in the old PDF review (no longer written; old ones are still read, but "original" no longer turns cleaning off) |
| `<score name>.source.json` | Who made a MusicXML: `lento` (with `engine`), `flat` or `soundslice`. Scores without one are worked out from their `<software>` tag; the rest count as added by hand |
| `_cleaned/<piece>/<pdf>` and `requests/_cleaned.json` | Cleaned copies of poor scans, made while the PC is idle |
| `requests/_live.json`, `requests/_live/` | The live view: the page being read (a small JPEG) and the bars so far |
| `priority` in `requests/convert__<pdf>.json` | Set by Prioritize; the latest pressed goes next |

The Review tab shows where each MusicXML came from, such as
"Converted by Lento (homr)" or "Added by hand".

## Originals of split PDFs

Once the splitter (Convert › Split, or a piece's "(N pieces?)" in the Library) saves the pieces of a book PDF, the whole book would still be in the
library: in the Library list, in Find PDFs to split, in the conversion queue. So the PC moves it to
**`Originals (pre-split)/<piece_id>/`** in the library folder, with the files made from it (its MusicXML, review
verdicts, fixes) and its `catalog.csv` row. Nothing in Lento reads that folder, and **nothing is ever deleted**: the
only thing removed is the piece's folder under `pieces/`, and only when the move left it empty.

- In the splitter, **Then move the original PDF out of the library** is ticked. Untick it to keep the book (this device
  remembers your choice). The PC does the move within a minute or so, then rebuilds `library.json`.
- To put a moved original back: `lento-library originals put-back PIECE/PDF` (see below).
- `Originals (pre-split)/moved.csv` lists every move; `Originals (pre-split)/catalog.csv` keeps the moved catalog rows.

From a terminal:

```powershell
lento-library originals --root "..."                         # what was moved, and split PDFs still in the library
lento-library originals move-split --root "..."              # move all of those (asks first; --yes skips the question)
lento-library originals move <piece_id>/<file>.pdf --root "..."
lento-library originals put-back <piece_id>/<file>.pdf --root "..."   # undo a move
```

If something looks wrong, the watcher log (Settings › Your PC) has a line starting `originals` for every move.

## Edit MusicXML: a new tempo from a bar, or split a book into pieces

Library › a piece › Edit › **Edit MusicXML** opens the score
large, with rows under it. Each row names a bar (type it, or tap the bar on the score; the rows' bars are highlighted):

- **New BPM**: the tempo from that bar on (until the next tempo mark), the same change as Review's Tempo field.
- **Split into new MusicXML**: a new piece starts at that bar. Its name is filled in as "Title - 2", "Title - 3"...
  (type your own). **Suggest splits** adds rows where a final bar line ends a piece or bar numbers start again.

Bars go by their printed numbers; when a score numbers its bars again in places (a whole book), they are counted from
the start of the file instead, and the window says so.

With tempo changes only, Save writes the score back (as `<score>.fixed`, which the PC puts in place). With splits,
each piece is saved as its own MusicXML in `inbox/<name> (split MusicXML)/`, filed by the PC like the PDF splitter's
pieces (and given a PDF made from it). Each piece starts with the clef, key, time signature, divisions and tempo in
force at its first bar; ties, slurs, hairpins, octave lines and first/second endings that cross a cut are closed off;
a repeat sign whose partner is in another piece is taken out (the window warns about a cut inside a repeat). Bars are
numbered from 1 in each piece. **Make all pieces into a work** makes them one Library row; **Then move the original
out of the library** moves the MusicXML and its PDF to Originals (pre-split). Nothing is deleted.

The cutting is `app/src/split/xml.ts` (tests: `app/test/split-xml.test.ts`), the window `app/src/split/xml-ui.ts`.

## Soundslice readings

Review › More › Soundslice opens Soundslice's scanner and saves the PDF to your phone. Upload and scan it there,
export MusicXML, and save the export in the piece's Drive folder named like the PDF with `-soundslice` added
(`bach_suite__x.pdf` becomes `bach_suite__x-soundslice.musicxml`; `.mxl` works too). The watcher puts it in place of the
current MusicXML (keeping the old one as `.orig`), runs the converter's checks on it, and it comes back to To review.

## Filing an existing folder

The library reads only two folders: `inbox/` (waiting to be filed) and `pieces/` (filed). Anything else in the
library folder (Lento Example Pieces, Originals (pre-split), corrections, loose files at the top) never shows in
Import new PDFs. To file new downloads or an existing score folder (say one folder per composer, files named any old
way), put it inside `inbox/`. It is filed into `pieces/` in batches, one folder inside `inbox/` at a time, with
nothing moving until you say so:

```
lento-library organize plan --root "G:\My Drive\Sheet Music\Cello"        # writes organize-plan.csv, moves nothing
lento-library organize status --root ...                                   # the batches, and how many files each
lento-library organize apply "inbox/Villa-Lobos, Heitor" --root ...        # files that one batch
lento-library organize undo "inbox/Villa-Lobos, Heitor" --root ...         # puts it back
```

A plan made before this rule lists other folders too; the watcher sees that and plans again, so those rows drop out
(nothing moves).

`organize-plan.csv` has one row per score file: its batch, the `piece_id` and `variant` it will get, and `action`.
Open it in Excel or Sheets, fix any ids (files with the same `piece_id` become editions of one piece), and set
`action` to `skip` for anything that should stay put. Running `plan` again adds new files and keeps your edits.
`apply` checks the whole batch first, so one bad id moves nothing; it then moves the files (a PDF's MusicXML and
quality report move with it), adds catalog rows with the composer and the original name as the title, logs every
move to `organize-log.csv` and rebuilds `library.json`.

**Names:** the composer and title columns are written as plain words (no dashes or underscores standing in for
spaces, no download numbers, the composer not repeated in the title; all-caps or all-lowercase titles get title
case), so filed pieces look like the rest of the library. For a MusicXML file the planner also reads the title the
file gives itself (`work-title`, `movement-title`; placeholders like "Untitled score" are ignored) and uses it,
for the PDF of the same name too, when it says more than the file name. When the file name says more, it is kept
and the note column shows the title inside the file.

**Rows to check** are left where they are until you change them to move: a second download ("Elegie (1).pdf"
beside "Elegie.pdf"), a scan without a name ("img601.pdf"), or a file whose name in `pieces/` is already taken
(the exact same `piece_id`, variant and file type). Change its variant, such as `score-2`, to file it beside the
other one. A name that is only similar to a piece you already have is no clash and is filed as usual.

**Looked up online:** the watcher also looks each planned file up on [IMSLP](https://imslp.org) by itself while
it has nothing else to do (about 3 seconds a file, a few files at a time, so the app's requests never wait long;
`lento-library organize lookup` does them all now). The title words, and the composer when the plan has one, are
matched against IMSLP's work pages ("Hungarian Rhapsody, Op.68 (Popper, David)"):

- a sure match renames the row: composer and title from IMSLP, a new `piece_id`, and the note says `IMSLP: <page>`;
- a likely match only goes in the note (`IMSLP maybe: <page>`), for you to copy in if it's right;
- no match leaves the row as it was. Pieces not on IMSLP (still under copyright, such as Piazzolla) and some titles
  with accents (Élégie) aren't found.

What was looked up is kept in `organize-lookup.json`, so a file is looked up once, and a row you changed in the app
is never looked up after that. Starting the plan over looks everything up again. Rows for `exercises_` and
`excerpts_` pieces are not looked up.

**From the phone (until December 2026):** Import › **Import new PDFs** showed the same plan. The watcher now files
`inbox/` and `New downloads (to file)/` by itself (see above), so the plan below is only for other folders and the
terminal. What the old screen did:, a tab each for files to file, to check and skipped.
Tap a file to change its `piece_id`, variant, composer or what to do with it; the app warns about a bad id or two
files that would get the same name. The **PDF** and **MusicXML** tabs above a file's form show the file itself
(the PDF in Drive's viewer, the first 8 bars of the MusicXML), so you can see which piece a badly named download is.
To file in parts, tick the files you want now: ticked files move to the top of the list, and **File N ticked**
files only those (the rest wait for later). Ticks are kept on that device until the files are filed. **Save** and **File N files** leave a request in `requests/organize__*.json`;
the PC's watcher writes your changes into `organize-plan.csv`, files the batch, re-plans what's left and answers in
`requests/_organize.json`. **Look for new files** re-runs `plan`; under **More** you can put a filed batch back
(`undo`) or start the plan over (`plan --fresh`). Your PC has to be on with the watcher running; until then the
request waits in Drive.

## In the app

On a new device, press **Connect to Google Drive** (in the Library, or Settings > Google Drive library) and sign in:
the app finds the folder holding `library.json` and `pieces/` by itself and remembers it on that device. Nothing to
type; to use a different folder, paste its link in Settings first. Or open `https://danmosier.github.io/Lento/?library=<folder link>` once on each device, which saves the
folder, and press Connect in Settings. After that, **Refresh** in the Library or Import screen picks up a new `library.json`.

- The **Library** is a table: title, opus, composer, genre / era, year, instrumentation, level, key, number of
  PDFs and whether there is MusicXML. Tap a column heading to sort by it (again to reverse); the menus above filter
  by genre, instrumentation, level, technique and MusicXML, and the search box looks in every column. On a phone,
  swipe the table sideways; the title stays put. Tap a piece to open its details and editions.
- Each edition shows **PDF** (opens in Drive's viewer). If it has MusicXML it also shows **Practice**, which opens it
  in the Practice tab; a **check** or **unreliable** badge means the MusicXML was converted automatically and may
  have wrong notes.
- Without MusicXML, **Make MusicXML** asks your PC to convert it.
- **Import** (from the home screen) lists every PDF without MusicXML with a checkbox, **Select all shown**
  (follows the search) and **Queue for my PC**. It also shows the watcher's status and what is waiting.
  **Hide possible splits** leaves only PDFs known to be one piece: it hides those that may hold several, and those your
  PC hasn't checked for splits yet, and **Select all** then ticks every one of them, also past the 200 rows shown. On a computer, tick one piece and
  **Shift+click** another to tick every piece between (in the Queue and Review tabs too).
- Its **Queue** tab shows what your PC is converting now, with a progress bar and a time estimate (from how long
  recent conversions took), the rest of the batch in the order it will convert, a bar for the whole batch, what was
  queued too late for this batch, and what finished recently. It checks on the PC every 15 seconds while it is open,
  and nothing runs when it isn't.
  Tick queued pieces and press **Remove from queue** to take them off: the app bins their request files (from the
  Drive bin they can be restored for 30 days), the PC skips them, and they go back to the Choose PDFs list. The piece
  converting now can't be stopped half way. Requests made on the PC itself can't be removed from the app (Drive only
  lets it change files it made); delete those in `requests/` on the PC.
- Scores you have opened are saved on the device (✓) and open offline. The last index is saved too.
- **Marks** in Practice (fingerings, bowings, string numbers, lifts, circles and short notes) are saved beside the
  MusicXML as `<name>.marks.json`, so they follow you between PC, phone and tablet. The score file itself is never
  changed. Offline, marks are kept on the device and uploaded the next time that score opens online; if two
  devices both changed them, the most recent change wins.
- **Practice log.** Practising a piece from the library writes a log to `pieces/<piece_id>/Practice log/`, one file
  per day (`Practice log 2026-12-24.md`), from Practice and both alpha screens. See [Practice log](#practice-log).
- **Open in Drive** (in a piece's Library window, in Practice for a score from the library, and in Import's
  Review window) opens that piece's folder, `pieces/<piece_id>/`, in Google Drive in a new tab (or the Drive app),
  where you can rename, replace or add its files. The app finds the folder itself, so library.json needs nothing new.
- **Staying signed in.** The app remembers the sign-in on each device. Within the hour Google's access lasts, a
  reload needs nothing. After that, the next Drive action (Refresh, opening a score) asks Google again with no
  prompt and your account already chosen, so its window flashes up and closes by itself. A full sign-in comes back
  only after **Sign out**, if you sign out of Google in the browser, or when Google asks for it again (for an app
  left in Testing, Google can ask about once a week).
- The app reads your Drive and can only create and change its own files, the request files and marks files (the
  `drive.file` permission does not let it open or change anything it did not create).

## Practice log

Plain Markdown, so you can read it in Drive and Claude can read it beside a practice plan. To find a day's practice
across every piece, search Drive for `Practice log 2026-12-24`. Each file says which piece it is and the day's total,
then has one section per session:

- **Time.** When it started and ended, how long you were on the piece, and how much of that something was playing,
  recording or listening. Time counts while the score is on screen, and stops after 20 minutes with no touch and no
  sound. The same piece opened again within 30 minutes carries the session on.
- **What was played:** the measures, the speed and for how long.
- **Checked recordings:** percent correct (in tune or slightly off, and on time), percent in tune, the feedback, the
  spots to practise, which dynamics came through, and the notes that need attention (the first 60). Checking a recording again with other settings
  replaces its entry.
- **Speed trainer** passes, **Wait mode** results, and **Claude's advice** if you asked for it.

Under a minute on a piece with nothing checked isn't logged. The audio itself is never saved. Scores that aren't in the
library (exercises, example pieces, your own files) are logged in a `Practice log` folder in the library folder itself,
with the title in the file name.

The log is kept on the device and sent every few minutes and when you leave the piece, but only while the Library is
signed in; what couldn't be sent goes the next time you practise signed in. Practice > Settings says how it stands.
Lento rewrites only its own session's section, so notes added to other sections stay. Deleting a piece moves its logs
to "Deleted (recoverable)" with it, and they come back with it.

### Progress

**Progress** on the home screen reads these logs and shows them over 7, 30 or 90 days, or all of it, for every piece or
one:

- **Practice time** per day (per week or month over longer periods), and how it compares with the period before once the
  logs reach back that far.
- **Accuracy** in your checked recordings and the speed trainer's last pass: notes right (in tune or slightly off, and
  on time) and notes in tune (pitch alone, more strictly). With all pieces together this mixes easy and hard music, so
  choose one piece to see how it is coming along. It says so when your Pitch, Timing or tuning settings changed in the
  period, since that moves the numbers too.
- **Trouble spots:** the measures with the most notes to fix, going by the last 10 checks that covered each one, and what
  went wrong there. A measure that is clean 10 checks in a row drops off the list.
- **Pieces:** time on each, and the first and newest check. Tap one to see only that piece.

Each log is downloaded once and kept on the device, so Progress opens at once and works offline. It looks for new logs
when it opens if the Library is signed in; otherwise **Refresh** signs in first. It never changes a log.

## Works with movements, Select mode and batch edit

A **work** is a larger piece made of movements, such as Beethoven's Symphony No. 9. The Library shows it as one row
("Symphony No. 9 · 4 movements"). The ▸ arrow opens it in the list, and a tap on the row opens its window, where every
movement has its own Practice and PDF buttons. Each movement is still its own piece, with its own folder, files and
practice settings; a work only says which pieces belong together and in what order.

- **Making a work:** press **Select**, tick the pieces, then **Make a work**. Or press **Find works**, which lists pieces
  whose titles read as movements of one work ("Symphony No. 9 - Mvt 2", "Suite No. 1: IV. Sarabande"). A piece's own
  window also offers "Group them" when its title matches others, and has **Add to work…** for an existing work.
- **After splitting a PDF**, the splitter asks whether to keep the pieces together as *movements of one work* or as a
  collection (setlist).
- **In the work's window:** reorder (↑ ↓), Take out a movement, Rename, Ungroup (nothing is deleted), ☆ Favorite the
  whole work, and **Edit all movements**.
- **Search** finds movements by their own titles: the work shows with just those movements open under it.

Works are saved in `lento-works.json` in the library folder (beside `lento-lists.json`), on each device first and in
Drive a moment later, newest change winning. Movements still waiting in `inbox/` are kept as `inbox:<path>` until the
PC files them; filing (and undo) swaps in the piece id, as it does for setlists.

### One PDF per piece

A piece holds one PDF and one MusicXML at most; a work is the only way to keep several together. When a new file's piece
already has a PDF (or MusicXML), the file becomes a piece of its own: `..., piano part` for a named part, joined to the
other in a work, else the same id with `-2`, `-3`.

For pieces that held several scores before this rule (2026-12-24):

```powershell
lento-library one-each            # writes requests/one-each-plan.csv: every score, where it is and where it would go
lento-library one-each --apply    # does what that plan listed; quit the watcher first
lento-library one-each --undo     # puts the last clean-up back
```

One score keeps the piece's name (the cello part, else the first), so favorites and setlists stay right. The others move
with their reviews, reports and catalog details, and all of them go into the work that has the piece, or a new one. With
the watcher running, put a file `requests/one-each__1.json` holding `{"step": "plan"}`, `"apply"` or `"undo"` in the
library folder instead, and the watcher does that step.

**Batch edit:** in Select mode tick several pieces (ticking a work ticks all its movements) and press **Edit details**.
Boxes show what the pieces share; change only what should be the same for all of them, and the rest keep their own.
Saving sends one lock request, so the PC writes the details into catalog.csv and locks them, like a single Edit.

**Suggestions while typing:** composer, opus, key, year, style, instruments and level suggest the values already in
your library (the most used first), in a piece's Edit and in batch edit.

## One-time setup: a Google client ID (about 5 minutes)

The app runs entirely in your browser, so Google needs to know it is allowed to ask for your Drive.

1. Go to https://console.cloud.google.com/, sign in, and create a project (e.g. "Lento").
2. **APIs & Services > Library**: enable **Google Drive API**.
3. **APIs & Services > OAuth consent screen** (Google Auth Platform): app name "Lento", your email, audience
   **External**, and under **Test users** add your own Google account. Leave it in **Testing**; it's only for you.
4. **Data access**: add the scopes `.../auth/drive.readonly` and `.../auth/drive.file`.
5. **Clients > Create client**: type **Web application**. Under **Authorized JavaScript origins** add
   `https://danmosier.github.io` and `http://localhost:5173`. Create, then copy the **Client ID**
   (it ends in `.apps.googleusercontent.com`).
6. Paste it in the app's Library settings. The first sign-in shows "Google hasn't verified this app"; that's expected
   for your own testing app: choose **Continue**.

The client ID is not a secret, and the one for danmosier.github.io is built into the app
(`app/src/core/library/connection.ts`). A fork can set its own with a repository variable `VITE_GOOGLE_CLIENT_ID`, in
`app/.env.local`, or in Settings.
