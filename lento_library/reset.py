"""Start fresh: forget every approval made so far, so every score goes back through the checks. Asked for from the
app (Settings > Start fresh), done by the watcher on the PC, which holds the files:

- every Approve / Reject from Convert PDF's Review (the <score>.review.json files beside the scores), and
- every lock from Library > Details (catalog.csv's locked column), with each unlocked piece's last online check
  forgotten, so it is looked up again,
- every PDF approval from Import > PDF review (the <pdf>.import.json files), and
- with "musicxml": true, every MusicXML Lento's own engines made (homr, Legato, Audiveris: source_of in
  library.py), with its quality report, fixes and earlier copies, so those PDFs are converted again. MusicXML from
  Flat, MuseScore, Soundslice or added by hand is never touched.

Nothing is lost: first everything it is about to change goes into a zip in requests/backups/ (the review files with
their folders, catalog.csv, details-check.json and any MusicXML it deletes), and `lento-library start-fresh --restore
<zip>` puts it back.

The app leaves requests/reset__<id>.json: {"step": "start-fresh", "verdicts": true, "locks": true, "musicxml": true}. The answer goes
to requests/_reset.json: {"recent": [{"id", "ok", "at", "message", "backup", "verdicts", "locks"}]}.
"""

from __future__ import annotations

import datetime
import json
import zipfile
from pathlib import Path

from lento_library.library import (IMPORT_SUFFIX, INTERNAL_ENGINES, KINDS, MUSESCORE, REQUESTS, REVIEW_SUFFIX, SOURCE_SUFFIX,
                                   Library, source_of)

REQ_PREFIX = "reset__"
ANSWERS = "_reset.json"
BACKUPS = "backups"
DETAILS_FILE = "details-check.json"


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def review_files(lib: Library) -> list[Path]:
    return [p for folder in lib.folders() for suffix in (REVIEW_SUFFIX, IMPORT_SUFFIX)
            for p in sorted(folder.glob(f"*{suffix}")) if p.is_file()]


def _software(path: Path) -> str:
    from lento_library.library import score_size

    return str(score_size(path).get("software") or "")


def lento_scores(lib: Library) -> list[Path]:
    """MusicXML that Lento's own engines read from a PDF (homr, Legato, Audiveris), never Flat, MuseScore,
    Soundslice or a file added by hand. Only scores with their PDF beside them, so the PDF can be converted again."""
    out = []
    for folder in lib.folders():
        files = [p for p in sorted(folder.iterdir()) if p.is_file()]
        musescore = {p.stem for p in files if p.suffix.lower() in MUSESCORE}
        pdfs = {p.stem for p in files if p.suffix.lower() == ".pdf"}
        for p in files:
            if KINDS.get(p.suffix.lower()) != "musicxml" or p.stem not in pdfs:
                continue
            by, engine = source_of(folder / f"{p.stem}{SOURCE_SUFFIX}", _software(p), p.stem in musescore,
                                   folder / f"{p.stem}.quality.json", True)
            if by == "lento" and engine in INTERNAL_ENGINES:
                out.append(p)
    return out


def score_companions(xml: Path) -> list[Path]:
    """A score and what describes it: quality report, verdict, source record, fixes, earlier copies."""
    stem, name = xml.stem, xml.name
    names = [name, f"{name}.fixed", f"{name}.orig", f"{name}.prev", f"{stem}.quality.json", f"{stem}{REVIEW_SUFFIX}",
             f"{stem}{SOURCE_SUFFIX}"]
    return [xml.with_name(n) for n in names if xml.with_name(n).is_file()]


def backup(lib: Library, reviews: list[Path], scores: list[Path] | None = None) -> Path:
    """A zip of what start-fresh changes, in requests/backups/, named by the time."""
    stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    out = lib.root / REQUESTS / BACKUPS / f"approvals-{stamp}.zip"
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        seen = set()
        for p in [*reviews, *(c for x in scores or [] for c in score_companions(x))]:
            if p in seen:
                continue
            seen.add(p)
            z.write(p, p.relative_to(lib.root).as_posix())
        for name in ("catalog.csv", DETAILS_FILE):
            if (lib.root / name).is_file():
                z.write(lib.root / name, name)
    return out


