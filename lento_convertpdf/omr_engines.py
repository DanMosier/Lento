"""Folder scanning and batch conversion of PDFs with homr, Audiveris or Legato."""

from __future__ import annotations

import os
import shutil
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Callable

from dataclasses import dataclass, replace

from . import agreement, cleanup, crop, score_and_part
from .audiveris_runner import check_audiveris, discover_audiveris, run_audiveris
from .homr_runner import (
    EngineAvailability,
    OMRConfig,
    check_homr,
    discover_homr_python,
    run_homr,
    write_report,
)
from .flat_runner import FlatOutOfCredits, check_flat, run_flat
from .flat_runner import token as flat_token
from .legato_runner import check_legato, discover_legato_python, run_legato
from .models import VALID_ENGINES, PdfConversionItem
from .quality import QualityReport, _ranges

try:
    import pypdf
except ImportError:  # pragma: no cover
    pypdf = None  # type: ignore[assignment]

try:
    import pypdfium2 as pdfium
except ImportError:  # pragma: no cover
    pdfium = None  # type: ignore[assignment]


def get_pdf_page_count(pdf_path: Path) -> int:
    """Return the number of pages in a PDF file using pypdfium2 or pypdf."""
    if pdfium is not None:
        try:
            doc = pdfium.PdfDocument(str(pdf_path))
            count = len(doc)
            doc.close()
            return count
        except Exception:
            pass
    if pypdf is not None:
        try:
            reader = pypdf.PdfReader(str(pdf_path))
            return len(reader.pages)
        except Exception:
            pass
    return 1


def scan_folder_for_pdfs(
    folder: Path,
    recursive: bool = True,
    output_dir: Path | None = None,
) -> list[PdfConversionItem]:
    """Import all PDF files within a folder (and optionally subfolders) for batch conversion."""
    folder = folder.resolve()
    if not folder.is_dir():
        return []

    pattern = "**/*.pdf" if recursive else "*.pdf"
    pdf_paths = sorted(
        (p for p in folder.glob(pattern) if p.is_file() and "_duplicates" not in p.parts),
        key=lambda p: str(p.relative_to(folder)).lower(),
    )

    items: list[PdfConversionItem] = []
    for pdf_path in pdf_paths:
        try:
            rel_path = str(pdf_path.relative_to(folder))
        except ValueError:
            rel_path = pdf_path.name

        try:
            size_bytes = pdf_path.stat().st_size
        except OSError:
            size_bytes = 0

        page_count = get_pdf_page_count(pdf_path)

        # Check if an existing MusicXML already sits in the target output dir
        target_dir = output_dir.resolve() if output_dir else pdf_path.parent
        existing_xml: Path | None = None
        for ext in (".musicxml", ".xml", ".mxl"):
            candidate = target_dir / f"{pdf_path.stem}{ext}"
            if candidate.is_file():
                existing_xml = candidate
                break

        item = PdfConversionItem(
            pdf_path=pdf_path,
            relative_path=rel_path,
            selected=True,
            page_count=page_count,
            file_size_bytes=size_bytes,
            status="converted" if existing_xml else "pending",
            output_musicxml_path=existing_xml,
        )
        items.append(item)

    return items


def extract_mxl_to_musicxml(mxl_path: Path, dest_musicxml_path: Path) -> Path:
    """Unpack a compressed MusicXML (.mxl) archive into a standard uncompressed .musicxml file."""
    with zipfile.ZipFile(mxl_path, "r") as zf:
        names = zf.namelist()
        rootfile_path: str | None = None
        if "META-INF/container.xml" in names:
            try:
                container_bytes = zf.read("META-INF/container.xml")
                c_root = ET.fromstring(container_bytes)
                for elem in c_root.iter():
                    if elem.tag.endswith("rootfile") and elem.attrib.get("full-path"):
                        rootfile_path = elem.attrib["full-path"]
                        break
            except Exception:
                pass
        if not rootfile_path or rootfile_path not in names:
            xml_candidates = [
                n for n in names if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")
            ]
            if not xml_candidates:
                raise ValueError(f"No XML score found inside {mxl_path}")
            rootfile_path = xml_candidates[0]

        xml_bytes = zf.read(rootfile_path)
        dest_musicxml_path.parent.mkdir(parents=True, exist_ok=True)
        dest_musicxml_path.write_bytes(xml_bytes)
    return dest_musicxml_path


