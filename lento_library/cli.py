"""lento-library: keep the score library tidy and build the library.json index the app reads.

  lento-library build [--root FOLDER]
      Writes FOLDER/library.json from the piece folders and catalog.csv. Run it after any change.
  lento-library check [--root FOLDER] [--list practice.csv] [--column piece_id]
      Checks that folders, files, catalog.csv and tags.md agree.
  lento-library add FILE PIECE_ID VARIANT [--root FOLDER]
      Moves FILE (from inbox/ if not found as given) to pieces/<piece_id>/<piece_id>__<variant>.<ext>.

  lento-library convert [PIECE_ID ...] [--missing] [--root FOLDER] [--converter CMD] [--musescore EXE]
      Makes MusicXML from PDFs with Lento_ConvertPDF (homr, on this PC's GPU), saved beside each PDF under the
      same name, then rebuilds library.json. With no PIECE_ID, converts the PDFs requested from the app
      ("Make MusicXML"); --missing converts every PDF that has no MusicXML yet. Existing MusicXML is kept.
      It also exports every MuseScore file (.mscz/.mscx) in the library to MusicXML and PDF beside it, using
      MuseScore itself (found automatically, or give --musescore). Those exports are exact, and redone when the
      MuseScore file changes. Which OMR engines are tried, in what order, and whether the next one is tried when
      a result looks wrong, comes from lento-convert.json in the library (the app's Settings > PDF conversion
      engines).

  lento-library watch [--root FOLDER] [--interval SECONDS] [--tray] [--install [--no-tray] | --uninstall]
      Keeps running and converts PDFs as soon as they are queued from the app, whenever this PC is on, and
      exports MuseScore files as soon as they appear in the library.
      Writes requests/_status.json so the app can show what the PC is doing. --tray adds a system tray icon
      that turns amber while homr converts, shows the piece on hover, and pops a notification as each one
      finishes. --install starts it hidden at every Windows sign-in (Startup folder), with the tray icon
      unless --no-tray; --uninstall removes that. --auto-update (on when installed, unless --no-auto-update) pulls
      changes merged on GitHub while idle and restarts with them, so a PR merged from the phone reaches the PC.

  lento-library drive-login [--client CLIENT.json] [--no-browser] [--logout]
      Signs this PC in to Google Drive, once, so the watcher uploads library.json to Drive itself and the app sees
      each rebuild within seconds (Google Drive for Desktop can fall far behind on that big file). It asks only for
      access to files it makes itself. Give --client the first time: the OAuth client file (type "Desktop app")
      downloaded from Google Cloud Console, in the same project as the app's sign-in. See docs/pc-setup.md.

  lento-library recheck [--root FOLDER] [--force]
      Puts MusicXML converted earlier through the converter's latest checks: slurs, ties, octave lines and other
      marks that start and never end (or end and never start) are left out, and notes the instrument can't play
      are noted. Findings go into each score's quality report, so it shows in Review. The watcher does this by
      itself once for each new version of the checks; --force does it again.

  lento-library strays [--apply | --undo] [--root FOLDER]
      homr's learning copies (corrections/) that Import filed as pieces by mistake ("... score reading"). Without
      options: lists them in requests/stray-pieces-plan.csv, nothing moves (the watcher makes this list by itself).
      --apply moves what that list holds to "Deleted (recoverable)"; --undo puts it back.

  lento-library rejected [--apply | --undo] [--root FOLDER]
      MusicXML rejected in Import › Convert › Review. Lists what goes to "Deleted (recoverable)" (the PDF stays, unless Lento made it from that MusicXML);
      the watcher moves them by itself; --apply moves them now; --undo puts back all it moved.

  lento-library organize plan | status | apply BATCH | undo BATCH [--root FOLDER]
      Files the score files in inbox/ into pieces/, one batch (folder inside inbox/) at a time. "plan" writes
      organize-plan.csv (nothing moves; edit ids there, or set action to skip); "status" lists the batches;
      "lookup" looks each planned file up on IMSLP and renames the ones it is sure of (the watcher does this by itself);
      "apply" moves one batch and logs it to organize-log.csv; "undo" puts a batch back.

  lento-library join PIECE_ID [--part VARIANT] [--score VARIANT] [--instrument NAME] [--root FOLDER]
      Puts a separately printed instrument part (say pieces/<id>/<id>__cello.musicxml) together with the piano from
      the full score (<id>__score.musicxml or <id>__piano.musicxml), lined up bar by bar, as <id>__cello-piano.musicxml
      (or cello-score), so Practice can play one and show or hide the other. Where one reading has a bar the other
      lacks, a bar of rest goes in, and it prints where. --part and --score also take MusicXML file paths, with --out.

  lento-library details SHEET.csv [--apply] [--overwrite] [--root FOLDER]
      Fills each piece's year, genre, instrumentation and level in catalog.csv from a spreadsheet saved as CSV
      (Composer and Title columns, or "Composer & Piece Title"). Matches by surname and closest title, fills only
      empty fields, and writes catalog-import-report.csv; nothing changes without --apply.

  lento-library check-details [--limit N] [--again none|all] [--root FOLDER]
      Looks every library piece not locked and not checked yet up on IMSLP (MusicBrainz when IMSLP has nothing) and
      saves what it found (a fuller title, composer, key, opus, year, style, instrumentation) in details-check.json,
      for you to approve in the app's Library > Details window. Approving locks a piece: it is never checked again
      until you unlock it there. Nothing in catalog.csv changes here. The watcher does this by itself while idle; the
      first run takes a few hours and carries on where it stopped. --again none checks the pieces nothing was found
      for again; --again all forgets every earlier check (locked pieces stay locked).

  lento-library batch-details [--which missing|all] [--resume] [--root FOLDER]
      The app's Settings > Batch import data, from a terminal: looks every piece missing details (composer, year,
      style or instruments), or every piece, up online with the same lookup as Edit > Import data, and saves what it
      found in details-batch.json for you to review in Settings. Nothing in catalog.csv changes. --resume carries on
      the last batch instead of starting a new one.

  lento-library split-scan [--again] [--limit N] [--root FOLDER]
      Reads every library PDF not checked yet for signs that it holds several pieces (a book of etudes, a suite, a
      score with its part), with the same rules as the app's "Suggest splits", and prints each one worth splitting.
      Each PDF read is marked checked in requests/_split_scan.json (read again only if it changes), and the app
      shows the results in Convert PDF > To split. The watcher does the same, a little at a time, after "Find PDFs
      to split" is pressed in the app. --again forgets every check and reads them all again.

  lento-library scan-check [--again] [--limit N] [--calibrate] [--root FOLDER]
      Grades every library PDF before conversion: born-digital or scanned (and at what resolution), how small the
      print is, how crooked, faint or blurry the pages are, how many staves a line has, and the instruments its own
      words name. Each PDF gets good / check / poor, a reason, and how likely it is to convert well (in percent),
      which Convert PDF shows beside it. Results are in requests/_scan_check.json; the watcher does this by itself
      for new and changed PDFs, newest first. --calibrate fits the likelihood to this library's history (each
      converted PDF's grade against what the converter later said about its MusicXML) and saves it for later checks.

  lento-library start-fresh [--yes] [--verdicts-only | --locks-only] [--musicxml] [--restore ZIP] [--root FOLDER]
      Clears every Approve / Reject from Convert PDF's Review and every lock from Library > Details, so everything
      goes through the checks again. A zip of what it changes goes to requests/backups/ first; --restore ZIP puts
      it back. Asks before it clears anything unless --yes. The app's Settings > Start fresh asks the watcher to do it.

  lento-library originals [list | move PIECE/PDF | move-split [--yes] | put-back PIECE/PDF | delete PIECE/PDF | undelete PIECE/PDF] [--root FOLDER]
      Books already split go to "Originals (pre-split)" in the library folder, with the files made from them and
      their catalog rows, so Lento stops reading them. Nothing is deleted. The app's splitter asks the watcher to
      do this after each split it saves. list shows what was moved and the split PDFs still in the library;
      move-split moves all of those (asks first unless --yes); put-back undoes a move.

  lento-library exercise [--key KEY ...] [--overwrite] [--musescore EXE] [--root FOLDER]
      Writes a Galamian-style practice day (scales, bowings, rhythms, accelerations, arpeggios, minor, chromatic,
      double stops, with Feuillard scale fingerings) into the library as pieces/exercises_galamian-day-<key>-major/,
      adds its catalog row, makes the PDF with MuseScore when it is installed, and rebuilds library.json.
      KEY is c g d a e b f-sharp d-flat a-flat e-flat b-flat f, or all (the default). Pieces already there are
      kept unless --overwrite.

  lento-library make-pdfs [PIECE_ID ...] [--engine auto|musescore|verovio] [--musescore EXE] [--dry-run] [--root FOLDER]
      Makes a PDF for every MusicXML in the library that has none beside it, named like the MusicXML, with
      MuseScore if it is installed, else Verovio printed by Edge or Chrome. Never replaces a PDF it didn't make; a
      PDF it made is made again when its MusicXML changes. Those PDFs are marked (<name>.rendered.json beside
      them) so they are never graded as scans or converted. The watcher does this on its own while idle.

  lento-library headers [PIECE_ID ...] [--dry-run] [--undo] [--root FOLDER]
      Sets each MusicXML's title, composer and year to the piece's details in catalog.csv, and prints them at the top
      of the first page at a moderate size (title 20 pt, "Composer (year)" 11 pt). Only the header changes; the
      header a file had before is kept in requests/_headers.json and --undo puts it back. The watcher does this on
      its own while idle.

  lento-library one-each [--apply [--force] | --undo] [--root FOLDER]
      gives every PDF and MusicXML a piece of its own where a piece holds several, and keeps them together in a work.
      Without --apply it only writes requests/one-each-plan.csv; --undo puts the last clean-up back
  lento-library rename [--apply [--force] | --undo] [--root FOLDER]
      Renames each piece folder and its files from the id to "Composer - Title" from catalog.csv (the score as
      "Composer - Title.pdf", other variants as "Composer - Title [cello].pdf"), and carries every record over to the
      new names (catalog, setlists, works, reviews, requests, checks). Without --apply it only writes rename-plan.csv
      and prints the plan; pieces without a composer or title are skipped and listed. --apply backs up the records to
      requests/backups/ and logs each rename in rename-log.json; --undo puts the last rename back. While the watcher
      runs, ask for it from the app (Settings > Readable names) instead, or quit the watcher (--force skips the check).

FOLDER defaults to the current folder.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from pathlib import Path

from lento_library.library import CONVERT_SETTINGS, Library, score_stem, split_stem


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="lento-library", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("build", "check", "add", "convert", "watch", "organize", "details", "recheck", "join", "exercise",
                 "check-details", "split-scan", "scan-check", "start-fresh", "originals", "make-pdfs", "corrections",
                 "homr-train", "headers", "rename", "batch-details", "strays", "one-each", "rejected", "drive-login", "lane"):
        p = sub.add_parser(name)
        p.add_argument("--root", default=".", help="library folder (default: current folder)")
        if name == "check":
            p.add_argument("--list", help="practice list CSV to cross-check")
            p.add_argument("--column", default="piece_id")
        if name in ("convert", "watch", "lane"):
            p.add_argument("--converter", help="command that runs Lento_ConvertPDF (default: this Python's lento_convertpdf)")
            p.add_argument("--gpu", default="force", choices=["force", "auto", "no"])
            p.add_argument("--musescore", help="the MuseScore program (default: found in the usual places)")
        if name == "convert":
            p.add_argument("piece_ids", nargs="*")
            p.add_argument("--missing", action="store_true", help="every piece with a PDF and no MusicXML")
        if name == "watch":
            p.add_argument("--interval", type=float, default=30, help="seconds between looks at the queue (default 30)")
            p.add_argument("--once", action="store_true", help="look once, convert what is queued, and stop")
            p.add_argument("--install", action="store_true", help="start the watcher at every Windows sign-in")
            p.add_argument("--uninstall", action="store_true", help="stop starting it at sign-in")
            p.add_argument("--tray", action="store_true", help="show a system tray icon while it runs (Windows)")
            p.add_argument("--no-tray", action="store_true", help="--install: start it at sign-in without the tray icon")
            p.add_argument("--auto-update", action="store_true",
                           help="pull merged changes from GitHub while idle and restart with them (needs git)")
            p.add_argument("--no-auto-update", action="store_true", help="--install: start it at sign-in without --auto-update")
            p.add_argument("--log", type=Path, help="append output to this file (opened once the library folder is there)")
            p.add_argument("--single", action="store_true",
                           help="do everything in one process, as before the lanes (conversions then hold up other work)")
        if name == "lane":
            p.add_argument("lane", choices=["convert", "import", "edit", "housekeeping"],
                           help="one of the watcher's lanes; started by `watch`, not by hand")
            p.add_argument("--interval", type=float, default=30)
        if name == "organize":
            p.add_argument("step", choices=["plan", "status", "lookup", "apply", "undo"])
            p.add_argument("batch", nargs="?", help="the batch (a folder in inbox/, e.g. \"inbox/New downloads\") for apply and undo, or all")
            p.add_argument("--fresh", action="store_true", help="plan: start over instead of keeping an existing plan's edits")
            p.add_argument("--guess", action="store_true",
                           help="plan: guess composer and title from file names (default: the file name is the title, composer only if a MusicXML states it)")
        if name == "details":
            p.add_argument("sheet", help="a spreadsheet saved as CSV, with Composer and Title columns")
            p.add_argument("--apply", action="store_true", help="write catalog.csv (without it, only the report is made)")
            p.add_argument("--overwrite", action="store_true", help="replace details already in catalog.csv")
        if name == "check-details":
            p.add_argument("--limit", type=int, help="check at most this many pieces, then stop")
            p.add_argument("--again", choices=["none", "all"], help="check again the pieces nothing was found for, or all")
        if name == "batch-details":
            p.add_argument("--which", choices=["missing", "all"], default="missing", help="pieces missing details (default), or all")
            p.add_argument("--resume", action="store_true", help="carry on the last batch")
        if name == "split-scan":
            p.add_argument("--again", action="store_true", help="read every PDF again, even those already checked")
            p.add_argument("--limit", type=int, help="read at most this many PDFs, then stop")
        if name == "scan-check":
            p.add_argument("--again", action="store_true", help="grade every PDF again, even those already graded")
            p.add_argument("--limit", type=int, help="grade at most this many PDFs, then stop")
            p.add_argument("--calibrate", action="store_true", help="fit the likelihood to the converted PDFs and save it")
        if name == "start-fresh":
            p.add_argument("--yes", action="store_true", help="don't ask first")
            p.add_argument("--verdicts-only", action="store_true", help="clear the Review verdicts, keep the Details locks")
            p.add_argument("--locks-only", action="store_true", help="clear the Details locks, keep the Review verdicts")
            p.add_argument("--musicxml", action="store_true", help="also delete the MusicXML Lento's own engines made (backed up first)")
            p.add_argument("--restore", type=Path, help="put back what a start-fresh backup zip holds")
        if name == "originals":
            p.add_argument("step", nargs="?", default="list", choices=["list", "move", "move-split", "put-back", "delete", "undelete"])
            p.add_argument("pdf", nargs="?", help="move and put-back: the PDF as PIECE_ID/FILE.pdf")
            p.add_argument("--yes", action="store_true", help="move-split: don't ask first")
        if name == "recheck":
            p.add_argument("--force", action="store_true", help="check again even if this version of the checks already ran")
        if name == "join":
            p.add_argument("piece_id", nargs="?", help="the piece folder under pieces/ (leave out when giving file paths)")
            p.add_argument("--part", help="the part's variant, e.g. cello, or a MusicXML file (default: the one-staff part)")
            p.add_argument("--score", help="the score's variant, e.g. score or piano, or a MusicXML file")
            p.add_argument("--instrument", default="", help="the part's instrument (default: its name in the part's MusicXML)")
            p.add_argument("--out", help="where to write it (default: beside them, as <id>__<part>-<score>.musicxml)")
        if name == "exercise":
            p.add_argument("--key", nargs="+", default=["all"], help="major keys, e.g. c g f-sharp (default: all 12)")
            p.add_argument("--overwrite", action="store_true", help="write pieces again that are already there")
            p.add_argument("--musescore", help="the MuseScore program for the PDFs (default: found in the usual places)")
        if name == "make-pdfs":
            p.add_argument("piece_ids", nargs="*", help="only these pieces (default: the whole library)")
            p.add_argument("--engine", default="auto", choices=["auto", "musescore", "verovio"],
                           help="which program draws the PDFs (default: MuseScore if installed, else Verovio)")
            p.add_argument("--musescore", help="the MuseScore program (default: found in the usual places)")
            p.add_argument("--dry-run", action="store_true", help="list what would be made, make nothing")
        if name == "headers":
            p.add_argument("piece_ids", nargs="*", help="only these pieces (default: the whole library)")
            p.add_argument("--dry-run", action="store_true", help="list what would change, change nothing")
            p.add_argument("--undo", action="store_true", help="put back the headers the files had before")
        if name == "one-each":
            p.add_argument("--apply", action="store_true", help="move what the last plan listed (without it: only the plan)")
            p.add_argument("--undo", action="store_true", help="put the last applied clean-up back")
            p.add_argument("--force", action="store_true", help="--apply/--undo even though the watcher seems to be running")
        if name == "rename":
            p.add_argument("--apply", action="store_true", help="rename as planned (without it: only the plan)")
            p.add_argument("--undo", action="store_true", help="put the last applied rename back")
            p.add_argument("--force", action="store_true", help="--apply/--undo even though the watcher seems to be running")
            p.add_argument("--heal", action="store_true",
                           help="put the new names back into setlists, favorites, works and the split list (the watcher does this itself)")
        if name == "strays":
            p.add_argument("--apply", action="store_true", help="move what the last plan listed to Deleted (recoverable)")
            p.add_argument("--undo", action="store_true", help="put back what the last --apply moved")
        if name == "rejected":
            p.add_argument("--apply", action="store_true", help="move rejected MusicXML to Deleted (recoverable) now")
            p.add_argument("--undo", action="store_true", help="put back every MusicXML this cleanup moved")
        if name == "drive-login":
            p.add_argument("--client", help="the OAuth client JSON (type Desktop app) downloaded from Google Cloud Console")
            p.add_argument("--no-browser", action="store_true", help="print the sign-in address instead of opening the browser")
            p.add_argument("--logout", action="store_true", help="forget the sign-in: library.json goes through Drive for Desktop again")
        if name == "corrections":
            p.add_argument("--again", action="store_true", help="compare every corrected score again, even those up to date")
            p.add_argument("--fix", nargs=2, metavar=("RULE", "on|off|auto"),
                           help="turn an automatic fix on or off by hand, or back to what your corrections say (auto)")
        if name == "homr-train":
            p.add_argument("step", choices=["status", "dataset", "train", "evaluate", "promote", "unpromote", "all"],
                           help="status: what there is to learn from; dataset: staff pictures + right answers; train: "
                           "retrain on the GPU; evaluate: old vs new on the held-out scores; promote: use the new one; all: "
                           "dataset, train, evaluate, and promote if it is better")
            p.add_argument("--run", help="evaluate/promote: the run folder (default: the newest)")
            p.add_argument("--epochs", type=int, default=6, help="train: passes over the data (default 6)")
            p.add_argument("--homr", help="homr's folder (default: found beside Lento, as for converting)")
            p.add_argument("--force", action="store_true", help="train even with fewer staves than recommended")
        if name == "add":
            p.add_argument("file")
            p.add_argument("piece_id")
            p.add_argument("variant")
    args = ap.parse_args(argv)
    lib = Library(args.root)

    if args.cmd == "drive-login":
        from lento_library import drive_index

        return drive_index.main_login(args)
    try:
        if args.cmd == "build":
            path, n = lib.write_index()
            print(f"wrote {path} ({n} pieces)")
            return 0
        if args.cmd == "convert":
            return convert(lib, args)
        if args.cmd == "check-details":
            return check_details(lib, args.limit, args.again)
        if args.cmd == "batch-details":
            return batch_details_cmd(lib, args.which, args.resume)
        if args.cmd == "split-scan":
            return split_scan(lib, args.again, args.limit)
        if args.cmd == "scan-check":
            return scan_check_cmd(lib, args.again, args.limit, args.calibrate)
        if args.cmd == "start-fresh":
            return start_fresh_cmd(lib, args)
        if args.cmd == "originals":
            return originals_cmd(lib, args)
        if args.cmd == "recheck":
            found = lib.recheck_scores(force=args.force, on_file=lambda i, n, p: print(f"\r{i}/{n}", end="", flush=True))
            print()
            for name, notes in found.items():
                print(f"{name}: {'; '.join(notes)}")
            path, n = lib.write_index()
            print(f"{len(found)} score(s) with findings; wrote {path} ({n} pieces)")
            return 0
        if args.cmd == "watch":
            from lento_library import watch

            if args.install or args.uninstall:
                print(watch.install(lib.root, args.interval, not args.no_tray, not args.no_auto_update) if args.install else watch.uninstall())
                return 0
            if not args.once and not args.single:  # the four lanes (lanes.py), each its own process
                from lento_library import launcher

                child = ["--interval", f"{args.interval:g}", "--gpu", args.gpu]
                if args.converter:
                    child += ["--converter", args.converter]
                if args.musescore:
                    child += ["--musescore", args.musescore]
                if args.tray:
                    code = launcher.run_with_tray(lib, child, args.interval, log=args.log, auto_update=args.auto_update)
                else:
                    code = launcher.launch(lib, child, args.interval, log=args.log, auto_update=args.auto_update)
            elif args.tray and not args.once:
                code = watch.run_with_tray(lib, converter_cmd(args), args.gpu, args.interval, musescore=args.musescore, log=args.log,
                                           auto_update=args.auto_update)
            else:
                code = watch.run(lib, converter_cmd(args), args.gpu, args.interval, once=args.once, musescore=args.musescore, log=args.log,
                                 auto_update=args.auto_update and not args.once)
            if code == watch.RESTART:  # updated itself: start the new version with the same options
                from lento_library import update

                update.restart()
                return 0
            return code
        if args.cmd == "lane":
            from lento_library import launcher

            return launcher.lane_main(lib, args.lane, converter_cmd(args), args.gpu, args.interval, musescore=args.musescore)
        if args.cmd == "organize":
            return organize(lib, args.step, args.batch, args.fresh, args.guess)
        if args.cmd == "join":
            return join(lib, args)
        if args.cmd == "exercise":
            from lento_library import exercises

            keys = exercises.KEYS if "all" in args.key else args.key
            bad = [k for k in keys if k not in exercises.KEYS]
            if bad:
                print(f"error: unknown key {', '.join(bad)}; use one of: {' '.join(exercises.KEYS)} or all", file=sys.stderr)
                return 2
            exercises.write_galamian_days(lib, keys, musescore=args.musescore, overwrite=args.overwrite)
            path, n = lib.write_index()
            print(f"wrote {path} ({n} pieces)")
            return 0
        if args.cmd == "make-pdfs":
            return make_pdfs_cmd(lib, args)
        if args.cmd == "headers":
            return headers_cmd(lib, args)
        if args.cmd == "corrections":
            return corrections_cmd(lib, args)
        if args.cmd == "one-each":
            return one_each_cmd(lib, args)
        if args.cmd == "rename":
            return rename_cmd(lib, args)
        if args.cmd == "strays":
            return strays_cmd(lib, args)
        if args.cmd == "rejected":
            return rejected_cmd(lib, args)
        if args.cmd == "homr-train":
            from lento_convertpdf import homr_training

            return homr_training.cli(lib, args)
        if args.cmd == "details":
            from lento_library import metadata

            return metadata.run(lib, Path(args.sheet), args.apply, args.overwrite)
        if args.cmd == "add":
            src = Path(args.file)
            if not src.exists():
                src = lib.root / "inbox" / args.file
            dest = lib.add(src, args.piece_id, args.variant)
            print(f"added {dest.relative_to(lib.root)}")
            if dest.suffix == ".pdf":
                print("fill in composer, title and tags in catalog.csv, then run: lento-library build")
            return 0
        ids = None
        if args.list:
            with open(args.list, newline="", encoding="utf-8-sig") as f:
                ids = {r[args.column].strip() for r in csv.DictReader(f) if r.get(args.column)}
        rep = lib.check(ids)
    except (ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    for n in rep.notes:
        print("note:", n)
    for p in rep.problems:
        print("PROBLEM:", p)
    print(f"{len(rep.problems)} problem(s), {len(rep.notes)} note(s)")
    return 1 if rep.problems else 0


def strays_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library strays: homr's learning copies filed as pieces by mistake. Lists them; --apply / --undo."""
    from lento_library import strays

    if args.apply or args.undo:
        res = strays.apply(lib) if args.apply else strays.undo(lib)
        if res.get("moved"):
            lib.write_index()
        print(res["message"])
        return 0 if res["ok"] else 1
    data = strays.write_plan(lib)
    for e in data["plan"]:
        flag = "  [no reading/corrected in the name]" if e.get("unsuffixed") else ""
        print(f"{e['kind']:8} {e['piece']} ({len(e['files'])} files){flag}")
    c = data["counts"]
    print(f"{c['pieces']} stray pieces, {c['partly']} pieces with stray files, {c['records']} learning record folders, "
          f"{c['files']} files; nothing moved. List: {lib.data / 'requests' / strays.PLAN_CSV}")
    return 0


