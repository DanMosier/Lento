"""What homr gets wrong in Daniel's scores, learned from his corrections, kept in the library's corrections/ folder.

Every time a homr reading is corrected (a fix saved in the app's Review window, an edit in MuseScore, a better
reading from Soundslice) or approved as it is, the corrected score is ground truth for that PDF. The PC watcher
compares it with homr's own reading (lento_convertpdf/score_diff.py) and keeps a record:

    corrections/
      <piece_id>/<score stem>.json                 what changed, bar by bar, with the page and line of each change
      <piece_id>/<score stem>.reading.musicxml     homr's reading, as it was before the correction
      <piece_id>/<score stem>.corrected.musicxml   the corrected score (kept even if the score is converted again)
      summary.json, summary.md                     the mistakes homr makes most, across the library
      rules.json                                   which automatic fixes are on (lento_convertpdf/learned_fixes.py)
      overrides.json                               optional: {"<rule id>": true|false} to force a fix on or off

The records are what a retrained homr learns from (lento_convertpdf/homr_training.py), so they are never deleted
here. The folder lives in the library on Google Drive, never in the public repository: the scores are Daniel's.

Rules: the built-in fixes stay on unless Daniel undoes one in two scores or more, and in at least a quarter of the
scores it was used in. A clef mistake not built in (say a bassoon's tenor clef read as alto) is turned on once he
has corrected it the same way in three scores, provided no corrected score of that instrument really uses that clef.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import os
import shutil
import time
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable

from lento_convertpdf.musicxml_parser import _read_musicxml_root

from lento_library.library import (
    CORRECTIONS,
    ENGINE_SOFTWARE,
    KINDS,
    MUSESCORE,
    ORIGINAL_SUFFIX,
    REVIEW_SUFFIX,
    SOURCE_SUFFIX,
    Library,
    read_source,
    review_status,
)

FOLDER = CORRECTIONS
RULES = "rules.json"
OVERRIDES = "overrides.json"
SUMMARY_JSON = "summary.json"
SUMMARY_MD = "summary.md"
RECORD_VERSION = 1
BUDGET = 20.0  # seconds of work per look, like the watcher's other background jobs
TRAIN_FROM = 300  # corrected staves after which retraining homr is worth a try (docs/homr-learning.md)
REVERTS_OFF = 2  # a fix undone in this many scores (and a quarter of those it was used in) is turned off
LEARN_AFTER = 3  # a clef mistake corrected the same way in this many scores becomes a fix


def folder(lib: Library) -> Path:
    return lib.root / FOLDER


def _stamp(*paths: Path) -> list[list[int]]:
    out = []
    for p in paths:
        try:
            st = p.stat()
            out.append([st.st_size, st.st_mtime_ns])
        except OSError:
            out.append([0, 0])
    return out


def _software(path: Path) -> str:
    try:
        with path.open("rb") as f:
            head = f.read(4096).decode("utf-8", "replace").lower()
    except OSError:
        return ""
    return next((engine for key, engine in ENGINE_SOFTWARE.items() if key in head), "")


def _quality(xml: Path) -> dict[str, Any]:
    try:
        data = json.loads(xml.with_name(f"{xml.stem}.quality.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def review_file(xml: Path) -> Path:
    """The Review verdict of a score: <stem>.review.json, the name the app writes (app/src/convert/verdict.ts) and the
    library index reads. An older <name>.review.json is still read when it is the only one."""
    path = xml.with_name(f"{xml.stem}{REVIEW_SUFFIX}")
    old = xml.with_name(xml.name + REVIEW_SUFFIX)
    return old if not path.is_file() and old.is_file() else path


def what_corrected(xml: Path) -> tuple[Path, str] | None:
    """The engine's reading of a score and how it was corrected, or None when there is nothing to learn from yet.

    - a fix from the app, a MuseScore edit or a Soundslice reading kept the engine's version as <score>.orig;
    - a score approved in Review as it was is its own reading, and every bar of it was right.
    """
    orig = xml.with_name(xml.name + ORIGINAL_SUFFIX)
    status = review_status(review_file(xml))
    if orig.is_file():
        if any(xml.with_suffix(ext).is_file() for ext in MUSESCORE):
            return orig, "musescore"
        by = read_source(xml.with_name(f"{xml.stem}{SOURCE_SUFFIX}")).get("by", "")
        return orig, "soundslice" if by == "soundslice" else "app"
    if status == "approved":
        src = read_source(xml.with_name(f"{xml.stem}{SOURCE_SUFFIX}"))
        if src.get("by") in ("lento", "flat") or (not src and _software(xml)):
            return xml, "approved"
    return None


def candidates(lib: Library) -> list[Path]:
    out = []
    for f in lib.folders():
        try:
            files = sorted(f.iterdir())
        except OSError:
            continue
        out += [p for p in files if p.is_file() and KINDS.get(p.suffix.lower()) == "musicxml" and what_corrected(p)]
    return out


def record_path(lib: Library, xml: Path) -> Path:
    return folder(lib) / xml.parent.name / f"{xml.stem}.json"


def _families(xml: Path) -> dict[str, list[str]]:
    """Each instrument family in a (corrected) score and the clefs it really uses: evidence that a clef is right."""
    from lento_convertpdf.score_diff import _family

    out: dict[str, set[str]] = defaultdict(set)
    try:
        root = _read_musicxml_root(xml)
    except (OSError, ValueError, zipfile.BadZipFile, ET.ParseError):
        return {}
    names = {sp.get("id"): (sp.findtext("part-name") or "").strip() for sp in root.iter("score-part")}
    for part in root.findall("part"):
        fam = _family(names.get(part.get("id"), ""))
        if not fam:
            continue
        for clef in part.iter("clef"):
            out[fam].add(f"{(clef.findtext('sign') or '').strip()}{(clef.findtext('line') or '').strip()}")
    return {k: sorted(v) for k, v in out.items()}


def _reverted(fixes: list[dict[str, Any]], changes: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
    """Which automatic fixes the correction undid, and which it kept."""
    undone, kept = [], []
    for fix in fixes:
        rule = str(fix.get("rule", ""))
        bars = fix.get("bars") or []
        if rule.startswith("clef:") and len(bars) == 2:
            _, _, swap = rule.split(":", 2)
            frm, _, to = swap.partition(">")
            hit = any(c["kind"] == "clef" and c.get("was") == to and c.get("now") == frm and bars[0] <= c["bar"] <= bars[1]
                      for c in changes)
        elif rule == "merge_bars":
            hit = any(c["kind"] == "barline_missed" and c["bar"] in bars for c in changes)
        else:
            continue
        (undone if hit else kept).append(rule)
    return undone, kept


def _systems(xml: Path) -> int:
    """Lines of music (systems) times parts: about how many staff pictures the score gives for training."""
    try:
        root = _read_musicxml_root(xml)
    except (OSError, ValueError, zipfile.BadZipFile, ET.ParseError):
        return 0
    first = root.find("part")
    if first is None:
        return 0
    lines = 1 + sum(1 for pr in first.iter("print") if pr.get("new-system") == "yes" or pr.get("new-page") == "yes")
    return lines * len(root.findall("part"))


def _copy(src: Path, dest: Path) -> None:
    """Copy a score; a zipped .mxl is saved unzipped, so every kept copy is plain MusicXML."""
    tmp = dest.with_name(dest.name + ".part")
    if src.suffix.lower() == ".mxl" or zipfile.is_zipfile(src):
        tmp.write_bytes(ET.tostring(_read_musicxml_root(src), encoding="utf-8", xml_declaration=True))
    else:
        shutil.copyfile(src, tmp)
    os.replace(tmp, dest)


def _same(a: Path, b: Path) -> bool:
    try:
        return a.stat().st_size == b.stat().st_size and hashlib.sha1(a.read_bytes()).digest() == hashlib.sha1(b.read_bytes()).digest()
    except OSError:
        return False


def build_record(lib: Library, xml: Path, force: bool = False) -> dict[str, Any] | None:
    """Compare a corrected or approved score with the engine's reading and save the record. Returns the record,
    or None when it was up to date (or there is nothing to compare)."""
    from lento_convertpdf.score_diff import diff

    found = what_corrected(xml)
    if not found:
        return None
    reading, how = found
    review = review_file(xml)
    stamp = _stamp(xml, reading, review)
    path = record_path(lib, xml)
    if not force and path.is_file():
        try:
            if json.loads(path.read_text(encoding="utf-8")).get("stamp") == stamp:
                return None
        except (OSError, ValueError):
            pass
    quality = _quality(xml)
    d = diff(reading, xml)
    fixes = quality.get("learned_fixes") or []
    undone, kept = _reverted(fixes if isinstance(fixes, list) else [], d.changes)
    pdf = xml.with_suffix(".pdf")
    engine = (read_source(xml.with_name(f"{xml.stem}{SOURCE_SUFFIX}")).get("engine") if how in ("app", "approved") else "") \
        or _software(reading) or ""
    path.parent.mkdir(parents=True, exist_ok=True)
    _copy(xml, path.with_name(f"{xml.stem}.corrected.musicxml"))
    kept_reading = path.with_name(f"{xml.stem}.reading.musicxml")
    if reading != xml and not _same(reading, xml):
        _copy(reading, kept_reading)
    else:
        kept_reading.unlink(missing_ok=True)
    rec = {
        "version": RECORD_VERSION,
        "piece": xml.parent.name,
        "score": f"pieces/{xml.parent.name}/{xml.name}",
        "pdf": f"pieces/{xml.parent.name}/{pdf.name}" if pdf.is_file() else "",
        "engine": engine,
        "how": how,
        "approved": review_status(review) == "approved",
        "updated": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "stamp": stamp,
        "staves": _systems(reading),
        "clefs": _families(xml),
        "learned_fixes": {"undone": undone, "kept": kept},
        "skipped_pages": [p for p in quality.get("problems") or [] if isinstance(p, str) and "had no staves" in p],
        **d.to_dict(),
    }
    tmp = path.with_name(path.name + ".part")
    tmp.write_text(json.dumps(rec, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    return rec


def records(lib: Library) -> list[dict[str, Any]]:
    out = []
    base = folder(lib)
    if not base.is_dir():
        return out
    for piece in sorted(p for p in base.iterdir() if p.is_dir()):
        for f in sorted(piece.glob("*.json")):
            try:
                rec = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(rec, dict) and rec.get("version") == RECORD_VERSION:
                rec["_file"] = str(f.relative_to(lib.root)).replace("\\", "/")
                out.append(rec)
    return out


def _overrides(lib: Library) -> dict[str, bool]:
    try:
        data = json.loads((folder(lib) / OVERRIDES).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, bool)} if isinstance(data, dict) else {}


def set_override(lib: Library, rule: str, on: bool | None) -> None:
    """Force a fix on or off (None: back to what the corrections say)."""
    data = _overrides(lib)
    if on is None:
        data.pop(rule, None)
    else:
        data[rule] = on
    folder(lib).mkdir(parents=True, exist_ok=True)
    (folder(lib) / OVERRIDES).write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")


def learn_rules(recs: list[dict[str, Any]], overrides: dict[str, bool] | None = None) -> list[dict[str, Any]]:
    """Which fixes are on, from the records: the built-in ones, unless Daniel keeps undoing them, and clef
    mistakes he has corrected the same way often enough."""
    from lento_convertpdf.learned_fixes import BUILT_IN

    homr = [r for r in recs if r.get("engine") in ("homr", "")]
    used: Counter = Counter()
    undone: Counter = Counter()
    for r in homr:
        lf = r.get("learned_fixes") or {}
        for rule in set(lf.get("undone") or []):
            undone[rule] += 1
            used[rule] += 1
        for rule in set(lf.get("kept") or []):
            used[rule] += 1
    votes: Counter = Counter()  # (family, was, now, shift) -> scores
    really: dict[str, Counter] = defaultdict(Counter)  # family -> clef -> scores where it is really used
    for r in homr:
        seen = set()
        for c in r.get("changes") or []:
            if c.get("kind") == "clef" and c.get("family") and isinstance(c.get("shift"), int):
                seen.add((c["family"], c["was"], c["now"], c["shift"]))
        for key in seen:
            votes[key] += 1
        for fam, clefs in (r.get("clefs") or {}).items():
            for clef in clefs:
                really[fam][clef] += 1

    def state(rule: dict[str, Any], learned: bool) -> dict[str, Any]:
        rid = rule["id"]
        n_used, n_undone = used[rid], undone[rid]
        on = not (n_undone >= REVERTS_OFF and n_undone * 4 >= n_used)
        why = rule.get("why", "")
        if not on:
            why = f"turned off: you undid it in {n_undone} of {n_used} scores"
        if rid in (overrides or {}):
            on = bool((overrides or {})[rid])
            why = f"turned {'on' if on else 'off'} by hand (corrections/{OVERRIDES})"
        return {**rule, "on": on, "built_in": not learned, "used": n_used, "undone": n_undone, "why": why}

    rules = [state(dict(r), False) for r in BUILT_IN]
    known = {r["id"] for r in rules}
    for (fam, was, now, shift), n in votes.most_common():
        rid = f"clef:{fam}:{was}>{now}"
        if rid in known or n < LEARN_AFTER or really[fam][was] > 0:
            continue
        known.add(rid)
        rules.append(state({"id": rid, "kind": "clef", "family": fam, "from": was, "to": now, "shift": shift,
                            "why": f"you corrected this in {n} scores", "votes": n}, True))
    return rules


def summarize(recs: list[dict[str, Any]], rules: list[dict[str, Any]]) -> dict[str, Any]:
    from lento_convertpdf.score_diff import EDITS, KINDS as MISTAKES

    homr = [r for r in recs if r.get("engine") in ("homr", "")]
    counts: Counter = Counter()
    scores_with: Counter = Counter()
    examples: dict[str, list[dict[str, Any]]] = defaultdict(list)
    bars = 0
    for r in homr:
        bars += (r.get("bars") or {}).get("corrected", 0)
        for kind, n in (r.get("counts") or {}).items():
            if kind in MISTAKES:
                counts[kind] += n
                scores_with[kind] += 1
        for c in r.get("changes") or []:
            if c.get("kind") in MISTAKES and len(examples[c["kind"]]) < 5:
                examples[c["kind"]].append({"score": r.get("score"), "bar": c.get("bar"), "page": c.get("page"),
                                            **{k: c[k] for k in ("was", "now", "by", "steps", "bars", "shift") if k in c}})
    mistakes = sum(counts.values())
    trainable = [r for r in homr if r.get("pdf") and (r.get("approved") or r.get("how") == "musescore")]
    return {
        "updated": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "scores": len(homr),
        "corrected": sum(1 for r in homr if r.get("mistakes")),
        "approved_as_read": sum(1 for r in homr if r.get("how") == "approved" and not r.get("mistakes")),
        "bars": bars,
        "mistakes": mistakes,
        "per_100_bars": round(100 * mistakes / bars, 1) if bars else None,
        "top": [{"kind": k, "label": MISTAKES[k], "count": n, "scores": scores_with[k], "examples": examples[k]}
                for k, n in counts.most_common()],
        "edits": {k: sum((r.get("counts") or {}).get(k, 0) for r in homr) for k in EDITS},
        "rules": [{k: r[k] for k in ("id", "on", "built_in", "used", "undone", "why") if k in r} for r in rules],
        "training": {"scores": len(trainable), "staves": sum(r.get("staves", 0) for r in trainable), "worth_from": TRAIN_FROM},
        "other_engines": len(recs) - len(homr),
    }


def summary_text(s: dict[str, Any]) -> str:
    lines = ["# What homr gets wrong in your scores", "",
             f"Updated {s['updated'][:16].replace('T', ' ')} UTC by the PC watcher, from {s['scores']} homr reading(s) "
             f"you corrected or approved ({s['corrected']} corrected, {s['approved_as_read']} right as read).", ""]
    if s["bars"]:
        lines += [f"About {s['per_100_bars']} mistakes per 100 bars ({s['mistakes']} in {s['bars']} bars).", ""]
    if s["top"]:
        lines += ["## Most common mistakes", "", "| Mistake | Times | In scores | For example |", "| --- | --- | --- | --- |"]
        for t in s["top"]:
            ex = t["examples"][0] if t["examples"] else {}
            where = f"{ex.get('score', '').split('/')[-1]} m. {ex.get('bar')}" + (f" (page {ex['page']})" if ex.get("page") else "") if ex else ""
            lines.append(f"| {t['label']} | {t['count']} | {t['scores']} | {where} |")
        lines.append("")
    lines += ["## Automatic fixes", "", "Applied to every new homr reading before you see it.", ""]
    for r in s["rules"]:
        lines.append(f"- **{r['id']}**: {'on' if r['on'] else 'off'}. {r.get('why', '')}"
                     + (f" Used in {r['used']} checked score(s), undone in {r['undone']}." if r.get("used") else ""))
    t = s["training"]
    lines += ["", "## Retraining homr", "",
              f"{t['scores']} approved score(s) with their PDF, about {t['staves']} staff lines. Retraining is worth a try "
              f"from about {t['worth_from']} (see docs/homr-learning.md in the Lento repository).", ""]
    return "\n".join(lines)


def _write(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".part")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def write_summary(lib: Library) -> dict[str, Any]:
    """Rebuild summary.json, summary.md and rules.json from every record."""
    recs = records(lib)
    rules = learn_rules(recs, _overrides(lib))
    s = summarize(recs, rules)
    base = folder(lib)
    base.mkdir(parents=True, exist_ok=True)
    _write(base / RULES, json.dumps({"version": 1, "updated": s["updated"], "rules": rules}, indent=1) + "\n")
    _write(base / SUMMARY_JSON, json.dumps(s, ensure_ascii=False, indent=1) + "\n")
    _write(base / SUMMARY_MD, summary_text(s))
    return s


def status_line(s: dict[str, Any]) -> dict[str, Any]:
    """The few numbers the app shows in Settings > Your PC."""
    return {
        "scores": s["scores"],
        "per_100_bars": s["per_100_bars"],
        "top": [{"label": t["label"], "count": t["count"]} for t in s["top"][:4]],
        "fixes_on": [r["id"] for r in s["rules"] if r["on"]],
        "staves": s["training"]["staves"],
        "worth_from": s["training"]["worth_from"],
    }


def update(lib: Library, budget_s: float | None = BUDGET, stop: Callable[[], bool] | None = None,
           force: bool = False) -> dict[str, Any]:
    """Make or refresh the record of every corrected or approved score, for at most budget_s seconds, then the
    summary and rules if anything changed. Returns {"checked", "updated", "left", "summary"}."""
    start = time.monotonic()
    todo = candidates(lib)
    done = changed = 0
    for xml in todo:
        if stop and stop():
            break
        if budget_s is not None and time.monotonic() - start > budget_s:
            break
        try:
            if build_record(lib, xml, force=force):
                changed += 1
        except Exception as e:  # noqa: BLE001 - one unreadable score must not stop the rest
            print(f"corrections: couldn't compare {xml.parent.name}/{xml.name}: {e}", flush=True)
        done += 1
    out: dict[str, Any] = {"checked": done, "updated": changed, "left": len(todo) - done}
    if changed or force or not (folder(lib) / SUMMARY_JSON).is_file() and todo:
        out["summary"] = write_summary(lib)
    return out


def read_summary(lib: Library) -> dict[str, Any] | None:
    try:
        data = json.loads((folder(lib) / SUMMARY_JSON).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None
