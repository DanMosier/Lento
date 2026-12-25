"""Find, check and run homr (https://github.com/liebharc/homr).

homr lives in its own Python environment and is run as a subprocess. There is deliberately no fallback
transcriber and no lookup of a "homr" on PATH: a conversion either comes from the real homr or fails.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from . import layout_check
from .instruments import instrument_in_title
from .marks import flags_from_report, mark_measures
from .pages import keep_pages, pages_with_staves
from .rests import expand_multirests
from .quality import REVIEW_BELOW, QualityReport, check_score

BRIDGE = Path(__file__).with_name("homr_bridge.py")
GPU_MODES = ("force", "auto", "no")

# What homr prints when it gives up on the GPU and carries on with the CPU, even under --gpu force.
GPU_FALLBACK_MESSAGES = (
    "Onnxruntime is not using GPU",
    "Going on without GPU support",
    "Error while trying to load model on the GPU",
    "No GPU execution provider available",
    "Failed to create CUDAExecutionProvider",
)

# Runs inside homr's environment. Opens a real session: "CUDA is available" alone does not mean it works,
# and homr hides ONNX Runtime's own warning when it does not.
_PROBE = """
import json, os, sys
import homr.main
import onnxruntime as ort
from homr.onnx_providers import gpu_providers
from homr.segmentation.config import segnet_path_onnx_fp16 as model
out = {"path": os.path.dirname(homr.main.__file__), "onnxruntime": ort.__version__, "cuda": False, "note": ""}
try:
    if sys.argv[1] == "no":
        out["note"] = "GPU turned off"
    elif not os.path.exists(model):
        out["note"] = "GPU models not downloaded yet, run homr --gpu force --init"
    else:
        session = ort.InferenceSession(model, providers=gpu_providers()[0])
        out["cuda"] = "CUDAExecutionProvider" in session.get_providers()
        if not out["cuda"]:
            out["note"] = "ONNX Runtime fell back to the CPU"
except Exception as exc:
    out["note"] = str(exc)
print("PROBE" + json.dumps(out))
"""


AUTO_INSTRUMENT = "auto"
UNNAMED_PART = "Part"  # "Part 2": a one-staff part whose instrument is not known


@dataclass
class OMRConfig:
    """Configuration for batch PDF -> MusicXML conversion."""

    engine: str = "homr"  # "homr" | "audiveris" | "legato" | "flat"
    # engines to try, first choice first (blank = just `engine`); with `fallback` on, the next one is tried when a
    # result is flagged or an engine fails (see omr_engines.convert_single_pdf)
    engines: tuple[str, ...] = ()
    fallback: str = "off"  # "off" | "unreliable" (try the next when likely wrong) | "review" (when flagged at all)
    output_dir: Path | None = None  # None = same folder as PDF
    recursive: bool = True
    overwrite_existing: bool = True
    homr_python: str = ""  # python.exe of homr's environment; blank = find it
    audiveris_path: str = ""  # Audiveris.exe; blank = find it
    legato_python: str = ""  # python.exe of Legato's environment; blank = find it
    legato_model: str = "guang-yang/legato-2"  # Hugging Face model Legato reads with
    flat_token: str = ""  # Flat's API token; blank = FLAT_API_TOKEN (see flat_runner)
    # "auto": a crooked, faint, blurred or small-print PDF is cleaned before it is read (cleanup.py); "off": never
    cleanup: str = "auto"
    # "auto": a PDF holding a full score and a separate part has the two read on their own and joined
    # (score_and_part.py); "off": every PDF is read from start to end
    score_and_part: str = "auto"
    part_apart: bool = False  # set while reading such a score: its small solo line may be missing, the part has it
    # after the reading is kept, read it again with a second engine and flag the bars they disagree on (agreement.py)
    crosscheck: bool = False
    # fixes for mistakes homr keeps making (learned_fixes.py): "" = the built-in ones, "off", or the rules file the
    # PC watcher keeps from Daniel's corrections (corrections/rules.json in the library)
    learned_fixes: str = ""
    # a homr model trained on Daniel's corrections (lento_convertpdf/homr_training.py): a folder with its encoder and
    # decoder, or "" for homr's own (or the promoted one named in LENTO_HOMR_MODEL)
    homr_model: str = ""
    gpu: str = "force"  # homr and Legato: "force" (fail without CUDA) | "auto" | "no"
    review_below: float = REVIEW_BELOW  # flag exports whose quality estimate is lower
    # what one-staff parts are called when no instrument is printed beside them: "auto" takes the instrument the
    # file name names, else "Part 1", "Part 2"... for the Review window to ask about; "" keeps homr's "Voice"
    instrument: str = AUTO_INSTRUMENT
    timeout_base_sec: int = 180
    timeout_per_page_sec: int = 90
    # called with (pdf, page, pages) as homr starts each page of a PDF
    on_page: Callable[[Path, int, int], None] | None = field(default=None, repr=False, compare=False)


@dataclass
class EngineAvailability:
    """Status of an OMR engine on this system."""

    engine: str
    installed: bool
    executable_path: str
    details: str
    install_hint: str
    cuda: bool = False


def discover_homr_python(custom_python: str = "") -> Path | None:
    """Find homr's python.exe: explicit setting, then HOMR_PYTHON, then a homr folder beside the project."""
    for explicit in (custom_python, os.environ.get("HOMR_PYTHON", "")):
        if explicit:
            path = Path(explicit)
            return path if path.is_file() else None  # a wrong setting is an error, not a reason to guess
    anchor = Path(sys.executable) if getattr(sys, "frozen", False) else Path(__file__)
    for parent in anchor.resolve().parents:
        candidate = parent / "homr" / ".venv" / "Scripts" / "python.exe"
        if candidate.is_file():
            return candidate
    return None