def check_engine(config: OMRConfig, engine: str | None = None) -> EngineAvailability:
    """Check whichever engine the config names (or `engine`, for the later ones in an engine order)."""
    name = engine or config.engine
    if name == "audiveris":
        return check_audiveris(config)
    if name == "legato":
        return check_legato(config)
    if name == "flat":
        return check_flat(config)
    return check_homr(config)


ENGINE_LABELS = {"homr": "homr", "legato": "Legato-2", "audiveris": "Audiveris", "flat": "Flat"}
# the second opinion for --cross-check, best first; Flat is left out because every page costs a credit
CROSSCHECK_ENGINES = ("audiveris", "homr", "legato")
FALLBACK_MODES = ("off", "unreliable", "review")
SMALL_LOSS = 0.8  # a reading with music left out can still win when it holds this share of the whole one's bars
_LEVEL_RANK = {"good": 2, "review": 1, "unreliable": 0}


def engine_label(engine: str) -> str:
    return ENGINE_LABELS.get(engine, engine)


def engine_order(config: OMRConfig) -> list[str]:
    """The engines to try, first choice first: config.engines (unknown names left out), else config.engine. With
    fallback off only the first is used."""
    order: list[str] = []
    for name in config.engines or (config.engine,):
        if name in VALID_ENGINES and name not in order:
            order.append(name)
    if not order:
        if config.engines and config.engine in VALID_ENGINES:
            order = [config.engine]
        else:
            raise ValueError(f"Unsupported OMR engine '{config.engine}'. Choose from {VALID_ENGINES}.")
    return order if config.fallback in FALLBACK_MODES[1:] else order[:1]


def wants_next(report: QualityReport, fallback: str) -> bool:
    """Is this result flagged enough to try the next engine? "unreliable": only when it is likely wrong (under 80%,
    or the layout was lost); "review": whenever it was flagged for checking at all."""
    if fallback == "review":
        return report.level != "good"
    if fallback == "unreliable":
        return report.level == "unreliable"
    return False


def better(a: QualityReport, b: QualityReport) -> bool:
    """Is result a strictly better than b? One that holds all the music beats one with some left out: what is left
    can look consistent and still be the cello part without its piano. When every instrument is there and only a few bars
    are missing (a variation at the end), that alone doesn't decide it. Then a better level wins (good > review >
    unreliable), then the higher estimate. On a tie the earlier engine (the one higher in the order) is kept."""
    if a.left_out != b.left_out:
        part, whole = (a, b) if a.left_out else (b, a)
        if (part.measures < SMALL_LOSS * whole.measures or part.instruments_read < whole.instruments_read
                or part.level == whole.level):
            return b.left_out
    return (_LEVEL_RANK.get(a.level, 0), a.estimate) > (_LEVEL_RANK.get(b.level, 0), b.estimate)


def available(config: OMRConfig, engine: str, known: dict[str, EngineAvailability]) -> EngineAvailability:
    """Checks an engine once (homr opens a GPU session, Audiveris starts Java) and remembers the answer."""
    if engine not in known:
        known[engine] = check_engine(config, engine)
    return known[engine]


def announce(engine: str, pdf_name: str) -> None:
    """ "engine flat: name.pdf": lento-library's watcher shows which engine is reading a PDF (a Flat label in the
    app's Queue)."""
    print(f"      engine {engine}: {pdf_name}", flush=True)


