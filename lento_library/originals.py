"""Originals (pre-split): where a PDF goes once the splitter has made its pieces, so Lento stops reading it.

A book PDF that holds several pieces stays in pieces/<piece_id>/ until it is split. After the app's splitter saves
the pieces (to inbox/, then filed by the PC), the whole book would still be in the library: in library.json, in
"Find PDFs to split", graded before conversion, and so on. So the watcher moves it, with the files made from it
(its MusicXML, review verdicts, fixes, a MuseScore file), into a folder of the library that nothing in Lento reads:

    <library>/Originals (pre-split)/<piece_id>/<the PDF and its files>
                                    moved.csv      one row per move, so `put back` knows where each came from
                                    catalog.csv    the catalog rows of the moved PDFs (taken out of the main one)

Nothing is ever deleted. Only the piece folder is removed, and only when the move left it empty.

The app asks with requests/original__<id>.json:
    {"step": "move", "piece": "<piece_id>", "pdf": "<file name>"}   after a split is saved
    {"step": "move-split"}                                          every PDF marked split in lento-split.json that
                                                                    is still in the library (a one-time tidy)
    {"step": "put-back", "piece": "<piece_id>", "pdf": "<file name>"}
    {"step": "delete" | "undelete", ...}                           Import › PDF review's Delete: the same move into
                                                                    "Deleted (recoverable)" instead, and its undo.
                                                                    "pdf" may name a MusicXML: then only it and its
                                                                    own files go (x.musicxml.review.json...), not
                                                                    the PDF beside it, unless Lento made that PDF
                                                                    from it (Library › piece › Edit)
    {"step": "delete-piece" | "undelete-piece", "piece": "<id>"}    the whole piece folder, the same way
and the answers go to requests/_originals.json: {"recent": [{"id", "ok", "at", "step", "message", "moved": [...]}]}.
From a terminal: `lento-library originals [list | move PIECE/PDF | move-split [--yes] | put-back PIECE/PDF]`.
"""

from __future__ import annotations

import csv
import datetime
import hashlib
import json
import shutil
from collections.abc import Callable
from pathlib import Path

from lento_library.library import COLUMNS, REQUESTS, Library, read_rendered

FOLDER = "Originals (pre-split)"
MOVED = "moved.csv"
MOVED_COLUMNS = ["at", "piece_id", "pdf", "folder", "files"]
CATALOG = "catalog.csv"
SPLIT_FILE = "lento-split.json"  # the app's To split list (app/src/convert/split-list.ts), synced beside library.json
REQ_PREFIX = "original__"
ANSWERS = "_originals.json"
KEEP_ANSWERS = 20
DELETED = "Deleted (recoverable)"  # Import › PDF review's Delete: same move, another folder, so a delete can be undone
STEPS = {"move", "move-split", "put-back", "delete", "undelete", "delete-piece", "undelete-piece"}
LOG_FOLDER = "Practice log"  # the app's practice logs, inside a piece's folder (app/src/core/library/library.ts)
WHOLE = "*"  # moved.csv's "pdf" for a whole piece folder


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def folder(lib: Library, where: str = FOLDER) -> Path:
    return lib.root / where


def companions(pdf: Path) -> list[Path]:
    """The PDF and the files made from it, beside it: same name up to its first dot after the stem
    (x.musicxml, x.musicxml.review.json, x.prev.musicxml, x.mscz...). Another PDF's files are left alone,
    even when its name starts the same (x.pdf and x.part.pdf)."""
    stem = pdf.stem.lower()
    others = [p.stem.lower() for p in pdf.parent.glob("*.pdf") if p != pdf and p.stem.lower().startswith(stem + ".")]
    out = []
    for p in sorted(pdf.parent.iterdir()):
        n = p.name.lower()
        if not p.is_file() or not n.startswith(stem + "."):
            continue
        if any(n.startswith(o + ".") for o in others):
            continue
        out.append(p)
    return out


def own_files(path: Path) -> list[Path]:
    """A MusicXML (or any file that isn't a PDF) and the files made from it: same full name, then a dot
    (x.musicxml.review.json, x.musicxml.fixed...). The PDF beside it stays."""
    name = path.name.lower()
    return [p for p in sorted(path.parent.iterdir()) if p.is_file() and (p == path or p.name.lower().startswith(name + "."))]


