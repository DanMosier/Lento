"""Keeps Lento's own files out of sight: everything in the library folder that isn't music goes into "Lento App Data".

Daniel (2026-12-25) prefers not to see files he doesn't need day to day. In the library folder stay pieces/, inbox/,
Practice log/ and the Cello Master Repertoire List; the rest (library.json, catalog.csv, requests/, _cleaned/,
"Deleted (recoverable)"/ ...) moves into <library>/Lento App Data/, where Library.data and Library.at find it.

The move happens once, at the launcher's start, before any lane runs (at_start). It waits until an app that knows the
new place has asked for it (requests/_app_data.json), so an app that hasn't updated yet isn't left without a library.
It is all or nothing: if a file Lento needs can't be moved, what went is put back and it is tried again later.
Moving inside Google Drive keeps each file's Drive id, so links and the app's right to change its own files hold.

After that, an app still on the old version (a tablet not opened for weeks) can put its files in the old place;
sweep() carries those over every few minutes.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import time
from pathlib import Path

from lento_library.library import APP_DATA, APP_DATA_MARK, APP_FOLDERS, REQUESTS, Library

ASKED = "_app_data.json"  # in requests/: written by an app that reads Lento App Data
EVERY = 60.0  # seconds between the launcher's looks
RETRY = 900.0  # seconds before trying again after a file couldn't be moved
TRIES, TRY_WAIT = 8, 2.0  # for one file or folder that is in use
OLDER = "Older copies"  # in Lento App Data: a file from the old place whose name was taken
KEEP = ("cello master repertoire list",)  # loose files that stay in the library folder, by how their name starts
SYSTEM = {"desktop.ini", "thumbs.db"}
# files Lento itself makes (others, such as a PDF saved there by hand later, are left alone after the first move)
OURS = re.compile(r"^(library|catalog|catalog-import-report|(lento|details|organize|rename)-[\w.-]+)\.(json|csv)(\.tmp)?$|^tags\.md$", re.I)

_failed_at: dict[str, float] = {}  # library folder -> when the move last failed (monotonic)


def log_file(lib: Library, log: Path) -> Path:
    """Where the watcher's log is now: the sign-in script names its place from before the move."""
    return lib.data / REQUESTS / log.name if log.parent == lib.root / REQUESTS else log


def _loose(lib: Library, every: bool) -> list[Path]:
    """The loose files to move: every one but the kept ones, or only Lento's own."""
    return [p for p in sorted(lib.root.iterdir()) if p.is_file() and p.name.lower() not in SYSTEM
            and not p.name.startswith((".", "~$")) and not p.name.lower().startswith(KEEP)
            and (every or OURS.match(p.name))]


def wanted(lib: Library) -> bool:
    """An updated app asked for the move, and it hasn't been done (or failed only a moment ago)."""
    failed = _failed_at.get(str(lib.root))
    return (lib.data == lib.root and (lib.root / REQUESTS / ASKED).is_file()
            and (failed is None or time.monotonic() - failed >= RETRY))


def at_start(lib: Library) -> list[str]:
    """The launcher's start: the move if it is wanted, else a sweep. Returns lines for the log, which isn't open yet."""
    return move(lib) if wanted(lib) else sweep(lib)


def move(lib: Library) -> list[str]:
    """Moves Lento's files and folders, and every other loose file but the kept ones, into Lento App Data."""
    home = lib.root / APP_DATA
    folders = [lib.root / n for n in APP_FOLDERS if (lib.root / n).is_dir()]
    files = _loose(lib, every=True)
    done: list[tuple[Path, Path]] = []
    skipped: list[str] = []
    try:
        home.mkdir()
        for p in [*(f for f in files if OURS.match(f.name)), *folders, *(f for f in files if not OURS.match(f.name))]:
            try:
                _rename(p, home / p.name)
                done.append((p, home / p.name))
            except OSError as e:
                if p in files and not OURS.match(p.name):
                    skipped.append(f"Warning: left {p.name} where it was: {e}")  # Lento doesn't use it
                    continue
                raise OSError(f"{p.name}: {e}") from e
        _mark(lib)
    except OSError as e:
        stuck = []
        for old, new in reversed(done):
            try:
                os.rename(new, old)
            except OSError as e2:
                stuck.append(f"{old.name} ({e2})")
        if not stuck:
            try:
                home.rmdir()
            except OSError:
                pass
        _failed_at[str(lib.root)] = time.monotonic()
        lines = [f"Warning: couldn't move Lento's files into {APP_DATA} ({e}); "
                 f"everything is back where it was, and it will be tried again in {RETRY / 60:.0f} min"]
        if stuck:  # the folder stays, so what is in it is used and sweep() brings the rest
            lines = [f"Warning: only some of Lento's files moved into {APP_DATA} ({e}); couldn't put back "
                     f"{', '.join(stuck)}. The rest follow as soon as they can be moved."]
        return lines
    return [f"moved {len(done)} files and folders into {APP_DATA}: {', '.join(p.name for p, _ in done)}", *skipped]


def _rename(src: Path, dest: Path) -> None:
    """Tries for a while: right after a restart the launcher before this one may still be closing its log, and
    Windows doesn't move a folder with an open file in it."""
    for left in range(TRIES - 1, -1, -1):
        try:
            os.rename(src, dest)
            return
        except PermissionError:
            if not left:
                raise
            time.sleep(TRY_WAIT)


def _mark(lib: Library) -> None:
    from lento_library import drive_index

    path = drive_index.app_dir() / APP_DATA_MARK
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"root": str(lib.root)}), encoding="utf-8")


def sweep(lib: Library) -> list[str]:
    """Carries over what an app on the old version put in the old place. Nothing is overwritten except a request by a
    newer one; any other file whose name is taken goes to Lento App Data/Older copies."""
    if lib.data == lib.root or not lib.there():
        return []
    lines: list[str] = []
    try:
        for p in _loose(lib, every=False):
            _carry(lib, p, lib.data / p.name, lines)
        for name in APP_FOLDERS:
            top = lib.root / name
            if not top.is_dir():
                continue
            if not (lib.data / name).exists():
                os.rename(top, lib.data / name)
                lines.append(f"moved {name} into {APP_DATA}")
                continue
            for d, dirs, names in os.walk(top, topdown=False):
                for n in names:
                    src = Path(d) / n
                    _carry(lib, src, lib.data / src.relative_to(lib.root), lines, newer_wins=name == REQUESTS)
                if not any(Path(d).iterdir()):
                    os.rmdir(d)
    except OSError as e:  # in use, or Drive still bringing it over: the next look
        lines.append(f"Warning: couldn't move everything into {APP_DATA} yet: {e}")
    return lines


def _carry(lib: Library, src: Path, dest: Path, lines: list[str], newer_wins: bool = False) -> None:
    if dest.exists() and not (newer_wins and src.stat().st_mtime > dest.stat().st_mtime):
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        dest = lib.data / OLDER / f"{src.stem} {stamp}{src.suffix}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    os.replace(src, dest)
    lines.append(f"moved {src.relative_to(lib.root).as_posix()} to {dest.relative_to(lib.root).as_posix()} "
                 "(an app that hasn't updated yet, or an earlier look, left it in the old place)")
