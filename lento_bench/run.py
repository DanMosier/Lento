"""Runs engines over the benchmark, scores every reading and writes the report.

    lento-bench run --quick                      # the quick round: a few pages per set, round-1 engines
    lento-bench run --engines homr-lento clarity --sets imported imported-scan
    lento-bench report                           # the tables again, from results.jsonl

Every reading is kept under runs/<run>/<engine>/<set>/<name>.musicxml with its log, and one line per reading goes
to runs/<run>/results.jsonl. A run that stops (PC asleep, an engine hangs) picks up where it left off: readings
already in results.jsonl are skipped. Each external engine is also scored a second time after Lento's own clean-up
(part names, multirests, repairs), the "+lento" column, so we see what it would be like inside the converter.
"""

from __future__ import annotations

import csv
import datetime
import json
import shutil
from dataclasses import asdict
from pathlib import Path
from typing import Any, Callable, Iterable

from . import engines as eng
from .score import score
from .sets import Item, bench_dir, load_manifest, select

RESULTS = "results.jsonl"


def runs_dir(root: Path | None = None) -> Path:
    return (root or bench_dir()) / "runs"


def new_run_name() -> str:
    return datetime.datetime.now().strftime("%Y-%m-%d_%H%M")


def latest_run(root: Path | None = None) -> Path | None:
    folder = runs_dir(root)
    runs = sorted(p for p in folder.glob("*") if (p / RESULTS).is_file()) if folder.is_dir() else []
    return runs[-1] if runs else None


def read_results(run: Path) -> list[dict[str, Any]]:
    out = []
    try:
        for line in (run / RESULTS).read_text(encoding="utf-8").splitlines():
            if line.strip():
                out.append(json.loads(line))
    except (OSError, ValueError):
        pass
    return out


def lento_cleanup(xml: Path, target: Path) -> str:
    """Lento's own steps after any engine (names, multirests, repairs and checks) on a copy; returns the check level."""
    from lento_convertpdf.homr_runner import name_parts
    from lento_convertpdf.quality import check_score
    from lento_convertpdf.rests import expand_multirests

    shutil.copyfile(xml, target)
    name_parts(target, "", also_unnamed=True)
    expand_multirests(target)
    return check_score(target).level


def _score_row(item: Item, root: Path, xml: Path) -> dict[str, Any]:
    try:
        return asdict(score(root / item.reference, xml))
    except Exception as e:  # noqa: BLE001 - unreadable output counts as a failure, not a crash
        return {"score_error": f"{type(e).__name__}: {e}"[:300]}


def run(engine_names: Iterable[str] | None = None, sets: Iterable[str] | None = None, quick: bool = False,
        run_name: str | None = None, root: Path | None = None, cleanup: bool = True, limit: int = 0,
        log: Callable[[str], None] = print) -> Path:
    root = root or bench_dir()
    items = select(load_manifest(root), sets, quick)
    if limit:
        items = items[:limit]
    if not items:
        raise SystemExit(f"No test pages in {root}. Build the benchmark first: lento-bench build")
    all_engines = eng.load_engines()
    names = list(engine_names) if engine_names else [n for n, e in all_engines.items() if not quick or e.round == "quick"]
    unknown = [n for n in names if n not in all_engines]
    if unknown:
        raise SystemExit(f"Unknown engine(s): {', '.join(unknown)}. Known: {', '.join(all_engines)}")
    ready = []
    for n in names:
        a = eng.check(all_engines[n])
        log(f"{n:22} {'ready' if a.ok else 'skipped':8} {a.details}")
        if a.ok:
            ready.append(all_engines[n])
    if not ready:
        raise SystemExit("None of the engines are installed. Run install-engines.ps1 first.")
    run_dir = runs_dir(root) / (run_name or new_run_name())
    run_dir.mkdir(parents=True, exist_ok=True)
    done = {(r["engine"], r["item"]) for r in read_results(run_dir)}
    (run_dir / "run.json").write_text(json.dumps({"engines": [e.name for e in ready], "items": len(items),
                                                  "quick": quick, "device": eng._device()}, indent=1), encoding="utf-8")
    total = len(ready) * len(items)
    step = 0
    with (run_dir / RESULTS).open("a", encoding="utf-8") as out:
        for engine in ready:
            for item in items:
                step += 1
                if (engine.name, item.key) in done:
                    continue
                row: dict[str, Any] = {"engine": engine.name, "item": item.key, "set": item.set, "pages": item.pages,
                                       "flags": item.flags}
                if engine.single_part and "single-part" not in item.flags:
                    row.update(status="skipped", detail="reads one part only; this score has several")
                else:
                    target = run_dir / engine.name / item.set / f"{item.name}.musicxml"
                    res = eng.run(engine, root / item.source, target, item.pages)
                    row.update(status=res.status, seconds=res.seconds, detail=res.detail)
                    if res.status == "ok" and res.musicxml:
                        row.update(_score_row(item, root, res.musicxml))
                        if cleanup and engine.kind != "lento":
                            fixed = target.with_name(f"{item.name}.lento.musicxml")
                            try:
                                row["lento_check"] = lento_cleanup(res.musicxml, fixed)
                                plus = _score_row(item, root, fixed)
                                row["plus_lento_strict_f1"] = plus.get("strict_f1")
                                row["plus_lento_cello_strict_f1"] = plus.get("cello_strict_f1")
                            except Exception as e:  # noqa: BLE001
                                row["lento_check"] = f"failed: {type(e).__name__}"
                log(f"[{step}/{total}] {engine.name} {item.key}: {row['status']}"
                    + (f" strict {row['strict_f1']:.2f}" if isinstance(row.get("strict_f1"), float) else "")
                    + (f" ({row.get('seconds')} s)" if row.get("seconds") else "")
                    + (f" {row['detail']}" if row.get("detail") and row["status"] != "ok" else ""))
                out.write(json.dumps(row, ensure_ascii=False) + "\n")
                out.flush()
    report(run_dir)
    return run_dir