def rejected_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library rejected: MusicXML rejected in Review. Lists what would move; --apply moves it; --undo puts it back."""
    from lento_library import rejected

    if args.apply or args.undo:
        res = rejected.apply(lib) if args.apply else rejected.undo(lib)
        if res.get("moved"):
            lib.write_index()
        print(res["message"])
        return 0 if res["ok"] else 1
    entries = rejected.write_plan(lib)
    for e in entries:
        print(f"{e['action']:5} {e['piece_id']}/{e['musicxml']} ({len(e['files'])} files)" + (f"  [{e['note']}]" if e["note"] else ""))
    n = {a: sum(1 for e in entries if e["action"] == a) for a in ("move", "wait", "skip")}
    print(f"{n['move']} to move, {n['wait']} waiting, {n['skip']} left alone; nothing moved. "
          f"List: {lib.data / 'requests' / rejected.PLAN_CSV}")
    return 0


def corrections_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library corrections: compare corrected scores with homr's readings and show what homr gets wrong."""
    from lento_library import corrections

    if args.fix:
        rule, how = args.fix
        if how not in ("on", "off", "auto"):
            print("error: say on, off or auto", file=sys.stderr)
            return 2
        corrections.set_override(lib, rule, None if how == "auto" else how == "on")
    n = corrections.update(lib, None, force=args.again or bool(args.fix))
    print(f"compared {n['checked']} corrected or approved score(s), {n['updated']} new or changed")
    s = n.get("summary") or corrections.read_summary(lib)
    if not s:
        print("nothing to learn from yet: correct or approve a few homr readings in Review first")
        return 0
    print(corrections.summary_text(s))
    print(f"(also in {corrections.folder(lib) / corrections.SUMMARY_MD})")
    return 0


