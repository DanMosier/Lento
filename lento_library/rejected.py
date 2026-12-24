"""Rejected MusicXML: a score rejected in Import › Convert › Review goes to "Deleted (recoverable)" by itself.

A rejected MusicXML is one with a Review verdict {"status": "rejected"} beside it (<stem>.review.json, written by
the app, see app/src/convert/verdict.ts). The PC watcher moves each one, with the files that describe it (its
fixes, earlier copies, quality report, verdict and source record: originals.musicxml_files), into
"Deleted (recoverable)/<piece_id>/", the same place and the same way as Library › piece › Edit's "Delete MusicXML".
Nothing is erased, and the PDF stays where it is, so the piece can be converted again. Only a PDF that Lento made from
that MusicXML goes with it: there is nothing in it to convert.

Never moved:
    - a scanned PDF, or its own records (x.import.json, x.crop.json);
    - anything outside pieces/ (corrections/, "Originals (pre-split)", "Deleted (recoverable)", _cleaned/...);
    - a MusicXML exported from a MuseScore file beside it (the export would come straight back; it is listed instead);
    - a MusicXML rejected less than GRACE ago, or one with a convert request waiting (Reconvert in the Review tab
      sets it aside itself, and a rejection is often followed by Reconvert straight away).

    lento-library rejected            lists what would move (requests/rejected-musicxml-plan.csv). Nothing moves.
    lento-library rejected --apply    moves it now.
    lento-library rejected --undo     puts back everything this cleanup moved. What was put back stays: it isn't
                                      moved again until it is rejected again (a new verdict).

The watcher runs the move every SWEEP_EVERY seconds. Every move is listed in requests/rejected-musicxml-moved.csv
(and in "Deleted (recoverable)/moved.csv", which `--undo` and the app's undelete read).
"""

from __future__ import annotations

import csv
import datetime
import json
from pathlib import Path

from lento_library import originals
from lento_library.library import REQUESTS, Library, review_status

GRACE = 3600  # seconds after the rejection before the MusicXML moves
SWEEP_EVERY = 600  # seconds between the watcher's looks
PLAN_CSV = "rejected-musicxml-plan.csv"
MOVED_CSV = "rejected-musicxml-moved.csv"
PLAN_COLUMNS = ["piece_id", "musicxml", "action", "files", "pdf_stays", "note", "rejected_at"]
MOVED_COLUMNS = ["at", "piece_id", "musicxml", "files", "undone"]
MUSESCORE = (".mscz", ".mscx")
KEEP = "_rejected-keep.json"  # in requests/: {"<piece_id>/<musicxml>": "<rejected_at>"} put back by --undo, left alone


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _rejected_at(review: Path) -> datetime.datetime | None:
    """When the verdict was saved: its "at", else the file's time."""
    try:
        at = json.loads(review.read_text(encoding="utf-8")).get("at")
        if isinstance(at, str):
            t = datetime.datetime.fromisoformat(at.replace("Z", "+00:00"))
            return t if t.tzinfo else t.replace(tzinfo=datetime.timezone.utc)
    except (OSError, ValueError, AttributeError):
        pass
    try:
        return datetime.datetime.fromtimestamp(review.stat().st_mtime, datetime.timezone.utc)
    except OSError:
        return None


def plan(lib: Library, now: datetime.datetime | None = None, grace: float = GRACE) -> list[dict]:
    """Every rejected MusicXML in pieces/, with what would happen to it. Each entry: {"piece_id", "musicxml",
    "action": "move" | "wait" | "skip", "files": [names], "pdf_stays": name or "", "note", "rejected_at"}."""
    now = now or _now()
    waiting = set(lib.requests())
    keep = _read_keep(lib)
    out: list[dict] = []
    if not lib.pieces.is_dir():
        return out
    for folder in sorted(p for p in lib.pieces.iterdir() if p.is_dir()):
        for review in sorted(folder.glob(f"*{originals.XML_SIDECARS[1]}")):
            if review_status(review) != "rejected":
                continue
            stem = review.name[: -len(originals.XML_SIDECARS[1])]
            xmls = [folder / f"{stem}{e}" for e in originals.XML_EXT if (folder / f"{stem}{e}").is_file()]
            if not xmls:
                continue  # a verdict left over with no score: nothing to move
            at = _rejected_at(review)
            pdf = folder / f"{stem}.pdf"
            base = {"piece_id": folder.name, "pdf_stays": pdf.name if pdf.is_file() else "",
                    "rejected_at": at.isoformat(timespec="seconds") if at else ""}
            notes = []
            if not pdf.is_file() and not any(p.suffix.lower() == ".pdf" for p in folder.iterdir()):
                notes.append("no PDF in this piece: the piece leaves the library with it")
            for i, xml in enumerate(xmls):
                files = [p.name for p in originals.musicxml_files(xml)] if i == len(xmls) - 1 else \
                    [p.name for p in originals.own_files(xml)]
                entry = {**base, "musicxml": xml.name, "files": files, "action": "move", "note": "; ".join(notes)}
                if pdf.name in files:
                    entry.update(pdf_stays="", note="the PDF was made from this MusicXML and goes with it")
                if keep.get(f"{folder.name}/{xml.name}") == base["rejected_at"]:
                    entry.update(action="skip", note="put back by undo; stays until it is rejected again")
                elif any((folder / f"{stem}{e}").is_file() for e in MUSESCORE):
                    entry.update(action="skip", note="exported from the MuseScore file beside it, which would export it again")
                elif stem in waiting:
                    entry.update(action="wait", note="a conversion is waiting for this PDF")
                elif at and (now - at).total_seconds() < grace:
                    entry.update(action="wait", note=f"rejected less than {int(grace // 60)} minutes ago")
                out.append(entry)
    return out


