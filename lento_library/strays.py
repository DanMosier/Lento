"""Stray pieces: homr's learning copies that Import filed into the library by mistake, and their cleanup.

Before PR #128 the Import new PDFs plan (organize.scan) read the corrections/ folder too, so the copies the learn job
keeps there (corrections/<piece>/<stem>.reading.musicxml and .corrected.musicxml, see lento_library/corrections.py)
were listed as new pieces and, once a plan was applied, filed into pieces/ as "... score reading" and "... score
corrected". The learn job then made learning copies of some of those, which were filed again ("... score reading
score reading"). organize-log.csv knows every one of them: batch "corrections", source under corrections/.

    plan    (the default) lists what the cleanup would move, in requests/_strays.json and, to read in Drive,
            requests/stray-pieces-plan.csv. Nothing moves.
    apply   moves what the last plan listed, and only that, to "Deleted (recoverable)", the same place (and the same
            way) as a delete in the app: whole stray piece folders, or the stray files in a piece that has real files
            too. The learning records made from the strays go to "Deleted (recoverable)/corrections/", so homr doesn't
            learn the same score twice. Their organize-log.csv rows are marked "stray removed".
    undo    puts back everything the last apply moved.

The real learning copies in corrections/ are never touched: only records whose piece or score is itself a stray.
The app asks for a step with requests/strays__<id>.json {"step": "plan" | "apply" | "undo"}; the PC watcher makes
the plan by itself the first time it runs this code.
"""

from __future__ import annotations

import csv
import datetime
import json
import shutil
from pathlib import Path

from lento_library import originals
from lento_library.library import CORRECTIONS, REQUESTS, Library

ORGANIZE_LOG = "organize-log.csv"  # organize.LOG (not imported: organize imports a lot)
BATCH = CORRECTIONS  # the organize batch the strays were filed with: their top folder
REQ_PREFIX = "strays__"
RESULTS = "_strays.json"
PLAN_CSV = "stray-pieces-plan.csv"
APPLIED = "_strays-applied.json"  # what the last apply moved, for undo
REMOVED = "stray removed"  # organize-log.csv "moved" once cleaned up
SCORE_EXT = {".pdf", ".musicxml", ".mxl", ".xml", ".mscz"}
STEPS = {"plan", "apply", "undo"}
KEEP_ANSWERS = 20


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def _read_log(lib: Library) -> list[dict[str, str]]:
    path = lib.root / ORGANIZE_LOG
    if not path.is_file():
        return []
    with path.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def _write_log(lib: Library, rows: list[dict[str, str]]) -> None:
    path = lib.root / ORGANIZE_LOG
    tmp = path.with_suffix(".csv.tmp")
    with tmp.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["batch", "source", "dest", "moved"], extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    tmp.replace(path)


def _is_stray_row(r: dict[str, str]) -> bool:
    return r.get("moved") == "yes" and r.get("source", "").startswith(f"{CORRECTIONS}/") and r.get("dest", "").startswith("pieces/")


def _stem(name: str) -> str:
    return name.rsplit(".", 1)[0].lower()


def _belongs(name: str, stems: set[str]) -> bool:
    """A file made from one of these scores: same stem, then a dot (x.musicxml, x.pdf, x.musicxml.review.json...)."""
    n = name.lower()
    return any(n.startswith(s + ".") for s in stems)


def plan(lib: Library) -> list[dict]:
    """What the cleanup would move, by piece. Each entry: {"kind": "piece" | "files" | "records", "piece", "files":
    [names], "from": [sources in corrections/], "note"}. Reads only organize-log.csv and the folders it names."""
    by_piece: dict[str, list[dict[str, str]]] = {}
    for r in _read_log(lib):
        if not _is_stray_row(r):
            continue
        parts = r["dest"].split("/")
        if len(parts) != 3 or not (lib.root / r["dest"]).is_file():
            continue  # moved or deleted since
        by_piece.setdefault(parts[1], []).append(r)
    out: list[dict] = []
    stray_stems: dict[str, set[str]] = {}
    for pid in sorted(by_piece):
        rows = by_piece[pid]
        folder = lib.pieces / pid
        stems = {_stem(Path(r["dest"]).name) for r in rows}
        stray_stems[pid] = stems
        files = sorted(p.name for p in folder.iterdir() if p.is_file())

        def made_from_stray(n: str, folder: Path = folder, stems: set[str] = stems) -> bool:
            """A PDF beside a stray is the stray's only if the PC made it from it (.rendered.json)."""
            return _belongs(n, stems) and (Path(n).suffix.lower() != ".pdf" or (folder / f"{Path(n).stem}.rendered.json").is_file())

        real = [n for n in files if Path(n).suffix.lower() in SCORE_EXT and not made_from_stray(n)]
        sources = sorted(r["source"] for r in rows)
        if not real:
            out.append({"kind": "piece", "piece": pid, "files": files, "from": sources, "note": "the whole piece is a stray",
                        "unsuffixed": _unsuffixed(pid, files)})
            continue
        mine = sorted(n for n in files if _belongs(n, stems) and (made_from_stray(n) or Path(n).suffix.lower() != ".pdf"))
        notes = [f"{n} is a real PDF and stays" for n in real if _belongs(n, stems)]  # the stray MusicXML sat beside it
        out.append({"kind": "files", "piece": pid, "files": mine, "from": sources,
                    "note": "; ".join([(f"the piece has real files too ({', '.join(real[:3])}{'...' if len(real) > 3 else ''}): "
                                        "only the stray files go"), *notes]),
                    "unsuffixed": _unsuffixed(pid, mine)})
    # learning records made from the strays: corrections/<stray piece>/ whole, or a stray score's records
    cdir = lib.root / CORRECTIONS
    whole = {e["piece"] for e in out if e["kind"] == "piece"}
    for pid in sorted(stray_stems):
        d = cdir / pid
        if not d.is_dir():
            continue
        names = sorted(p.name for p in d.iterdir() if p.is_file() and (pid in whole or _belongs(p.name, stray_stems[pid])))
        if names:
            out.append({"kind": "records", "piece": pid, "files": names, "from": [],
                        "note": "homr's learning records of a stray, so it doesn't learn the same score twice",
                        "unsuffixed": False})
    return out


