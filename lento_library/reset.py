"""Start fresh: forget every approval made so far, so every score goes back through the checks. Asked for from the
app (Settings > Start fresh), done by the watcher on the PC, which holds the files:

- every Approve / Reject from Convert PDF's Review (the <score>.review.json files beside the scores), and
- every lock from Library > Details (catalog.csv's locked column), with each unlocked piece's last online check
  forgotten, so it is looked up again.

Nothing is lost: first everything it is about to change goes into a zip in requests/backups/ (the review files with
their folders, catalog.csv and details-check.json), and `lento-library start-fresh --restore <zip>` puts it back.

The app leaves requests/reset__<id>.json: {"step": "start-fresh", "verdicts": true, "locks": true}. The answer goes
to requests/_reset.json: {"recent": [{"id", "ok", "at", "message", "backup", "verdicts", "locks"}]}.
"""

from __future__ import annotations

import datetime
import json
import zipfile
from pathlib import Path

from lento_library.library import REQUESTS, REVIEW_SUFFIX, Library

REQ_PREFIX = "reset__"
ANSWERS = "_reset.json"
BACKUPS = "backups"
DETAILS_FILE = "details-check.json"


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def review_files(lib: Library) -> list[Path]:
    return [p for folder in lib.folders() for p in sorted(folder.glob(f"*{REVIEW_SUFFIX}")) if p.is_file()]


def backup(lib: Library, reviews: list[Path]) -> Path:
    """A zip of what start-fresh changes, in requests/backups/, named by the time."""
    stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    out = lib.root / REQUESTS / BACKUPS / f"approvals-{stamp}.zip"
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for p in reviews:
            z.write(p, p.relative_to(lib.root).as_posix())
        for name in ("catalog.csv", DETAILS_FILE):
            if (lib.root / name).is_file():
                z.write(lib.root / name, name)
    return out


def start_fresh(lib: Library, verdicts: bool = True, locks: bool = True) -> dict:
    """Backs up, then clears the review verdicts and/or the Details locks. Returns what was done."""
    from lento_library import check_details

    reviews = review_files(lib) if verdicts else []
    catalog = lib.catalog()
    locked = sorted({r["piece_id"] for r in catalog if r.get("locked", "").strip().lower() in ("yes", "true", "1")}) if locks else []
    out: dict = {"ok": True, "at": _now(), "verdicts": 0, "locks": 0}
    if not reviews and not locked:
        out["message"] = "nothing to clear: no approvals or locks"
        return out
    zip_path = backup(lib, reviews)
    out["backup"] = zip_path.relative_to(lib.root).as_posix()
    cleared = 0
    for p in reviews:
        try:
            p.unlink()
            cleared += 1
        except OSError:
            pass
    out["verdicts"] = cleared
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
    out["message"] = (f"cleared {cleared} review verdict{'s' if cleared != 1 else ''} and unlocked {len(locked)} "
                      f"piece{'s' if len(locked) != 1 else ''}; backup in {out['backup']}")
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
                res = {"id": rid, **start_fresh(lib, req.get("verdicts", True) is not False, req.get("locks", True) is not False)}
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