def _read_keep(lib: Library) -> dict[str, str]:
    try:
        data = json.loads((lib.root / REQUESTS / KEEP).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(v, str)} if isinstance(data, dict) else {}


def _write_csv(path: Path, columns: list[str], rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".csv.tmp")
    with tmp.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({**r, "files": ";".join(r["files"]) if isinstance(r.get("files"), list) else r.get("files", "")})
    tmp.replace(path)


def _read_csv(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        return []
    with path.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def write_plan(lib: Library, now: datetime.datetime | None = None) -> list[dict]:
    """The dry run: writes requests/rejected-musicxml-plan.csv. Nothing moves."""
    entries = plan(lib, now)
    _write_csv(lib.root / REQUESTS / PLAN_CSV, PLAN_COLUMNS, entries)
    return entries


def apply(lib: Library, now: datetime.datetime | None = None, grace: float = GRACE) -> dict:
    """Moves every rejected MusicXML the plan says to move. Returns {"ok", "message", "moved": [paths], "problems"}."""
    moved, problems, log = [], [], _read_csv(lib.root / REQUESTS / MOVED_CSV)
    stamp = (now or _now()).isoformat(timespec="seconds")
    for e in plan(lib, now, grace):
        if e["action"] != "move":
            continue
        res = originals.move(lib, e["piece_id"], e["musicxml"], originals.DELETED)
        if res["ok"] and res["moved"]:
            moved += res["moved"]
            log.append({"at": stamp, "piece_id": e["piece_id"], "musicxml": e["musicxml"],
                        "files": ";".join(Path(m).name for m in res["moved"]), "undone": ""})
        elif not res["ok"]:
            problems.append(res["message"])
    if moved:
        _write_csv(lib.root / REQUESTS / MOVED_CSV, MOVED_COLUMNS, log)
    n = sum(1 for r in log if r["at"] == stamp)
    msg = f"moved {n} rejected MusicXML ({len(moved)} files) to {originals.DELETED}" if n else "no rejected MusicXML to move"
    if problems:
        msg += f"; {len(problems)} couldn't be moved"
    return {"ok": not problems, "message": msg, "moved": moved, "problems": problems}


def undo(lib: Library) -> dict:
    """Puts back every MusicXML this cleanup moved (newest first) that is still in Deleted (recoverable)."""
    path = lib.root / REQUESTS / MOVED_CSV
    log = _read_csv(path)
    back, problems = [], []
    keep = _read_keep(lib)
    for r in reversed(log):
        if r.get("undone"):
            continue
        res = originals.put_back(lib, r["piece_id"], r["musicxml"], originals.DELETED)
        if res["ok"]:
            back += res["moved"]
            r["undone"] = _now().isoformat(timespec="seconds")
            review = lib.pieces / r["piece_id"] / f"{r['musicxml'].rsplit('.', 1)[0]}{originals.XML_SIDECARS[1]}"
            at = _rejected_at(review) if review.is_file() else None
            keep[f"{r['piece_id']}/{r['musicxml']}"] = at.isoformat(timespec="seconds") if at else ""
        else:
            problems.append(res["message"])
    if log:
        _write_csv(path, MOVED_COLUMNS, log)
    if back:
        (lib.root / REQUESTS / KEEP).write_text(json.dumps(keep, indent=1, sort_keys=True), encoding="utf-8")
    msg = f"put back {len(back)} file(s)"
    if problems:
        msg += "; " + "; ".join(problems[:5]) + (f" (+{len(problems) - 5} more)" if len(problems) > 5 else "")
    return {"ok": not problems, "message": msg, "moved": back}