def _unsuffixed(pid: str, names: list[str]) -> bool:
    """A stray whose piece and file names don't say "reading" or "corrected": easy to miss, so flagged on its own."""
    return not any(w in x.lower() for x in [pid, *names] for w in ("reading", "corrected"))


def _counts(entries: list[dict]) -> dict:
    return {"pieces": sum(e["kind"] == "piece" for e in entries), "partly": sum(e["kind"] == "files" for e in entries),
            "records": sum(e["kind"] == "records" for e in entries),
            "unsuffixed": sum(bool(e.get("unsuffixed")) for e in entries),
            "files": sum(len(e["files"]) for e in entries)}


def _read_results(lib: Library) -> dict:
    try:
        data = json.loads((lib.root / REQUESTS / RESULTS).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    tmp.replace(path)


def write_plan(lib: Library) -> dict:
    """Makes the plan and saves it: requests/_strays.json for the app, requests/stray-pieces-plan.csv to read."""
    entries = plan(lib)
    data = _read_results(lib)
    data.update({"format": "lento-strays", "version": 1, "planned_at": _now(), "plan": entries, "counts": _counts(entries)})
    _write_json(lib.root / REQUESTS / RESULTS, data)
    path = lib.root / REQUESTS / PLAN_CSV
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["what", "check", "piece", "file", "came from", "note"])
        for e in sorted(entries, key=lambda e: not e.get("unsuffixed")):  # the easy-to-miss ones first
            what = {"piece": "whole piece", "files": "stray files only", "records": "learning record"}[e["kind"]]
            for i, name in enumerate(e["files"]):
                flag = "no reading/corrected in the name" if e.get("unsuffixed") else ""
                w.writerow([what, flag, e["piece"], name, "; ".join(e["from"]) if i == 0 else "", e["note"] if i == 0 else ""])
    return data


def ensure_plan(lib: Library) -> dict | None:
    """The first time the watcher runs this code: the plan, without being asked. None when there is one already."""
    if "planned_at" in _read_results(lib):
        return None
    return write_plan(lib)


def _move_records(lib: Library, pid: str, names: list[str]) -> list[str]:
    src = lib.root / CORRECTIONS / pid
    dest = lib.root / originals.DELETED / CORRECTIONS / pid
    dest.mkdir(parents=True, exist_ok=True)
    moved = []
    for n in names:
        if (src / n).is_file() and not (dest / n).exists():
            shutil.move(str(src / n), str(dest / n))
            moved.append(n)
    if src.is_dir() and not any(src.iterdir()):
        src.rmdir()
    return moved