# ---- the report ---------------------------------------------------------------------------------------------------


def _mean(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 3) if values else None


def summarize(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One line per engine and set: averages over the pages it read, failures counted as 0."""
    groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for r in rows:
        if r.get("status") != "skipped":
            groups.setdefault((r["engine"], r["set"]), []).append(r)
    out = []
    for (engine, set_name), rs in sorted(groups.items()):
        ok = [r for r in rs if r.get("status") == "ok" and "strict_f1" in r]

        def avg(key: str) -> float | None:
            return _mean([float(r.get(key) or 0.0) if r in ok else 0.0 for r in rs])

        cello = [r["cello_strict_f1"] for r in ok if r.get("cello_strict_f1") is not None]
        bars = [r for r in ok if r.get("bars_ref")]
        secs = [r["seconds"] / max(1, r.get("pages", 1)) for r in rs if r.get("seconds")]
        flagged = [r for r in ok if r.get("lento_check") in ("review", "poor")]
        plus = [r["plus_lento_strict_f1"] for r in ok if r.get("plus_lento_strict_f1") is not None]
        out.append({
            "engine": engine, "set": set_name, "pages": len(rs), "failed": len(rs) - len(ok),
            "strict_f1": avg("strict_f1"), "pitch_f1": avg("pitch_f1"),
            "cello_strict_f1": _mean(cello), "plus_lento_strict_f1": _mean(plus),
            "bars_right": f"{sum(1 for r in bars if r['bars_out'] == r['bars_ref'])}/{len(bars)}" if bars else "",
            "parts_right": f"{sum(1 for r in ok if r.get('parts_out') == r.get('parts_ref'))}/{len(ok)}" if ok else "",
            "sec_per_page": _mean(secs), "flagged": f"{len(flagged)}/{len(ok)}" if ok else "",
        })
    return out


def _fmt(v: Any) -> str:
    if v is None:
        return "–"
    if isinstance(v, float):
        return f"{v:.3f}" if v <= 1 else f"{v:.1f}"
    return str(v)


def report(run_dir: Path) -> Path:
    rows = read_results(run_dir)
    summary = summarize(rows)
    cols = ["engine", "set", "pages", "failed", "strict_f1", "pitch_f1", "cello_strict_f1", "plus_lento_strict_f1",
            "bars_right", "parts_right", "sec_per_page", "flagged"]
    with (run_dir / "summary.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(summary)
    with (run_dir / "pages.csv").open("w", newline="", encoding="utf-8") as f:
        keys = sorted({k for r in rows for k in r if k != "flags"})
        w = csv.DictWriter(f, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    heads = ["Engine", "Set", "Pages", "Failed", "Strict F1", "Pitch F1", "Cello strict", "+Lento strict",
             "Bars right", "Parts right", "s/page", "Flagged"]
    lines = [f"# Benchmark run {run_dir.name}", "",
             "Strict F1 counts a note right only with the right pitch and length; failures count as 0. "
             "\"+Lento\" is the same reading after Lento's own clean-up. Flagged = Lento's check said review or poor.", "",
             "| " + " | ".join(heads) + " |", "|" + "---|" * len(heads)]
    for s in summary:
        lines.append("| " + " | ".join(_fmt(s[c]) for c in cols) + " |")
    fails = [r for r in rows if r.get("status") == "failed"]
    if fails:
        lines += ["", "## Failures", ""] + [f"- {r['engine']} on {r['item']}: {r.get('detail', '')}" for r in fails[:80]]
    md = run_dir / "summary.md"
    md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return md
