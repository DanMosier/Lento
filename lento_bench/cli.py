"""lento-bench: the OMR engine benchmark. See docs/BENCHMARK.md.

    lento-bench engines                  which engines are installed
    lento-bench build [--sets ...]       copy the test pages and answer keys into the benchmark folder (once)
    lento-bench list                     what is in the benchmark
    lento-bench run --quick              the quick round (a few pages per set, round-1 engines)
    lento-bench run [--engines ...] [--sets ...]
    lento-bench pause / resume           hold the running benchmark after the page it is on, and let it go on
    lento-bench report [run folder]      rebuild summary.md / summary.csv
    lento-bench replay --run R --engine E --fixes none carry carry+deduce   try a fix on saved readings
    lento-bench difficulty [--sets ...]  the test pages from easiest to hardest to read
    lento-bench engines-json             print the engine list (paths, commits) for install-engines.ps1
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

from . import engines as eng
from . import pause
from . import run as runner
from . import sets


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="lento-bench", description="Compare OMR engines on a fixed set of test pages.")
    p.add_argument("--bench", type=Path, help=f"benchmark folder (default {sets.bench_dir()})")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("engines", help="which engines are installed")
    sub.add_parser("engines-json", help="the engine list as JSON, for install-engines.ps1")
    b = sub.add_parser("build", help="copy test pages and answer keys into the benchmark folder")
    b.add_argument("--sets", nargs="+", choices=sets.ALL_SETS)
    b.add_argument("--library", type=Path, help=f"the Drive library folder (default {sets.default_library()})")
    sub.add_parser("list", help="what the benchmark holds")
    r = sub.add_parser("run", help="run engines over the benchmark and score them")
    r.add_argument("--engines", nargs="+")
    r.add_argument("--sets", nargs="+", choices=sets.ALL_SETS)
    r.add_argument("--quick", action="store_true", help="a few pages per set, round-1 engines only")
    r.add_argument("--name", help="run folder name (default: date and time); give an old one to carry on with it")
    r.add_argument("--continue", dest="cont", action="store_true",
                   help="carry on with the newest run (after a stop, a crash or a restart)")
    r.add_argument("--limit", type=int, default=0, help="at most this many pages (for a try-out)")
    r.add_argument("--no-cleanup", action="store_true", help="skip the +Lento second score")
    r.add_argument("--hours", help="only run between these local hours, e.g. 23-7 for overnight")
    r.add_argument("--library", type=Path, help="the Drive library, for the watcher and phone pause checks")
    r.add_argument("--no-wait-watcher", action="store_true", help="don't wait while the watcher has conversions")
    r.add_argument("--no-wait-gpu", action="store_true", help="don't wait while something else uses the graphics card")
    sub.add_parser("pause", help="hold the benchmark after the page it is reading")
    sub.add_parser("resume", help="let a paused benchmark go on")
    rp = sub.add_parser("replay", help="try a post-processing fix on readings a run saved")
    rp.add_argument("--run", required=True)
    rp.add_argument("--engine", required=True)
    rp.add_argument("--fixes", nargs="+", default=["none", "carry", "carry+deduce"])
    dif = sub.add_parser("difficulty", help="the test pages from easiest to hardest to read")
    dif.add_argument("--sets", nargs="+", choices=sets.ALL_SETS)
    rep = sub.add_parser("report", help="rebuild the report of a run")
    rep.add_argument("run", nargs="?", type=Path)
    a = p.parse_args(argv)
    root = a.bench or sets.bench_dir()

    if a.cmd == "engines":
        for e in eng.load_engines().values():
            av = eng.check(e)
            print(f"{e.name:22} {e.round:6} {'ready' if av.ok else 'missing':8} {av.details}")
        return 0
    if a.cmd == "engines-json":
        print(json.dumps({n: {"dir": e.dir, "repo": e.repo, "commit": e.commit, "install": e.install,
                              "patch_model": e.patch_model, "kind": e.kind, "round": e.round}
                          for n, e in eng.load_engines().items()}, indent=1))
        return 0
    if a.cmd == "build":
        items = sets.build(a.sets, root, a.library)
        print(f"\n{len(items)} test pages in {root / sets.MANIFEST}")
        return 0
    if a.cmd == "list":
        items = sets.load_manifest(root)
        if not items:
            print(f"Nothing in {root} yet. Run: lento-bench build")
            return 1
        for s, n in Counter(i.set for i in items).items():
            print(f"{s:22} {n:4} pages")
        return 0
    if a.cmd == "replay":
        from .replay import FIXES, replay

        fixes = ["none"] + [f for f in a.fixes if f != "none"]
        bad = [f for f in fixes if f not in FIXES]
        if bad:
            print(f"Unknown fix(es): {', '.join(bad)}. Known: {', '.join(FIXES)}")
            return 2
        replay(a.run, a.engine, fixes, root)
        return 0
    if a.cmd == "difficulty":
        items = sets.load_manifest(root)
        if sets.add_difficulty(root, items):
            sets.save_manifest(root, items)
        chosen = [i for i in sets.select(items, a.sets) if "score" in i.difficulty]
        print(f"{'score':>5}  {'level':11} {'parts':>5} {'notes/bar':>9} {'voices':>6} {'tuplets':>7}  page")
        for i in sorted(chosen, key=lambda i: i.difficulty["score"]):
            d = i.difficulty
            print(f"{d['score']:5.1f}  {d['level_name']:11} {d['parts']:5} {d['notes_per_bar']:9.1f} "
                  f"{d['polyphonic_share']:6.2f} {d['tuplet_share']:7.2f}  {i.key}")
        return 0
    if a.cmd == "pause":
        print(f"Paused: the benchmark waits after the page it is on ({pause.pause(root)}). lento-bench resume to go on.")
        return 0
    if a.cmd == "resume":
        print("Going on." if pause.resume(root) else "It wasn't paused by you (it may be waiting for something else).")
        return 0
    if a.cmd == "run":
        library = a.library or sets.default_library()
        policy = pause.PausePolicy(root, library if library.is_dir() else None, watcher=not a.no_wait_watcher,
                                   gpu=not a.no_wait_gpu, hours=pause.parse_hours(a.hours))
        name = a.name
        if a.cont and not name:
            latest = runner.latest_run(root)
            name = latest.name if latest else None
            print(f"Carrying on with run {name}." if name else "No earlier run: starting a new one.")
        run_dir = runner.run(a.engines, a.sets, a.quick, name, root, cleanup=not a.no_cleanup, limit=a.limit,
                             policy=policy)
        print(f"\nReport: {run_dir / 'summary.md'}")
        return 0
    if a.cmd == "report":
        run_dir = a.run or runner.latest_run(root)
        if not run_dir:
            print("No runs yet.")
            return 1
        print((runner.report(run_dir)).read_text(encoding="utf-8"))
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
