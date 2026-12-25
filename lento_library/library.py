"""The score library on disk (usually a Google Drive for Desktop folder).

Layout (see docs/library.md):

    <root>/
      pieces/, inbox/   the music (below)
      Lento App Data/   everything else below, once app_data.py has moved it there (Library.data); before that, and
                        in a library no app has asked to tidy, those files are in <root> itself
      library.json      generated index the app reads (do not edit by hand)
      catalog.csv       one row per PDF: titles, editions, technique tags
      tags.md           allowed technique tags
      inbox/            new downloads waiting to be filed
      requests/         convert__<pdf name without .pdf>.json, left by the app's "Make MusicXML" button
      pieces/<piece_id>/<piece_id>__<variant>.pdf
                        <piece_id>__<variant>.musicxml   (same name as its PDF, right beside it)
                        <piece_id>__<variant>.mscz       (optional: a MuseScore file; MusicXML and PDF are exported from it)
                        <piece_id>__<variant>.rendered.json  (beside a PDF made from the MusicXML: not a scan)
"""

from __future__ import annotations

import contextlib
import csv
import datetime
import json
import os
import re
import shutil
import tempfile
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from lento_library import filelog
from lento_library.instruments import MAX_LISTED, instrumentation, read_instruments

ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*(_[a-z0-9]+(-[a-z0-9]+)*){1,2}$")
VARIANT_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
# A piece folder is named either by its id (bach_cello-suite-1, files bach_cello-suite-1__cello.pdf) or, once
# `lento-library rename` has run, readably as "Composer - Title" (files "Composer - Title.pdf" for the score and
# "Composer - Title [cello].pdf" for other variants). Both kinds work everywhere; see lento_library/rename.py.
READABLE_VARIANT_RE = re.compile(r"^(?P<piece>.+) \[(?P<variant>[a-z0-9]+(?:-[a-z0-9]+)*)\]$")
READABLE_SCORE = "score"  # the variant a readable file name leaves out
MAX_PIECE_NAME = 90  # characters, so pieces/<name>/<name> [variant].musicxml.orig stays inside Windows' 260
COLUMNS = ["piece_id", "file", "variant", "composer", "title", "catalog_no",
           "edition", "source", "pages", "key", "clefs", "positions", "tags",
           "added", "notes", "year", "genre", "instrumentation", "level", "locked", "youtube"]
# added later, so an older catalog.csv may not have them yet (it gets them the next time a row is added)
OPTIONAL = {"year", "genre", "instrumentation", "level", "locked", "youtube"}
# youtube: a recording to hear the piece, as https://youtu.be/<id>[?t=<seconds>] (Library > piece > Edit)
# locked=yes: the piece's details were approved in the app (Library > Details), so the online check leaves it alone
# piece metadata copied from a piece's first catalog row into library.json
PIECE_FIELDS = ("catalog_no", "key", "clefs", "positions", "notes", "year", "genre", "instrumentation", "level", "youtube")
KINDS = {".pdf": "pdf", ".musicxml": "musicxml", ".mxl": "musicxml", ".xml": "musicxml"}
MUSESCORE = (".mscz", ".mscx")
INDEX_NAME = "library.json"
CONVERT_SETTINGS = "lento-convert.json"  # the app's PDF conversion engine order and fallback; see engine_args in cli.py
LISTS_NAME = "lento-lists.json"  # the app's favorites and setlists (collections); see app/src/core/library/lists.ts
WORKS_NAME = "lento-works.json"  # the app's works (movements grouped under one work); see app/src/core/library/works.ts
REVIEW_SUFFIX = ".review.json"  # <score>.review.json: approved or rejected in the app's Review window
SOURCE_SUFFIX = ".source.json"  # <score stem>.source.json: who made the MusicXML ({"by": "lento", "engine": "homr"}), see add_source
RENDERED_SUFFIX = ".rendered.json"  # <pdf stem>.rendered.json: the PDF was made from its MusicXML on the PC (make_pdfs.py)
IMPORT_SUFFIX = ".import.json"  # <pdf stem>.import.json: the PDF itself approved in the app's Import > PDF review
CLEANED = "_cleaned"  # <library>/_cleaned/<piece_id>/<pdf name>: cleaned copies of poor scans (lento_library/clean_scans.py)
CORRECTIONS = "corrections"  # <library>/corrections/<piece_id>/: homr learning copies (lento_library/corrections.py), not pieces
REQUESTS = "requests"
CHECKS_FILE = "_checks.json"  # in requests/: which version of the converter's checks the library's scores went through
SIZES_FILE = "_sizes.json"  # in requests/: each score's instrument and bar counts, so library.json is rebuilt without re-reading them
DISCOVERED_FILE = "_discovered.json"  # in requests/: when the library first found each score file (see Discovered)
APP_DATA = "Lento App Data"  # <library>/Lento App Data/: Lento's own files and folders, out of the way (app_data.py)
# what goes in it, besides loose files; pieces/, inbox/ and Practice log/ stay in the library folder for the player
APP_FOLDERS = (REQUESTS, CLEANED, CORRECTIONS, "Deleted (recoverable)", "Originals (pre-split)", "Lento Example Pieces")
OWN_FOLDERS = ("pieces", "inbox", "Practice log")
APP_DATA_MARK = "app-data-moved.json"  # in this PC's own Lento folder: which library folder was moved
FORMAT = "lento-library"
VERSION = 1


def app_data_marked(root: Path) -> bool:
    """This PC has moved this library's files into Lento App Data, so they aren't in the library folder even while
    Google Drive hasn't shown the new folder yet."""
    from lento_library import drive_index

    try:
        data = json.loads((drive_index.app_dir() / APP_DATA_MARK).read_text(encoding="utf-8"))
        return os.path.normcase(data["root"]) == os.path.normcase(str(root))
    except (OSError, ValueError, KeyError, TypeError):
        return False


@dataclass
class Report:
    problems: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