def split_scan(lib: Library, again: bool, limit: int | None) -> int:
    """Reads library PDFs for ones holding several pieces (what Convert PDF's "Find PDFs to split" asks the watcher
    for), printing each one worth splitting. Ctrl+C stops it; what's read stays checked."""
    from lento_library import split_scan as ss

    data = ss.read_results(lib)
    if again:
        data["files"] = {}
    data["state"] = "scanning"
    ss.write_results(lib, data)
    done = [0]

    def on_file(p: Path, e: dict) -> None:
        done[0] += 1
        if ss.suggested(e):
            print(f"{ss.key(p)}: {e['pieces']} pieces ({e['kind']}), {e['pages']} pages", flush=True)

    try:
        n = ss.scan(lib, budget_s=float("inf"), stop=lambda: limit is not None and done[0] >= limit, on_file=on_file)
    except KeyboardInterrupt:
        print("stopped")
        return 0
    print(f"read {n['checked']} PDF(s): {n['found']} worth splitting, {n['left']} not read yet")
    return 0


def _staves(xml: Path) -> list[int]:
    """How many staves each part of a MusicXML file has."""
    import xml.etree.ElementTree as ET

    root = ET.parse(xml).getroot()
    return [max([int(s.text) for s in p.iter("staves") if (s.text or "").strip().isdigit()] or [1]) for p in root.findall("part")]