def flat_out_of_credits(exc: Exception, known: dict[str, EngineAvailability]) -> None:
    """Flat said it can't be paid: skip it for the rest of this run (every later PDF would be refused too) and say
    so in a line lento-library's watcher looks for, so it skips Flat in later runs as well until credits are bought."""
    known["flat"] = EngineAvailability("flat", False, "", str(exc), "")
    print(f"      flat: out of credits: {exc}", flush=True)


def run_engine(
    engine: str, pdf_path: Path, target: Path, config: OMRConfig, status: EngineAvailability
) -> tuple[list[str], QualityReport]:
    """Transcribe with one engine into target (its quality report beside it). Raises when it can't."""
    if not status.installed:
        raise RuntimeError(status.details)
    pages = get_pdf_page_count(pdf_path)
    if engine not in ("audiveris", "flat") and config.gpu == "force" and not status.cuda:
        raise RuntimeError(f"GPU required but not in use: {status.details}")
    if engine == "audiveris":
        return run_audiveris(pdf_path, target, config, page_count=pages)
    if engine == "legato":
        return run_legato(pdf_path, target, config, page_count=pages, cuda=status.cuda)
    if engine == "flat":
        return run_flat(pdf_path, target, config, page_count=pages)
    return run_homr(pdf_path, target, config, page_count=pages)


def _pct(report: QualityReport) -> str:
    return f"{report.estimate:.0%}"


@dataclass
class Spare:
    """A reading by an engine whose result was not the one kept."""

    engine: str
    path: Path
    report: QualityReport


def convert_in_order(
    item: PdfConversionItem, target: Path, config: OMRConfig, order: list[str], known: dict[str, EngineAvailability],
    source: Path | None = None, spare: list[Spare] | None = None,
) -> tuple[str, list[str], QualityReport]:
    """Tries the engines in order until one's result isn't flagged (see wants_next), and keeps the best result.
    Each engine writes into a scratch folder, so the target is only replaced once, by the winner. Returns
    (engine kept, part names, its report). Raises when every engine failed. spare: gets the readings not kept, best
    first, as files beside the target."""
    read: list[tuple[str, QualityReport, Path]] = []
    tried: list[dict] = []
    errors: list[str] = []
    best: tuple[str, list[str], QualityReport, Path] | None = None
    with tempfile.TemporaryDirectory(prefix="lento_engines_", ignore_cleanup_errors=True) as tmp:
        for i, engine in enumerate(order):
            if i:
                why = f"{engine_label(order[i - 1])} failed" if tried[-1].get("error") else (
                    f"{engine_label(order[i - 1])}'s reading was flagged ({tried[-1]['estimate']:.0%})")
                print(f"      {why}: trying {engine_label(engine)} next", flush=True)
            out = Path(tmp) / engine / target.name
            try:
                status = available(config, engine, known)
                if status.installed:
                    announce(engine, item.pdf_path.name)
                parts, report = run_engine(engine, source or item.pdf_path, out, config, status)
                report.instruments_read = len(parts)
            except Exception as exc:
                if isinstance(exc, FlatOutOfCredits):
                    flat_out_of_credits(exc, known)
                tried.append({"engine": engine, "error": str(exc)[:300]})
                # "Flat is out of credits" says which engine already
                errors.append(str(exc) if isinstance(exc, FlatOutOfCredits) else f"{engine_label(engine)}: {exc}")
                continue
            tried.append({"engine": engine, "level": report.level, "estimate": round(report.estimate, 4)})
            read.append((engine, report, out))
            if best is None or better(report, best[2]):
                best = (engine, parts, report, out)
            if not wants_next(report, config.fallback):
                break
        if best is None:
            raise RuntimeError("; ".join(errors))
        engine, parts, report, out = best
        if len(tried) > 1:
            report.engines_tried = tried
            others = ", ".join(
                f"{engine_label(t['engine'])} " + ("failed" if t.get("error") else f"{t['estimate']:.0%}")
                for t in tried if t["engine"] != engine
            )
            report.problems.append(f"read by {engine_label(engine)} ({_pct(report)}), the best of the engines tried ({others})")
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(target.name + ".part")
        try:
            shutil.copyfile(out, partial)
            os.replace(partial, target)
        finally:
            partial.unlink(missing_ok=True)
        write_report(target, report)
        if spare is not None:
            others = [r for r in read if r[0] != engine]
            others.sort(key=lambda r: (not r[1].left_out, _LEVEL_RANK.get(r[1].level, 0), r[1].estimate), reverse=True)
            for name, other, path in others:
                copy = target.with_name(f"{target.stem}.{name}.musicxml")
                shutil.copyfile(path, copy)
                spare.append(Spare(name, copy, other))
    return engine, parts, report


