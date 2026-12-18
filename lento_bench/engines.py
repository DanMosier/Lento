"""The OMR engines the benchmark runs, and how each one turns a PDF or page image into one MusicXML file.

Two kinds (engines.json):
- "lento": Lento's own converter with one of its engines (homr as the watcher runs it, Audiveris, Legato). Its
  repairs and checks are part of the result, as in the library.
- "cli": another program, in its own folder and venv under the engines folder, run as a subprocess. Whatever it
  writes is collected; engines that write one MusicXML per page are joined into one score.

The engines folder is LENTO_ENGINES_DIR, else D:\\Coding\\omr-engines on Windows, else ~/omr-engines.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from . import pages

HERE = Path(__file__).resolve().parent
MUSICXML = (".musicxml", ".mxl", ".xml")
TIMEOUT_BASE_SEC = 180
TIMEOUT_PER_PAGE_SEC = 300


def engines_dir() -> Path:
    if os.environ.get("LENTO_ENGINES_DIR"):
        return Path(os.environ["LENTO_ENGINES_DIR"])
    if os.name == "nt":
        return Path(r"D:\Coding\omr-engines")
    return Path.home() / "omr-engines"


@dataclass
class Engine:
    name: str
    kind: str
    label: str = ""
    round: str = "full"
    variant: dict = field(default_factory=dict)
    dir: str = ""
    repo: str = ""
    commit: str = ""
    install: str = ""
    patch_model: str = ""
    cmd: list[str] = field(default_factory=list)
    cmd_image: list[str] = field(default_factory=list)
    accepts: list[str] = field(default_factory=lambda: ["pdf"])
    join_pages: bool = False
    tokens: str = ""
    single_part: bool = False
    env: dict = field(default_factory=dict)

    @property
    def folder(self) -> Path:
        return engines_dir() / self.dir

    @property
    def python(self) -> Path:
        for rel in (".venv/Scripts/python.exe", ".venv/bin/python"):
            if (self.folder / rel).is_file():
                return self.folder / rel
        return self.folder / (".venv/Scripts/python.exe" if os.name == "nt" else ".venv/bin/python")


def load_engines(extra: Path | None = None) -> dict[str, Engine]:
    """engines.json, with engines.local.json from the engines folder (or extra) laid over it field by field."""
    data = json.loads((HERE / "engines.json").read_text(encoding="utf-8"))
    for override in (engines_dir() / "engines.local.json", extra):
        if override and override.is_file():
            for name, fields in json.loads(override.read_text(encoding="utf-8")).items():
                if not name.startswith("_"):
                    data[name] = {**data.get(name, {}), **fields}
    known = set(Engine.__dataclass_fields__)
    return {name: Engine(name=name, **{k: v for k, v in spec.items() if k in known})
            for name, spec in data.items() if not name.startswith("_")}


@dataclass
class Availability:
    ok: bool
    details: str


def check(engine: Engine) -> Availability:
    if engine.kind == "lento":
        from lento_convertpdf.homr_runner import OMRConfig
        from lento_convertpdf.omr_engines import check_engine

        status = check_engine(OMRConfig(instrument="", **engine.variant))
        return Availability(status.installed, status.details)
    if not engine.folder.is_dir():
        return Availability(False, f"not installed: {engine.folder} is missing (run install-engines.ps1)")
    if not engine.python.is_file():
        return Availability(False, f"no venv in {engine.folder}")
    return Availability(True, f"ready in {engine.folder}")


@dataclass
class Result:
    status: str  # "ok" or "failed"
    seconds: float
    musicxml: Path | None = None
    detail: str = ""
    log: str = ""


def _device() -> str:
    return os.environ.get("LENTO_BENCH_DEVICE", "cuda")


def _clean_env(engine: Engine) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env.update({k: str(v) for k, v in engine.env.items()})
    return env


def _fill(args: list[str], values: dict[str, str]) -> list[str]:
    out: list[str] = []
    for a in args:
        if a == "{pages}":
            out.extend(values["pages"].split("\n"))
            continue
        for key, value in values.items():
            a = a.replace("{" + key + "}", value)
        out.append(a)
    return out


def _collect(folders: list[Path], skip: set[Path]) -> list[Path]:
    found = [p for f in folders if f.is_dir() for p in f.rglob("*")
             if p.is_file() and p.suffix.lower() in MUSICXML and p.resolve() not in skip]
    return sorted(set(found), key=lambda p: pages.natural_key(p.name))


def run(engine: Engine, source: Path, target: Path, page_count: int = 1, keep_log: bool = True,
        should_stop: Callable[[], bool] | None = None) -> Result:
    """Read source (a PDF or one page image) with the engine into target (a .musicxml). Never raises.

    should_stop is asked every few seconds while an outside engine reads; when it says yes the engine is stopped at
    once and the result is "interrupted" (nothing recorded, the page is read again later). Lento's own engines run
    inside this process and always finish their page."""
    start = time.monotonic()
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="bench_page_", ignore_cleanup_errors=True) as tmp:
            if source.suffix.lower() != ".pdf":
                source = pages.upright_copy(source, Path(tmp))
            if engine.kind == "lento":
                result = _run_lento(engine, source, target)
            else:
                result = _run_cli(engine, source, target, page_count, should_stop)
    except Exception as exc:  # noqa: BLE001 - one engine failing must not stop the run
        result = Result("failed", 0.0, None, f"{type(exc).__name__}: {exc}")
    result.seconds = round(time.monotonic() - start, 1)
    if keep_log and result.log:
        target.with_suffix(".log.txt").write_text(result.log[-200_000:], encoding="utf-8")
    return result


def _run_lento(engine: Engine, source: Path, target: Path) -> Result:
    from lento_convertpdf.homr_runner import OMRConfig
    from lento_convertpdf.models import PdfConversionItem
    from lento_convertpdf.omr_engines import convert_single_pdf

    saved = {k: os.environ.get(k) for k in engine.env}
    os.environ.update({k: str(v) for k, v in engine.env.items()})  # e.g. LENTO_TUPLET_CARRY=0 for a before/after
    try:
        with tempfile.TemporaryDirectory(prefix="bench_lento_", ignore_cleanup_errors=True) as tmp:
            cfg = OMRConfig(instrument="", output_dir=Path(tmp), **engine.variant)
            item = convert_single_pdf(PdfConversionItem(pdf_path=source, relative_path=source.name), cfg)
            if item.status != "converted" or not item.output_musicxml_path:
                return Result("failed", 0.0, None, item.error_message or item.status)
            shutil.copyfile(item.output_musicxml_path, target)
            level = item.quality.level if item.quality else ""
            return Result("ok", 0.0, target, f"Lento's check: {level}" if level else "")
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


LOW_PRIORITY = 0x00004000  # Windows BELOW_NORMAL_PRIORITY_CLASS: games and the desktop get the processor first
WATCH_EVERY_SEC = 3


class _Done:
    def __init__(self, returncode: int | None, stdout: str, stderr: str):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


def _kill_tree(proc: subprocess.Popen) -> None:
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, check=False,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    else:
        proc.kill()
    try:
        proc.wait(timeout=30)
    except subprocess.TimeoutExpired:
        pass


def _run_watched(args: list[str], cwd: Path, env: dict[str, str], timeout: float,
                 should_stop: Callable[[], bool] | None) -> _Done | None:
    """Runs the engine at low priority, output to files (no pipe can fill up). None if stopped for a pause;
    returncode None if it ran out of time."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | (LOW_PRIORITY if os.name == "nt" else 0)
    out_path, err_path = cwd / "_stdout.txt", cwd / "_stderr.txt"
    with out_path.open("w", encoding="utf-8", errors="replace") as out, \
            err_path.open("w", encoding="utf-8", errors="replace") as err:
        proc = subprocess.Popen(args, cwd=str(cwd), env=env, stdout=out, stderr=err, creationflags=flags,
                                start_new_session=os.name != "nt")
        start = time.monotonic()
        while proc.poll() is None:
            if should_stop and should_stop():
                _kill_tree(proc)
                return None
            if time.monotonic() - start > timeout:
                _kill_tree(proc)
                return _Done(None, "", "")
            try:
                proc.wait(timeout=WATCH_EVERY_SEC)
            except subprocess.TimeoutExpired:
                pass
    read = lambda p: p.read_text(encoding="utf-8", errors="replace")  # noqa: E731
    return _Done(proc.returncode, read(out_path), read(err_path))


