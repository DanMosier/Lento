"""Settings › Batch import data: look up many library pieces online at once, for Daniel to review.

It is the same lookup as Library › piece › Edit › Import data (check_details.look_up: IMSLP, else MusicBrainz), run
over every piece missing some of its details (composer, year, style or instruments), or over every piece. Locked
pieces are included: a batch only suggests, it never writes the catalog. Daniel goes through what was found in
Settings and takes it with Use / Use all and Save, piece by piece, which is the Edit panel's own lock request.

Pieces the background check (check_details.check) has already looked up are not asked again: its answer is copied
over, so a batch costs IMSLP nothing for those.

Files (the app can't change the PC's files, so it leaves requests; the watcher does them):
- requests/details_batch__<id>.json: {"step": "start", "which": "missing" | "all"}, or "stop", "resume", "clear".
- details-batch.json (library folder): the batch: what is left to look up and what was found, by piece id.
- requests/_details_batch.json: a few numbers on how far it has got, small, for the app to read every few seconds.

The watcher runs it a little at a time (BUDGET seconds per look, IMSLP asked one thing a second as everywhere else),
before the background jobs and giving way to conversions and to anything asked from the app.
`lento-library batch-details [--which all]` runs it from a terminal.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Callable

from lento_library import filelog
from lento_library import check_details as cd
from lento_library.library import REQUESTS, Library, is_piece_name

STATE_FILE = "details-batch.json"
PROGRESS = "_details_batch.json"
REQ_PREFIX = "details_batch__"
NEEDED = ("composer", "year", "genre", "instrumentation")  # a piece missing any of these is "missing details"
WHICH = ("missing", "all")
STEPS = {"start", "stop", "resume", "clear"}
BUDGET = 20.0  # seconds of looking up per look, like the background check


def _empty() -> dict:
    return {"format": "lento-details-batch", "version": 1, "state": "none", "todo": [], "results": {}}


def read_state(lib: Library) -> dict:
    try:
        data = json.loads((lib.root / STATE_FILE).read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("results"), dict) and isinstance(data.get("todo"), list):
            return data
    except (OSError, ValueError):
        pass
    return _empty()


def progress_of(data: dict) -> dict:
    """The few numbers the app shows while a batch runs."""
    results = data.get("results", {})
    found = [r for r in results.values() if r.get("found")]
    return {
        "format": "lento-details-batch-progress", "version": 1, "at": cd._now(),
        "state": data.get("state", "none"), "which": data.get("which", "missing"), "asked": data.get("asked", ""),
        "finished": data.get("finished", ""), "total": int(data.get("total", 0)), "done": len(results),
        "left": len(data.get("todo", [])), "found": len(found), "new": sum(1 for r in found if not r.get("same")),
        "message": data.get("message", ""),
    }


def _atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)  # Drive never syncs half of it
    filelog.wrote(path, "batch import data: what the online lookup found")


def write_state(lib: Library, data: dict) -> None:
    data["at"] = cd._now()
    _atomic(lib.root / STATE_FILE, json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")
    _atomic(lib.root / REQUESTS / PROGRESS, json.dumps(progress_of(data), ensure_ascii=False, indent=1) + "\n")


def _by_id(lib: Library) -> dict[str, list[dict[str, str]]]:
    out: dict[str, list[dict[str, str]]] = {}
    for r in lib.catalog():
        out.setdefault(r["piece_id"], []).append(r)
    return out


def details_now(rows: list[dict[str, str]]) -> dict[str, str]:
    return {f: next((r.get(f, "") for r in rows if r.get(f)), "") for f in cd.FIELDS}


def lacks_details(rows: list[dict[str, str]]) -> bool:
    now = details_now(rows)
    return any(not now.get(f, "").strip() for f in NEEDED)


def pieces_for(lib: Library, which: str) -> list[str]:
    """The pieces a batch looks up, in folder order: every piece, or only those missing details. Exercises and
    excerpts are left out, as in the background check."""
    by_id = _by_id(lib)
    out = []
    for folder in lib.folders():
        pid = folder.name
        if not is_piece_name(pid) or pid.split("_")[0] in cd.SKIP_PREFIXES:
            continue
        if which == "all" or lacks_details(by_id.get(pid, [])):
            out.append(pid)
    return out


def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_request(lib: Library, req: dict) -> str:
    """Starts a batch (dropping the last one's results), stops, resumes or clears it. Returns what was done."""
    step = str(req.get("step") or "")
    if step not in STEPS:
        return f"unknown step '{step}'"
    data = read_state(lib)
    if step == "start":
        which = str(req.get("which") or "missing")
        which = which if which in WHICH else "missing"
        todo = pieces_for(lib, which)
        data = {**_empty(), "state": "running" if todo else "done", "which": which, "asked": cd._now(),
                "id": str(req.get("id") or ""), "todo": todo, "total": len(todo),
                "message": "" if todo else "No pieces to look up."}
        if not todo:
            data["finished"] = cd._now()
    elif step == "stop":
        if data.get("state") == "running":
            data["state"] = "stopped"
    elif step == "resume":
        if data.get("state") == "stopped":
            data["state"] = "running" if data["todo"] else "done"
    elif step == "clear":
        data = _empty()
    write_state(lib, data)
    return f"{step}: {data.get('total', 0)} piece(s)" if step == "start" else step


def handle_requests(lib: Library) -> list[str]:
    done = []
    for path in requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        try:
            done.append(handle_request(lib, req if isinstance(req, dict) else {}))
        except Exception as e:  # a request must never stop the watcher
            done.append(f"failed: {e}")
        try:
            path.unlink()
        except OSError:
            pass
    return done


def wanted(lib: Library) -> bool:
    try:
        return (lib.root / STATE_FILE).is_file() and read_state(lib).get("state") == "running"
    except OSError:
        return False


def run(lib: Library, sites: cd.Sites | None = None, budget_s: float | None = BUDGET,
        stop: Callable[[], bool] | None = None, on_piece: Callable[[int, int, str], None] | None = None) -> dict[str, int]:
    """Looks up the batch's next pieces until `budget_s` seconds have passed (one piece always finishes) or `stop()`
    says so, saving what it found. Returns counts: looked (asked online), reused (from the background check), found,
    left, failed (no connection: tried again on the next look)."""
    data = read_state(lib)
    out = {"looked": 0, "reused": 0, "found": 0, "left": len(data["todo"]), "failed": 0}
    if data.get("state") != "running":
        return out
    by_id = _by_id(lib)
    checked = cd.read_checks(lib)["pieces"]
    sites = sites or cd.Sites()
    known = None
    started = last_save = time.monotonic()
    total = int(data.get("total", 0)) or len(data["todo"])
    todo: list[str] = data["todo"]
    while todo:
        if (stop and stop()) or (out["looked"] and budget_s is not None and time.monotonic() - started >= budget_s):
            break
        pid = todo[0]
        if not (lib.pieces / pid).is_dir():  # deleted or renamed since the batch started
            todo.pop(0)
            continue
        rows = by_id.get(pid, [])
        entry = checked.get(pid)
        if entry is not None and "at" in entry:
            out["reused"] += 1
        else:
            if on_piece:
                on_piece(total - len(todo) + 1, total, pid)
            known = known if known is not None else cd._known(lib)
            try:
                entry = cd.look_up(pid, details_now(rows), sites, known)
            except Exception as e:  # offline, or IMSLP down: carry on later
                out["failed"] += 1
                data["message"] = f"Couldn't reach IMSLP ({e}). Trying again soon."
                print(f"batch details: {e}", flush=True)
                break
            out["looked"] += 1
            data["message"] = ""
        todo.pop(0)
        data["results"][pid] = entry
        if entry.get("found"):
            out["found"] += 1
        if time.monotonic() - last_save > 60:  # a long run from the terminal keeps its progress
            write_state(lib, data)
            last_save = time.monotonic()
    out["left"] = len(todo)
    if not todo:
        data["state"] = "done"
        data["finished"] = cd._now()
    write_state(lib, data)
    return out