def convert_single_pdf(
    item: PdfConversionItem,
    config: OMRConfig,
    availability: EngineAvailability | dict[str, EngineAvailability] | None = None,
) -> PdfConversionItem:
    """Convert one PDF with the configured engine, or with the engine order and fallback (config.engines,
    config.fallback). Failures are recorded on the item; nothing is written for them. availability: the engines'
    checks so far (one, or a dict that more are added to), so a batch checks each engine once."""
    order = engine_order(config)
    known: dict[str, EngineAvailability] = availability if isinstance(availability, dict) else (
        {availability.engine: availability} if availability else {})

    start_t = time.perf_counter()
    item.status = "converting"
    item.engine_used = order[0]
    item.error_message = ""
    item.detected_instruments = []
    item.quality = None

    out_dir = config.output_dir.resolve() if config.output_dir else item.pdf_path.parent
    target = out_dir / f"{item.pdf_path.stem}.musicxml"
    try:
        if config.overwrite_existing or not target.is_file():
            with tempfile.TemporaryDirectory(prefix="lento_clean_", ignore_cleanup_errors=True) as tmp:
                # "Crop score area" in the app: read a temporary copy of only the parts kept (crop.py)
                cropped = crop.prepare(item.pdf_path, Path(tmp))
                if cropped:
                    print(f"      reading only the cropped area: {cropped.note}", flush=True)
                pdf = cropped.path if cropped else item.pdf_path
                if not read_score_and_part(item, pdf, target, config, order, known, cropped.pages if cropped else None):
                    read_pdf(item, pdf, target, config, order, known)
                if cropped:
                    note_crop(item.quality, cropped)
                    write_report(target, item.quality)
                write_source(target, item.engine_used)
        item.output_musicxml_path = target
        item.status = "converted"
    except Exception as exc:
        if isinstance(exc, FlatOutOfCredits):
            flat_out_of_credits(exc, known)
        item.status = "failed"
        item.output_musicxml_path = None
        item.error_message = str(exc)
    finally:
        item.duration_sec = time.perf_counter() - start_t

    return item


def read_pdf(item: PdfConversionItem, pdf: Path, target: Path, config: OMRConfig, order: list[str],
             known: dict[str, EngineAvailability], spare: list[Spare] | None = None) -> None:
    """Cleans the PDF if it needs it, reads it with the engine (or the engine order) into target, and cross-checks it.
    What was used and how it went is put on the item. spare: see convert_in_order."""
    with tempfile.TemporaryDirectory(prefix="lento_read_", ignore_cleanup_errors=True) as tmp:
        source, cleaned = cleanup.prepare(pdf, Path(tmp), config.cleanup)
        if cleaned:
            print(f"      {cleaned}", flush=True)
        if len(order) == 1:
            status = available(config, order[0], known)
            if status.installed:
                announce(order[0], item.pdf_path.name)
            item.detected_instruments, item.quality = run_engine(order[0], source, target, config, status)
        else:
            item.engine_used, item.detected_instruments, item.quality = convert_in_order(
                item, target, config, order, known, source, spare)
        if cleaned:
            item.quality.problems.insert(0, cleaned)
        if config.crosscheck:
            cross_check(item, source, target, config, known)
        elif cleaned:
            write_report(target, item.quality)