class Library:
    def __init__(self, root: Path | str):
        self.root = Path(root)
        self.pieces = self.root / "pieces"
        self._in_app_data = app_data_marked(self.root)
        # the watcher's Status.noting: "updating library.json" in the status while it rebuilds
        self.index_note: Callable[[str], contextlib.AbstractContextManager] | None = None
        self.index_to: Callable[[str], None] | None = None  # a watcher lane other than edit: asks the edit lane to rebuild instead (lanes.py)

    # ---- where things are ----

    @property
    def data(self) -> Path:
        """The folder of Lento's own files (catalog.csv, library.json, requests/, _cleaned/...): "Lento App Data" once
        they have been moved there (app_data.py), else the library folder itself."""
        if not self._in_app_data:
            self._in_app_data = (self.root / APP_DATA).is_dir()
        return self.root / APP_DATA if self._in_app_data else self.root

    @property
    def catalog_path(self) -> Path:
        return self.data / "catalog.csv"

    @property
    def tags_path(self) -> Path:
        return self.data / "tags.md"

    def there(self) -> bool:
        """The library folder can be used: Google Drive has mounted it, with "Lento App Data" if this PC moved
        Lento's files there (else an empty catalog would be started beside pieces/)."""
        return self.data.is_dir()

    def at(self, name: str) -> Path:
        """Where a path kept in Lento's records is now. Records name Lento's own files as if they were in the library
        folder ("_cleaned/x/y.pdf", "catalog.csv"), so those written before the move to Lento App Data still hold."""
        parts = [p for p in name.replace("\\", "/").split("/") if p]
        ours = bool(parts) and (parts[0] in APP_FOLDERS or (len(parts) == 1 and parts[0] not in OWN_FOLDERS))
        return (self.data if ours else self.root).joinpath(*parts)

    def rel(self, path: Path) -> str:
        """The name records use for a file in the library (the opposite of at)."""
        try:
            return path.relative_to(self.data).as_posix()
        except ValueError:
            return path.relative_to(self.root).as_posix()

    # ---- reading ----

    def tags(self) -> set[str] | None:
        if not self.tags_path.is_file():
            return None
        found = set()
        for line in self.tags_path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^- ([a-z0-9-]+)", line)
            if m:
                found.add(m.group(1))
        return found

    def catalog(self) -> list[dict[str, str]]:
        if not self.catalog_path.is_file():
            return []
        with self.catalog_path.open(newline="", encoding="utf-8-sig") as f:
            reader = csv.DictReader(f)
            missing = [c for c in COLUMNS if c not in (reader.fieldnames or []) and c not in OPTIONAL]
            if missing:
                raise ValueError(f"catalog.csv is missing columns: {', '.join(missing)}")
            blank = dict.fromkeys(OPTIONAL, "")
            return [{**blank, **{k: (v or "").strip() for k, v in r.items() if k}} for r in reader]

    def write_catalog(self, rows: list[dict[str, str]]) -> None:
        """Rewrites catalog.csv with every column (BOM, so Excel reads accents right)."""
        tmp = self.catalog_path.with_suffix(".csv.tmp")
        with tmp.open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)
        tmp.replace(self.catalog_path)
        filelog.wrote(self.catalog_path, f"the catalog, {len(rows)} rows")

    def append_catalog(self, rows: list[dict[str, str]]) -> None:
        """Adds rows to catalog.csv, first bringing an older file's header up to date so columns stay aligned."""
        if not rows:
            return
        if self.catalog_path.is_file():
            with self.catalog_path.open(newline="", encoding="utf-8-sig") as f:
                header = next(csv.reader(f), [])
            if header != COLUMNS:
                self.write_catalog(self.catalog() + rows)
                return
        new = not self.catalog_path.is_file()
        with self.catalog_path.open("a", newline="", encoding="utf-8-sig" if new else "utf-8") as f:
            w = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
            if new:
                w.writeheader()
            w.writerows(rows)

    def folders(self) -> list[Path]:
        if not self.pieces.is_dir():
            return []
        return sorted(p for p in self.pieces.iterdir() if p.is_dir())

    # ---- checking ----

    def check(self, practice_ids: set[str] | None = None) -> Report:
        rep = Report()
        tags = self.tags()
        rows = self.catalog()
        catalogued: set[tuple[str, str]] = set()
        for i, r in enumerate(rows, start=2):
            pid, fname, variant = r["piece_id"], r["file"], r["variant"]
            where = f"catalog.csv line {i}"
            if not is_piece_name(pid):
                rep.problems.append(f"{where}: piece_id '{pid}' does not follow composer_title[_catalog] or \"Composer - Title\"")
            if not VARIANT_RE.match(variant):
                rep.problems.append(f"{where}: variant '{variant}' should be lowercase words joined by hyphens")
            expected = f"{score_stem(pid, variant)}.pdf"
            if fname != expected:
                rep.problems.append(f"{where}: file '{fname}' should be named '{expected}'")
            if not (self.pieces / pid / fname).is_file():
                if (self.pieces / pid / fname).with_suffix(".musicxml").is_file():  # generated exercises: MusicXML only
                    rep.notes.append(f"{where}: {pid} has MusicXML but no PDF yet")
                else:
                    rep.problems.append(f"{where}: file not found at pieces/{pid}/{fname}")
            if (pid, fname) in catalogued:
                rep.problems.append(f"{where}: duplicate row for {fname}")
            catalogued.add((pid, fname))
            for t in split_tags(r["tags"]):
                if tags is not None and t not in tags:
                    rep.problems.append(f"{where}: tag '{t}' is not in tags.md")
            if not r["tags"]:
                rep.notes.append(f"{where}: {pid} has no technique tags yet")

        for folder in self.folders():
            if not is_piece_name(folder.name):
                rep.problems.append(f"pieces/{folder.name}: folder name is not a valid piece_id")
            for pdf in sorted(folder.glob("*.pdf")):
                if (folder.name, pdf.name) not in catalogued:
                    rep.problems.append(f"pieces/{folder.name}/{pdf.name}: not in catalog.csv")

        inbox = sorted(p.name for p in (self.root / "inbox").glob("*") if p.is_file())
        if inbox:
            rep.notes.append(f"inbox has {len(inbox)} file(s) waiting: {', '.join(inbox)}")

        if practice_ids is not None:
            for pid in sorted(i for i in practice_ids if not is_piece_name(i)):
                rep.problems.append(f"practice list: piece_id '{pid}' does not follow composer_title[_catalog]")
            lib_ids = {r["piece_id"] for r in rows} | {f.name for f in self.folders()}
            for pid in sorted(lib_ids - practice_ids):
                rep.notes.append(f"{pid}: in the library but not on the practice list")
            for pid in sorted(practice_ids - lib_ids):
                rep.notes.append(f"{pid}: on the practice list but not in the library yet")
        return rep

    # ---- changing ----

    def add(self, src: Path, piece_id: str, variant: str) -> Path:
        """Move a PDF (or MusicXML) into its piece folder and, for a PDF, append a catalog row."""
        if not src.is_file():
            raise FileNotFoundError(src)
        kind = KINDS.get(src.suffix.lower()) or ("musescore" if src.suffix.lower() in MUSESCORE else None)
        if not kind:
            raise ValueError("only PDF, MusicXML and MuseScore files go in the library")
        if not is_piece_name(piece_id):
            raise ValueError(f"piece_id '{piece_id}' does not follow composer_title[_catalog] or \"Composer - Title\"")
        if not VARIANT_RE.match(variant):
            raise ValueError(f"variant '{variant}' should be lowercase words joined by hyphens")
        dest = self.pieces / piece_id / f"{score_stem(piece_id, variant)}{src.suffix.lower()}"
        if dest.exists():
            raise FileExistsError(dest)
        if kind != "musescore" and dest.parent.is_dir():
            for p in dest.parent.iterdir():
                if KINDS.get(p.suffix.lower()) == kind and p.stem != dest.stem:
                    raise ValueError(f"{piece_id} has a {kind} already ({p.name}), and a piece holds one PDF and one "
                                     "MusicXML: give this one a piece_id of its own")
        dest.parent.mkdir(parents=True, exist_ok=True)
        waiting = self._inbox_entry(src)
        shutil.move(str(src), dest)
        filelog.moved(src, dest, f"filed as {piece_id}, {variant}")
        if waiting:
            self.link_waiting(waiting, piece_id)
        if kind == "pdf":
            row = {c: "" for c in COLUMNS}
            row.update(piece_id=piece_id, file=dest.name, variant=variant, pages=count_pages(dest),
                       added=datetime.date.today().isoformat())
            self.append_catalog([row])
        return dest

    # ---- collections (setlists) holding PDFs not filed yet ----

    def _inbox_entry(self, src: Path) -> str | None:
        """How a setlist names this file while it waits in inbox/ ("inbox:inbox/<folder>/<name>"), or None."""
        try:
            rel = src.resolve().relative_to(self.root.resolve())
        except ValueError:
            return None
        return f"inbox:{rel.as_posix()}" if rel.parts and rel.parts[0] == "inbox" else None

    def link_waiting(self, entry: str, piece_id: str) -> int:
        """Swaps a waiting inbox entry for its new piece_id in every setlist of lento-lists.json (the app's
        collections, such as the pieces of a split PDF). Returns how many setlists changed."""
        return self.swap_in_lists(entry, piece_id)

    def swap_in_lists(self, entry: str, new: str) -> int:
        """Swaps one entry for another in every setlist of lento-lists.json and every work of lento-works.json (a
        filed piece's id for its inbox path, or back on undo), keeping the order. Returns how many lists changed."""
        return (self._swap_in(self.data / LISTS_NAME, "setlists", "pieces", entry, new)
                + self._swap_in(self.data / WORKS_NAME, "works", "movements", entry, new))

    @staticmethod
    def _swap_in(path: Path, group: str, key: str, entry: str, new: str) -> int:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return 0
        if not isinstance(data, dict):
            return 0
        now = int(datetime.datetime.now().timestamp() * 1000)
        changed = 0
        for s in (data.get(group) or {}).values():
            pieces = s.get(key) if isinstance(s, dict) else None
            if not isinstance(pieces, list) or entry not in pieces:
                continue
            out: list[str] = []
            for p in pieces:
                p = new if p == entry else p
                if p not in out:
                    out.append(p)
            s[key] = out
            s["updated"] = max(now, int(s.get("updated") or 0) + 1)  # newer, so the app's merge keeps this copy
            changed += 1
        if changed:
            tmp = path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            os.replace(tmp, path)
            filelog.wrote(path, f"setlists: {changed} list(s) point at the filed piece now")
        return changed

    # ---- the index ----

    def index(self) -> dict:
        """Everything the app needs to browse the library, built from the folders plus catalog.csv."""
        rows: dict[str, list[dict[str, str]]] = {}
        for r in self.catalog():
            rows.setdefault(r["piece_id"], []).append(r)
        requested = set(self.requests())
        failed = set(self.failed_requests())
        sizes = SizeCache(self.data / REQUESTS / SIZES_FILE)
        found = Discovered(self.data / REQUESTS / DISCOVERED_FILE)
        scans = scan_results(self)
        splits = split_results(self)
        cleaned = cleaned_results(self)
        pieces = []
        for folder in self.folders():
            pid = folder.name
            if not is_piece_name(pid):
                continue
            meta = rows.get(pid, [])
            first = meta[0] if meta else {}
            by_file = {r["file"]: r for r in meta}
            on_disk = sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in KINDS)
            from_musescore = {p.stem for p in folder.iterdir() if p.is_file() and p.suffix.lower() in MUSESCORE}
            xml_by_stem = {p.stem: p for p in on_disk if KINDS[p.suffix.lower()] == "musicxml"}
            files = []
            scored: list[tuple[list[str], str]] = []  # each MusicXML's (instruments, ensemble)
            paired: set[str] = set()
            for p in on_disk:
                if KINDS[p.suffix.lower()] != "pdf":
                    continue
                entry = file_entry(p, by_file.get(p.name))
                found.note(p, entry, "discovered")
                rendered = read_rendered(p)
                if rendered:  # drawn from its MusicXML on the PC: not a scan, so no grade, split or cleanup
                    entry["rendered"] = rendered["by"]
                else:
                    add_scan(entry, scans.get(f"{pid}/{p.name}"))
                    add_import(entry, folder / f"{p.stem}{IMPORT_SUFFIX}", splits.get(f"{pid}/{p.name}"), cleaned.get(f"{pid}/{p.name}"))
                    add_crop(entry, p)
                xml = xml_by_stem.get(p.stem)
                if xml:
                    paired.add(xml.name)
                    entry["musicxml"] = xml.name
                    found.note(xml, entry, "musicxml_discovered")
                    size = sizes.of(xml)
                    software = size.pop("software", "")
                    scored.append((size.pop("names", []), size.pop("ensemble", "")))
                    entry.update(size)
                    add_source(entry, folder / f"{xml.stem}{SOURCE_SUFFIX}", software, p.stem in from_musescore,
                               folder / f"{xml.stem}.quality.json", has_pdf=True)
                    level, note = quality_info(folder / f"{p.stem}.quality.json")
                    if p.stem in from_musescore:
                        entry["from"] = "musescore"  # exported by MuseScore: exact, nothing to check
                    elif level:
                        entry["quality"] = level
                        if note:
                            entry["quality_note"] = note
                    add_review(entry, folder / f"{p.stem}{REVIEW_SUFFIX}")
                    if p.stem in requested:  # asked to convert again (Reconvert in the app's Review tab)
                        entry["requested"] = True
                elif p.stem in requested:
                    entry["requested"] = True
                elif p.stem in failed:
                    entry["convert_failed"] = True
                    reason = self.failure_reason(p.stem)
                    if reason:
                        entry["convert_error"] = reason
                files.append(entry)
            for x in xml_by_stem.values():  # MusicXML with no PDF beside it
                if x.name not in paired:
                    entry = file_entry(x, None)
                    found.note(x, entry, "discovered")
                    size = sizes.of(x)
                    software = size.pop("software", "")
                    scored.append((size.pop("names", []), size.pop("ensemble", "")))
                    entry.update(size)
                    add_source(entry, folder / f"{x.stem}{SOURCE_SUFFIX}", software, x.stem in from_musescore,
                               folder / f"{x.stem}.quality.json", has_pdf=False)
                    level, note = quality_info(folder / f"{x.stem}.quality.json")
                    if x.stem in from_musescore:
                        entry["from"] = "musescore"
                    elif level:
                        entry["quality"] = level
                        if note:
                            entry["quality_note"] = note
                    add_review(entry, folder / f"{x.stem}{REVIEW_SUFFIX}")
                    files.append(entry)
            if not files:
                continue
            tags = sorted({t for r in meta for t in split_tags(r["tags"])})
            piece = {
                "id": pid,
                "title": first.get("title") or title_from_id(pid),
                "composer": first.get("composer") or composer_from_id(pid),
                "musicxml": any(f["kind"] == "musicxml" or "musicxml" in f for f in files),
                "files": files,
            }
            for k in PIECE_FIELDS:  # the first row that says, so a piano part's row can fill in what the cello part's lacks
                v = next((r[k] for r in meta if r.get(k)), "")
                if v:
                    piece[k] = v
            if tags:
                piece["tags"] = tags
            if not piece.get("instrumentation"):  # not in the catalog yet: what its MusicXML names, marked as read
                read = piece_instrumentation(scored)
                if read:
                    piece["instrumentation"] = read
                    piece["instrumentation_from_musicxml"] = True
            if not piece.get("instrumentation"):  # nor in a MusicXML: what the PDFs' own words name, marked a guess
                named = [n for f in files for n in f.get("scan_instruments", [])]
                if named:
                    piece["instrumentation"] = ", ".join(dict.fromkeys(named))
                    piece["instrumentation_from_scan"] = True
            if any(r.get("locked", "").strip().lower() in ("yes", "true", "1") for r in meta):
                piece["locked"] = True
            pieces.append(piece)
        sizes.save()
        found.resolve()
        found.save()
        for piece in pieces:  # a piece was discovered when its first file was
            first = min((v for f in piece["files"] for k in ("discovered", "musicxml_discovered") if (v := f.get(k))), default="")
            if first:
                piece["discovered"] = first
        return {
            "format": FORMAT,
            "version": VERSION,
            "generated": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "pieces": pieces,
        }

    def requests(self) -> list[str]:
        """PDF names (without .pdf) the app asked to convert to MusicXML."""
        d = self.data / REQUESTS
        if not d.is_dir():
            return []
        return sorted({p.stem.removeprefix("convert__") for p in d.glob("convert__*.json")})

    def failed_requests(self) -> list[str]:
        """PDF names whose last conversion failed (set aside by the watcher or convert)."""
        d = self.data / REQUESTS
        return sorted({p.stem.removeprefix("failed__") for p in d.glob("failed__*.json")}) if d.is_dir() else []

    def clear_request(self, stem: str) -> None:
        for name in (f"failed__{stem}.json", f"convert__{stem}.json"):
            p = self.data / REQUESTS / name
            if p.is_file():
                p.unlink(missing_ok=True)
                filelog.removed(p, "the request is done: the MusicXML is there")

    def reconvert_requested(self, stem: str) -> bool:
        """The request asks to convert a PDF again although it already has MusicXML (Reconvert in the app)."""
        try:
            data = json.loads((self.data / REQUESTS / f"convert__{stem}.json").read_text(encoding="utf-8") or "{}")
        except (OSError, ValueError):
            return False
        return isinstance(data, dict) and data.get("reconvert") is True

    def requested_engine(self, stem: str) -> str:
        """The one engine the request asks for (the app's Send to Flat), or '' for the engine order in the settings."""
        try:
            data = json.loads((self.data / REQUESTS / f"convert__{stem}.json").read_text(encoding="utf-8") or "{}")
        except (OSError, ValueError):
            return ""
        e = data.get("engine") if isinstance(data, dict) else None
        return e if isinstance(e, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,30}", e) else ""

    def set_aside(self, pdf: Path) -> list[Path]:
        """Before converting a PDF again: renames its MusicXML and the files that describe it (quality report,
        review verdict, unapplied fixes) to <name>.prev, so the converter makes a fresh one and the new score is
        reviewed afresh. Returns the files set aside, for put_back. An older .prev is replaced."""
        names = [f"{pdf.stem}{ext}" for ext in (".musicxml", ".mxl", ".xml", ".quality.json", REVIEW_SUFFIX, SOURCE_SUFFIX)]
        names += [f"{n}.fixed" for n in names[:3]]
        names += [f"{n}{ORIGINAL_SUFFIX}" for n in names[:3]]  # the old reading's own original goes with it
        moved = []
        for name in names:
            src = pdf.parent / name
            if src.is_file():
                dest = src.with_name(f"{name}.prev")
                src.replace(dest)
                moved.append(dest)
        return moved

    def put_back(self, moved: list[Path]) -> None:
        """Undoes set_aside when the new conversion failed or was stopped, so the earlier score isn't lost."""
        for p in moved:
            dest = p.with_name(p.name.removesuffix(".prev"))
            if p.is_file() and not dest.exists():
                p.replace(dest)

    def request_priority(self, stem: str) -> str:
        """When the app's Prioritize was pressed for a queued PDF (ISO time), or '' if it wasn't: the latest goes next."""
        try:
            data = json.loads((self.data / REQUESTS / f"convert__{stem}.json").read_text(encoding="utf-8") or "{}")
        except (OSError, ValueError):
            return ""
        v = data.get("priority") if isinstance(data, dict) else None
        return v if isinstance(v, str) and len(v) <= 40 else ""

    def request_time(self, stem: str) -> str:
        """When the app asked to convert a PDF (ISO time from the request's `requested`), or '' if it doesn't say."""
        try:
            data = json.loads((self.data / REQUESTS / f"convert__{stem}.json").read_text(encoding="utf-8") or "{}")
        except (OSError, ValueError):
            return ""
        v = data.get("requested") if isinstance(data, dict) else None
        return v if isinstance(v, str) and len(v) <= 40 else ""

    def import_choice(self, pdf: Path) -> dict:
        """The app's PDF review approval for this PDF ({"status": "approved", "use": "original" | "cleaned"}), or {}."""
        return import_status(pdf.with_name(f"{pdf.stem}{IMPORT_SUFFIX}"))

    def is_requested(self, stem: str) -> bool:
        """Still queued: the app removes a request by deleting its file."""
        return (self.data / REQUESTS / f"convert__{stem}.json").is_file()

    def fail_request(self, stem: str, error: str | None = None) -> None:
        """Set a request aside after a failed conversion, so the watcher doesn't retry it forever, noting why it
        failed (shown in the app). Queueing the PDF again from the app makes a fresh request."""
        src = self.data / REQUESTS / f"convert__{stem}.json"
        dest = self.data / REQUESTS / f"failed__{stem}.json"
        if not src.is_file():
            return
        src.replace(dest)
        if error:
            try:
                data = json.loads(dest.read_text(encoding="utf-8") or "{}")
            except (OSError, ValueError):
                data = {}
            if not isinstance(data, dict):
                data = {}
            data["error"] = error[:300]
            try:
                dest.write_text(json.dumps(data, ensure_ascii=False) + "\n", encoding="utf-8")
                filelog.wrote(dest, f"set aside: the conversion failed, {error[:120]}")
            except OSError:
                pass

    def failure_reason(self, stem: str) -> str | None:
        """Why the last conversion of a set-aside PDF failed, if the converter said."""
        try:
            data = json.loads((self.data / REQUESTS / f"failed__{stem}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data.get("error") if isinstance(data, dict) and isinstance(data.get("error"), str) else None

    def pdfs_without_musicxml(self) -> list[Path]:
        """PDFs with no MusicXML of the same name beside them."""
        out = []
        for folder in self.folders():
            if not is_piece_name(folder.name):
                continue
            for pdf in sorted(folder.glob("*.pdf")):
                if is_rendered(pdf):
                    continue
                if not any((folder / f"{pdf.stem}{ext}").is_file() for ext in (".musicxml", ".mxl", ".xml")):
                    out.append(pdf)
        return out

    def musescore_files(self) -> list[Path]:
        """MuseScore files in piece folders whose MusicXML or PDF is missing or older than they are."""
        from lento_library.musescore import needs_export

        out = []
        for folder in self.folders():
            if is_piece_name(folder.name):
                out += [p for p in sorted(folder.iterdir()) if p.is_file() and p.suffix.lower() in MUSESCORE
                        and needs_export(p, self.musescore_exports(p))]
        return out

    def musescore_exports(self, src: Path) -> tuple[str, ...]:
        """What to export from a MuseScore file. A .mscz saved over a converted score (Daniel opened the converter's
        MusicXML in MuseScore and corrected it) gives only the MusicXML: the PDF of that name is the scan it was read
        from, which must not be overwritten."""
        from lento_library.musescore import EXPORTS

        xml = src.with_suffix(".musicxml")
        converted = xml.with_name(xml.name + ORIGINAL_SUFFIX).is_file() or (
            xml.is_file() and (src.with_name(f"{src.stem}.quality.json").is_file()
                               or read_source(src.with_name(f"{src.stem}{SOURCE_SUFFIX}")).get("by") in ("lento", "flat", "soundslice")))
        if converted and src.with_suffix(".pdf").is_file() and not is_rendered(src.with_suffix(".pdf")):
            return (".musicxml",)
        return EXPORTS

    def keep_reading(self, src: Path) -> None:
        """Before MuseScore's export replaces a converted score, keep the converter's reading once as .orig, so the
        correction can be learned from (lento_library/corrections.py)."""
        xml = src.with_suffix(".musicxml")
        original = xml.with_name(xml.name + ORIGINAL_SUFFIX)
        if xml.is_file() and not original.exists() and self.musescore_exports(src) == (".musicxml",):
            try:
                shutil.copy2(xml, original)
            except OSError:
                pass

    def catalog_export(self, pdf: Path) -> None:
        """Adds a catalog row for a PDF exported from MuseScore, if it has none yet."""
        if any(r["file"] == pdf.name for r in self.catalog()):
            return
        row = {c: "" for c in COLUMNS}
        stem = pdf.stem
        row.update(piece_id=pdf.parent.name, file=pdf.name, variant=variant_of(stem),
                   source="MuseScore", pages=count_pages(pdf), added=datetime.date.today().isoformat())
        self.append_catalog([row])

    def pdf_for(self, stem: str) -> Path | None:
        """The PDF called <stem>.pdf, in the piece folder its name starts with.

        Request names come from files anyone with write access to the Drive folder could create, so only a
        well-formed <piece_id>__<variant> (or readable "Composer - Title [variant]") is accepted, and the result
        must be a real file inside pieces/.
        """
        pid, variant = split_stem(stem)
        if not is_piece_name(pid) or not VARIANT_RE.match(variant):
            return None
        p = self.pieces / pid / f"{stem}.pdf"
        try:
            inside = p.resolve().is_relative_to(self.pieces.resolve())
        except OSError:
            return None
        return p if inside and p.is_file() and not p.is_symlink() else None

    def apply_fixes(self) -> list[str]:
        """Put scores corrected in the app in place: <score>.fixed replaces <score>, and the converter's version is
        kept once as <score>.orig. The app can only write files of its own, so it leaves the fix beside the score."""
        applied = []
        for folder in self.folders():
            for fixed in folder.glob(f"*{FIXED_SUFFIX}"):
                target = fixed.with_name(fixed.name[: -len(FIXED_SUFFIX)])
                if target.suffix.lower() not in KINDS or KINDS[target.suffix.lower()] != "musicxml" or not target.is_file():
                    continue
                try:
                    if fixed.stat().st_size == 0:
                        continue  # Drive still downloading it
                    original = target.with_name(target.name + ORIGINAL_SUFFIX)
                    if not original.exists():
                        shutil.copy2(target, original)
                    os.replace(fixed, target)
                    filelog.moved(fixed, target, "the fixed score from the app's Review replaces the reading; the old one is kept as .original")
                    applied.append(f"{folder.name}/{target.name}")
                except OSError:
                    continue  # in use or still syncing: tried again next look
        return applied

    def apply_outside_readings(self) -> list[str]:
        """Put MusicXML read by an outside service in place (Review > Soundslice: Daniel exports it from Soundslice
        and saves it beside the PDF as <pdf stem>-soundslice.musicxml, or .mxl). It replaces <pdf stem>.musicxml,
        the earlier reading is kept once as .orig, it goes through the converter's checks, and the old Review
        verdict is cleared so it comes back to To review."""
        from lento_convertpdf.homr_runner import write_report
        from lento_convertpdf.quality import check_score

        applied = []
        for folder in self.folders():
            for found in sorted(folder.iterdir()):
                low = found.name.lower()
                tag = next((t for t in OUTSIDE_READERS if low.endswith((f"-{t}.musicxml", f"-{t}.mxl", f"-{t}.xml"))), "")
                if not tag or not found.is_file():
                    continue
                stem = found.name[: found.name.lower().rindex(f"-{tag}.")]
                if not (folder / f"{stem}.pdf").is_file():
                    continue
                target = folder / f"{stem}.musicxml"
                try:
                    if found.stat().st_size == 0:
                        continue  # Drive still downloading it
                    with tempfile.TemporaryDirectory(prefix="lento_outside_") as tmp:
                        work = Path(tmp) / "score.musicxml"
                        if found.read_bytes()[:2] == b"PK":
                            from lento_convertpdf.audiveris_runner import _unpack

                            _unpack(found, work)
                        else:
                            shutil.copyfile(found, work)
                        report = check_score(work)
                        report.problems.append(f"read by {OUTSIDE_READERS[tag]}")
                        if target.is_file():
                            original = target.with_name(target.name + ORIGINAL_SUFFIX)
                            if not original.exists():
                                shutil.copy2(target, original)
                        shutil.copyfile(work, target.with_name(target.name + ".part"))
                        os.replace(target.with_name(target.name + ".part"), target)
                    write_report(target, report)
                    write_source(target, "soundslice")
                    (folder / f"{stem}{REVIEW_SUFFIX}").unlink(missing_ok=True)
                    found.unlink()
                    filelog.wrote(target, f"put in place from {found.name}, read by {OUTSIDE_READERS[tag]}")
                    applied.append(f"{folder.name}/{target.name} ({OUTSIDE_READERS[tag]})")
                except Exception as e:  # in use, still syncing, or not MusicXML: tried again next look
                    print(f"couldn't use {folder.name}/{found.name}: {e}", flush=True)
                    continue
        return applied

    def converted_scores(self) -> list[Path]:
        """MusicXML made by the converter: every MusicXML in the piece folders except MuseScore's exact exports."""
        out = []
        for folder in self.folders():
            files = [p for p in sorted(folder.iterdir()) if p.is_file()]
            from_musescore = {p.stem for p in files if p.suffix.lower() in MUSESCORE}
            out += [p for p in files if KINDS.get(p.suffix.lower()) == "musicxml" and p.stem not in from_musescore]
        return out

    def recheck_scores(self, force: bool = False, on_file: Callable[[int, int, Path], None] | None = None,
                       stop: Callable[[], bool] | None = None) -> dict[str, list[str]]:
        """Put scores converted before the converter's latest checks through them (see lento_convertpdf.quality
        .recheck): broken slurs, ties and lines are repaired in place and the findings go into each quality report.
        Done once per version of the checks, which is remembered in requests/_checks.json; force does it again.
        Returns the findings by file, for the files that had any. Stops early (and tries again next time) if `stop`
        returns True."""
        from lento_convertpdf.quality import CHECKS_VERSION, recheck

        marker = self.data / REQUESTS / CHECKS_FILE
        if not force and checks_version(marker) >= CHECKS_VERSION:
            return {}
        scores = self.converted_scores()
        found: dict[str, list[str]] = {}
        for i, path in enumerate(scores, start=1):
            if stop and stop():
                return found
            if on_file:
                on_file(i, len(scores), path)
            try:
                notes = recheck(path)
            except (OSError, ET.ParseError) as e:
                notes = [f"could not be checked: {e}"]
            if notes:
                found[f"{path.parent.name}/{path.name}"] = notes
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps({"version": CHECKS_VERSION, "scores": len(scores), "with_findings": len(found)}),
                          encoding="utf-8")
        filelog.wrote(marker, f"rechecked {len(scores)} earlier scores with the converter's latest checks")
        return found

    def fingerprint(self) -> tuple:
        """What library.json is built from (score files, catalog.csv, tags.md) with their sizes and modified times.
        The watcher compares it between looks, so files added, moved or renamed by hand are picked up."""
        files = [self.catalog_path, self.tags_path]
        req = self.data / REQUESTS
        if req.is_dir():  # a request queued or removed in the app changes a PDF's "requested" flag
            files += [p for p in req.iterdir() if p.name.startswith(("convert__", "failed__"))]
        for folder in self.folders():
            files += [p for p in folder.iterdir() if p.suffix.lower() in KINDS or p.name.endswith((REVIEW_SUFFIX, IMPORT_SUFFIX))]
        out = []
        for p in files:
            try:
                st = p.stat()
            except OSError:
                continue
            out.append((self.rel(p), st.st_size, st.st_mtime_ns))
        return tuple(sorted(out))

    def index_path(self) -> Path:
        """Where this PC's newest library.json is: its own copy (drive_index.local_index) once it uploads the index to
        Drive itself, else the one in the library folder."""
        from lento_library import drive_index

        local = drive_index.local_index()
        mine = self.data / INDEX_NAME
        try:
            if local.is_file() and (not mine.is_file() or local.stat().st_mtime >= mine.stat().st_mtime):
                return local
        except OSError:
            pass
        return mine

    def write_index(self, why: str = "") -> tuple[Path, int]:
        """Rebuilds library.json. Once this PC is signed in to Drive (lento-library drive-login), it is uploaded
        straight to Drive and checked there (drive_index.py), and Drive for Desktop isn't asked to sync it; otherwise,
        or if that fails, it is written into the library folder as before. Logs one line with the timings."""
        started = time.monotonic()
        why = why or "rebuilding the list of pieces the app shows"
        if self.index_to:  # only the watcher's edit lane writes library.json
            self.index_to(why)
            return self.data / INDEX_NAME, 0
        print(f"updating library.json: {why}", flush=True)
        with self.index_note(why) if self.index_note else contextlib.nullcontext():
            return self._write_index(started)

    def _write_index(self, started: float) -> tuple[Path, int]:
        from lento_library import drive_index

        data = self.index()
        text = json.dumps(data, ensure_ascii=False, indent=1) + "\n"
        built = time.monotonic() - started
        n = len(data["pieces"])
        count = f"{n:,} piece{'' if n == 1 else 's'}"
        self.last_index = {"pieces": n, "build_s": built, "uploaded": False}
        why = ""
        if drive_index.signed_in():
            raw = text.encode("utf-8")
            local = drive_index.local_index()
            try:
                local.parent.mkdir(parents=True, exist_ok=True)
                tmp = local.with_suffix(".json.tmp")
                tmp.write_bytes(raw)
                tmp.replace(local)
                info = drive_index.upload(raw)
                drive_index.write_pointer(self.data / REQUESTS, info)
                self.last_index.update(uploaded=True, upload_s=info["seconds"])
                print(f"library.json rebuilt: {count} in {built:.1f} s, uploaded to Drive in {info['seconds']:.1f} s, "
                      "checksum matches", flush=True)
                return local, n
            except (drive_index.DriveError, OSError) as e:
                why = f"; couldn't upload it to Drive ({e}), so it goes through Google Drive for Desktop this time"
        path = self.data / INDEX_NAME
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(path)  # atomic, so Drive never syncs a half-written index
        print(f"library.json rebuilt: {count} in {built:.1f} s{why}", flush=True)
        return path, n


_SCORE_PART = re.compile(rb"<score-part[\s>]")
_PART = re.compile(rb"<part[\s>]")
_MEASURE = re.compile(rb"<measure[\s>/]([^>]*)")
_SOFTWARE = re.compile(rb"<software>([^<]*)</software>")


def score_size(path: Path) -> dict:
    """{"instruments": parts in the score, "bars": bars in its first part (a pickup bar not counted), "software",
    "names": its instruments in score order (up to MAX_LISTED + 1, enough to know it is "Multiple"), "ensemble"}, or {} if
    the file can't be read. Counted from the raw text, which is much faster than parsing a big orchestral score."""
    import zipfile

    try:
        if path.suffix.lower() == ".mxl":
            with zipfile.ZipFile(path) as zf:
                names = zf.namelist()
                root = re.search(rb'full-path="([^"]+)"', zf.read("META-INF/container.xml")) if "META-INF/container.xml" in names else None
                name = root.group(1).decode() if root else ""
                if name not in names:
                    name = next((n for n in names if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")), "")
                data = zf.read(name) if name else b""
        else:
            data = path.read_bytes()
    except (OSError, zipfile.BadZipFile, KeyError):
        return {}
    parts = len(_SCORE_PART.findall(data))
    start = _PART.search(data)
    if not parts or not start:
        return {}
    end = data.find(b"</part>", start.end())
    first = data[start.end(): end if end > 0 else len(data)]
    bars = sum(1 for m in _MEASURE.finditer(first) if b'implicit="yes"' not in m.group(1))
    soft = _SOFTWARE.search(data[:8000])
    software = soft.group(1).decode("utf-8", "replace").strip()[:60] if soft else ""
    names, ensemble = read_instruments(data, software)
    return {"instruments": parts, "bars": bars, "software": software, "names": names[:MAX_LISTED + 1], "ensemble": ensemble}


def piece_instrumentation(scored: list[tuple[list[str], str]]) -> str:
    """One piece's instrumentation from all its MusicXML files (a cello part and a piano score, say): the first
    ensemble any of them names; else the instruments in score order when one file holds them all, or A-Z when
    they come from separate files, which give no order between them."""
    ensemble = next((e for _, e in scored if e), "")
    names = list(dict.fromkeys(n for ns, _ in scored for n in ns))
    whole = any(set(names) <= set(ns) for ns, _ in scored)
    if whole:
        names = next(ns for ns, _ in scored if set(names) <= set(ns))
    return instrumentation(names, ensemble, ordered=whole)


class SizeCache:
    """score_size() for each score, remembered by file name, size and modified time in requests/_sizes.json,
    so the watcher's frequent rebuilds of library.json only read scores that are new or changed."""

    def __init__(self, path: Path):
        self.path = path
        try:
            self.old: dict = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.old = {}
        self.new: dict = {}

    def of(self, p: Path) -> dict:
        try:
            st = p.stat()
        except OSError:
            return {}
        key = f"{p.parent.name}/{p.name}"
        stamp = [st.st_size, st.st_mtime_ns]
        hit = self.old.get(key)
        if isinstance(hit, dict) and hit.get("stamp") == stamp and isinstance(hit.get("software"), str) and isinstance(hit.get("names"), list):
            size = {k: hit[k] for k in ("instruments", "bars") if isinstance(hit.get(k), int)}
            size.update(software=hit["software"], names=[str(n) for n in hit["names"]], ensemble=str(hit.get("ensemble") or ""))
        else:
            size = score_size(p)
        self.new[key] = {"stamp": stamp, **size}
        return size

    def save(self) -> None:
        if self.new == self.old:
            return
        try:
            self.path.parent.mkdir(exist_ok=True)
            tmp = self.path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(self.new, separators=(",", ":")), encoding="utf-8")
            tmp.replace(self.path)
            filelog.wrote(self.path, f"instrument and bar counts of {len(self.new)} scores, so rebuilds needn't read them again")
        except OSError:
            pass  # only a cache: the next rebuild reads the scores again


def _stamp(t: float) -> str:
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def created_time(st: os.stat_result) -> float:
    """When the file was created on this disk: on Windows (and Drive for Desktop) a move keeps it and a copy resets it,
    so it is when the file arrived. Where the system doesn't record it (Linux), the modified time instead."""
    t = getattr(st, "st_birthtime", None)
    if not t and os.name == "nt":
        t = st.st_ctime  # creation time on Windows
    if not t or t < 315532800:  # missing or before 1980: not believable
        t = st.st_mtime
    return t


class Discovered:
    """When the library first found each score file: "discovered" in library.json (UTC, like "2026-12-04T00:17:14Z").

    Remembered in requests/_discovered.json by piece folder and file name, with the file's size and modified time:
    - a file seen for the first time gets the earlier of now and its creation time, so the first build after this
      was added fills in old files with when they arrived, and a file that waited in inbox/ keeps the day it came;
    - a file renamed, or moved to another piece, keeps its date (found again by its size and modified time);
    - a file that is gone is remembered for GONE_DAYS, so one that briefly disappears while Drive syncs keeps its date."""

    GONE_DAYS = 30

    def __init__(self, path: Path, now: float | None = None):
        self.path = path
        self.now = datetime.datetime.now(datetime.timezone.utc).timestamp() if now is None else now
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            self.old: dict = data["files"] if isinstance(data, dict) and isinstance(data.get("files"), dict) else {}
        except (OSError, ValueError):
            self.old = {}
        self.new: dict = {}
        self.waiting: list[tuple[str, list[int], float, dict, str]] = []  # first seen this build: key, stamp, created, entry, field

    def note(self, p: Path, entry: dict, field: str) -> None:
        """Sets entry[field] to p's discovered time, now if it's known, else in resolve()."""
        try:
            st = p.stat()
        except OSError:
            return
        key = f"{p.parent.name}/{p.name}"
        stamp = [st.st_size, st.st_mtime_ns]
        hit = self.old.get(key)
        if isinstance(hit, dict) and isinstance(hit.get("at"), str):
            self.new[key] = {"at": hit["at"], "stamp": stamp}
            entry[field] = hit["at"]
        else:
            self.waiting.append((key, stamp, created_time(st), entry, field))

    def resolve(self) -> None:
        """Dates the files seen for the first time, and keeps (for a while) the files no longer there."""
        gone = {k: v for k, v in self.old.items() if k not in self.new and isinstance(v, dict) and isinstance(v.get("at"), str)}
        by_stamp = {tuple(v["stamp"]): k for k, v in gone.items() if isinstance(v.get("stamp"), list)}
        for key, stamp, created, entry, field in self.waiting:
            was = by_stamp.pop(tuple(stamp), None)  # the same file under a new name or in a new piece
            at = gone.pop(was)["at"] if was else _stamp(min(self.now, created))
            self.new[key] = {"at": at, "stamp": stamp}
            entry[field] = at
        self.waiting = []
        cutoff = _stamp(self.now - self.GONE_DAYS * 86400)
        for k, v in gone.items():
            since = v.get("gone") if isinstance(v.get("gone"), str) else _stamp(self.now)
            if since >= cutoff:
                self.new[k] = {**v, "gone": since}

    def save(self) -> None:
        if self.new == self.old:
            return
        try:
            self.path.parent.mkdir(exist_ok=True)
            tmp = self.path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps({"version": 1, "files": self.new}, separators=(",", ":")), encoding="utf-8")
            tmp.replace(self.path)
            filelog.wrote(self.path, f"when each of {len(self.new)} files was first found")
        except OSError:
            pass  # the next build dates new files again, from their creation time


def file_entry(p: Path, row: dict[str, str] | None) -> dict:
    stem = p.name[: -len(p.suffix)]
    entry: dict = {"name": p.name, "kind": KINDS[p.suffix.lower()], "variant": variant_of(stem)}
    if row:
        for k in ("edition", "source"):
            if row[k]:
                entry[k] = row[k]
        if row["pages"].isdigit():
            entry["pages"] = int(row["pages"])
    return entry


OUTSIDE_READERS = {"soundslice": "Soundslice"}  # <pdf stem>-soundslice.musicxml: see Library.apply_outside_readings
FIXED_SUFFIX = ".fixed"  # <score>.musicxml.fixed: the score corrected in the app's Review window, for the PC to put in place
ORIGINAL_SUFFIX = ".orig"  # <score>.musicxml.orig: the converter's version, kept the first time a fix replaces it


def review_status(path: Path) -> str:
    """'approved' or 'rejected', from the review the app saved beside a converted score, or blank."""
    try:
        status = json.loads(path.read_text(encoding="utf-8")).get("status")
    except (OSError, ValueError, AttributeError):
        return ""
    return status if status in ("approved", "rejected") else ""


def add_review(entry: dict, path: Path) -> None:
    """The score's Review verdict. MusicXML put in the library by hand (made_by "added") counts as approved without
    a verdict: nobody converted it, so there is nothing to check against the PDF. A Reject saved in the app still
    wins, and a file the converter graded (it has a quality report) is never taken as hand-added here."""
    review = review_status(path)
    if not review and entry.get("made_by") == "added" and "quality" not in entry:
        review = "approved"
    if review:
        entry["review"] = review


# MusicXML <software> names that mean one of Lento's own engines read it (older conversions have no .source.json)
ENGINE_SOFTWARE = {"homr": "homr", "audiveris": "audiveris", "legato": "legato", "abc2xml": "legato"}
INTERNAL_ENGINES = ("homr", "legato", "audiveris")  # Lento's own processing: Start fresh may delete these readings


def read_rendered(pdf: Path) -> dict:
    """The record beside a PDF made from its MusicXML (lento_library/make_pdfs.py), or {} for any other PDF."""
    try:
        data = json.loads(pdf.with_name(f"{pdf.stem}{RENDERED_SUFFIX}").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) and isinstance(data.get("by"), str) else {}


def is_rendered(pdf: Path) -> bool:
    """True for a PDF made from its MusicXML: there is nothing in it to grade, split, clean or convert."""
    return pdf.with_name(f"{pdf.stem}{RENDERED_SUFFIX}").is_file()


def read_source(path: Path) -> dict:
    """<score stem>.source.json, written when Lento (or Soundslice, through apply_outside_readings) made the score."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) and isinstance(data.get("by"), str) else {}


def source_of(record: Path, software: str, musescore: bool, quality: Path, has_pdf: bool) -> tuple[str, str]:
    """Who made a MusicXML, and with which engine: ("lento", "homr"), ("flat", ""), ("musescore", ""),
    ("soundslice", "") or ("added", "") for a file put in the library by hand. The record beside the score says for
    certain; without one (older files) the score's own <software> tag and the quality report are the evidence."""
    if musescore:
        return "musescore", ""
    rec = read_source(record)
    if rec:
        by = rec["by"] if rec["by"] in ("lento", "flat", "soundslice", "added") else "added"
        engine = rec.get("engine") if isinstance(rec.get("engine"), str) else ""
        if by == "lento" and engine == "flat":
            return "flat", ""
        return by, engine
    soft = software.lower()
    if "soundslice" in soft:
        return "soundslice", ""
    for key, engine in ENGINE_SOFTWARE.items():
        if key in soft:
            return "lento", engine
    try:
        q = json.loads(quality.read_text(encoding="utf-8"))
        text = json.dumps(q.get("problems") or [])
        if "Soundslice" in text:
            return "soundslice", ""
    except (OSError, ValueError, AttributeError):
        pass
    return "added", ""


def add_source(entry: dict, record: Path, software: str, musescore: bool, quality: Path, has_pdf: bool) -> None:
    by, engine = source_of(record, software, musescore, quality, has_pdf)
    entry["made_by"] = by
    if engine:
        entry["engine"] = engine


def write_source(xml: Path, by: str, engine: str = "") -> None:
    """Notes who made a MusicXML, beside it, so the library knows a conversion from a file added by hand."""
    data = {"by": by, **({"engine": engine} if engine else {}), "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
    try:
        xml.with_name(f"{xml.stem}{SOURCE_SUFFIX}").write_text(json.dumps(data) + "\n", encoding="utf-8")
        filelog.wrote(xml.with_name(f"{xml.stem}{SOURCE_SUFFIX}"), f"who made {xml.name}: {by}{' (' + engine + ')' if engine else ''}")
    except OSError:
        pass


def import_status(path: Path) -> dict:
    """The app's Import > PDF review verdict saved beside a PDF: {"status": "approved", "use": ...}, or {}."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or data.get("status") != "approved":
        return {}
    return {"status": "approved", "use": data.get("use") if data.get("use") in ("original", "cleaned") else ""}


def _results(lib: Library, name: str) -> dict[str, dict]:
    try:
        data = json.loads((lib.data / REQUESTS / name).read_text(encoding="utf-8"))
        files = data.get("files") if isinstance(data, dict) else None
        return files if isinstance(files, dict) else {}
    except (OSError, ValueError):
        return {}


def split_results(lib: Library) -> dict[str, dict]:
    """The split scan's reading of each PDF (lento_library/split_scan.py), by <piece_id>/<pdf name>."""
    return _results(lib, "_split_scan.json")


def cleaned_results(lib: Library) -> dict[str, dict]:
    """Cleaned copies made for import (lento_library/clean_scans.py), by <piece_id>/<pdf name>."""
    return _results(lib, "_cleaned.json")


def add_import(entry: dict, verdict: Path, split: dict | None, cleaned: dict | None) -> None:
    """Puts what Import shows into a PDF's library.json entry: approved in PDF review, the split check's reading,
    and the cleaned copy, if one was made."""
    v = import_status(verdict)
    if v:
        entry["pdf_review"] = "approved"
        if v["use"]:
            entry["pdf_use"] = v["use"]
    if isinstance(split, dict) and not split.get("error"):
        entry["split_checked"] = True
        n = split.get("pieces")
        if isinstance(n, int) and n >= 2:
            entry["split_pieces"] = n
    if isinstance(cleaned, dict) and cleaned.get("file"):
        entry["cleaned"] = str(cleaned.get("note") or "cleaned")[:QUALITY_NOTE_MAX]
    elif isinstance(cleaned, dict) and cleaned.get("checked"):
        entry["cleaned"] = ""  # looked at: nothing to clean


def add_crop(entry: dict, pdf: Path) -> None:
    """The app's "Crop score area" note beside a PDF (<pdf stem>.crop.json): what the converter will read, in words,
    for Import and the PDF's details to show (lento_convertpdf/crop.py)."""
    from lento_convertpdf import crop

    note = crop.read_note(pdf)
    if note is None:
        return
    pages = note.get("pages") if isinstance(note.get("pages"), int) and note["pages"] > 0 else entry.get("pages") or 9999
    entry["crop"] = crop.describe(crop.slices(note, pages), pages)[:QUALITY_NOTE_MAX]


def quality_level(path: Path) -> str:
    """OK / REVIEW / UNRELIABLE from Lento_ConvertPDF's quality report, or blank."""
    return quality_info(path)[0]


QUALITY_NOTE_MAX = 400  # characters of the converter's findings carried into library.json


def quality_info(path: Path) -> tuple[str, str]:
    """The level from Lento_ConvertPDF's quality report and what it found, in a sentence or two ('' if none)."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        level = str(data.get("level") or "")
    except (OSError, ValueError, AttributeError):
        return "", ""
    # the converter writes good / review / unreliable; the app compares with OK / REVIEW / UNRELIABLE
    level = {"good": "OK", "review": "REVIEW", "unreliable": "UNRELIABLE"}.get(level.lower(), level.upper())
    parts = [str(data.get("summary") or "; ".join(map(str, data.get("problems") or [])))]
    parts += [str(n) for n in data.get("recheck_notes") or [] if str(n) not in parts[0]]
    note = "; ".join(p for p in parts if p)
    if len(note) > QUALITY_NOTE_MAX:
        note = note[: QUALITY_NOTE_MAX - 1].rsplit(" ", 1)[0] + "…"
    return level, note


def scan_results(lib: Library) -> dict[str, dict]:
    """Each PDF's check before conversion (lento_library/scan_check.py), by <piece_id>/<pdf name>; {} before any."""
    try:
        data = json.loads((lib.data / REQUESTS / "_scan_check.json").read_text(encoding="utf-8"))
        files = data.get("files") if isinstance(data, dict) else None
        return files if isinstance(files, dict) else {}
    except (OSError, ValueError):
        return {}


def add_scan(entry: dict, scan: dict | None) -> None:
    """Puts a PDF's scan grade into its library.json entry, for Convert PDF's lists."""
    if not isinstance(scan, dict) or scan.get("grade") not in ("good", "check", "poor"):
        return
    from lento_library.scan_check import note_for

    entry["scan"] = scan["grade"]
    entry["likely"] = int(scan.get("likely") or 0)
    entry["scan_note"] = note_for(scan)[:QUALITY_NOTE_MAX]
    if scan.get("instruments"):
        entry["scan_instruments"] = [str(n) for n in scan["instruments"]][:12]


def split_tags(text: str) -> list[str]:
    return [t for t in (t.strip() for t in text.split(";")) if t]


def is_piece_name(name: str) -> bool:
    """A piece folder's name: an id (bach_cello-suite-1) or a readable "Composer - Title" that is already safe as a
    file name on Windows and Drive (never starting with _ or ., which mark Lento's own folders)."""
    from lento_convertpdf.names import safe_name

    if ID_RE.match(name):
        return True
    return (0 < len(name) <= MAX_PIECE_NAME and "__" not in name and not name.startswith(("_", ".", "~"))
            and safe_name(name, "") == name and not READABLE_VARIANT_RE.match(name))


def split_stem(stem: str) -> tuple[str, str]:
    """(piece, variant) of a score file's name without its extension: "bach_suite-1__cello" -> ("bach_suite-1",
    "cello"); "Bach - Suite No. 1 [cello]" -> ("Bach - Suite No. 1", "cello"); "Bach - Suite No. 1" -> (the same,
    "score"). A name of neither kind gives (stem, "")."""
    if "__" in stem:
        pid, _, variant = stem.partition("__")
        return pid, variant
    m = READABLE_VARIANT_RE.match(stem)
    if m and is_piece_name(m["piece"]):
        return m["piece"], m["variant"]
    if is_piece_name(stem) and not ID_RE.match(stem):
        return stem, READABLE_SCORE
    return stem, ""


def variant_of(stem: str) -> str:
    return split_stem(stem)[1]


def score_stem(piece: str, variant: str) -> str:
    """The file name (without extension) of `piece`'s `variant`, in the folder's own style."""
    if ID_RE.match(piece):
        return f"{piece}__{variant}"
    return piece if variant in (READABLE_SCORE, "") else f"{piece} [{variant}]"


def title_from_id(pid: str) -> str:
    if not ID_RE.match(pid) and " - " in pid:  # a readable "Composer - Title"
        return pid.split(" - ", 1)[1]
    parts = pid.split("_")
    title = parts[1].replace("-", " ").capitalize() if len(parts) > 1 else pid
    return f"{title}, {parts[2].upper()}" if len(parts) > 2 else title


def composer_from_id(pid: str) -> str:
    if not ID_RE.match(pid):
        return pid.split(" - ", 1)[0] if " - " in pid else ""
    return "-".join(w.capitalize() for w in pid.split("_")[0].split("-"))


def count_pages(path: Path) -> str:
    """Rough page count without extra libraries; blank if unsure."""
    try:
        data = path.read_bytes()
    except OSError:
        return ""
    n = len(re.findall(rb"/Type\s*/Page(?![s\w])", data))
    return str(n) if n else ""


def checks_version(marker: Path) -> int:
    try:
        return int(json.loads(marker.read_text(encoding="utf-8")).get("version") or 0)
    except (OSError, ValueError, AttributeError, TypeError):
        return 0
