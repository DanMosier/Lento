"""Cleaned copies of poor scans, made while a PDF waits in the app's Import, so PDF review can show the original
and the cleaned version side by side before you approve it.

The cleaning is lento_convertpdf.cleanup's (straighten, black on white, sharpen, enlarge small print). The library's
PDF is never changed: the copy goes to <library>/_cleaned/<piece_id>/<pdf name>, a folder the index, the To file
plan and the checks don't read. What was done is noted in requests/_cleaned.json, by <piece_id>/<pdf name>:

    {"format": "lento-cleaned", "files": {"<piece>/<pdf>": {"size", "mtime", "checked": true,
                                                          "file": "_cleaned/<piece>/<pdf>", "note": "..."}}}

"file" is missing when the PDF needed nothing. Only PDFs still being imported are cleaned: graded "check" or
"poor" by scan_check, no MusicXML yet, and not approved in PDF review. The converter cleans again by itself when it
reads the PDF (the result is the same), so a copy is only for looking at.
"""

from __future__ import annotations

import datetime
import json
import time
from pathlib import Path
from typing import Callable

from lento_library import filelog
from lento_library.library import CLEANED, IMPORT_SUFFIX, REQUESTS, Library, import_status, is_rendered

RESULTS = "_cleaned.json"
MAX_PAGES = 60  # bigger books are split first; cleaning hundreds of pages at 300 dpi takes too long to wait for


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def key(pdf: Path) -> str:
    return f"{pdf.parent.name}/{pdf.name}"


def read_results(lib: Library) -> dict:
    try:
        data = json.loads((lib.root / REQUESTS / RESULTS).read_text(encoding="utf-8"))
        if data.get("format") == "lento-cleaned" and isinstance(data.get("files"), dict):
            return data
    except (OSError, ValueError, AttributeError):
        pass
    return {"format": "lento-cleaned", "version": 1, "files": {}}


def write_results(lib: Library, data: dict) -> None:
    data["at"] = _now()
    path = lib.root / REQUESTS / RESULTS
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(path)
    filelog.wrote(path, "cleaned copies of poor scans for PDF review")


def _has_musicxml(pdf: Path) -> bool:
    return any(pdf.with_suffix(ext).is_file() for ext in (".musicxml", ".mxl", ".xml"))


def to_clean(lib: Library, data: dict, grades: dict[str, dict]) -> list[Path]:
    """PDFs being imported whose scan was graded check or poor, not looked at yet (or changed since), newest first."""
    out: list[tuple[float, Path]] = []
    for folder in lib.folders():
        for pdf in folder.glob("*.pdf"):
            g = grades.get(key(pdf))
            if not isinstance(g, dict) or g.get("grade") not in ("check", "poor"):
                continue
            if _has_musicxml(pdf) or is_rendered(pdf) or import_status(pdf.with_name(f"{pdf.stem}{IMPORT_SUFFIX}")):
                continue
            try:
                st = pdf.stat()
            except OSError:
                continue
            e = data["files"].get(key(pdf))
            if e and (e.get("size"), e.get("mtime")) == (st.st_size, int(st.st_mtime)):
                continue
            out.append((st.st_mtime, pdf))
    return [p for _, p in sorted(out, key=lambda t: -t[0])]


def clean_one(lib: Library, pdf: Path) -> dict:
    """Works out what the PDF needs and, if anything, writes the cleaned copy. Returns its results entry."""
    from lento_convertpdf import cleanup

    st = pdf.stat()
    entry: dict = {"size": st.st_size, "mtime": int(st.st_mtime), "checked": True, "at": _now()}
    try:
        import pypdfium2 as pdfium

        doc = pdfium.PdfDocument(str(pdf))
        pages = len(doc)
        doc.close()
        if pages > MAX_PAGES:
            entry["skipped"] = f"{pages} pages: split it first"
            return entry
        plan = cleanup.plan(pdf)
        if not plan.needed:
            return entry
        dest = lib.root / CLEANED / pdf.parent.name / pdf.name
        cleanup.write_clean(pdf, dest, plan)
        entry["file"] = dest.relative_to(lib.root).as_posix()
        entry["note"] = plan.describe().removeprefix("cleaned before reading: ")
    except Exception as e:  # a broken PDF: noted, so it isn't tried again until it changes
        entry["error"] = str(e)[:200]
    return entry


def clean(lib: Library, budget_s: float = 20.0, stop: Callable[[], bool] = lambda: False) -> dict:
    """Cleans PDFs waiting in Import until budget_s has passed (one always finishes). Returns counts."""
    from lento_library.scan_check import read_results as read_grades

    data = read_results(lib)
    todo = to_clean(lib, data, read_grades(lib)["files"])
    start = time.monotonic()
    done = made = 0
    for pdf in todo:
        if stop() or (done and time.monotonic() - start >= budget_s):
            break
        entry = clean_one(lib, pdf)
        data["files"][key(pdf)] = entry
        done += 1
        made += bool(entry.get("file"))
    if done:
        alive = {key(p) for folder in lib.folders() for p in folder.glob("*.pdf")}
        for k in [k for k in data["files"] if k not in alive]:  # filed elsewhere or deleted: forget, drop the copy
            old = data["files"].pop(k)
            if old.get("file"):
                (lib.root / old["file"]).unlink(missing_ok=True)
        write_results(lib, data)
    return {"checked": done, "made": made, "left": max(0, len(todo) - done)}