def read_score_and_part(item: PdfConversionItem, pdf: Path, target: Path, config: OMRConfig, order: list[str],
                        known: dict[str, EngineAvailability], original: list[int] | None) -> bool:
    """A PDF that holds a full score and a separate part: reads the two on their own and joins them into target
    (score_and_part.py). False, with nothing written, when it isn't one or the two don't line up: read it whole.
    original: the page in the library's PDF of each page of a cropped copy."""
    if config.score_and_part == "off":
        return False
    found = score_and_part.find(pdf)
    if found is None:
        return False
    total = len(found.part) + len(found.score)
    print(f"      a separate part on page {_ranges(found.part)} and a full score on page {_ranges(found.score)}: "
          "reading each on its own", flush=True)
    readings: list[score_and_part.Reading] = []
    engines: list[str] = []
    spares: list[list[Spare]] = []
    with tempfile.TemporaryDirectory(prefix="lento_halves_", ignore_cleanup_errors=True) as tmp:
        try:
            done = 0
            for name, pages in (("part", found.part), ("score", found.score)):
                half = replace(item)
                out = Path(tmp) / name / target.name
                out.parent.mkdir()

                def on_page(path: Path, page: int, _pages: int, before: int = done) -> None:
                    if config.on_page:
                        config.on_page(path, before + page, total)

                read_pdf(half, score_and_part.write_pages(pdf, pages, Path(tmp) / f"{name}-pdf"), out,
                         replace(config, on_page=on_page, part_apart=name == "score"), order, known,
                         spare := [])
                assert half.quality is not None
                readings.append(score_and_part.Reading(out, half.quality, pages))
                engines.append(half.engine_used)
                spares.append(spare)
                done += len(pages)
            joined = Path(tmp) / target.name
            names, report, engine = join_halves(readings, engines, spares, joined, config.review_below)
        except FlatOutOfCredits:
            raise
        except Exception as exc:  # noqa: BLE001 - reading it whole can still work
            print(f"      the two could not be joined ({exc}): reading the PDF whole", flush=True)
            return False
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(target.name + ".part")
        try:
            shutil.copyfile(joined, partial)
            os.replace(partial, target)
        finally:
            partial.unlink(missing_ok=True)
    item.engine_used, item.detected_instruments, item.quality = engine, names, report
    write_report(target, report)
    return True


def join_halves(readings: list[score_and_part.Reading], engines: list[str], spares: list[list[Spare]], out: Path,
                review_below: float) -> tuple[list[str], QualityReport, str]:
    """Joins the part and the score. The reading that looks best on its own can still lack bars the other half has, so
    when the two don't line up, the readings by the other engines are tried too. Returns (part names, report, the
    engine that read the score). Raises the first failure when no two line up."""
    choices = [
        [(engine, reading)] + [(s.engine, score_and_part.Reading(s.path, s.report, reading.pages)) for s in others]
        for reading, engine, others in zip(readings, engines, spares, strict=True)
    ]
    pairs = sorted(((i, j) for i in range(len(choices[0])) for j in range(len(choices[1]))), key=lambda p: (sum(p), p))
    first: Exception | None = None
    for i, j in pairs:
        (part_engine, part), (score_engine, score) = choices[0][i], choices[1][j]
        try:
            names, report = score_and_part.join(part, score, out, review_below)
        except Exception as exc:  # noqa: BLE001 - another reading may line up
            first = first or exc
            continue
        if first:
            note = (f"the best readings of the two did not line up ({first}); these do: the part read by "
                    f"{engine_label(part_engine)}, the score by {engine_label(score_engine)}")
            print(f"      {note}", flush=True)
            report.problems.insert(1, note)
        return names, report, score_engine
    assert first is not None
    raise first


def note_crop(report: QualityReport, cropped: crop.Cropped) -> None:
    """Puts the page numbers in a reading of a cropped copy back to the original PDF's, and says what was read."""
    report.problems = [crop.map_pages(p, cropped.pages) for p in report.problems]
    report.problems.insert(0, f"read only the cropped area: {cropped.note}")
    report.crop = {"pages": cropped.pages}


