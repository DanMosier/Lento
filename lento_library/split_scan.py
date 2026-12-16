"""Finding library PDFs that hold more than one piece (a book of etudes, a suite, a set of dances), so they can be
split: Convert PDF > To split > "Find PDFs to split" in the app asks for it, and the watcher on the PC reads every PDF
under pieces/, a little at a time between its other work, with the same rules as the splitter's "Suggest splits"
(split_detect.py). Reading thousands of PDFs is PC work: the files are already on its disk, while a phone would have
to download gigabytes.

Each PDF it reads is marked checked (with its size and modified time, so a PDF that changes is read again), and the
results go to requests/_split_scan.json, which the app shows:

    {"format": "lento-split-scan", "version": 1, "at": "...", "state": "scanning" | "done" | "stopped" | "idle",
     "total": 2818, "checked": 340, "suggested": 12,
     "files": {"<piece_id>/<pdf name>": {"size": .., "mtime": .., "pages": 12, "pieces": 3,
                                         "cuts": [{"page": 4, "y": 0, "why": "...", "title": "..."}],
                                         "bookmarks": 3, "error": "..."}}}

The app asks with requests/split_scan__<id>.json: {"step": "start"} reads every PDF not checked yet, {"step": "stop"}
stops (what's checked stays checked), {"step": "again"} forgets every check and starts over.
"""

from __future__ import annotations

import datetime
import json
import re
import time
from pathlib import Path
from typing import Callable

import numpy as np

from lento_library import filelog
from lento_library.library import REQUESTS, Library
from lento_library.split_detect import PageLayout, TextBit, analyze_page, suggest_cuts

RESULTS = "_split_scan.json"
REQ_PREFIX = "split_scan__"
WIDTH = 800  # pixels across, as the app draws pages for Suggest splits
MAX_PAGES = 400  # a PDF longer than this is surely a book: read only its first pages
VERSION = 1  # of the rules: a change that should re-read every PDF goes up by one


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def key(pdf: Path) -> str:
    """The PDF's name in results, the same as the app's To split list (splitKey): <piece_id>/<pdf name>."""
    return f"{pdf.parent.name}/{pdf.name}"


# ---- reading one PDF ----

def read_page(page) -> PageLayout:
    """Draws a page (a pypdfium2 page) 800 pixels wide in greys, with its text, and measures it."""
    pw, ph = page.get_size()
    scale = WIDTH / pw
    bitmap = page.render(scale=scale, grayscale=True, fill_color=(255, 255, 255, 255))
    arr = bitmap.to_numpy()
    gray = np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr, dtype=np.uint8)
    text: list[TextBit] = []
    try:
        tp = page.get_textpage()
        try:
            for i in range(tp.count_rects()):
                left, bottom, right, top = tp.get_rect(i)
                s = tp.get_text_bounded(left, bottom, right, top)
                if s.strip():
                    text.append(TextBit(s, left / pw, (ph - top) / ph, max(0.0, top - bottom) / ph))
        finally:
            tp.close()
    except Exception:
        pass  # no text is fine: scans have none
    return analyze_page(gray, text)


def scan_pdf(path: Path, stop: Callable[[], bool] = lambda: False) -> dict | None:
    """Reads a PDF and says where its pieces seem to start. None if stopped partway (nothing is kept)."""
    import pypdfium2 as pdfium

    start = time.monotonic()
    try:
        doc = pdfium.PdfDocument(str(path))
    except Exception as e:
        return {"pages": 0, "pieces": 1, "cuts": [], "error": f"couldn't open it ({e})"}
    try:
        pages = len(doc)
        layouts: list[PageLayout | None] = []
        for i in range(min(pages, MAX_PAGES)):
            if stop():
                return None
            try:
                page = doc[i]
                try:
                    layouts.append(read_page(page))
                finally:
                    page.close()
            except Exception:
                layouts.append(None)  # a page that won't draw doesn't stop the rest
        cuts = [c for c in suggest_cuts(layouts) if c.page > 1 or c.y > 0]  # the top of page 1 starts a piece anyway
        marks = sorted({b.page_index + 1 for b in _top_bookmarks(doc)})
    finally:
        doc.close()
    out: dict = {"pages": pages, "pieces": max(len(cuts) + 1, len(marks)), "seconds": round(time.monotonic() - start, 2)}
    staves = staves_per_piece(layouts, [(c.page, c.y) for c in cuts])
    out["kind"] = kind(out["pieces"], staves, len(marks), path.parent.name)
    if len(set(staves)) > 1:
        out["staves"] = staves
    out["cuts"] = [{"page": c.page, "y": round(c.y, 4), "why": c.why, **({"title": c.title} if c.title else {})} for c in cuts]
    if len(marks) >= 2:
        out["bookmarks"] = len(marks)
    return out


def staves_per_piece(layouts: list[PageLayout | None], cuts: list[tuple[int, float]]) -> list[int]:
    """The usual staves per line of music in each piece the cuts make (1 for a cello part, 3 for cello and piano)."""
    starts = [(1, 0.0), *sorted(cuts)]
    counts: list[list[int]] = [[] for _ in starts]
    for p, l in enumerate(layouts, start=1):
        for s in (l.systems if l else []):
            i = max(k for k, st in enumerate(starts) if st <= (p, s.top + 1e-6))
            counts[i].append(s.staves)
    return [sorted(c)[len(c) >> 1] if c else 0 for c in counts]