def join(lib: Library, args: argparse.Namespace) -> int:
    from lento_library import join as joiner

    def pick(given: str | None, folder: Path | None, want_part: bool) -> Path | None:
        if given and Path(given).suffix.lower() in (".musicxml", ".xml") and Path(given).is_file():
            return Path(given)
        if folder is None:
            return None
        if given:
            path = folder / f"{score_stem(folder.name, given)}.musicxml"
            return path if path.is_file() else None
        found = []
        for path in sorted(folder.glob("*.musicxml")):
            piece, variant = split_stem(path.stem)
            if piece != folder.name:
                continue
            try:
                staves = _staves(path)
            except Exception:
                continue
            if want_part and staves == [1]:
                found.append(path)
            elif not want_part and variant in ("score", "piano") and any(n > 1 for n in staves):
                found.append(path)
        return found[0] if len(found) == 1 else None

    folder = lib.pieces / args.piece_id if args.piece_id else None
    if folder is not None and not folder.is_dir():
        raise ValueError(f"no piece folder {folder}")
    part, score = pick(args.part, folder, True), pick(args.score, folder, False)
    if part is None or score is None:
        missing = "part" if part is None else "score"
        raise ValueError(f"can't tell which MusicXML is the {missing}: give --{missing} (a variant such as "
                         f"{'cello' if missing == 'part' else 'score'}, or a file)")
    if args.out:
        out = Path(args.out)
    else:
        stem, pv = split_stem(part.stem)
        sv = split_stem(score.stem)[1] or score.stem
        out = part.with_name(f"{score_stem(stem, f'{pv or part.stem}-{sv}')}.musicxml")
    report = joiner.join(part, score, out, args.instrument)
    print(f"wrote {out}: {report.summary()}")
    if folder is not None:
        path, n = lib.write_index()
        print(f"wrote {path} ({n} pieces)")
    return 0