def write_source(target: Path, engine: str) -> None:
    """<score stem>.source.json beside a new reading: which engine made it, so the library can tell Lento's
    conversions from MusicXML added by hand (lento_library.library.source_of)."""
    import datetime
    import json

    by = "flat" if engine == "flat" else "lento"
    data = {"by": by, "engine": engine, "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
    try:
        target.with_name(f"{target.stem}.source.json").write_text(json.dumps(data) + "\n", encoding="utf-8")
    except OSError:
        pass


def second_engine(used: str, config: OMRConfig, known: dict[str, EngineAvailability]) -> str | None:
    """The engine to cross-check a reading with: the first installed one of CROSSCHECK_ENGINES that isn't the one
    used (and that can run here: homr and Legato need the GPU under --gpu force)."""
    for name in CROSSCHECK_ENGINES:
        if name == used:
            continue
        st = available(config, name, known)
        if st.installed and (name == "audiveris" or config.gpu != "force" or st.cuda):
            return name
    return None


def cross_check(item: PdfConversionItem, source: Path, target: Path, config: OMRConfig,
                known: dict[str, EngineAvailability]) -> None:
    """Reads the PDF again with a second engine and marks the bars the two disagree on in the kept reading's
    report. A missing second engine, or one that fails, is noted and nothing else changes: the first reading
    stands either way."""
    report = item.quality
    if report is None:
        return
    other = second_engine(item.engine_used, config, known)
    if other is None:
        report.problems.append("not cross-checked: no second engine installed")
        write_report(target, report)
        return
    print(f"      cross-checking with {engine_label(other)}", flush=True)
    with tempfile.TemporaryDirectory(prefix="lento_cross_", ignore_cleanup_errors=True) as tmp:
        out = Path(tmp) / target.name
        try:
            run_engine(other, source, out, replace(config, crosscheck=False, on_page=None), available(config, other, known))
            result = agreement.compare(target, out, engine_label(other))
        except Exception as exc:
            report.problems.append(f"not cross-checked: {engine_label(other)} failed ({str(exc)[:120]})")
            write_report(target, report)
            return
    report.crosscheck = {"engine": other, "agree": round(result.share, 4), "bars": result.bars,
                         "missing_runs": [list(r) for r in result.missing_runs]}
    for at, reasons in result.differ.items():
        known_reasons = report.suspicious.setdefault(at, [])
        known_reasons += [r for r in reasons if r not in known_reasons]
    report.problems.append(result.summary())
    if result.worth_review and report.level == "good":
        report.level = "review"
    write_report(target, report)


def batch_convert_pdfs(
    items: list[PdfConversionItem],
    config: OMRConfig,
    progress_callback: Callable[[PdfConversionItem, int, int], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> list[PdfConversionItem]:
    """Batch-convert all selected PdfConversionItems in order. Each engine is checked once, when first needed."""
    selected_items = [it for it in items if it.selected]
    total = len(selected_items)
    known: dict[str, EngineAvailability] = {}

    for idx, item in enumerate(selected_items, start=1):
        if cancel_check and cancel_check():
            break
        convert_single_pdf(item, config, known)
        if progress_callback:
            progress_callback(item, idx, total)

    return items


def engines_found(config: OMRConfig | None = None) -> dict[str, bool]:
    """Which engines are installed on this PC, by a quick look for their programs (no GPU session or Java start),
    for the app's Settings to show (lento-library's watcher puts this in requests/_status.json)."""
    cfg = config or OMRConfig()
    return {
        "homr": discover_homr_python(cfg.homr_python) is not None,
        "legato": discover_legato_python(cfg.legato_python) is not None,
        "audiveris": discover_audiveris(cfg.audiveris_path) is not None,
        "flat": bool(flat_token(cfg)),
    }
