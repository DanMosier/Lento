"""Retraining homr on Daniel's corrections, on his PC's GPU: `lento-library homr-train <step>`.

homr reads each staff (one line of one instrument) with a transformer trained on rendered and photographed scores.
Daniel's corrected scores (lento_library/corrections.py) are better teachers for his own editions: each gives the
picture of every staff and the right notes for it. The steps:

1. dataset: homr reads each corrected score's PDF again and saves every staff picture (homr_bridge.py,
   LENTO_STAFF_DUMP). Its reading is lined up bar by bar with the corrected score (plan_staffs), and each line of
   music that lines up cleanly gets its right answer, written by homr's own training code (homr_tokens.py). One
   piece in five is held out, always the same ones, and never trained on.
2. train: homr_finetune.py continues training from homr's published weights on those staves (a few passes, small
   steps), then exports the model the way homr runs it.
3. evaluate: the held-out scores are read whole with homr's current model and with the new one, and both readings
   are compared with the corrected scores (score_diff.py). The bundled test scores are read too, so a model that
   learned Daniel's editions but forgot ordinary engraving is caught.
4. promote: only a model with clearly fewer mistakes on the held-out scores, and no more on the test scores, is
   used for new conversions (the watcher passes it to the converter). `unpromote` goes back to homr's own.

Everything is on the PC: the models in <models>/homr-lento (D:\\Coding\\models\\homr-lento beside the Lento folder, or
LENTO_MODELS), the pictures under it. Nothing goes to the public repository. Training needs homr's training packages
in its environment (`poetry install --with dev` in the homr folder) and runs about an hour per few hundred staves.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any

from .agreement import AGREE, align, similarity
from .score_and_part import SCORE_PAGES
from .score_diff import pooled, read_parts

BASE_WEIGHTS = "pytorch_model_617-b37c78a93962ecd3b4d64c17c1e4e9452e695497"  # the model homr ships (configs.FilePaths)
BASE_URL = f"https://github.com/liebharc/homr/releases/download/checkpoints/{BASE_WEIGHTS}.zip"
HELD_OUT = 5  # one piece in five is kept for evaluation
MIN_STAVES = 300  # fewer than this and retraining is unlikely to help (--force to try anyway)
BETTER_BY = 0.05  # the new model must make at least 5% fewer mistakes on the held-out scores
FIXTURE_SLACK = 0.02  # and no more than 2% more on the bundled test scores
FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "synthetic"


# ---- where things are ---------------------------------------------------------------------------------------------


def models_root() -> Path:
    env = os.environ.get("LENTO_MODELS", "")
    if env:
        return Path(env) / "homr-lento"
    return Path(__file__).resolve().parents[2] / "models" / "homr-lento"  # D:\Coding\models\homr-lento


def promoted_model() -> Path | None:
    """The retrained model new conversions use, or None for homr's own."""
    try:
        data = json.loads((models_root() / "current.json").read_text(encoding="utf-8"))
        folder = Path(data["folder"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return folder if (folder / "model.json").is_file() else None


def homr_root(given: str | None = None) -> tuple[Path, Path]:
    """homr's folder and the python of its environment."""
    from .homr_runner import discover_homr_python

    if given:
        root = Path(given)
        for py in (root / ".venv" / "Scripts" / "python.exe", root / ".venv" / "bin" / "python"):
            if py.is_file():
                return root, py
        raise FileNotFoundError(f"no .venv with Python in {root}")
    py = discover_homr_python()
    if py is None:
        raise FileNotFoundError("homr not found (it is looked for beside Lento, as for converting; or give --homr)")
    return py.parents[2], py


def held_out(piece: str) -> bool:
    """The same pieces are always held out, so every model is judged on scores none of them learned from."""
    return int(hashlib.sha1(piece.encode("utf-8")).hexdigest(), 16) % HELD_OUT == 0


# ---- lining up staff pictures with corrected bars ------------------------------------------------------------------


def read_manifest(path: Path) -> tuple[list[list[int]], list[dict[str, Any]]]:
    """Rows per page and the staff pictures, from homr_bridge's staffs.jsonl."""
    pages: list[list[int]] = []
    staffs: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        item = json.loads(line)
        if "rows" in item:
            pages.append(item["rows"])
        else:
            staffs.append(item)
    return pages, staffs


def plan_staffs(pages: list[list[int]], staffs: list[dict[str, Any]], reading: Path, corrected: Path,
                folder: Path) -> tuple[dict[str, Any] | None, str]:
    """Which corrected bars each staff picture shows. Returns (plan for homr_tokens.py, why not) .

    Lines of music come in page and row order, one picture per part. homr's reading of each line is lined up with
    the corrected score; a line is used only when its first and last bars line up with corrected bars and nothing
    the corrected score added lies on its edges, so its bars are known exactly. The bars of every line are still
    counted, so the clef and key carried into each used line are right.
    """
    ra, cb = read_parts(reading), read_parts(corrected)
    if not ra or len(ra) != len(cb):
        return None, f"homr read {len(ra)} parts, the corrected score has {len(cb)}"
    parts = len(ra)
    rows = [(p, r) for p, counts in enumerate(pages, start=1) for r, n in enumerate(counts)]
    if any(n != parts for counts in pages for n in counts):
        return None, "not every line has one staff per part (instruments come and go, or a piano's two staves)"
    by_place = {(s["page"], s["row"], s["slot"]): s for s in staffs}
    if any(s.get("grandstaff") or s.get("row", -1) < 0 for s in staffs):
        return None, "staves homr couldn't place, or a piano's grand staff"
    counts = []
    for p, r in rows:
        first = by_place.get((p, r, 0))
        if not first:
            return None, f"no picture for page {p} line {r + 1}"
        counts.append(int(first.get("bars", 0)))
    a, b = pooled(ra), pooled(cb)
    if sum(counts) != len(a):
        return None, f"the pictures hold {sum(counts)} bars, homr's reading {len(a)} (multi-bar rests?)"
    pairs = align(a, b)
    match = {i: j for i, j in pairs if i is not None and j is not None}
    if sum(1 for i, j in match.items() if similarity(a[i], b[j]) >= AGREE) < 0.5 * max(1, len(a)):
        return None, "homr's reading and the corrected score hardly agree (a different edition?)"

    starts: list[int] = []  # first bar of each line in homr's reading
    pos = 0
    for n in counts:
        starts.append(pos)
        pos += n
    known: list[int | None] = []  # first corrected bar of each line, where it is certain
    for k, start in enumerate(starts):
        i = start
        ok = i in match and similarity(a[i], b[match[i]]) >= AGREE
        if ok and k > 0:
            prev = start - 1
            ok = prev in match and match[prev] + 1 == match[i]  # nothing added between the lines
        known.append(match[i] if ok else None)
    bounds = [0]  # first corrected bar of each line: certain where known, else carried on by homr's count
    for k in range(1, len(starts)):
        guess = bounds[-1] + counts[k - 1]
        bounds.append(min(len(b), max(bounds[-1], known[k] if known[k] is not None else guess)))
    bounds.append(len(b))
    systems = []
    multirest = _multirest_bars(corrected)
    for k, ((p, r), start) in enumerate(zip(rows, starts)):
        n_bars = bounds[k + 1] - bounds[k]
        end = start + counts[k] - 1
        ok = (known[k] == bounds[k]
              and end in match and similarity(a[end], b[match[end]]) >= AGREE and match[end] + 1 == bounds[k + 1]
              and n_bars > 0 and not any(bounds[k] <= m < bounds[k + 1] for m in multirest))
        files = [str(folder / by_place[(p, r, part)]["file"]) if (p, r, part) in by_place else "" for part in range(parts)]
        systems.append({"page": p, "row": r, "bars": n_bars, "ok": bool(ok), "files": files})
    return {"corrected": str(corrected), "parts": parts, "systems": systems, "index": str(folder / "index.txt")}, ""


def _multirest_bars(xml: Path) -> set[int]:
    """Bars (0-based) under a multi-bar rest: the picture shows one bar where the score has several."""
    import xml.etree.ElementTree as ET

    root = ET.parse(xml).getroot()
    out: set[int] = set()
    for part in root.findall("part"):
        left = 0
        for i, m in enumerate(part.findall("measure")):
            text = m.findtext("attributes/measure-style/multiple-rest")
            if text and text.strip().isdigit():
                left = int(text)
            if left > 0:
                out.add(i)
                left -= 1
    return out


# ---- running things in homr's environment -------------------------------------------------------------------------


def _run(py: Path, args: list[str], cwd: Path, env: dict[str, str] | None = None, timeout: float | None = None) -> subprocess.CompletedProcess[str]:
    full = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
    full.update(env or {})
    return subprocess.run([str(py), "-X", "utf8", *args], cwd=str(cwd), env=full, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=timeout,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def has_training_packages(py: Path, root: Path) -> bool:
    res = _run(py, ["-c", "import torch, transformers, training.transformer.train"], root, timeout=300)  # cwd is on the path with -c
    return res.returncode == 0


def dump_staffs(py: Path, pdf: Path, out: Path, gpu: str) -> tuple[Path | None, str]:
    """homr reads the PDF again and saves each staff picture into out. Returns (homr's reading, why not)."""
    from .homr_runner import BRIDGE

    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="homr_dump_") as tmp:
        work = Path(tmp)
        source = work / "score.pdf"
        shutil.copyfile(pdf, source)
        res = _run(py, ["-I", str(BRIDGE), str(work / "trace.json"), "--gpu", gpu, str(source)], work,
                   env={"LENTO_STAFF_DUMP": str(out), "LENTO_HOMR_MODEL": ""}, timeout=3600)
        produced = work / "score.musicxml"
        if res.returncode != 0 or not produced.is_file():
            return None, "homr couldn't read it: " + (res.stdout + res.stderr).strip()[-300:]
        try:
            trace = json.loads((work / "trace.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            trace = {}
        if trace.get("layout_changed"):
            return None, "read system by system (instruments come and go): not used for training yet"
        reading = out / "reading.musicxml"
        shutil.copyfile(produced, reading)
        return reading, ""


# ---- the steps ----------------------------------------------------------------------------------------------------


def trainable(lib) -> list[dict[str, Any]]:
    from lento_library import corrections

    def joined(rec: dict[str, Any]) -> bool:
        """Read from a full score and a separate part (score_and_part.py): its staves are not the PDF's, in order."""
        try:
            stem = Path(rec["score"]).stem
            return SCORE_PAGES.encode() in (lib.data / "corrections" / rec["piece"] / f"{stem}.corrected.musicxml").read_bytes()
        except (OSError, KeyError):
            return False

    return [r for r in corrections.records(lib) if r.get("engine") in ("homr", "") and r.get("pdf")
            and (r.get("approved") or r.get("how") == "musescore") and (lib.root / r["pdf"]).is_file() and not joined(r)]


def dataset(lib, root: Path, py: Path, gpu: str = "auto") -> dict[str, Any]:
    """Staff pictures and right answers for every trainable score (done again only when the record changed)."""
    data = models_root() / "dataset"
    data.mkdir(parents=True, exist_ok=True)
    tokens_script = Path(__file__).with_name("homr_tokens.py")
    summary = {"scores": 0, "train": 0, "held_out": 0, "skipped": {}}
    train_lines: list[str] = []
    val_lines: list[str] = []
    held_scores = []
    for rec in trainable(lib):
        stem = Path(rec["score"]).stem
        folder = data / rec["piece"] / stem
        stamp = json.dumps(rec.get("stamp"))
        done = folder / "done.json"
        try:
            ok = json.loads(done.read_text(encoding="utf-8")).get("stamp") == stamp
        except (OSError, ValueError):
            ok = False
        corrected = lib.data / "corrections" / rec["piece"] / f"{stem}.corrected.musicxml"
        if not ok:
            shutil.rmtree(folder, ignore_errors=True)
            print(f"reading {rec['pdf']} for staff pictures…", flush=True)
            reading, why = dump_staffs(py, lib.root / rec["pdf"], folder, gpu)
            plan = None
            if reading:
                pages, staffs = read_manifest(folder / "staffs.jsonl")
                plan, why = plan_staffs(pages, staffs, reading, corrected, folder)
            if plan:
                (folder / "plan.json").write_text(json.dumps(plan, indent=1), encoding="utf-8")
                res = _run(py, ["-I", str(tokens_script), str(folder / "plan.json")], root, timeout=600)
                if res.returncode != 0:
                    why = "homr's training code couldn't write the answers: " + (res.stdout + res.stderr).strip()[-300:]
            folder.mkdir(parents=True, exist_ok=True)
            done.write_text(json.dumps({"stamp": stamp, "why": why}), encoding="utf-8")
        why = json.loads(done.read_text(encoding="utf-8")).get("why", "")
        index = folder / "index.txt"
        if why or not index.is_file():
            summary["skipped"][rec["score"]] = why or "no staff lined up cleanly"
            continue
        got = [line for line in index.read_text(encoding="utf-8").splitlines() if line.strip()]
        summary["scores"] += 1
        if held_out(rec["piece"]):
            val_lines += got
            summary["held_out"] += len(got)
            held_scores.append({"pdf": rec["pdf"], "corrected": str(corrected), "piece": rec["piece"]})
        else:
            train_lines += got
            summary["train"] += len(got)
    (data / "train.txt").write_text("".join(f"{x}\n" for x in train_lines), encoding="utf-8")
    (data / "val.txt").write_text("".join(f"{x}\n" for x in val_lines), encoding="utf-8")
    (data / "held_out.json").write_text(json.dumps(held_scores, indent=1), encoding="utf-8")
    (data / "summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    return summary


def base_weights(root: Path) -> Path:
    """homr's published PyTorch weights, downloaded once into homr's training folder (where homr expects them)."""
    dest = root / "training" / "architecture" / "transformer" / f"{BASE_WEIGHTS}.pth"
    if dest.is_file():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading homr's weights ({BASE_URL})…", flush=True)
    with tempfile.TemporaryDirectory() as tmp:
        zpath = Path(tmp) / "w.zip"
        urllib.request.urlretrieve(BASE_URL, zpath)  # noqa: S310 - a fixed https URL
        shutil.unpack_archive(zpath, tmp)
        found = next(Path(tmp).rglob("*.pth"), None)
        if not found:
            raise RuntimeError("the download held no .pth file")
        shutil.copyfile(found, dest)
    return dest


def train(root: Path, py: Path, epochs: int = 6, force: bool = False) -> Path:
    data = models_root() / "dataset"
    staves = len([x for x in (data / "train.txt").read_text(encoding="utf-8").splitlines() if x.strip()]) if (data / "train.txt").is_file() else 0
    if staves < MIN_STAVES and not force:
        raise RuntimeError(f"only {staves} staves to learn from; retraining is worth it from about {MIN_STAVES} (--force to try anyway)")
    if not has_training_packages(py, root):
        raise RuntimeError(f"homr's training packages aren't installed: in {root} run  poetry install --with dev")
    run = models_root() / "runs" / datetime.datetime.now().strftime("%Y-%m-%d_%H%M")
    run.mkdir(parents=True, exist_ok=True)
    args = [str(Path(__file__).with_name("homr_finetune.py")), "--train", str(data / "train.txt"), "--val", str(data / "val.txt"),
            "--base", str(base_weights(root)), "--out", str(run), "--epochs", str(epochs)]
    print(f"training in {run} (this takes a while; the log is in {run / 'train.log'})…", flush=True)
    with (run / "train.log").open("w", encoding="utf-8") as log:
        full = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
        code = subprocess.run([str(py), "-I", "-X", "utf8", *args], cwd=str(root), env=full, stdout=log, stderr=subprocess.STDOUT).returncode
    if code != 0 or not (run / "model" / "model.json").is_file():
        raise RuntimeError(f"training failed (exit {code}); see {run / 'train.log'}")
    return run


def _score(pdf: Path, corrected: Path, model: str, gpu: str) -> dict[str, Any]:
    """Read a PDF with one model and count its mistakes against the corrected score."""
    from .homr_runner import OMRConfig, run_homr
    from .score_diff import diff

    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "read.musicxml"
        cfg = OMRConfig(homr_model=model, learned_fixes="off", gpu=gpu, instrument="")
        try:
            run_homr(pdf, out, cfg, page_count=50)
        except Exception as e:  # noqa: BLE001 - a score that can't be read counts as all wrong
            return {"error": str(e)[:200], "mistakes": None, "bars": 0}
        d = diff(out, corrected)
    return {"mistakes": d.mistakes, "bars": d.corrected_bars, "counts": dict(d.counts)}


def evaluate(lib, run: Path, gpu: str = "auto") -> dict[str, Any]:
    """Read the held-out scores and the bundled test scores with the current model and the new one."""
    data = models_root() / "dataset"
    held = json.loads((data / "held_out.json").read_text(encoding="utf-8")) if (data / "held_out.json").is_file() else []
    current = str(promoted_model() or "stock")
    new = str(run / "model")
    tests = [{"pdf": str(p), "corrected": str(p.with_suffix(".musicxml"))} for p in sorted(FIXTURES.glob("*.pdf"))]
    result: dict[str, Any] = {"current": current, "new": new, "held_out": [], "tests": []}
    for group, items in (("held_out", held), ("tests", tests)):
        for item in items:
            pdf = Path(item["pdf"]) if Path(item["pdf"]).is_absolute() else lib.root / item["pdf"]
            print(f"evaluating {pdf.name}…", flush=True)
            result[group].append({"pdf": item["pdf"], "current": _score(pdf, Path(item["corrected"]), current, gpu),
                                  "new": _score(pdf, Path(item["corrected"]), new, gpu)})

    def total(group: str, which: str) -> int | None:
        vals = [r[which]["mistakes"] for r in result[group]]
        return None if any(v is None for v in vals) else sum(vals)

    held_old, held_new = total("held_out", "current"), total("held_out", "new")
    test_old, test_new = total("tests", "current"), total("tests", "new")
    if not held:
        verdict, why = False, "no held-out scores yet: approve more corrected scores first"
    elif held_old is None or held_new is None or test_new is None or test_old is None:
        verdict, why = False, "a score couldn't be read with one of the models"
    elif held_new > held_old * (1 - BETTER_BY):
        verdict, why = False, f"not clearly better on your held-out scores ({held_new} mistakes vs {held_old})"
    elif test_new > test_old * (1 + FIXTURE_SLACK) + 1:
        verdict, why = False, f"worse on the test scores ({test_new} mistakes vs {test_old})"
    else:
        verdict, why = True, f"{held_old - held_new} fewer mistakes on your held-out scores ({held_new} vs {held_old}), test scores {test_new} vs {test_old}"
    result.update(better=verdict, why=why, held_mistakes={"current": held_old, "new": held_new},
                  test_mistakes={"current": test_old, "new": test_new})
    (run / "evaluation.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
    return result


def promote(run: Path) -> Path:
    ev = json.loads((run / "evaluation.json").read_text(encoding="utf-8"))
    if not ev.get("better"):
        raise RuntimeError(f"not promoted: {ev.get('why')}")
    models_root().mkdir(parents=True, exist_ok=True)
    (models_root() / "current.json").write_text(json.dumps({"folder": str(run / "model"), "since": datetime.datetime.now().isoformat(timespec="seconds"),
                                                            "why": ev.get("why")}, indent=1), encoding="utf-8")
    return run / "model"


def unpromote() -> None:
    (models_root() / "current.json").unlink(missing_ok=True)


def newest_run() -> Path | None:
    runs = sorted((models_root() / "runs").glob("*/model/model.json")) if (models_root() / "runs").is_dir() else []
    return runs[-1].parents[1] if runs else None


def status(lib) -> str:
    from lento_library import corrections

    s = corrections.read_summary(lib) or {}
    t = s.get("training") or {}
    lines = [f"approved homr scores with their PDF: {t.get('scores', 0)} (about {t.get('staves', 0)} staff lines; "
             f"worth retraining from about {MIN_STAVES})"]
    data = models_root() / "dataset" / "summary.json"
    if data.is_file():
        d = json.loads(data.read_text(encoding="utf-8"))
        lines.append(f"last dataset: {d['train']} staves to train on, {d['held_out']} held out, {len(d['skipped'])} score(s) skipped")
    model = promoted_model()
    lines.append(f"conversions use: {'retrained model ' + model.parent.name if model else 'homr’s own model'}")
    run = newest_run()
    if run and (run / "evaluation.json").is_file():
        ev = json.loads((run / "evaluation.json").read_text(encoding="utf-8"))
        lines.append(f"newest run {run.name}: {'better' if ev.get('better') else 'not better'}: {ev.get('why')}")
    return "\n".join(lines)


def cli(lib, args: argparse.Namespace) -> int:
    try:
        if args.step == "status":
            print(status(lib))
            return 0
        if args.step == "unpromote":
            unpromote()
            print("new conversions use homr's own model again")
            return 0
        root, py = homr_root(args.homr)
        if args.step in ("dataset", "all"):
            s = dataset(lib, root, py)
            print(f"{s['scores']} score(s): {s['train']} staves to train on, {s['held_out']} held out")
            for score, why in list(s["skipped"].items())[:20]:
                print(f"  skipped {score}: {why}")
        run = None
        if args.step in ("train", "all"):
            run = train(root, py, args.epochs, args.force)
            print(f"trained: {run}")
        if args.step in ("evaluate", "promote", "all"):
            run = run or (Path(args.run) if args.run else newest_run())
            if not run:
                print("error: no trained model yet (run: lento-library homr-train train)", file=sys.stderr)
                return 1
        if args.step in ("evaluate", "all"):
            ev = evaluate(lib, run)
            print(("BETTER: " if ev["better"] else "NOT BETTER: ") + ev["why"])
            if args.step == "all" and not ev["better"]:
                return 0
        if args.step in ("promote", "all"):
            print(f"promoted {promote(run)}: new conversions read with it")
        return 0
    except (RuntimeError, FileNotFoundError, OSError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