# words in a piece's name that say it holds several pieces (its folder name, e.g. dotzauer-f_12-studies-op-54)
SET_WORDS = re.compile(
    r"(^|[-_])(studies|etudes?|exercises|pieces|duos|duets|trios|dances|variations|suites?|sonatas|sonatinas|caprices|"
    r"preludes|songs|melodies|lessons|scales|method|school|book|collection|album|selected|anthology|miniatures|"
    r"bagatelles|nocturnes|romances|waltzes|mazurkas|minuets|inventions|partitas|tutor|vol|volume)([-_]|$)")


def kind(pieces: int, staves: list[int], bookmarks: int, name: str = "") -> str:
    """What the scan found, in a word the app sorts and filters by: "set" (two or more pieces, and the PDF's name says
    it holds several, or it has bookmarks for them), "parts" (a score and its part in one PDF, told by the number of
    staves changing), "pieces" (two or more starts of another kind: perhaps movements of one piece), or "one"."""
    if pieces < 2:
        return "one"
    if bookmarks >= 2 or SET_WORDS.search(name.lower()):
        return "set"
    return "parts" if len({s for s in staves if s}) > 1 else "pieces"


def _top_bookmarks(doc) -> list:
    try:
        return [b for b in doc.get_toc(max_depth=1) if b.page_index is not None and b.level == 0]
    except Exception:
        return []  # broken bookmarks are no reason not to scan


def suggested(entry: dict) -> bool:
    """Worth splitting: two or more pieces found."""
    return entry.get("pieces", 1) >= 2 and not entry.get("error")


# ---- the results file and requests ----

def read_results(lib: Library) -> dict:
    try:
        data = json.loads((lib.root / REQUESTS / RESULTS).read_text(encoding="utf-8"))
        if data.get("format") == "lento-split-scan" and isinstance(data.get("files"), dict):
            if data.get("rules") != VERSION:
                data["files"] = {}  # new rules: read everything again
            return data
    except (OSError, ValueError, AttributeError):
        pass
    return {"format": "lento-split-scan", "version": 1, "state": "idle", "files": {}}


def write_results(lib: Library, data: dict, pdfs: list[Path] | None = None) -> None:
    files = data["files"]
    if pdfs is not None:
        names = {key(p) for p in pdfs}
        for k in [k for k in files if k not in names]:  # PDFs moved or removed since
            del files[k]
        data["total"] = len(pdfs)
    data.update(rules=VERSION, at=_now(), checked=len(files), suggested=sum(1 for e in files.values() if suggested(e)))
    path = lib.root / REQUESTS / RESULTS
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(path)  # whole, so Drive never syncs half a file
    filelog.wrote(path, "which PDFs look like books to split")


def library_pdfs(lib: Library) -> list[Path]:
    """Every library PDF except those made from their MusicXML (make_pdfs.py): those aren't scans."""
    from lento_library.library import is_rendered

    return [p for folder in lib.folders() for p in sorted(folder.iterdir())
            if p.is_file() and p.suffix.lower() == ".pdf" and not is_rendered(p)]


def _stamp(p: Path) -> tuple[int, int]:
    st = p.stat()
    return st.st_size, int(st.st_mtime)


def to_check(lib: Library, data: dict, pdfs: list[Path]) -> list[Path]:
    """PDFs not checked yet, or changed since they were, newest first (just imported ones reach PDF review soonest)."""
    out: list[tuple[int, int, Path]] = []
    for i, p in enumerate(pdfs):
        e = data["files"].get(key(p))
        try:
            stamp = _stamp(p)
            if not e or (e.get("size"), e.get("mtime")) != stamp:
                out.append((-stamp[1], i, p))
        except OSError:
            continue
    return [p for _, _, p in sorted(out)]


def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_requests(lib: Library) -> list[str]:
    """Start, stop or start over, as asked in the app. Returns the steps done."""
    done = []
    for path in requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        step = str(req.get("step") or "") if isinstance(req, dict) else ""
        data = read_results(lib)
        if step == "again":
            data["files"] = {}
        if step in ("start", "again"):
            data["state"] = "scanning"
            data["asked"] = _now()
        elif step == "stop":
            data["state"] = "stopped"
        try:
            if step in ("start", "again", "stop"):
                write_results(lib, data)
                done.append(step)
            path.unlink()
        except OSError:
            pass
    return done


def wanted(lib: Library) -> bool:
    return read_results(lib).get("state") == "scanning"


def scan(lib: Library, budget_s: float = 20.0, stop: Callable[[], bool] = lambda: False,
         on_file: Callable[[Path, dict], None] | None = None) -> dict:
    """Reads library PDFs not checked yet until budget_s seconds have passed (one PDF always finishes, unless `stop`
    says so), saving what it found. Returns {"checked": n this time, "found": n worth splitting, "left": n}."""
    data = read_results(lib)
    pdfs = library_pdfs(lib)
    todo = to_check(lib, data, pdfs)
    end = time.monotonic() + budget_s
    checked = found = 0
    for p in todo:
        if stop() or (checked and time.monotonic() >= end):
            break
        try:
            size, mtime = _stamp(p)
        except OSError:
            continue
        res = scan_pdf(p, stop)
        if res is None:
            break
        entry = {"size": size, "mtime": mtime, **res}
        data["files"][key(p)] = entry
        checked += 1
        found += suggested(entry)
        if on_file:
            on_file(p, entry)
    left = len(todo) - checked
    if not left:
        data["state"] = "done"
        data["finished"] = _now()
    write_results(lib, data, pdfs)
    return {"checked": checked, "found": found, "left": left}