def start_fresh(lib: Library, verdicts: bool = True, locks: bool = True, musicxml: bool = False) -> dict:
    """Backs up, then clears the review verdicts, the Details locks and (asked for) Lento's own MusicXML.
    Returns what was done."""
    from lento_library import check_details

    reviews = review_files(lib) if verdicts else []
    catalog = lib.catalog()
    locked = sorted({r["piece_id"] for r in catalog if r.get("locked", "").strip().lower() in ("yes", "true", "1")}) if locks else []
    scores = lento_scores(lib) if musicxml else []
    out: dict = {"ok": True, "at": _now(), "verdicts": 0, "locks": 0, "musicxml": 0}
    if not reviews and not locked and not scores:
        out["message"] = "nothing to clear: no approvals, locks or converted MusicXML"
        return out
    zip_path = backup(lib, reviews, scores)
    out["backup"] = zip_path.relative_to(lib.root).as_posix()
    cleared = 0
    for p in reviews:
        try:
            p.unlink()
            cleared += 1
        except OSError:
            pass
    out["verdicts"] = cleared
    deleted = 0
    for x in scores:
        for p in score_companions(x):
            try:
                p.unlink()
                deleted += p == x
            except OSError:
                pass
    out["musicxml"] = deleted
    if locked:
        for r in catalog:
            if r["piece_id"] in locked:
                r["locked"] = ""
        lib.write_catalog(catalog)
        data = check_details.read_checks(lib)
        for pid in locked:
            data["pieces"].pop(pid, None)  # looked up again, like an unlock in the app
        check_details.write_checks(lib, data)
        out["locks"] = len(locked)
    lib.write_index()
    out["rebuilt"] = True
    out["message"] = (f"cleared {cleared} approval{'s' if cleared != 1 else ''}, unlocked {len(locked)} "
                      f"piece{'s' if len(locked) != 1 else ''}"
                      + (f", deleted {deleted} MusicXML file{'s' if deleted != 1 else ''} Lento converted" if musicxml else "")
                      + f"; backup in {out['backup']}")
    return out


def restore(lib: Library, zip_path: Path) -> str:
    """Puts back what a start-fresh backup holds: the review files, catalog.csv and details-check.json."""
    n = 0
    with zipfile.ZipFile(zip_path) as z:
        for name in z.namelist():
            dest = (lib.root / name).resolve()
            if lib.root.resolve() not in dest.parents:
                continue  # never write outside the library
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(name))
            n += 1
    lib.write_index()
    return f"restored {n} file(s) from {zip_path.name}"


def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_requests(lib: Library) -> list[dict]:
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
        if req.get("step") != "start-fresh":
            res = {"id": rid, "ok": False, "at": _now(), "message": f"unknown step '{req.get('step')}'"}
        else:
            try:
                res = {"id": rid, **start_fresh(lib, req.get("verdicts", True) is not False, req.get("locks", True) is not False,
                                                req.get("musicxml") is True)}
            except Exception as e:  # never stop the watcher
                res = {"id": rid, "ok": False, "at": _now(), "message": f"failed: {e}"}
        try:
            path.unlink()
        except OSError:
            pass
        results.append(res)
    if results:
        answers = lib.root / REQUESTS / ANSWERS
        try:
            old = json.loads(answers.read_text(encoding="utf-8")).get("recent", [])
        except (OSError, ValueError, AttributeError):
            old = []
        tmp = answers.with_suffix(".tmp")
        tmp.write_text(json.dumps({"format": "lento-reset", "version": 1, "recent": [*old, *results][-10:]}, indent=1) + "\n",
                       encoding="utf-8")
        tmp.replace(answers)
    return results
