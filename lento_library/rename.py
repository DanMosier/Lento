"""Readable names: each piece folder and its files renamed from the id (bach-js_cello-suite-no-1-in-g-major-bwv-1007,
bach-js_cello-suite-no-1-in-g-major-bwv-1007__score.pdf) to "Composer - Title" from catalog.csv
("Bach, Johann Sebastian - Cello Suite No. 1 in G major, BWV 1007", with "....pdf" for the score and
"... [cello].pdf", "... [piano].pdf" for the other variants).

The name is made by lento_convertpdf.names.composer_title, the same helper the PDF splitter names its pieces with.
A piece without a composer is named by its title alone; one without a title is skipped and listed, never guessed
from the id (pieces an older planner filed under another piece's title get the name of the file they came from,
see guesses()). Two pieces
that would get the same name get the catalog number added; if they still clash, both are skipped and listed.

A piece's folder name is its id everywhere in Lento, so renaming also carries every record over to the new names:
catalog.csv, setlists and favorites (lento-lists.json), works, the splitter's list, details checks, the organize log,
the watcher's own records in requests/ (scan grades, sizes, discovered dates, headers, cleaned copies, ...),
conversion requests, and the cleaned copies and pre-split originals kept for the piece. Every file beside a score
(.review.json, .quality.json, .orig, .fixed, .rendered.json, .crop.json, -soundslice.musicxml, ...) is renamed with it.
Drive keeps each file's id through a rename, so the app's offline copies and Open in Drive links keep working.

Nothing changes without --apply:

  lento-library rename                writes rename-plan.csv (every folder and file, old and new name) and prints it
  lento-library rename --apply        renames as planned; a zip of every record it rewrites goes to requests/backups/,
                                      and each rename is logged in rename-log.json as it happens
  lento-library rename --undo         puts the last applied rename back (names and records)

The app's Settings > Readable names asks the watcher for the same steps (requests/rename__<id>.json, answered in
requests/_rename.json), so it can be done from the phone.
"""

from __future__ import annotations

import csv
import datetime
import io
import json
import os
import re
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from lento_convertpdf.names import composer_title
from lento_library.library import (CLEANED, INDEX_NAME, KINDS, MAX_PIECE_NAME, MUSESCORE, OUTSIDE_READERS, REQUESTS, Library,
                                   is_piece_name, score_stem, split_stem)

PLAN = "rename-plan.csv"
LOG = "rename-log.json"
REQ_PREFIX = "rename__"
ANSWERS = "_rename.json"
BACKUPS = "backups"
ORIGINALS = "Originals (pre-split)"  # lento_library/originals.py FOLDER
MIRRORS = (CLEANED, ORIGINALS)  # folders that keep a <piece>/ folder of their own for some pieces
PLAN_COLUMNS = ["status", "old_folder", "new_folder", "old_file", "new_file", "reason"]
# records never rewritten: rebuilt from the folders, private, or the backups themselves
NOT_RECORDS = {INDEX_NAME, "lento-secrets.json", PLAN, LOG}
MAX_RECORD_BYTES = 50 * 1024 * 1024
MAIN_KINDS = set(KINDS) | set(MUSESCORE)


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


# ---- names ----