def apply(lib: Library) -> dict:
    """Moves what the saved plan lists (and is still there) to "Deleted (recoverable)". Anything new since the plan
    stays, so what moves is what was looked at. Doesn't write library.json: the caller does, once."""
    saved = _read_results(lib).get("plan")
    if not isinstance(saved, list):
        return {"ok": False, "message": "no plan yet: make the plan first and look at it", "moved": []}
    now = {(e["kind"], e["piece"]): e for e in plan(lib)}
    done: list[dict] = []
    moved: list[str] = []
    problems: list[str] = []
    for e in saved:
        cur = now.get((e.get("kind"), e.get("piece")))
        if not cur:
            continue  # gone since the plan
        pid = e["piece"]
        names = [n for n in e.get("files", []) if n in cur["files"]]
        if e["kind"] == "records":
            got = _move_records(lib, pid, names)
            if got:
                done.append({"kind": "records", "piece": pid, "files": got})
                moved += [f"{CORRECTIONS}/{pid}/{n}" for n in got]
            continue
        if e["kind"] == "piece":
            if cur["kind"] != "piece":
                problems.append(f"{pid}: has real files now, left alone")
                continue
            res = originals.move(lib, pid, originals.WHOLE, originals.DELETED)
            if res.get("ok") and res.get("moved"):
                done.append({"kind": "piece", "piece": pid, "files": names})
                moved += res["moved"]
            elif not res.get("ok"):
                problems.append(res.get("message", pid))
            continue
        # stray files in a real piece: each score with the files made from it
        got: list[str] = []
        for n in names:
            if not (lib.pieces / pid / n).is_file() or Path(n).suffix.lower() not in SCORE_EXT:
                continue  # went with its score already, or a companion (moves with its score)
            res = originals.move(lib, pid, n, originals.DELETED)
            if res.get("ok") and res.get("moved"):
                got.append(n)
                moved += res["moved"]
            elif not res.get("ok"):
                problems.append(res.get("message", f"{pid}/{n}"))
        for n in names:  # what's left of them (a quality report beside a MusicXML that kept its real PDF)
            if (lib.pieces / pid / n).is_file():
                res = originals.move(lib, pid, n, originals.DELETED)
                if res.get("ok") and res.get("moved"):
                    got.append(n)
                    moved += res["moved"]
        if got:
            done.append({"kind": "files", "piece": pid, "files": got})
    # their organize-log.csv rows, so organize undo never brings them back
    gone = set(moved)
    log = _read_log(lib)
    marked = []
    for r in log:
        if _is_stray_row(r) and r["dest"] in gone:
            r["moved"] = REMOVED
            marked.append(r["dest"])
    if marked:
        _write_log(lib, log)
    _write_json(lib.root / REQUESTS / APPLIED, {"at": _now(), "done": done, "log_rows": marked})
    data = _read_results(lib)
    data.update({"applied_at": _now(), "applied": _counts(done)})
    _write_json(lib.root / REQUESTS / RESULTS, data)
    msg = f"moved {len(moved)} file(s) to {originals.DELETED}: {_counts(done)['pieces']} stray pieces, " \
          f"{_counts(done)['partly']} pieces with stray files, {_counts(done)['records']} learning record folders"
    if problems:
        msg += "; left alone: " + "; ".join(problems)
    return {"ok": not problems, "message": msg, "moved": moved}


def undo(lib: Library) -> dict:
    """Puts back what the last apply moved."""
    path = lib.root / REQUESTS / APPLIED
    try:
        last = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"ok": False, "message": "nothing to undo", "moved": []}
    back: list[str] = []
    problems: list[str] = []
    for e in reversed(last.get("done", [])):
        pid = e["piece"]
        if e["kind"] == "records":
            src = lib.root / originals.DELETED / CORRECTIONS / pid
            home = lib.root / CORRECTIONS / pid
            home.mkdir(parents=True, exist_ok=True)
            for n in e["files"]:
                if (src / n).is_file() and not (home / n).exists():
                    shutil.move(str(src / n), str(home / n))
                    back.append(f"{CORRECTIONS}/{pid}/{n}")
            if src.is_dir() and not any(src.iterdir()):
                src.rmdir()
            continue
        for n in reversed(e["files"]) if e["kind"] == "files" else [originals.WHOLE]:
            res = originals.put_back(lib, pid, n, originals.DELETED)
            back += res.get("moved", [])
            if not res.get("ok"):
                problems.append(res.get("message", pid))
    rows = set(last.get("log_rows", []))
    if rows:
        log = _read_log(lib)
        for r in log:
            if r.get("moved") == REMOVED and r.get("dest") in rows:
                r["moved"] = "yes"
        _write_log(lib, log)
    path.unlink(missing_ok=True)
    data = _read_results(lib)
    data.pop("applied_at", None)
    data.pop("applied", None)
    _write_json(lib.root / REQUESTS / RESULTS, data)
    msg = f"put back {len(back)} file(s)"
    if problems:
        msg += "; " + "; ".join(problems)
    return {"ok": not problems, "message": msg, "moved": back}


def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_requests(lib: Library) -> list[dict]:
    """Does each strays__<id>.json, oldest first, deleting it once done; answers go to _strays.json "recent"."""
    results = []
    for path in requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        req = req if isinstance(req, dict) else {}
        step = req.get("step", "plan")
        rid = str(req.get("id") or path.stem.removeprefix(REQ_PREFIX))
        try:
            if step not in STEPS:
                res = {"ok": False, "message": f"unknown step '{step}'", "moved": []}
            elif step == "plan":
                c = write_plan(lib)["counts"]
                res = {"ok": True, "message": f"plan: {c['pieces']} stray pieces, {c['partly']} pieces with stray files, "
                       f"{c['records']} learning record folders ({c['files']} files); nothing moved", "moved": []}
            else:
                res = apply(lib) if step == "apply" else undo(lib)
        except Exception as e:  # a request must never stop the watcher
            res = {"ok": False, "message": f"failed: {e}", "moved": []}
        try:
            path.unlink()
        except OSError:
            pass
        res = {"id": rid, "at": _now(), "step": step, **res}
        data = _read_results(lib)
        data["recent"] = [*data.get("recent", []), {k: v for k, v in res.items() if k != "moved"} | {"files": len(res["moved"])}][-KEEP_ANSWERS:]
        _write_json(lib.root / REQUESTS / RESULTS, data)
        results.append(res)
    return results