XML_EXT = (".musicxml", ".mxl", ".xml")
XML_SIDECARS = (".quality.json", ".review.json", ".source.json")  # named by the score's stem: x.review.json for x.musicxml


def _made_pdf_files(xml: Path) -> list[Path]:
    """The PDF that Lento made from this MusicXML (make_pdfs.py), with the PDF's own records. Without the MusicXML it
    would be left as a piece of its own that can't be converted. [] for a scan, or a PDF put in its place since."""
    pdf = xml.with_name(f"{xml.stem}.pdf")
    try:
        made = pdf.is_file() and read_rendered(pdf).get("sha256") == hashlib.sha256(pdf.read_bytes()).hexdigest()
    except OSError:  # Google Drive couldn't open it: it stays
        return []
    return [p for p in companions(pdf) if p == pdf or p.suffix.lower() == ".json"] if made else []


def musicxml_files(xml: Path) -> list[Path]:
    """A MusicXML, the files made from it (own_files), and the records named by its stem that describe it: its
    quality report, Review verdict and source record (x.quality.json, x.review.json, x.source.json, and their .prev
    copies). Those records go only with the stem's last MusicXML: x.mxl beside x.musicxml keeps them. The PDF
    beside it and the PDF's own records (x.import.json, x.crop.json...) stay, unless Lento made that PDF from the
    MusicXML: then they go too, and come back with it."""
    files = own_files(xml)
    stem = xml.name[: -len(xml.suffix)]
    if any(xml.with_name(stem + e).is_file() for e in XML_EXT if xml.with_name(stem + e) != xml):
        return files
    for ext in XML_SIDECARS:
        for n in (f"{stem}{ext}", f"{stem}{ext}.prev"):
            p = xml.with_name(n)
            if p.is_file() and p not in files:
                files.append(p)
    return files + [p for p in _made_pdf_files(xml) if p not in files]


def _dest_dir(lib: Library, pid: str, names: list[str], where: str = FOLDER) -> Path:
    """Originals (pre-split)/<piece_id>, or <piece_id> (2)... when one of these names is already there."""
    base = folder(lib, where) / pid
    d, k = base, 2
    while d.is_dir() and any((d / n).exists() for n in names):
        d = base.with_name(f"{pid} ({k})")
        k += 1
    return d


def _move_logs(src: Path, dest: Path) -> None:
    """Takes a piece's practice logs from one folder to another. A log that can't be moved (or whose name is taken)
    stays where it is: it never holds up the piece's own files."""
    logs = src / LOG_FOLDER
    if not logs.is_dir():
        return
    try:
        (dest / LOG_FOLDER).mkdir(parents=True, exist_ok=True)
        for p in sorted(logs.iterdir()):
            if not (dest / LOG_FOLDER / p.name).exists():
                shutil.move(str(p), str(dest / LOG_FOLDER / p.name))
        if not any(logs.iterdir()):
            logs.rmdir()
    except OSError:
        pass


