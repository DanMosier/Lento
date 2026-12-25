"""Try a post-processing fix on readings a run already saved, without reading any page again.

    lento-bench replay --run tuplets-2026-12-18 --engine homr-lento-no-tuplets --fixes carry carry+deduce

Each reading is copied, the fix is applied to the copy, and the copy is scored against the page's answer key. The
table gives each fix's strict F1, its gap to the readings as saved (with a 95% range by piece), and every page it
made worse, so a fix can be judged in minutes instead of a night's run.

Fixes: none, carry (tuplets.py as in the converter), carry+deduce (also where no 3 is printed nearby), deduce-only,
meters (meters.py: time signature changes that were missed).
"""

from __future__ import annotations

import shutil
import tempfile
from dataclasses import asdict
from pathlib import Path
from typing import Callable

from . import stats
from .run import attach, runs_dir
from .score import score
from .sets import bench_dir, load_manifest


def _carry(deduce: bool, carry: bool = True) -> Callable[[Path], int]:
    def fix(xml: Path) -> int:
        from lento_convertpdf import tuplets

        if carry:
            return tuplets.carry_tuplets(xml, deduce=deduce)
        saved = tuplets.MAX_GAP
        tuplets.MAX_GAP = -1  # no marked tuplet is near enough: only deducing is left
        try:
            return tuplets.carry_tuplets(xml, deduce=True)
        finally:
            tuplets.MAX_GAP = saved
    return fix


def _meters(xml: Path) -> int:
    from lento_convertpdf import meters

    return len(meters.fix_meters(xml))


FIXES: dict[str, Callable[[Path], int] | None] = {
    "none": None, "carry": _carry(False), "carry+deduce": _carry(True), "deduce-only": _carry(True, carry=False),
    "meters": _meters,
}


def replay(run: str, engine: str, fixes: list[str], root: Path | None = None, log: Callable[[str], None] = print) -> str:
    root = root or bench_dir()
    folder = runs_dir(root) / run / engine
    items = {i.key: i for i in load_manifest(root)}
    rows: list[dict] = []
    with tempfile.TemporaryDirectory(prefix="bench_replay_") as tmp:
        for key, it in sorted(items.items()):
            reading = folder / it.set / f"{it.name}.musicxml"
            if not reading.is_file():
                continue
            for fix in fixes:
                copy = Path(tmp) / f"{fix}.musicxml"
                shutil.copyfile(reading, copy)
                changed = 0
                try:
                    if FIXES[fix]:
                        changed = FIXES[fix](copy)
                    s = asdict(score(root / it.reference, copy))
                    status = "ok"
                except Exception as e:  # noqa: BLE001
                    s, status = {"strict_f1": 0.0}, f"failed: {type(e).__name__}"
                rows.append({"engine": fix, "item": key, "set": it.set, "status": "ok" if status == "ok" else "failed",
                             "bars_changed": changed, **s})
    attach(rows, root)
    base = {r["item"]: r for r in rows if r["engine"] == "none"}
    lines = [f"# Replay of {engine} readings from run {run}", "",
             "| Fix | Pages | Strict F1 | Gap to as saved | 95% range | Bars changed | Pages better | Pages worse |",
             "|---|---|---|---|---|---|---|---|"]
    worse_all = []
    for fix in fixes:
        mine = [r for r in rows if r["engine"] == fix]
        mean = stats.mean(float(r.get("strict_f1") or 0) for r in mine) or 0.0
        gap = stats.paired_gap(rows, fix, "none") if fix != "none" else None
        better = [r for r in mine if (r.get("strict_f1") or 0) > (base[r["item"]].get("strict_f1") or 0) + 1e-9]
        worse = [r for r in mine if (r.get("strict_f1") or 0) < (base[r["item"]].get("strict_f1") or 0) - 1e-9]
        worse_all += [(fix, r["item"], base[r["item"]].get("strict_f1"), r.get("strict_f1")) for r in worse]
        rng = f"{gap['low']:+.3f} to {gap['high']:+.3f}" if gap and gap["low"] is not None else ""
        gap_text = f"{gap['gap']:+.3f}" if gap else ""
        lines.append(f"| {fix} | {len(mine)} | {mean:.3f} | {gap_text} | {rng} | "
                     f"{sum(r['bars_changed'] for r in mine)} | {len(better)} | {len(worse)} |")
    if worse_all:
        lines += ["", "## Pages made worse", ""] + [f"- {f}: {i} {a:.3f} -> {b:.3f}" for f, i, a, b in worse_all]
    text = "\n".join(lines) + "\n"
    out = runs_dir(root) / run / f"replay-{engine}.md"
    out.write_text(text, encoding="utf-8")
    log(text)
    return text