def check_details(lib: Library, limit: int | None, again: str | None) -> int:
    from lento_library import check_details as cd

    if again:
        data = cd.read_checks(lib)
        data["pieces"] = {} if again == "all" else {k: v for k, v in data["pieces"].items() if v.get("found")}
        cd.write_checks(lib, data)
    todo, locked, total = cd.pieces_to_check(lib)
    print(f"{len(todo)} of {total} pieces to check ({len(locked)} locked). About 5 s a piece; Ctrl+C stops, and the "
          "next run carries on.", flush=True)
    try:
        n = cd.check(lib, limit=limit, on_piece=lambda i, k, pid: print(f"\r{i}/{k} {pid[:60]:60}", end="", flush=True))
    except KeyboardInterrupt:
        print("\nstopped: what was checked so far is saved")
        return 0
    print(f"\nchecked {n['checked']}: {n['found']} found" + (f"; {n['left']} left" if n["left"] else "")
          + ". Approve them in the app: Library > Details.")
    return 1 if n["failed"] else 0


def batch_details_cmd(lib: Library, which: str, resume: bool) -> int:
    from lento_library import batch_details as bd

    print(bd.handle_request(lib, {"step": "resume" if resume else "start", "which": which}), flush=True)
    try:
        n = bd.run(lib, budget_s=None, on_piece=lambda i, k, pid: print(f"\r{i}/{k} {pid[:60]:60}", end="", flush=True))
    except KeyboardInterrupt:
        data = bd.read_state(lib)
        data["state"] = "stopped"
        bd.write_state(lib, data)
        print("\nstopped: what was found so far is saved; --resume carries on")
        return 0
    print(f"\nlooked up {n['looked']} online ({n['reused']} already checked): {n['found']} found"
          + (f"; {n['left']} left" if n["left"] else "") + ". Review them in the app: Settings > Batch import data.")
    return 1 if n["failed"] else 0


def organize(lib: Library, step: str, batch: str | None, fresh: bool = False, guess: bool = False) -> int:
    from lento_library import organize as org

    if step == "plan":
        path, n = org.plan(lib, fresh, guess=guess)
        print(f"wrote {path} ({n} files). Check it, then: lento-library organize status")
        step = "status"
    if step == "lookup":
        from lento_library import lookup

        if not (lib.data / org.PLAN).is_file():
            print("nothing planned: run lento-library organize plan")
            return 0
        print("looking the planned files up on IMSLP (about 3 s a file)...", flush=True)
        n = lookup.lookup_plan(lib)
        print(f"looked up {n['looked']}: {n['renamed']} renamed, {n['maybe']} with a likely match in the note"
              + (f"; {n['left']} left (no connection?)" if n["left"] else ""))
        return 1 if n["failed"] else 0
    if step == "status":
        rows = org.batches(lib)
        if not rows:
            print("nothing planned: run lento-library organize plan")
        for name, (todo, done) in sorted(rows.items()):
            print(f"{todo:4d} to move  {done:4d} moved   {name}")
        return 0
    if not batch:
        print(f"error: say which batch to {step}, e.g. lento-library organize {step} \"Villa-Lobos, Heitor\"", file=sys.stderr)
        return 2
    if step == "undo":
        back = org.undo(lib, batch)
        print(f"put back {len(back)} file(s) from '{batch}'")
        return 0
    if batch == "all":  # every batch with files left to move; one with problems is skipped, the rest go ahead
        todo = [b for b, (left, _) in sorted(org.batches(lib).items()) if left]
        total, stuck = 0, []
        for b in todo:
            moved, problems = org.apply(lib, b, rebuild=False)
            total += len(moved)
            if problems:
                stuck.append(b)
                for p in problems:
                    print(f"PROBLEM ({b}):", p)
        lib.write_index()
        print(f"{total} file(s) filed from {len(todo) - len(stuck)} batch(es); library.json rebuilt.")
        if stuck:
            print(f"{len(stuck)} batch(es) not moved because of the problems above: fix them in {org.PLAN} and run it again")
        return 1 if stuck else 0
    moved, problems = org.apply(lib, batch)
    for p in problems:
        print("PROBLEM:", p)
    if problems:
        print(f"nothing moved: fix these in {org.PLAN} and run it again", file=sys.stderr)
        return 1
    for m in moved:
        print("moved", m)
    print(f"{len(moved)} file(s) filed from '{batch}'; library.json rebuilt. To put them back: lento-library organize undo \"{batch}\"")
    return 0


def converter_cmd(args: argparse.Namespace) -> list[str]:
    if not args.converter:
        return [sys.executable, "-m", "lento_convertpdf"]
    if sys.platform != "win32":
        return shlex.split(args.converter)
    # posix=False keeps a Windows path's backslashes, but also the quotes around one with spaces: take those off
    words = shlex.split(args.converter, posix=False)
    return [w[1:-1] if len(w) > 1 and w[0] == w[-1] and w[0] in "\"'" else w for w in words]


_LINE = re.compile(r"^\[\d+/\d+\] (\w+): (.+?\.pdf) -> (.*) \(([\d.]+)s\)\s*$", re.IGNORECASE)
_PAGE_LINE = re.compile(r"^page (\d+)/(\d+): (.+\.pdf)$", re.IGNORECASE)
_ENGINE_LINE = re.compile(r"^engine ([a-z0-9_-]+): (.+\.pdf)$", re.IGNORECASE)


def _echo(line: str) -> None:
    try:
        print(line, flush=True)
    except UnicodeEncodeError:  # a log or console that can't show note symbols
        print(line.encode("ascii", "replace").decode("ascii"), flush=True)


def end_tree(proc: subprocess.Popen) -> None:
    """Stops the converter and homr, which it runs as a program of its own (on Windows, ending only the converter
    would leave homr busy on the GPU)."""
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    else:
        proc.terminate()


def run_converter(args: list[str], on_line=None, on_tick=None, tick: float = 10, stop: threading.Event | None = None,
                  on_page=None, env: dict[str, str] | None = None, on_text=None) -> int:
    """Runs the converter, echoing its output, calling on_line(pdf_name, status, seconds, detail) for each PDF it
    reports (detail: the MusicXML written, or why it failed), on_page(pdf_name, page, pages) as homr starts each
    page, on_text(line) for every other line (stripped), and on_tick() every `tick` seconds while it works (the
    watcher's heartbeat). Setting `stop` ends it early."""
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1", **(env or {})}
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                            encoding="utf-8", errors="replace")

    def read() -> None:
        assert proc.stdout
        for raw in proc.stdout:
            line = raw.rstrip("\r\n")
            _echo(line)
            m = _LINE.match(line.strip())
            if m and on_line:
                on_line(Path(m.group(2)).name, m.group(1).lower(), float(m.group(4)), m.group(3).strip())
            p = _PAGE_LINE.match(line.strip())
            if p and on_page:
                on_page(p.group(3), int(p.group(1)), int(p.group(2)))
            if not m and not p and on_text:
                on_text(line.strip())

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    last = time.monotonic()
    while True:
        try:
            code = proc.wait(timeout=tick if stop is None else min(tick, 1))
            break
        except subprocess.TimeoutExpired:
            if stop is not None and stop.is_set():
                end_tree(proc)
                code = proc.wait()
                break
            if on_tick and (stop is None or time.monotonic() - last >= tick):
                last = time.monotonic()
                on_tick()
    reader.join(timeout=5)
    return code