def _run_cli(engine: Engine, source: Path, target: Path, page_count: int,
             should_stop: Callable[[], bool] | None = None) -> Result:
    available = check(engine)
    if not available.ok:
        return Result("failed", 0.0, None, available.details)
    with tempfile.TemporaryDirectory(prefix=f"bench_{engine.name}_", ignore_cleanup_errors=True) as tmp:
        work = Path(tmp)
        out = work / "out"
        out.mkdir()
        is_image = source.suffix.lower() != ".pdf"
        if "pages" in engine.accepts:
            page_files = pages.render(source, work / "pages") if not is_image else [source]
            given = page_files[0]
        elif is_image and "image" not in engine.accepts:
            given = pages.image_to_pdf(source, work / "score.pdf")
            page_files = []
        else:
            given = work / f"score{source.suffix.lower()}"
            shutil.copyfile(source, given)
            page_files = []
        template = engine.cmd_image if (is_image and engine.cmd_image) else engine.cmd
        args = _fill(template, {
            "python": str(engine.python), "dir": str(engine.folder), "input": str(given), "out": str(out),
            "device": _device(), "bench": str(HERE), "work": str(work), "pages": "\n".join(str(p) for p in page_files),
        })
        timeout = TIMEOUT_BASE_SEC + TIMEOUT_PER_PAGE_SEC * max(1, page_count)
        proc = _run_watched(args, work, _clean_env(engine), timeout, should_stop)
        if proc is None:
            return Result("interrupted", 0.0, None, "stopped for a pause; read again later")
        if proc.returncode is None:
            return Result("failed", 0.0, None, f"did not finish within {timeout} s")
        log = f"$ {' '.join(args)}\n--- stdout\n{proc.stdout}\n--- stderr\n{proc.stderr}"
        if engine.tokens == "sms":
            from .sms_tokens import tokens_file_to_musicxml

            tokens = out / "tokens.json"
            if proc.returncode != 0 or not tokens.is_file():
                return Result("failed", 0.0, None, _last_line(proc, "no tokens written"), log)
            tokens_file_to_musicxml(tokens, target)
            return Result("ok", 0.0, target, "", log)
        skip = {given.resolve(), *(p.resolve() for p in page_files)}
        # what the engine wrote into the output folder, else beside its input (homr writes there)
        produced = _collect([out], skip) or [p for p in _collect([work], skip) if out not in p.parents]
        if proc.returncode != 0 and not produced:
            return Result("failed", 0.0, None, _last_line(proc, f"exit {proc.returncode}"), log)
        if not produced:
            return Result("failed", 0.0, None, "no MusicXML written", log)
        if engine.join_pages and len(produced) > 1:
            pages.join(produced, target)
        else:
            biggest = max(produced, key=lambda p: p.stat().st_size)
            pages.to_musicxml(biggest, target)
        detail = f"exit {proc.returncode} but wrote MusicXML" if proc.returncode else ""
        return Result("ok", 0.0, target, detail, log)


def _last_line(proc, fallback: str) -> str:
    lines = [ln.strip() for ln in (proc.stderr or proc.stdout or "").splitlines() if ln.strip()]
    return lines[-1][:300] if lines else fallback


if __name__ == "__main__":  # python -m lento_bench.engines : which engines are ready
    for e in load_engines().values():
        a = check(e)
        print(f"{e.name:20} {'ready' if a.ok else 'missing':8} {a.details}")
    sys.exit(0)