def _read_csv(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        return []
    with path.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def _write_csv(path: Path, columns: list[str], rows: list[dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".csv.tmp")
    with tmp.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    tmp.replace(path)


def move(lib: Library, pid: str, pdf_name: str, where: str = FOLDER) -> dict:
    """Moves pieces/<pid>/<pdf_name> and its files into Originals (pre-split)/<pid>/, with its catalog rows.
    Returns {"ok", "message", "moved": [paths in the library, before]}."""
    if not pid or "/" in pid or "\\" in pid or pid in (".", "..") or not pdf_name or "/" in pdf_name or "\\" in pdf_name:
        return {"ok": False, "message": f"not a library PDF: {pid}/{pdf_name}", "moved": []}
    pdf = lib.pieces / pid / pdf_name
    whole = pdf_name == WHOLE
    if not (pdf.parent.is_dir() if whole else pdf.is_file()):
        done = any(r["piece_id"] == pid and r["pdf"] == pdf_name for r in _read_csv(folder(lib, where) / MOVED))
        what = pid if whole else f"{pid}/{pdf_name}"
        return {"ok": done, "message": f"{what} is already in {where}" if done
                else f"{what} isn't in the library", "moved": []}
    if whole:  # the whole piece folder: every file in it
        files = [p for p in sorted(pdf.parent.iterdir()) if p.is_file()]
    elif pdf.suffix.lower() == ".pdf":
        files = companions(pdf)
    elif pdf.suffix.lower() in XML_EXT:
        files = musicxml_files(pdf)
    else:
        files = own_files(pdf)
    dest = _dest_dir(lib, pid, [p.name for p in files], where)
    dest.mkdir(parents=True, exist_ok=True)
    moved: list[Path] = []
    try:
        for p in files:
            shutil.move(str(p), str(dest / p.name))
            moved.append(p)
    except OSError as e:  # put back what went, so nothing is left half moved
        for p in moved:
            try:
                shutil.move(str(dest / p.name), str(p))
            except OSError:
                pass
        return {"ok": False, "message": f"couldn't move {pid}/{pdf_name}: {e}", "moved": []}
    # its catalog rows go with it, so the catalog doesn't list a file that isn't there
    names = {p.name for p in files}
    rows = lib.catalog()
    mine = [r for r in rows if r["piece_id"] == pid and (whole or r["file"] in names)]
    if mine:
        lib.write_catalog([r for r in rows if r not in mine])
        _write_csv(folder(lib, where) / CATALOG, COLUMNS, [*_read_csv(folder(lib, where) / CATALOG), *mine])
    log = _read_csv(folder(lib, where) / MOVED)
    log.append({"at": _now(), "piece_id": pid, "pdf": pdf_name, "folder": dest.relative_to(folder(lib, where)).as_posix(),
                "files": ";".join(sorted(names))})
    _write_csv(folder(lib, where) / MOVED, MOVED_COLUMNS, log)
    piece_dir = lib.pieces / pid
    if piece_dir.is_dir() and all(p.name == LOG_FOLDER for p in piece_dir.iterdir()):
        _move_logs(piece_dir, dest)  # nothing else is left: the logs go with the piece
    if piece_dir.is_dir() and not any(piece_dir.iterdir()):
        piece_dir.rmdir()  # empty now: an empty folder would show as a piece with no files
    return {"ok": True, "message": f"moved {pid}/{pdf_name} ({len(files)} file{'s' if len(files) != 1 else ''}) to {where}",
            "moved": [p.relative_to(lib.root).as_posix() for p in files]}


def put_back(lib: Library, pid: str, pdf_name: str, where: str = FOLDER) -> dict:
    """Undoes the latest move of pieces/<pid>/<pdf_name>: its files and catalog rows go back where they were."""
    log = _read_csv(folder(lib, where) / MOVED)
    i = next((i for i in range(len(log) - 1, -1, -1) if log[i]["piece_id"] == pid and log[i]["pdf"] == pdf_name), None)
    if i is None:
        return {"ok": False, "message": f"{pid}/{pdf_name} was never moved to {where}", "moved": []}
    row = log[i]
    src = folder(lib, where) / row["folder"]
    home = lib.pieces / pid
    names = [n for n in row["files"].split(";") if n]
    clash = [n for n in names if (home / n).exists()]
    if clash:
        return {"ok": False, "message": f"pieces/{pid} already has {', '.join(clash)}: nothing put back", "moved": []}
    home.mkdir(parents=True, exist_ok=True)
    back = []
    for n in names:
        if (src / n).is_file():
            shutil.move(str(src / n), str(home / n))
            back.append(f"pieces/{pid}/{n}")
    saved = _read_csv(folder(lib, where) / CATALOG)
    mine = [r for r in saved if r.get("piece_id") == pid and (pdf_name == WHOLE or r.get("file") in names)]
    if mine:
        lib.append_catalog(mine)
        _write_csv(folder(lib, where) / CATALOG, COLUMNS, [r for r in saved if r not in mine])
    del log[i]
    _write_csv(folder(lib, where) / MOVED, MOVED_COLUMNS, log)
    if src.is_dir() and all(p.name == LOG_FOLDER for p in src.iterdir()):
        _move_logs(src, home)
    if src.is_dir() and not any(src.iterdir()):
        src.rmdir()
    return {"ok": True, "message": f"put {pid}/{pdf_name} back in the library", "moved": back}


def split_done(lib: Library) -> list[tuple[str, str]]:
    """(piece_id, pdf) of every PDF marked split in the app's To split list that is still in the library."""
    try:
        data = json.loads((lib.root / SPLIT_FILE).read_text(encoding="utf-8"))
        entries = data.get("entries") or {}
    except (OSError, ValueError, AttributeError):
        return []
    out = []
    for e in entries.values() if isinstance(entries, dict) else []:
        if not isinstance(e, dict) or e.get("state") != "done":
            continue
        pid, pdf = e.get("piece"), e.get("pdf")
        if isinstance(pid, str) and isinstance(pdf, str) and "/" not in pid and "/" not in pdf and (lib.pieces / pid / pdf).is_file():
            out.append((pid, pdf))
    return sorted(set(out))


def move_split(lib: Library) -> dict:
    """Moves every PDF marked split that is still in the library (see split_done)."""
    found = split_done(lib)
    moved, problems = [], []
    for pid, pdf in found:
        res = move(lib, pid, pdf)
        if res["ok"]:
            moved.append(f"{pid}/{pdf}")
        else:
            problems.append(res["message"])
    msg = (f"moved {len(moved)} split original{'s' if len(moved) != 1 else ''} to {FOLDER}" if found
           else "no split originals left in the library")
    if problems:
        msg += f"; {len(problems)} couldn't be moved"
    return {"ok": not problems, "message": msg, "moved": moved, "problems": problems}


def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_request(lib: Library, req: dict) -> dict:
    step = req.get("step")
    rid = str(req.get("id") or "")
    if step not in STEPS:
        return {"id": rid, "ok": False, "at": _now(), "step": step, "message": f"unknown step '{step}'", "moved": []}
    if step == "move-split":
        res = move_split(lib)
    elif step in ("delete-piece", "undelete-piece"):
        pid = str(req.get("piece") or "")
        res = move(lib, pid, WHOLE, DELETED) if step == "delete-piece" else put_back(lib, pid, WHOLE, DELETED)
        res.update(piece=pid, pdf="")
    else:
        pid, pdf = str(req.get("piece") or ""), str(req.get("pdf") or "")
        where = DELETED if step in ("delete", "undelete") else FOLDER
        res = move(lib, pid, pdf, where) if step in ("move", "delete") else put_back(lib, pid, pdf, where)
        res.update(piece=pid, pdf=pdf)
    return {"id": rid, "at": _now(), "step": step, **res}


def handle_requests(lib: Library, on_each: Callable[[int, int], None] | None = None,
                    skip: Callable[[dict], bool] | None = None) -> list[dict]:
    """Does every request from the app, oldest first, deleting each once done; recent answers go to
    requests/_originals.json. on_each(done, total) after each one, for the watcher's progress in the app. A request
    `skip` says True for stays for a later look (the watcher's, mid-batch, for the piece converting now)."""
    results = []
    todo = requests(lib)
    for i, path in enumerate(todo, 1):
        if on_each:
            on_each(i - 1, len(todo))
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        req = req if isinstance(req, dict) else {}
        req.setdefault("id", path.stem.removeprefix(REQ_PREFIX))
        if skip and skip(req):
            continue
        try:
            res = handle_request(lib, req)
        except Exception as e:  # a request must never stop the watcher
            res = {"id": str(req.get("id")), "ok": False, "at": _now(), "step": req.get("step"), "message": f"failed: {e}", "moved": []}
        try:
            path.unlink()
        except OSError:
            pass
        results.append(res)
    if on_each and todo:
        on_each(len(todo), len(todo))
    if results:
        answers = lib.root / REQUESTS / ANSWERS
        try:
            old = json.loads(answers.read_text(encoding="utf-8")).get("recent", [])
        except (OSError, ValueError, AttributeError):
            old = []
        data = {"format": "lento-originals", "version": 1, "at": _now(), "recent": [*old, *results][-KEEP_ANSWERS:]}
        tmp = answers.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        tmp.replace(answers)
    return results