_ENGINE_NAME = re.compile(r"^[a-z0-9][a-z0-9_-]{0,30}$")
FALLBACKS = ("off", "unreliable", "review")


def scan_check_cmd(lib: Library, again: bool, limit: int | None, calibrate: bool) -> int:
    from lento_library import scan_check as sc

    if calibrate:
        res = sc.calibrate(lib)
        print(f"{res['samples']} converted PDFs to learn from ({res['came_out_ok']} came out OK, {res['flagged']} flagged)")
        print(f"grade matched the result {res['matched_before']:.0%} of the time before")
        if res.get("saved"):
            print(f"and {res['matched_after']:.0%} with the new weights, saved in requests/{sc.WEIGHTS}")
        else:
            print(f"not saved: {res['why']}")
        return 0
    if again:
        data = sc.read_results(lib)
        data["files"] = {}
        sc.write_results(lib, data)
    done = 0
    while limit is None or done < limit:
        n = sc.scan(lib, budget_s=0, on_file=lambda p, e: print(f"{e['grade']:>5} {e['likely']:>3}%  {p.parent.name}/{p.name}"
                                                                  + (f": {'; '.join(e['reasons'][:2])}" if e.get("reasons") else ""), flush=True))
        done += n["checked"]
        if not n["checked"] or not n["left"]:
            break
    data = sc.read_results(lib)
    print(f"graded {len(data['files'])} of {data.get('total', 0)} PDFs: " + ", ".join(f"{v} {k}" for k, v in (data.get("grades") or {}).items()))
    lib.write_index()
    return 0


def start_fresh_cmd(lib: Library, args) -> int:
    from lento_library import reset

    if args.restore:
        print(reset.restore(lib, args.restore))
        return 0
    verdicts, locks = not args.locks_only, not args.verdicts_only
    reviews = len(reset.review_files(lib)) if verdicts else 0
    locked = len({r["piece_id"] for r in lib.catalog() if r.get("locked", "").strip().lower() in ("yes", "true", "1")}) if locks else 0
    scores = len(reset.lento_scores(lib)) if args.musicxml else 0
    print(f"This clears {reviews} approval(s) and {locked} Details lock(s)"
          + (f" and deletes {scores} MusicXML file(s) Lento converted" if args.musicxml else "") + ", after backing them up.")
    if not args.yes and input("Go ahead? [y/N] ").strip().lower() not in ("y", "yes"):
        print("nothing changed")
        return 1
    print(reset.start_fresh(lib, verdicts, locks, args.musicxml)["message"])
    return 0


def originals_cmd(lib: Library, args) -> int:
    from lento_library import originals as og

    if args.step == "list":
        moved = og._read_csv(og.folder(lib) / og.MOVED)
        print(f"{len(moved)} PDF(s) in {og.FOLDER}" + (":" if moved else ""))
        for r in moved:
            print(f"  {r['piece_id']}/{r['pdf']}  (moved {r['at'][:10]})")
        left = og.split_done(lib)
        print(f"{len(left)} PDF(s) marked split but still in the library" + (":" if left else ""))
        for pid, pdf in left:
            print(f"  {pid}/{pdf}")
        if left:
            print('  "lento-library originals move-split" moves them.')
        return 0
    if args.step == "move-split":
        left = og.split_done(lib)
        if not left:
            print("no split originals left in the library")
            return 0
        print(f"This moves {len(left)} PDF(s) marked split, with their MusicXML, to {og.FOLDER}. Nothing is deleted.")
        if not args.yes and input("Go ahead? [y/N] ").strip().lower() not in ("y", "yes"):
            print("nothing changed")
            return 1
        res = og.move_split(lib)
    else:
        if not args.pdf or "/" not in args.pdf.replace("\\", "/"):
            print("give the PDF as PIECE_ID/FILE.pdf")
            return 2
        pid, pdf = args.pdf.replace("\\", "/").split("/", 1)
        where = og.DELETED if args.step in ("delete", "undelete") else og.FOLDER
        res = og.move(lib, pid, pdf, where) if args.step in ("move", "delete") else og.put_back(lib, pid, pdf, where)
    print(res["message"])
    for m in res.get("problems") or []:
        print(f"  {m}")
    if res.get("moved"):
        lib.write_index()
    return 0 if res["ok"] else 1


SECRETS = "lento-secrets.json"  # in the library folder, written by the app's Settings: {"flat_token": "..."}