def readable_name(composer: str, title: str, extra: str = "") -> str:
    """ "Composer - Title" (with ", extra" after the title, e.g. a catalog number), short enough for Windows paths."""
    title = " ".join(title.split())
    composer = " ".join(composer.split())
    if extra and extra.lower() not in title.lower():
        title = f"{title}, {extra}"
    name = composer_title(composer, title)
    if len(name) > MAX_PIECE_NAME:
        cut = name[:MAX_PIECE_NAME]
        if " " in cut[MAX_PIECE_NAME // 2:]:
            cut = cut[: cut.rfind(" ")]
        name = cut.rstrip(" .-_,;([")
    return name


def details(lib: Library) -> dict[str, dict[str, str]]:
    """piece_id -> composer, title, catalog_no: the first catalog row that has each (as library.json does)."""
    out: dict[str, dict[str, str]] = {}
    for r in lib.catalog():
        d = out.setdefault(r["piece_id"], {})
        for k in ("composer", "title", "catalog_no"):
            v = " ".join((r.get(k) or "").split())
            if v and k not in d:
                d[k] = v
    return out


def stems_in(folder: Path) -> dict[str, str]:
    """The folder's score stems (its PDFs, MusicXML and MuseScore files that belong to the piece) -> their variant."""
    out = {}
    for p in folder.iterdir():
        if p.is_file() and p.suffix.lower() in MAIN_KINDS:
            piece, variant = split_stem(p.stem)
            if piece == folder.name and variant:
                out[p.stem] = variant
    # <pdf stem>-soundslice.musicxml is another reading of that PDF, not a variant of its own: it follows its PDF
    for stem in list(out):
        if any(stem.endswith(f"-{reader}") and stem[: -len(reader) - 1] in out for reader in OUTSIDE_READERS):
            del out[stem]
    return out


def new_file_name(name: str, stems: dict[str, str], new_piece: str) -> str | None:
    """The new name of a file in a piece folder (or a mirror of it), or None when it isn't one of the piece's own:
    the longest score stem it starts with, followed by the end or . - or space, is swapped for the new stem."""
    for stem in sorted(stems, key=len, reverse=True):
        if name.startswith(stem) and (len(name) == len(stem) or name[len(stem)] in ".- "):
            return score_stem(new_piece, stems[stem]) + name[len(stem):]
    return None


# ---- the plan ----

@dataclass
class PieceRename:
    old: str
    new: str = ""
    status: str = "rename"  # rename | same | skip
    reason: str = ""
    files: list[tuple[str, str]] = field(default_factory=list)  # (old name, new name), only those that change
    kept: list[str] = field(default_factory=list)  # files in the folder that aren't the piece's own: left as they are
    fill: dict[str, str] = field(default_factory=dict)  # catalog fields to fill in first (composer, title), see guesses()


def guesses(lib: Library, info: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    """Titles for pieces whose id begins with another piece's title instead of a composer
    ("symphony-no-2-...-sergei-rachmaninoff_no1-op21-ludwig-van-beethoven"): an older organize planner learned title
    words like "symphony" as composers and filed new files under that id. The catalog has no title for most of them,
    so the readable rename skipped them. Nothing is guessed: the title is the name of the file the piece was filed
    from (organize-log.csv), as it was. Only an empty title is filled; the composer is left as the catalog has it.
    Pieces never filed by organize are left alone."""
    from lento_library import organize as org

    surnames = org._catalog_surnames(lib)
    bad = {f.name for f in lib.folders() if is_piece_name(f.name) and "_" in f.name
           and not org.composer_prefix(f.name.partition("_")[0], surnames)
           and f.name.partition("_")[0] not in org._KINDS_WITHOUT_COMPOSER
           and not info.get(f.name, {}).get("title")}
    if not bad:
        return {}
    out: dict[str, dict[str, str]] = {}
    for r in org.read_csv(lib.root / org.LOG):
        parts = _parts(r.get("dest", ""))
        if len(parts) >= 2 and parts[0] == "pieces" and parts[1] in bad and parts[1] not in out:
            src = _parts(r.get("source", ""))
            if src:
                out[parts[1]] = {"title": org.file_title(Path(src[-1]))}
    return out


def fill_catalog(lib: Library, fills: dict[str, dict[str, str]], say: Callable[[str], None] = print) -> int:
    """Writes guessed composers/titles into the empty catalog fields of those pieces (the first row of each)."""
    if not fills:
        return 0
    rows = lib.catalog()
    done: set[str] = set()
    for r in rows:
        f = fills.get(r["piece_id"])
        if not f or r["piece_id"] in done:
            continue
        for k, v in f.items():
            if not (r.get(k) or "").strip():
                r[k] = v
                say(f"catalog: {r['piece_id']} {k} = {v} (read from the file name it was filed from)")
        done.add(r["piece_id"])
    if done:
        lib.write_catalog(rows)
    return len(done)


def plan(lib: Library) -> list[PieceRename]:
    info = details(lib)
    fills = guesses(lib, info)
    folders = [f for f in lib.folders() if is_piece_name(f.name)]
    out: list[PieceRename] = []
    for folder in folders:
        fill = fills.get(folder.name, {})
        d = {**info.get(folder.name, {}), **fill}
        info[folder.name] = d
        if not d.get("title"):  # a blank composer is fine: the name is then the title alone
            out.append(PieceRename(folder.name, status="skip", reason="no title in catalog.csv"))
            continue
        reason = f"misnamed id; title = the file it was filed from: {fill['title']}" if fill else ""
        out.append(PieceRename(folder.name, readable_name(d.get("composer", ""), d["title"]), reason=reason, fill=fill))
    # the same name twice (Drive and Windows don't tell case apart): add the catalog number, then give up on both
    for attempt in ("catalog_no", None):
        by_name: dict[str, list[PieceRename]] = {}
        for r in out:
            if r.status == "rename":
                by_name.setdefault(r.new.lower(), []).append(r)
        clashes = [group for group in by_name.values() if len(group) > 1]
        if not clashes:
            break
        for group in clashes:
            for r in group:
                d = info.get(r.old, {})
                if attempt and d.get("catalog_no"):
                    r.new = readable_name(d.get("composer", ""), d["title"], d["catalog_no"])
                elif not attempt:
                    r.status, r.reason = "skip", "same name as " + ", ".join(o.old for o in group if o is not r)
    taken = {f.name.lower() for f in folders}
    moving = {r.old.lower() for r in out if r.status == "rename"}
    for r in out:
        if r.status != "rename":
            continue
        if r.new == r.old:
            r.status = "same"
        elif not is_piece_name(r.new):
            r.status, r.reason = "skip", f"'{r.new}' can't be a folder name (it ends like a variant, or is too long)"
        elif r.new.lower() in taken - moving or r.new.lower() == r.old.lower():
            r.status, r.reason = "skip", f"pieces/{r.new} is already there"
        if r.status == "skip":
            continue
        folder = lib.pieces / r.old
        stems = stems_in(folder)
        for p in sorted(folder.iterdir()):
            if not p.is_file():
                continue
            new = new_file_name(p.name, stems, r.new)
            if new is None:
                r.kept.append(p.name)
            elif new != p.name:
                r.files.append((p.name, new))
        if r.status == "same" and r.files:
            r.status = "rename"  # the folder is right but some files aren't yet
    return out


def write_plan(lib: Library, rows: list[PieceRename]) -> Path:
    path = lib.root / PLAN
    tmp = path.with_suffix(".csv.tmp")
    with tmp.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(PLAN_COLUMNS)
        for r in sorted(rows, key=lambda r: ({"skip": 0, "rename": 1, "same": 2}[r.status], r.old)):
            w.writerow([r.status, r.old, r.new, "", "", r.reason])
            for old, new in r.files:
                w.writerow(["file", r.old, r.new, old, new, ""])
            for name in r.kept:
                w.writerow(["kept", r.old, r.new, name, name, "not named after the piece: left as it is"])
    tmp.replace(path)
    return path


def summary(rows: list[PieceRename]) -> dict:
    return {"rename": sum(r.status == "rename" for r in rows), "same": sum(r.status == "same" for r in rows),
            "skip": sum(r.status == "skip" for r in rows), "files": sum(len(r.files) for r in rows)}


def print_plan(rows: list[PieceRename], say: Callable[[str], None] = print) -> None:
    for r in rows:
        if r.status == "rename":
            say(f"rename  {r.old}  ->  {r.new}  ({len(r.files)} file{'s' if len(r.files) != 1 else ''})")
    for r in rows:
        if r.status == "skip":
            say(f"skip    {r.old}: {r.reason}")
    n = summary(rows)
    say(f"{n['rename']} piece folder(s) to rename ({n['files']} files), {n['same']} already named, {n['skip']} skipped")


# ---- carrying records over ----

class Mapper:
    """Swaps old names for new ones in records: a whole string that is an old piece id, file name or score stem, each
    part of a path (pieces/<id>/<file>, <id>/<pdf>), and a request name ending in a score stem (convert__<stem>.json).

    `names` is old -> new for piece ids and file names, `stems` for score stems (file names without the extension).
    They are kept apart because a readable score's stem is its piece's name ("Bach - Suite" is both), so going back
    a whole string means the piece but a request name means the score."""

    def __init__(self, names: dict[str, str], stems: dict[str, str] | None = None):
        self.names = names
        self.stems = stems or {}

    def token(self, t: str) -> str:
        hit = self.names.get(t)
        if hit is None:
            hit = self.stems.get(t)
        if hit is not None:
            return hit
        i = t.find("__")
        while i > 0:  # convert__<stem>.json, failed__<stem> (1).json
            m = re.match(r"^(.*?)((?: \(\d+\))?(?:\.json)?)$", t[i + 2:])
            if m and m[1] in self.stems:
                return t[: i + 2] + self.stems[m[1]] + m[2]
            i = t.find("__", i + 1)
        return t

    def text(self, s: str) -> str:
        if "/" in s or "\\" in s:
            return "".join(self.token(p) if p not in ("/", "\\") else p for p in re.split(r"([/\\])", s))
        return self.token(s)

    def value(self, v):
        if isinstance(v, str):
            return self.text(v)
        if isinstance(v, list):
            return [self.value(x) for x in v]
        if isinstance(v, dict):
            return {self.text(k) if isinstance(k, str) else k: self.value(x) for k, x in v.items()}
        return v

    def reverse(self) -> Mapper:
        return Mapper({new: old for old, new in self.names.items()}, {new: old for old, new in self.stems.items()})


def mapper_for(folders: dict[str, str], files: dict[str, dict[str, str]]) -> Mapper:
    """The Mapper for renaming these piece folders (old id -> new name) and the files in them (by old id)."""
    names = dict(folders)
    stems: dict[str, str] = {}
    for old_piece, renamed in files.items():
        for old, new in renamed.items():
            names[old] = new
            o_stem = old.split(".", 1)[0]  # ids and variants have no dots; a readable title can ("No. 1")
            tail = old[len(o_stem):]
            if o_stem != old_piece and new.endswith(tail):
                stems[o_stem] = new[: len(new) - len(tail)]
    return Mapper(names, stems)


def records(lib: Library) -> list[Path]:
    """The CSV and JSON files that can name pieces: in the library folder, requests/, piece folders and corrections."""
    out = []
    skip_dirs = {lib.root / REQUESTS / BACKUPS}
    for dirpath, dirnames, filenames in os.walk(lib.root):
        d = Path(dirpath)
        dirnames[:] = [n for n in dirnames if d / n not in skip_dirs and not n.startswith(".")]
        for n in filenames:
            p = d / n
            if p.suffix.lower() in (".json", ".csv") and n not in NOT_RECORDS and not n.endswith(".tmp"):
                try:
                    if p.stat().st_size <= MAX_RECORD_BYTES:
                        out.append(p)
                except OSError:
                    pass
    return sorted(out)


def rewrite(path: Path, mapper: Mapper) -> bytes | None:
    """The record with old names swapped for new, or None when nothing in it changes (or it can't be read)."""
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    bom = raw.startswith(b"\xef\xbb\xbf")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None
    if path.suffix.lower() == ".json":
        try:
            data = json.loads(text) if text.strip() else None
        except ValueError:
            return None
        new = mapper.value(data)
        if new == data:
            return None
        indent = 1 if text.lstrip().startswith(("{\n", "[\n")) else None
        out = json.dumps(new, ensure_ascii=False, indent=indent)
        return out.encode("utf-8")
    rows = list(csv.reader(io.StringIO(text, newline="")))
    new_rows = [[mapper.text(c) for c in row] for row in rows]
    if new_rows == rows:
        return None
    buf = io.StringIO(newline="")
    csv.writer(buf, lineterminator="\r\n" if "\r\n" in text else "\n").writerows(new_rows)
    return (b"\xef\xbb\xbf" if bom else b"") + buf.getvalue().encode("utf-8")


def _write(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


# ---- the log ----

def read_log(lib: Library) -> dict:
    try:
        data = json.loads((lib.root / LOG).read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("batches"), list):
            return data
    except (OSError, ValueError):
        pass
    return {"format": "lento-rename", "version": 1, "batches": []}


def save_log(lib: Library, log: dict) -> None:
    _write(lib.root / LOG, json.dumps(log, ensure_ascii=False, indent=1).encode("utf-8"))


# ---- applying ----

def watcher_busy(lib: Library, now: float | None = None) -> str:
    """Why renaming from outside the watcher isn't safe now ('' when it is): the watcher keeps some records in memory
    and would write the old names back."""
    try:
        st = json.loads((lib.root / REQUESTS / "_status.json").read_text(encoding="utf-8"))
        beat = datetime.datetime.fromisoformat(st["heartbeat"]).timestamp()
    except (OSError, ValueError, KeyError, TypeError):
        return ""
    age = (now if now is not None else datetime.datetime.now(datetime.timezone.utc).timestamp()) - beat
    if age < 120 and st.get("state") not in ("stopped",):
        return (f"the PC watcher is running ({st.get('state')}, {int(age)} s ago): ask for the rename from the app "
                "(Settings > Readable names), or quit the watcher first")
    return ""


def _rename_files(folder: Path, renamed: dict[str, str], done: list[list[str]], base: Path) -> None:
    for old, new in renamed.items():
        src, dest = folder / old, folder / new
        if src.is_file() and not dest.exists():
            os.replace(src, dest)
            done.append([str(src.relative_to(base)), str(dest.relative_to(base))])


def apply(lib: Library, rows: list[PieceRename] | None = None, say: Callable[[str], None] = print) -> dict:
    """Renames as planned (planning afresh unless given rows), then carries the records over. Returns a summary.
    The plan is also written to rename-plan.csv, so it always shows what was done last."""
    rows = plan(lib) if rows is None else rows
    write_plan(lib, rows)
    todo = [r for r in rows if r.status == "rename"]
    if not todo:
        return {"ok": True, "at": _now(), "renamed": 0, "message": "nothing to rename"}
    fill_catalog(lib, {r.old: r.fill for r in todo if r.fill}, say)
    folders = {r.old: r.new for r in todo if r.new != r.old}
    files = {r.old: dict(r.files) for r in todo}
    mapper = mapper_for(folders, files)
    recs = records(lib)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    backups = lib.root / REQUESTS / BACKUPS
    backups.mkdir(parents=True, exist_ok=True)
    backup = backups / f"rename-{stamp}.zip"
    with zipfile.ZipFile(backup, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in recs:
            try:
                zf.write(p, p.relative_to(lib.root).as_posix())
            except OSError:
                pass
    log = read_log(lib)
    batch = {"at": _now(), "backup": backup.relative_to(lib.root).as_posix(), "moves": [], "records": [], "undone": False}
    log["batches"].append(batch)
    save_log(lib, log)
    moves: list[list[str]] = batch["moves"]
    failed: list[str] = []
    try:
        for r in todo:
            try:
                stems = stems_in(lib.pieces / r.old)
                for top in (lib.pieces, *(lib.root / m for m in MIRRORS)):
                    folder = top / r.old
                    if not folder.is_dir():
                        continue
                    renamed = dict(r.files) if top == lib.pieces else {
                        p.name: n for p in folder.iterdir() if p.is_file()
                        for n in [new_file_name(p.name, stems, r.new)] if n and n != p.name}
                    _rename_files(folder, renamed, moves, lib.root)
                    if r.new != r.old:
                        dest = top / r.new
                        if dest.exists():
                            raise FileExistsError(f"{dest.relative_to(lib.root)} is already there")
                        os.replace(folder, dest)
                        moves.append([str(folder.relative_to(lib.root)), str(dest.relative_to(lib.root))])
            except OSError as e:
                failed.append(f"{r.old}: {e}")
                say(f"couldn't rename {r.old}: {e}")
        for p in recs:
            moved = mapper.text(p.relative_to(lib.root).as_posix())  # a record inside a renamed folder moved with it
            where = lib.root / moved
            if not where.is_file():
                where = p
            data = rewrite(where, mapper)
            if data is not None:
                _write(where, data)
                batch["records"].append(where.relative_to(lib.root).as_posix())
        for p in sorted((lib.root / REQUESTS).glob("*__*.json")) if (lib.root / REQUESTS).is_dir() else []:
            new = mapper.token(p.name)
            if new != p.name and not (p.parent / new).exists():
                os.replace(p, p.parent / new)
                moves.append([str(p.relative_to(lib.root)), str((p.parent / new).relative_to(lib.root))])
    finally:
        save_log(lib, log)
    heal(lib, force=True)
    lib.write_index()
    n = len([m for m in moves if Path(m[0]).parent == Path("pieces")])
    msg = f"renamed {n} piece folder(s) and {len(moves) - n} file(s), updated {len(batch['records'])} record(s)"
    if failed:
        msg += f"; {len(failed)} couldn't be renamed"
    say(msg)
    return {"ok": not failed, "at": _now(), "renamed": n, "failed": failed, "message": msg, "backup": batch["backup"]}


def batch_mapper(batch: dict) -> Mapper:
    """The Mapper an applied batch used, rebuilt from its moves (piece folders, then the files in them)."""
    folders: dict[str, str] = {}
    files: dict[str, dict[str, str]] = {}
    for old, new in batch.get("moves", []):
        o, n = Path(*_parts(old)), Path(*_parts(new))
        if o.parent == Path("pieces"):
            folders[o.name] = n.name
        elif o.parent.parent == Path("pieces"):
            files.setdefault(o.parent.name, {})[o.name] = n.name
    return mapper_for(folders, files)


def undo(lib: Library, say: Callable[[str], None] = print) -> dict:
    """Puts the last applied rename back: the names in reverse order, then every record swapped back to the old names
    (so what changed in them since, under the new names, is kept). The batch's backup zip stays, just in case."""
    log = read_log(lib)
    batch = next((b for b in reversed(log["batches"]) if not b.get("undone")), None)
    if batch is None:
        return {"ok": True, "at": _now(), "message": "no rename to undo"}
    back = batch_mapper(batch).reverse()
    failed = []
    for old, new in reversed(batch["moves"]):
        src, dest = lib.root.joinpath(*_parts(new)), lib.root.joinpath(*_parts(old))
        try:
            if src.exists() and not dest.exists():
                os.replace(src, dest)
            elif not src.exists():
                failed.append(f"{new} is gone")
            else:
                failed.append(f"{old} is there again")
        except OSError as e:
            failed.append(f"{new}: {e}")
    changed = 0
    for p in records(lib):
        data = rewrite(p, back)
        if data is not None:
            _write(p, data)
            changed += 1
    for p in sorted((lib.root / REQUESTS).glob("*__*.json")) if (lib.root / REQUESTS).is_dir() else []:
        old = back.token(p.name)  # requests made since, under the new names
        if old != p.name and not (p.parent / old).exists():
            os.replace(p, p.parent / old)
    batch["undone"] = _now()
    save_log(lib, log)
    heal(lib, force=True)
    lib.write_index()
    msg = f"put back {len(batch['moves']) - len(failed)} name(s) and {changed} record(s)"
    if failed:
        msg += f"; {len(failed)} problem(s): " + "; ".join(failed[:5])
    say(msg)
    return {"ok": not failed, "at": _now(), "message": msg}


# ---- the app's own copies: setlists, favorites, works, the split list ----

APP_FILES = ("lento-lists.json", "lento-works.json", "lento-split.json")  # merged with copies kept on each device
HEALED = "_rename_healed.json"  # in requests/: each app file's mtime when it was last healed


def _parts(path: str) -> tuple[str, ...]:
    return tuple(x for x in path.replace("\\", "/").split("/") if x)  # the log is written on Windows


def _ms(stamp: str) -> int:
    try:
        return int(datetime.datetime.fromisoformat(stamp).timestamp() * 1000)
    except (TypeError, ValueError):
        return 0


def renames(lib: Library, files: bool = False) -> list[dict]:
    """Every rename in rename-log.json as the app keeps it ("renamed" in its files, app/src/core/library/renames.ts):
    {"at": ms, "pieces": {old id: new id}, "files": {old PDF name: new}}, oldest first. An undone batch adds a later
    one going the other way."""
    out = []
    for batch in read_log(lib)["batches"]:
        pieces: dict[str, str] = {}
        pdfs: dict[str, str] = {}
        for old, new in batch.get("moves", []):
            o, n = _parts(old), _parts(new)
            if len(o) == 2 and o[0] == "pieces" and len(n) == 2:
                pieces[o[1]] = n[1]
            elif files and len(o) == 3 and o[0] == "pieces" and o[2].lower().endswith(".pdf") and len(n) == 3:
                pdfs[o[2]] = n[2]
        if not pieces and not pdfs:
            continue
        fwd = {"at": _ms(batch.get("at", "")), "pieces": pieces, **({"files": pdfs} if files else {})}
        out.append(fwd)
        if batch.get("undone"):
            out.append({"at": max(_ms(batch["undone"]), fwd["at"] + 1), "pieces": {v: k for k, v in pieces.items()},
                        **({"files": {v: k for k, v in pdfs.items()}} if files else {})})
    return sorted(out, key=lambda b: b["at"])


def _follow(batches: list[dict], key: str, name: str) -> str:
    for b in batches:
        name = b.get(key, {}).get(name, name)
    return name


def _ids(batches: list[dict], ids: list) -> list:
    out: list = []
    for i in ids:
        i = _follow(batches, "pieces", i) if isinstance(i, str) else i
        if i not in out:
            out.append(i)
    return out


def _dict(v) -> dict:
    return v if isinstance(v, dict) else {}


def heal_data(name: str, data: dict, batches: list[dict]) -> dict:
    """The app file's contents with every rename applied and recorded under "renamed", as the app does when merging."""
    out = dict(data)
    if name == "lento-lists.json":
        favs: dict = {}
        for k, f in _dict(data.get("favorites")).items():
            k = _follow(batches, "pieces", k)
            if k not in favs or (isinstance(f, dict) and f.get("at", 0) > (favs[k] or {}).get("at", 0)):
                favs[k] = f
        out["favorites"] = favs
        out["setlists"] = {k: ({**v, "pieces": _ids(batches, v.get("pieces") or [])} if isinstance(v, dict) else v)
                           for k, v in _dict(data.get("setlists")).items()}
        if "played" in data:  # when each piece was last played: the later time wins
            played: dict = {}
            for k, at in _dict(data["played"]).items():
                k = _follow(batches, "pieces", k)
                if isinstance(at, (int, float)):
                    played[k] = max(at, played.get(k, 0))
            out["played"] = played
    elif name == "lento-works.json":
        out["works"] = {k: ({**v, "movements": _ids(batches, v.get("movements") or [])} if isinstance(v, dict) else v)
                        for k, v in _dict(data.get("works")).items()}
    elif name == "lento-split.json":
        entries: dict = {}
        for e in _dict(data.get("entries")).values():
            if not isinstance(e, dict) or not isinstance(e.get("piece"), str) or not isinstance(e.get("pdf"), str):
                continue
            e = {**e, "piece": _follow(batches, "pieces", e["piece"]), "pdf": _follow(batches, "files", e["pdf"])}
            k = f"{e['piece']}/{e['pdf']}"
            if k not in entries or e.get("at", 0) > entries[k].get("at", 0):
                entries[k] = e
        out["entries"] = entries
    known = {b.get("at") for b in data.get("renamed") or [] if isinstance(b, dict)}
    out["renamed"] = sorted([b for b in data.get("renamed") or [] if isinstance(b, dict)]
                            + [b for b in batches if b["at"] not in known], key=lambda b: b.get("at", 0))
    return out


def heal(lib: Library, force: bool = False) -> list[str]:
    """Puts the renamed pieces' new names back into the app's files, and records the renames there, so a device
    whose saved copy still has the old ids corrects itself instead of merging them back. Only files changed since the
    last heal are read (force: all). Returns the files it changed."""
    state_path = lib.root / REQUESTS / HEALED
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = {}
    state = state if isinstance(state, dict) else {}
    todo = []
    for name in APP_FILES:
        p = lib.root / name
        try:
            m = p.stat().st_mtime_ns
        except OSError:
            continue
        if force or state.get(name) != m:
            todo.append((name, p))
    if not todo or not (lib.root / LOG).is_file():
        return []
    changed = []
    for name, p in todo:
        batches = renames(lib, files=name == "lento-split.json")
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        new = heal_data(name, data, batches) if batches else data
        if new != data:
            _write(p, json.dumps(new, ensure_ascii=False, indent=1).encode("utf-8"))
            changed.append(name)
        try:
            state[name] = p.stat().st_mtime_ns
        except OSError:
            pass
    try:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        _write(state_path, json.dumps(state).encode("utf-8"))
    except OSError:
        pass
    return changed


# ---- asked for from the app ----

def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_requests(lib: Library, say: Callable[[str], None] = print) -> list[dict]:
    """requests/rename__<id>.json: {"step": "plan" | "apply" | "undo"}. Answers go to requests/_rename.json."""
    results = []
    for path in requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        req = req if isinstance(req, dict) else {}
        rid = str(req.get("id") or path.stem.removeprefix(REQ_PREFIX))
        step = req.get("step")
        try:
            path.unlink()
        except OSError:
            pass
        try:
            if step == "plan":
                rows = plan(lib)
                write_plan(lib, rows)
                n = summary(rows)
                res = {"ok": True, "at": _now(), **n,
                       "message": f"{n['rename']} to rename, {n['same']} already named, {n['skip']} skipped: see {PLAN}"}
            elif step == "apply":
                res = apply(lib, say=say)
            elif step == "undo":
                res = undo(lib, say=say)
            else:
                res = {"ok": False, "at": _now(), "message": f"unknown step '{step}'"}
        except Exception as e:  # never stop the watcher
            res = {"ok": False, "at": _now(), "message": f"failed: {e}"}
        res = {"id": rid, "step": step, **res}
        results.append(res)
    if results:
        answers = lib.root / REQUESTS / ANSWERS
        try:
            old = json.loads(answers.read_text(encoding="utf-8")).get("recent", [])
        except (OSError, ValueError, AttributeError):
            old = []
        _write(answers, json.dumps({"recent": (old + results)[-20:]}, ensure_ascii=False, indent=1).encode("utf-8"))
    return results