def _run_in_homr_env(python: Path, args: list[str], cwd: Path, timeout: float) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
    return subprocess.run(
        # -I: import nothing from the working folder or user site; -X utf8: homr prints note symbols
        [str(python), "-I", "-X", "utf8", *args],
        cwd=str(cwd),
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


_PAGE = re.compile(r"^LENTO_PAGE (\d+)/(\d+)\s*$")


def _stream_in_homr_env(python: Path, args: list[str], cwd: Path, timeout: float, on_line: Callable[[str], None],
                        extra_env: dict[str, str] | None = None) -> tuple[int, str]:
    """Like _run_in_homr_env, but hands each output line to on_line as it comes. Returns (exit code, all output)."""
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV")}
    env.update(extra_env or {})
    proc = subprocess.Popen(
        [str(python), "-I", "-X", "utf8", *args],
        cwd=str(cwd),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    lines: list[str] = []

    def read() -> None:
        assert proc.stdout
        for line in proc.stdout:
            lines.append(line)
            try:
                on_line(line.rstrip("\r\n"))
            except Exception:  # a display problem must not stop the conversion
                pass

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    try:
        code = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        reader.join(timeout=5)
        raise
    reader.join(timeout=5)
    return code, "".join(lines)


def check_homr(config: OMRConfig | None = None) -> EngineAvailability:
    """Import homr in its own environment and open a real session on the GPU. Takes a few seconds."""
    cfg = config or OMRConfig()
    hint = "Clone https://github.com/liebharc/homr and run: poetry install --only main --extras cuda"
    python = discover_homr_python(cfg.homr_python)
    if python is None:
        return EngineAvailability("homr", False, "", "homr not found: set the path to its python.exe", hint)
    try:
        with tempfile.TemporaryDirectory(prefix="homr_probe_", ignore_cleanup_errors=True) as tmp:
            res = _run_in_homr_env(python, ["-c", _PROBE, cfg.gpu], Path(tmp), timeout=120)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return EngineAvailability("homr", False, str(python), f"homr could not be started: {exc}", hint)
    line = next((ln for ln in res.stdout.splitlines() if ln.startswith("PROBE")), "")
    if not line:
        reason = (res.stderr.strip().splitlines() or ["no output"])[-1]
        return EngineAvailability("homr", False, str(python), f"homr does not work in {python}: {reason}", hint)
    info = json.loads(line[len("PROBE"):])
    state = "CUDA active" if info["cuda"] else f"CPU only: {info['note']}"
    details = f"Ready, {state}, onnxruntime {info['onnxruntime']} ({info['path']})"
    return EngineAvailability("homr", True, str(python), details, hint, cuda=info["cuda"])


def _page_of(image_name: str) -> int:
    """homr renders page 1 to score.png and page n to score_<n-1>.png."""
    match = re.search(r"_(\d+)\.png$", image_name)
    return int(match.group(1)) + 1 if match else 1


def _homr_error(log: str, returncode: int) -> str:
    match = re.search(r"An error occurred while processing (.+?\.png): (.*)", log)
    if match:
        return f"homr could not read page {_page_of(Path(match.group(1)).name)}: {match.group(2).strip()}"
    lines = [ln.strip() for ln in log.splitlines() if ln.strip()]
    return f"homr failed (exit {returncode}): {lines[-1] if lines else 'no output'}"


IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp")


def source_suffix(path: Path) -> str:
    """The suffix the engine's copy of the input keeps: a page image stays an image, anything else is a PDF."""
    suffix = path.suffix.lower()
    return suffix if suffix in IMAGE_SUFFIXES else ".pdf"


def check_output(xml_path: Path, engine: str = "homr") -> list[str]:
    """Return the part names the engine wrote; raise if the file holds no music."""
    root = ET.parse(xml_path).getroot()
    if root.find("part/measure/note/pitch") is None and root.find("part/measure/note/unpitched") is None:
        raise RuntimeError(f"{engine} produced a score without any notes.")
    names = [(p.findtext("part-name") or "").strip() for p in root.findall("part-list/score-part")]
    return [name or f"Part {i}" for i, name in enumerate(names, start=1)]


# MIDI program (1-based) and MusicXML instrument-sound for the instruments a part can be renamed to
SOUNDS: dict[str, tuple[int, str]] = {
    "cello": (43, "strings.cello"), "violoncello": (43, "strings.cello"), "viola": (42, "strings.viola"),
    "violin": (41, "strings.violin"), "double bass": (44, "strings.contrabass"), "contrabass": (44, "strings.contrabass"),
    "piano": (1, "keyboard.piano"), "voice": (54, "voice"),
    "flute": (74, "wind.flutes.flute"), "piccolo": (73, "wind.flutes.flute.piccolo"), "oboe": (69, "wind.reed.oboe"),
    "clarinet": (72, "wind.reed.clarinet"), "bassoon": (71, "wind.reed.bassoon"), "horn": (61, "brass.french-horn"),
    "trumpet": (57, "brass.trumpet"), "trombone": (58, "brass.trombone"), "tuba": (59, "brass.tuba"),
    "guitar": (25, "pluck.guitar"), "harp": (47, "pluck.harp"),
}


def name_parts(xml_path: Path, instrument: str, also_unnamed: bool = False, source_name: str = "") -> int:
    """Name the parts homr called "Voice" (its name for every one-staff part). Returns how many were renamed.

    instrument "auto" takes the instrument that source_name (the PDF's file name) names, such as "Violin"; if it
    names none, the part becomes "Part <n>", which the Review window asks about. No instrument is assumed.
    Any other value is used as it is; "" keeps "Voice". With also_unnamed (Audiveris, Legato), a one-staff part
    without a name is renamed too."""
    if not instrument:
        return 0
    if instrument.lower() == AUTO_INSTRUMENT:
        instrument = instrument_in_title(source_name) or ""
    tree = ET.parse(xml_path)
    root = tree.getroot()
    renamed = 0
    for position, part in enumerate(root.findall("part-list/score-part"), start=1):
        name = part.find("part-name")
        current = (name.text or "").strip() if name is not None else ""
        if current != "Voice" and not (also_unnamed and not current and _one_staff(root, part.get("id", ""))):
            continue
        if name is None:
            name = ET.Element("part-name")
            part.insert(0, name)
        new = instrument or f"{UNNAMED_PART} {position}"
        # an unknown instrument plays as a piano, not as homr's sung "Voice"
        program, sound = SOUNDS.get(new.lower(), (0, "")) if instrument else (1, "keyboard.piano")
        name.text = new
        for el in part.findall("score-instrument/instrument-name"):
            el.text = new
        for el in part.findall("score-instrument/instrument-sound"):
            if sound:
                el.text = sound
        for el in part.findall("midi-instrument/midi-program"):
            if program:
                el.text = str(program)
        renamed += 1
    if renamed:
        tree.write(xml_path, encoding="UTF-8", xml_declaration=True)
    return renamed


def _one_staff(root: ET.Element, part_id: str) -> bool:
    part = next((p for p in root.findall("part") if p.get("id") == part_id), None)
    return part is not None and all((s.text or "1").strip() == "1" for s in part.iter("staves"))


def model_env(config: OMRConfig) -> dict[str, str]:
    """Which homr model the bridge reads with: --homr-model, else the promoted one the watcher names in
    LENTO_HOMR_MODEL, else homr's own (an empty dict). A folder that has gone missing falls back to homr's own."""
    if config.homr_model == "stock":  # homr's own, even when a retrained one was promoted
        return {"LENTO_HOMR_MODEL": ""}
    folder = config.homr_model or os.environ.get("LENTO_HOMR_MODEL", "")
    if folder and (Path(folder) / "model.json").is_file():
        return {"LENTO_HOMR_MODEL": str(Path(folder).resolve())}
    return {"LENTO_HOMR_MODEL": ""} if folder else {}


def _carry_tuplets(produced: Path) -> int:
    """Triplets the print stopped marking (tuplets.py). Never stops a conversion."""
    from . import tuplets

    try:
        return tuplets.apply_if_enabled(produced)
    except Exception:  # noqa: BLE001 - a reading that this can't handle is kept as homr wrote it
        return 0


def _missed_meters(produced: Path) -> list[tuple[int, tuple[int, int]]]:
    """Time signature changes homr missed (meters.py). Never stops a conversion."""
    from . import meters

    try:
        return meters.apply_if_enabled(produced)
    except Exception:  # noqa: BLE001 - a reading that this can't handle is kept as homr wrote it
        return []


def _learned_fixes(produced: Path, rules: str) -> list[dict]:
    """Put right mistakes homr keeps making (learned_fixes.py). Never stops a conversion: a fix that fails is skipped."""
    from . import learned_fixes

    try:
        return learned_fixes.apply(produced, learned_fixes.load_rules(rules or os.environ.get("LENTO_LEARNED_FIXES") or None))
    except Exception as exc:  # noqa: BLE001 - a broken fix must not cost the reading
        print(f"learned fixes skipped: {exc!r}", file=sys.stderr)
        return []


def _split_pairs(produced: Path, trace: dict | None) -> list[str]:
    """Split the pairs homr took for a piano's grand staff where a label beside each staff names an instrument."""
    from . import staff_split

    found = (trace or {}).get("pair_labels") or {}
    try:
        return staff_split.apply_labels(produced, {f"P{int(k) + 1}": v for k, v in found.items()}, SOUNDS)
    except (OSError, ValueError, ET.ParseError) as exc:  # never worth a conversion
        print(f"splitting grand staves skipped: {exc!r}", file=sys.stderr)
        return []


def _doubtful_pairs(produced: Path, source_name: str) -> str | None:
    from . import staff_split

    try:
        return staff_split.doubtful_grand_staves(ET.parse(produced).getroot(), source_name)
    except (OSError, ET.ParseError):
        return None


def _read_trace(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write_report(target_musicxml: Path, report: QualityReport) -> None:
    """Leave name.quality.json beside a flagged export; clear an outdated one beside a good export."""
    path = target_musicxml.with_suffix(".quality.json")
    if report.level == "good":
        path.unlink(missing_ok=True)
    else:
        data = report.to_dict()
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        try:  # a note above each flagged measure, for the Review window; never worth failing a conversion over
            mark_measures(target_musicxml, flags_from_report(data))
        except (OSError, ET.ParseError):
            pass


def run_homr(
    pdf_path: Path, target_musicxml: Path, config: OMRConfig, page_count: int = 1
) -> tuple[list[str], QualityReport]:
    """Transcribe a whole PDF with homr, write target_musicxml, and return the part names and a quality estimate.

    homr gets the complete PDF in one call: it renders at 300 DPI, carries time signatures from page to page
    and merges the pages itself. The target is only replaced once the result has been checked.
    """
    if config.gpu not in GPU_MODES:
        raise ValueError(f"gpu must be one of {GPU_MODES}, not {config.gpu!r}")
    python = discover_homr_python(config.homr_python)
    if python is None:
        raise FileNotFoundError("homr not found: set the path to the python.exe of its environment.")

    timeout = config.timeout_base_sec + config.timeout_per_page_sec * max(1, page_count)
    with tempfile.TemporaryDirectory(prefix="homr_work_", ignore_cleanup_errors=True) as tmp:
        work = Path(tmp)
        source = work / f"score{source_suffix(pdf_path)}"
        shutil.copyfile(pdf_path, source)  # homr writes beside its input
        trace_path = work / "trace.json"
        args = [str(BRIDGE), str(trace_path), "--gpu", config.gpu, str(source)]
        def on_line(line: str) -> None:
            m = _PAGE.match(line)
            if m and config.on_page:
                config.on_page(pdf_path, int(m.group(1)), int(m.group(2)))

        produced = work / "score.musicxml"
        lone = {"LENTO_LONE_LINES": "1"} if not config.part_apart and layout_check.one_line_per_system(source) else {}

        def attempt() -> tuple[int, str]:
            try:
                extra = {**model_env(config), **lone, **({"LENTO_PART_APART": "1"} if config.part_apart else {})}
                code, text = (_stream_in_homr_env(python, args, work, timeout, on_line, extra) if extra
                              else _stream_in_homr_env(python, args, work, timeout, on_line))
            except subprocess.TimeoutExpired as exc:
                raise RuntimeError(f"homr did not finish within {timeout} seconds.") from exc
            if config.gpu == "force":
                for message in GPU_FALLBACK_MESSAGES:
                    if message in text:
                        raise RuntimeError(f"GPU required, but homr fell back to the CPU: {message}")
            return code, text

        returncode, log = attempt()
        skipped: list[int] = []
        if (returncode != 0 or not produced.is_file()) and source.suffix == ".pdf" and "No staffs found" in log:
            # A title page or a blank page makes homr give up on the whole PDF: try again without such pages
            pages, music = pages_with_staves(source)
            if music and len(music) < pages:
                skipped = [n for n in range(1, pages + 1) if n not in music]
                keep_pages(pdf_path, music, source)
                returncode, log = attempt()
        if returncode != 0 or not produced.is_file():
            raise RuntimeError(_homr_error(log, returncode))
        name_parts(produced, config.instrument, source_name=pdf_path.stem)
        trace = _read_trace(trace_path)
        split = _split_pairs(produced, trace)
        expand_multirests(produced)
        carried = _carry_tuplets(produced)
        meters = _missed_meters(produced)
        if meters:
            carried += _carry_tuplets(produced)  # bars that were judged by the wrong time signature before
        parts = check_output(produced)
        fixed = _learned_fixes(produced, config.learned_fixes)
        report = check_score(produced, trace, config.review_below)
        if trace and trace.get("model"):
            report.problems.append(f"read with homr retrained on your corrections ({trace['model']})")
        if trace and trace.get("piano_only"):
            report.problems.append("read the piano's staves only: the small solo line above them was found in some lines and missed in others")
        if trace and trace.get("lines_parted"):
            pages = ", ".join(map(str, trace["lines_parted"]))
            report.problems.append(f"page {pages}: homr took separate lines for instruments playing together; kept them apart")
        report.problems.extend(split)
        if not split:
            doubt = _doubtful_pairs(produced, pdf_path.stem)
            if doubt:
                report.problems.append(doubt)
                if report.level == "good":
                    report.level = "review"
        if carried:
            report.problems.append(f"carried unmarked triplets on in {carried} bar{'s' if carried != 1 else ''}")
        if meters:
            report.problems.append("put back missed time signatures: "
                                   + ", ".join(f"{beats}/{beat_type} from m. {bar}" for bar, (beats, beat_type) in meters))
        if fixed:
            report.learned_fixes = fixed
            report.problems.append("fixed homr's usual mistakes: " + "; ".join(f["text"] for f in fixed))
        missing = layout_check.check(source, trace, config.part_apart)  # a whole line of music left out shows nowhere else
        if missing:
            report.problems.append(missing)
            if report.level == "good":
                report.level = "review"
        if skipped:
            report.problems.append(f"page {', '.join(map(str, skipped))} had no staves and was left out")

        target_musicxml.parent.mkdir(parents=True, exist_ok=True)
        partial = target_musicxml.with_name(target_musicxml.name + ".part")
        try:
            shutil.copyfile(produced, partial)
            os.replace(partial, target_musicxml)
        finally:
            partial.unlink(missing_ok=True)
        write_report(target_musicxml, report)
        return parts, report