def engine_args(lib: Library) -> list[str]:
    """The converter options chosen in the app (Settings > PDF conversion engines), which it saves as
    lento-convert.json in the library folder: {"engines": ["homr", "flat"], "fallback": "unreliable",
    "crosscheck": true, "cleanup": "auto"}. Read before each batch, so a change applies from the next conversion.
    Nothing (the converter's own defaults: homr, cleanup on, no cross-check) when the file is missing or unreadable.
    Engine names are passed on as they are: a converter that doesn't know one yet skips it."""
    try:
        data = json.loads((lib.data / CONVERT_SETTINGS).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(data, dict):
        return []
    engines = [e.strip().lower() for e in data.get("engines") or [] if isinstance(e, str)]
    engines = [e for i, e in enumerate(engines) if _ENGINE_NAME.match(e) and e not in engines[:i]]
    fallback = data.get("fallback") if data.get("fallback") in FALLBACKS else "off"
    out = ["--engines", ",".join(engines), "--fallback", fallback] if engines else []
    if data.get("crosscheck") is True:
        out.append("--cross-check")
    if data.get("cleanup") == "off":
        out += ["--cleanup", "off"]
    return out


def learning_env(lib: Library) -> dict[str, str]:
    """What the converter has learned from Daniel's corrections: the automatic fixes that are on (corrections/rules.json,
    see lento_library/corrections.py) and a retrained homr model, if one was promoted (lento_convertpdf/homr_training.py)."""
    from lento_library import corrections

    env = {}
    rules = corrections.folder(lib) / corrections.RULES
    if rules.is_file():
        env["LENTO_LEARNED_FIXES"] = str(rules)
    try:
        from lento_convertpdf.homr_training import promoted_model

        model = promoted_model()
        if model:
            env["LENTO_HOMR_MODEL"] = str(model)
    except Exception:  # noqa: BLE001 - no retrained model: homr's own
        pass
    return env


def secret_env(lib: Library) -> dict[str, str]:
    """Environment for the converter from lento-secrets.json: the Flat token, so it never shows on a command line."""
    try:
        data = json.loads((lib.data / SECRETS).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    tok = data.get("flat_token") if isinstance(data, dict) else None
    return {"FLAT_API_TOKEN": tok.strip()} if isinstance(tok, str) and tok.strip() else {}


def engine_override(args: list[str], engine: str) -> list[str]:
    """The options with the engine order replaced by one engine and no fallback (a "Send to Flat" request)."""
    out, skip = [], 0
    for a in args:
        if skip:
            skip -= 1
            continue
        if a in ("--engines", "--fallback"):
            skip = 1
            continue
        out.append(a)
    return ["--engines", engine, "--fallback", "off", *out]


def convert_pdfs(lib: Library, pdfs: list[Path], cmd: list[str], gpu: str, on_folder=None, on_line=None, on_tick=None,
                 requested_only: bool = False, on_removed=None, stop: threading.Event | None = None, on_page=None,
                 on_order=None, on_engine=None) -> list[str]:
    """Converts the PDFs' folders one at a time (the converter skips PDFs that already have MusicXML), clears the
    requests that worked, sets failed ones aside, and rebuilds library.json. Returns the names that failed.
    on_folder(i, n, folder, pdfs_here) is called as each folder starts; on_line and on_tick as in run_converter.
    With requested_only, a PDF whose request was removed (from the app) before its turn is skipped, and
    on_removed(names) is told; a PDF given priority in the app (Prioritize in the Queue) goes next, even one queued
    after the batch began, and on_order(names) is told the new order. Setting `stop` ends it early, leaving the
    unfinished requests queued. on_engine(name, engine) is told which engine starts reading a PDF.

    Flat out of credits (lento_library/flat_state.py): noticed in the converter's output, it is left out of the
    engine order from then on, and a PDF sent to Flat before it ran out fails at once with the reason instead of
    waiting; one sent after (Send to Flat pressed again) counts as trying Flat again."""
    from lento_library import flat_state
    from lento_library.library import is_rendered

    failed: list[str] = []
    reasons: dict[str, str] = {}  # PDF name -> why the converter said it failed
    for pdf in [p for p in pdfs if is_rendered(p)]:  # drawn from its own MusicXML: nothing to read back
        print(f"{pdf.parent.name}/{pdf.name}: not converted, it was made from its MusicXML", flush=True)
        if requested_only:
            lib.fail_request(pdf.stem, "This PDF was made from its MusicXML, so there is nothing to convert.")
            failed.append(pdf.name)
    remaining = sorted((p for p in pdfs if not is_rendered(p)), key=lambda p: (str(p.parent), p.name))
    seen = {p.name for p in remaining}

    reading = [""]  # the PDF an engine last started on, for a "flat: out of credits" line

    def line(name: str, state: str, seconds: float, detail: str) -> None:
        if state != "converted":
            reasons[name] = detail
            why = flat_state.is_credit_line(detail)
            if why:
                flat_state.flag(lib, name, why)
        if on_line:
            on_line(name, state, seconds, detail)

    def text(t: str) -> None:
        e = _ENGINE_LINE.match(t)
        if e:
            reading[0] = Path(e.group(2)).name
            if on_engine:
                on_engine(reading[0], e.group(1).lower())
            return
        if t.lower().startswith("flat: out of credits"):
            flat_state.flag(lib, reading[0] or "a PDF", flat_state.is_credit_line(t) or t)

    told_skip = [False]

    i = 0
    while remaining:
        if requested_only:
            for pdf in (p for p in prioritized_new(lib, seen) if not is_rendered(p)):  # Prioritize pressed for one queued after this batch began
                remaining.append(pdf)
                seen.add(pdf.name)
        folder = next_folder(lib, remaining) if requested_only else remaining[0].parent
        here = sorted((p for p in remaining if p.parent == folder), key=lambda p: p.name)
        remaining = [p for p in remaining if p.parent != folder]
        if on_order:
            on_order([p.name for p in here] + [p.name for p in remaining])
        i += 1
        n = i + len({p.parent for p in remaining})
        if requested_only:
            gone = [p for p in here if not lib.is_requested(p.stem)]
            if gone:
                print(f"[{i}/{n}] {folder.name}: removed from the queue: {', '.join(p.name for p in gone)}", flush=True)
                if on_removed:
                    on_removed([p.name for p in gone])
                here = [p for p in here if p not in gone]
            if not here:
                continue
        if on_folder:
            on_folder(i, n, folder, here)
        # asked to convert again: the converter skips a PDF that has MusicXML, so the old score is set aside first
        aside = {pdf: lib.set_aside(pdf) for pdf in here if lib.reconvert_requested(pdf.stem)}
        print(f"[{i}/{n}] {folder.name}: converting…", flush=True)
        engines = engine_args(lib)
        flat_off = flat_state.active(lib)
        if flat_off:
            fewer = flat_state.without_flat(engines)
            if not told_skip[0] and "flat" in (engines[engines.index("--engines") + 1].split(",") if "--engines" in engines else []):
                since = flat_state.read(lib).get("since", "")[:16].replace("T", " ")
                print(f"      skipping Flat: out of credits since {since} UTC"
                      + ("" if fewer != engines else " (it is the only engine, so these fail at once)"), flush=True)
                told_skip[0] = True
            engines = fewer
        env = {**secret_env(lib), **learning_env(lib)}
        if requested_only:  # the watcher: engines that read line by line show the bars so far in Watch live
            from lento_library import live

            env["LENTO_LIVE_XML"] = str(live.bars_path(lib))
        # PDFs sent to one engine from the app (Send to Flat) go on their own, and so do PDFs approved in PDF review
        # to be read as they are (no cleanup); the rest as the settings say
        special: dict[str, list[str]] = {}
        for pdf in here:
            e = lib.requested_engine(pdf.stem)
            if e == "flat" and flat_off:
                since = flat_state.read(lib).get("since", "")
                asked = lib.request_time(pdf.stem)
                if asked and since and asked > since:  # Send to Flat pressed after it ran out: try again
                    flat_state.clear(lib, f"{pdf.name} was sent to Flat again from Review")
                    flat_off = False
                else:  # queued before it ran out: fail now rather than wait on Flat
                    print(f"      {pdf.name}: not sent to Flat, it is out of credits", flush=True)
                    reasons[pdf.name] = f"{flat_state.OUT_OF_CREDITS}: not sent (buy a page pack at flat.io/settings/ai-credits, then Send to Flat again)"
                    special.setdefault("", []).append(pdf.name)
                    continue
            if e:
                special.setdefault(e, []).append(pdf.name)
        held = special.pop("", [])  # not run at all: they fail below with the reason
        # poor scans are always cleaned first now: an "original" chosen in the old PDF review no longer counts
        as_is: list[str] = []
        for e, names in sorted(special.items()):
            if stop is not None and stop.is_set():
                break
            print(f"      sending {', '.join(names)} to {e}", flush=True)
            run_converter([*cmd, str(folder), "--no-recursive", "--gpu", gpu, *engine_override(engines, e), "--only", ",".join(names)],
                          line, on_tick, stop=stop, on_page=on_page, env=env, on_text=text)
        if as_is and not (stop is not None and stop.is_set()):
            print(f"      reading {', '.join(as_is)} as they are (the original was chosen in PDF review)", flush=True)
            run_converter([*cmd, str(folder), "--no-recursive", "--gpu", gpu, *without_cleanup(engines), "--only", ",".join(as_is)],
                          line, on_tick, stop=stop, on_page=on_page, env=env, on_text=text)
        if not (stop is not None and stop.is_set()):
            skip = [n for names in special.values() for n in names] + as_is + held
            run_converter([*cmd, str(folder), "--no-recursive", "--gpu", gpu, *engines, *(["--skip", ",".join(skip)] if skip else [])],
                          line, on_tick, stop=stop, on_page=on_page, env=env, on_text=text)
        for name in held:
            if on_line:
                on_line(name, "failed", 0.0, reasons[name])
        stopped = stop is not None and stop.is_set()
        for pdf in here:
            if any((folder / f"{pdf.stem}{ext}").is_file() for ext in (".musicxml", ".mxl", ".xml")):
                lib.clear_request(pdf.stem)
                continue
            lib.put_back(aside.get(pdf, []))  # the earlier score comes back if there's no new one
            if not stopped:  # one cut short stays queued for next time
                lib.fail_request(pdf.stem, reasons.get(pdf.name) or "no MusicXML was written (see the log)")
                failed.append(pdf.name)
        if stopped:
            break
    return failed


def next_folder(lib: Library, remaining: list[Path]) -> Path:
    """The folder to convert next: the one holding the PDF given priority most recently, else the first in order."""
    best = ("", None)
    for p in remaining:
        at = lib.request_priority(p.stem)
        if at and at > best[0]:
            best = (at, p)
    return best[1].parent if best[1] is not None else remaining[0].parent


def prioritized_new(lib: Library, seen: set[str]) -> list[Path]:
    """Queued PDFs given priority in the app that the running batch doesn't have yet."""
    out = []
    for stem in lib.requests():
        if f"{stem}.pdf" in seen or not lib.request_priority(stem):
            continue
        pdf = lib.pdf_for(stem)
        if pdf:
            out.append(pdf)
    return out


def without_cleanup(args: list[str]) -> list[str]:
    """The converter options with cleanup turned off (a PDF approved in PDF review to be read as it is)."""
    out, skip = [], False
    for a in args:
        if skip:
            skip = False
            continue
        if a == "--cleanup":
            skip = True
            continue
        out.append(a)
    return [*out, "--cleanup", "off"]


def export_musescore(lib: Library, explicit: str | None = None, only: list[str] | None = None) -> tuple[list[str], list[str], bool]:
    """Exports MuseScore files that need it. Returns (exported, failed, musescore_found)."""
    from lento_library import musescore

    files = [p for p in lib.musescore_files() if not only or p.parent.name in only]
    if not files:
        return [], [], True
    exe = musescore.find(explicit)
    if not exe:
        print(f"{len(files)} MuseScore file(s) to export, but MuseScore isn't installed (or give --musescore)", flush=True)
        return [], [p.name for p in files], False
    print(f"exporting {len(files)} MuseScore file(s) to MusicXML and PDF…", flush=True)
    done: dict = {}
    groups: dict[tuple[str, ...], list] = {}
    for p in files:
        lib.keep_reading(p)  # a correction of a converted score: keep the converter's reading to learn from
        groups.setdefault(lib.musescore_exports(p), []).append(p)
    for exts, group in groups.items():
        done.update(musescore.export(exe, group, exts=exts))
    for src, ok in done.items():
        if ok and src.with_suffix(".pdf").is_file() and lib.musescore_exports(src) != (".musicxml",):
            lib.catalog_export(src.with_suffix(".pdf"))
    return [s.name for s, ok in done.items() if ok], [s.name for s, ok in done.items() if not ok], True


def make_pdfs_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library make-pdfs: a PDF for every MusicXML that has none (see lento_library/make_pdfs.py)."""
    from lento_library import make_pdfs

    if args.dry_run:
        items = make_pdfs.todo(lib, args.piece_ids or None)
        for xml, pdf, refresh in items:
            print(f"{pdf.parent.name}/{pdf.name}" + ("  (again: its MusicXML changed)" if refresh else ""))
        maker, how = make_pdfs.find_maker(args.musescore, args.engine)
        print(f"{len(items)} PDF(s) to make" + (f", with {'MuseScore' if maker == 'musescore' else 'Verovio'} ({how})" if maker else f"; {how}"))
        return 0
    n = make_pdfs.run(lib, budget_s=None, musescore=args.musescore, engine=args.engine, only=args.piece_ids or None)
    if n["why"]:
        print(n["why"], file=sys.stderr)
        return 1
    if n["made"] or n["refreshed"] or n["adopted"]:
        lib.write_index()
    print(f"{n['made']} PDF(s) made, {n['refreshed']} made again, {n['failed']} failed"
          + (f", {n['adopted']} exercise PDF(s) marked as made from MusicXML" if n["adopted"] else "")
          + (f" (failures listed in requests/{make_pdfs.STATE_FILE})" if n["failed"] else ""))
    return 1 if n["failed"] else 0


def one_each_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library one-each: one PDF and one MusicXML per piece (see lento_library/one_each.py)."""
    from lento_library import one_each, rename

    if (args.apply or args.undo) and not args.force and rename.watcher_busy(lib):
        print("error: the PC watcher is running: quit it first, or leave requests/one-each__<id>.json for it", file=sys.stderr)
        return 2
    res = one_each.undo(lib) if args.undo else one_each.apply(lib) if args.apply else one_each.write_plan(lib)
    print(res["message"])
    return 0 if res["ok"] else 1


def rename_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library rename: readable "Composer - Title" names (see lento_library/rename.py)."""
    from lento_library import rename

    if args.heal:
        changed = rename.heal(lib, force=True)
        print(f"new names put back into {', '.join(changed)}" if changed else "setlists, works and the split list already use the new names")
        return 0
    if args.apply or args.undo:
        busy = "" if args.force else rename.watcher_busy(lib)
        if busy:
            print(f"error: {busy}", file=sys.stderr)
            return 2
        res = rename.undo(lib) if args.undo else rename.apply(lib)
        return 0 if res.get("ok") else 1
    rows = rename.plan(lib)
    path = rename.write_plan(lib, rows)
    rename.print_plan(rows)
    print(f"plan written to {path} (nothing renamed; run again with --apply to rename)")
    return 0


def headers_cmd(lib: Library, args: argparse.Namespace) -> int:
    """lento-library headers: MusicXML title, composer and year from catalog.csv (see lento_library/headers.py)."""
    from lento_library import headers

    only = args.piece_ids or None
    if args.undo:
        n = headers.undo(lib, only)
        if n:
            lib.write_index()
        print(f"{n} score header(s) put back" + (" (the watcher syncs them again unless it is stopped)" if n else ""))
        return 0
    n = headers.run(lib, budget_s=None, only=only, dry_run=args.dry_run)
    if n["changed"] and not args.dry_run:
        lib.write_index()
    print(f"{n['checked']} score(s) looked at, {n['changed']} {'would change' if args.dry_run else 'changed'}, {n['failed']} couldn't be read")
    return 1 if n["failed"] else 0


def convert(lib: Library, args: argparse.Namespace) -> int:
    """Runs the converter as a separate program, so the library never depends on the converter's code."""
    exported, ms_failed, _ = export_musescore(lib, args.musescore, args.piece_ids or None)
    if exported or ms_failed:
        print(f"MuseScore: {len(exported)} exported, {len(ms_failed)} failed" + "".join(f"\n  failed: {n}" for n in ms_failed))
    if args.piece_ids:
        pdfs = [p for pid in args.piece_ids for p in sorted((lib.pieces / pid).glob("*.pdf"))]
    elif args.missing:
        pdfs = lib.pdfs_without_musicxml()
    else:
        pdfs = [p for p in (lib.pdf_for(stem) for stem in lib.requests()) if p]
    if not pdfs:
        if exported or ms_failed:
            lib.write_index()
            return 1 if ms_failed else 0
        print("nothing to convert" + ("" if args.missing else " (no requests; use --missing for every PDF without MusicXML)"))
        return 0
    failed = convert_pdfs(lib, pdfs, converter_cmd(args), args.gpu)
    path, n = lib.write_index()
    print(f"wrote {path} ({n} pieces); {len(pdfs) - len(failed)} PDF(s) converted, {len(failed)} failed")
    for name in failed:
        print(f"  failed: {name}")
    return 1 if failed or ms_failed else 0


if __name__ == "__main__":
    sys.exit(main())
