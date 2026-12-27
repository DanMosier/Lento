"""Tests for the engine order and fallback: try the next OMR engine when the first one's result looks wrong.

The engines themselves are stood in for (fake_engines below), so these run in a second without homr or Legato.
Run just these with:  python -m pytest tests/convertpdf/test_engine_order.py -v
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from lento_convertpdf import omr_engines
from lento_convertpdf.cli import main as cli_main
from lento_convertpdf.homr_runner import EngineAvailability, OMRConfig, write_report
from lento_convertpdf.models import PdfConversionItem
from lento_convertpdf.omr_engines import (
    better,
    convert_single_pdf,
    engine_order,
    wants_next,
)
from lento_convertpdf.quality import QualityReport


def report(level: str, estimate: float) -> QualityReport:
    return QualityReport(estimate=estimate, level=level, measures=10)


@pytest.fixture
def fake_engines(monkeypatch):
    """fake_engines({"homr": ("unreliable", 0.6), "legato": ("good", 0.97)}): each engine 'reads' the PDF with that
    quality. A string instead of a tuple makes that engine fail with that message. Returns the engines run, in order."""
    ran: list[str] = []
    checked: list[str] = []

    def install(results: dict[str, tuple[str, float] | str], installed: tuple[str, ...] = ("homr", "legato", "audiveris")):
        def run_engine(engine, pdf_path, target, config, status):
            ran.append(engine)
            if not status.installed:
                raise RuntimeError(status.details)
            result = results[engine]
            if isinstance(result, str):
                raise RuntimeError(result)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(f"<score-partwise>read by {engine}</score-partwise>", encoding="utf-8")
            rep = report(*result)
            write_report(target, rep)
            return ["Cello"], rep

        def check_engine(config, engine=None):
            name = engine or config.engine
            checked.append(name)
            ok = name in installed
            return EngineAvailability(name, ok, "", "Ready" if ok else f"{name} not found", "", cuda=True)

        monkeypatch.setattr(omr_engines, "run_engine", run_engine)
        monkeypatch.setattr(omr_engines, "check_engine", check_engine)
        return ran, checked

    return install


def item_for(tmp_path: Path) -> PdfConversionItem:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF-1.4 stand-in")
    return PdfConversionItem(pdf_path=pdf, relative_path=pdf.name)


def written(tmp_path: Path) -> str:
    return (tmp_path / "piece.musicxml").read_text(encoding="utf-8")


# --- the rules ------------------------------------------------------------------------------------------------


def test_order_defaults_to_the_one_engine():
    assert engine_order(OMRConfig()) == ["homr"]
    assert engine_order(OMRConfig(engine="legato")) == ["legato"]


def test_order_with_fallback_off_uses_only_the_first_choice():
    assert engine_order(OMRConfig(engines=("legato", "homr"))) == ["legato"]


def test_order_skips_unknown_and_repeated_engines():
    config = OMRConfig(engines=("oemer", "homr", "homr", "legato"), fallback="review")
    assert engine_order(config) == ["homr", "legato"]


def test_unknown_single_engine_is_an_error():
    with pytest.raises(ValueError):
        engine_order(OMRConfig(engine="oemer"))


@pytest.mark.parametrize(
    ("level", "fallback", "expected"),
    [
        ("unreliable", "unreliable", True),
        ("review", "unreliable", False),  # flagged for checking, but not likely wrong
        ("review", "review", True),
        ("good", "review", False),
        ("unreliable", "off", False),
    ],
)
def test_when_the_next_engine_is_tried(level, fallback, expected):
    assert wants_next(report(level, 0.5), fallback) is expected


def test_better_level_wins_before_estimate():
    assert better(report("review", 0.90), report("unreliable", 0.99))
    assert better(report("unreliable", 0.70), report("unreliable", 0.60))
    assert not better(report("unreliable", 0.60), report("unreliable", 0.60))  # a tie keeps the earlier engine


def test_a_reading_with_much_music_left_out_never_beats_a_whole_one():
    first_movement_only = report("review", 1.0)
    first_movement_only.left_out, first_movement_only.measures = True, 3
    assert not better(first_movement_only, report("unreliable", 0.69))
    assert better(report("unreliable", 0.69), first_movement_only)


def test_a_reading_missing_only_a_few_bars_can_win():
    short, whole = report("review", 0.83), report("unreliable", 0.0)
    short.left_out, short.measures, whole.measures = True, 6, 7
    assert better(short, whole) and not better(whole, short)
    short.measures = 3
    assert not better(short, whole)
    short.measures, whole.instruments_read = 6, 2  # the cello part without its piano
    assert not better(short, whole)
    whole.instruments_read, whole.level = 0, "review"  # no better level: the whole one stays
    assert better(whole, short)


# --- converting -----------------------------------------------------------------------------------------------


def test_good_first_result_never_runs_the_second_engine(fake_engines, tmp_path):
    ran, checked = fake_engines({"homr": ("good", 0.99), "legato": ("good", 1.0)})
    config = OMRConfig(engines=("homr", "legato"), fallback="unreliable")
    item = convert_single_pdf(item_for(tmp_path), config)
    assert item.status == "converted" and item.engine_used == "homr"
    assert ran == ["homr"] and checked == ["homr"]  # Legato isn't even checked: no time lost
    assert "read by homr" in written(tmp_path)
    assert not (tmp_path / "piece.quality.json").exists()


def test_likely_wrong_result_tries_the_next_engine_and_keeps_the_better(fake_engines, tmp_path):
    ran, _ = fake_engines({"homr": ("unreliable", 0.60), "legato": ("review", 0.90)})
    config = OMRConfig(engines=("homr", "legato"), fallback="unreliable")
    item = convert_single_pdf(item_for(tmp_path), config)
    assert ran == ["homr", "legato"]
    assert item.status == "converted" and item.engine_used == "legato"
    assert "read by legato" in written(tmp_path)
    saved = json.loads((tmp_path / "piece.quality.json").read_text(encoding="utf-8"))
    assert [t["engine"] for t in saved["engines_tried"]] == ["homr", "legato"]
    assert "read by Legato-2" in saved["summary"] and "homr 60%" in saved["summary"]


def test_when_both_are_flagged_the_higher_estimate_is_kept(fake_engines, tmp_path):
    ran, _ = fake_engines({"homr": ("unreliable", 0.70), "legato": ("unreliable", 0.40)})
    config = OMRConfig(engines=("homr", "legato"), fallback="unreliable")
    item = convert_single_pdf(item_for(tmp_path), config)
    assert ran == ["homr", "legato"]
    assert item.engine_used == "homr" and "read by homr" in written(tmp_path)
    assert item.quality is not None and item.quality.level == "unreliable"


def test_review_setting_also_tries_next_for_a_merely_flagged_result(fake_engines, tmp_path):
    ran, _ = fake_engines({"homr": ("review", 0.90), "legato": ("good", 0.97)})
    item = convert_single_pdf(item_for(tmp_path), OMRConfig(engines=("homr", "legato"), fallback="review"))
    assert ran == ["homr", "legato"] and item.engine_used == "legato"
    assert not (tmp_path / "piece.quality.json").exists()  # a good result leaves no report behind


def test_unreliable_setting_keeps_a_merely_flagged_result(fake_engines, tmp_path):
    ran, _ = fake_engines({"homr": ("review", 0.90), "legato": ("good", 0.97)})
    item = convert_single_pdf(item_for(tmp_path), OMRConfig(engines=("homr", "legato"), fallback="unreliable"))
    assert ran == ["homr"] and item.engine_used == "homr"


def test_a_failed_or_missing_engine_passes_on_to_the_next(fake_engines, tmp_path):
    ran, _ = fake_engines({"homr": "homr crashed", "legato": ("good", 0.97)}, installed=("homr", "legato"))
    config = OMRConfig(engines=("audiveris", "homr", "legato"), fallback="unreliable")
    item = convert_single_pdf(item_for(tmp_path), config)
    assert ran == ["audiveris", "homr", "legato"]
    assert item.status == "converted" and item.engine_used == "legato"


def test_every_engine_failing_keeps_the_earlier_score(fake_engines, tmp_path):
    fake_engines({"homr": "homr crashed", "legato": "out of memory"})
    earlier = tmp_path / "piece.musicxml"
    earlier.write_text("earlier result", encoding="utf-8")
    item = convert_single_pdf(item_for(tmp_path), OMRConfig(engines=("homr", "legato"), fallback="review"))
    assert item.status == "failed"
    assert "homr: homr crashed" in item.error_message and "Legato-2: out of memory" in item.error_message
    assert earlier.read_text(encoding="utf-8") == "earlier result"


def test_a_batch_checks_each_engine_once(fake_engines, tmp_path):
    _, checked = fake_engines({"homr": ("unreliable", 0.5), "legato": ("good", 0.97)})
    items = []
    for name in ("a", "b", "c"):
        pdf = tmp_path / f"{name}.pdf"
        pdf.write_bytes(b"%PDF-1.4")
        items.append(PdfConversionItem(pdf_path=pdf, relative_path=pdf.name))
    omr_engines.batch_convert_pdfs(items, OMRConfig(engines=("homr", "legato"), fallback="unreliable"))
    assert all(it.engine_used == "legato" for it in items)
    assert checked == ["homr", "legato"]


# --- the command line (what lento-library's watcher runs) -------------------------------------------------------


def test_cli_passes_the_order_and_fallback(fake_engines, tmp_path, capsys):
    ran, _ = fake_engines({"homr": ("unreliable", 0.5), "legato": ("good", 0.97)})
    item_for(tmp_path)
    code = cli_main([str(tmp_path), "--engines", "homr,oemer,legato", "--fallback", "unreliable", "--gpu", "auto"])
    out = capsys.readouterr().out
    assert code == 0 and ran == ["homr", "legato"]
    assert "Skipping unknown engine(s): oemer" in out
    assert "homr then Legato-2" in out and "engine used: Legato-2" in out


def test_cli_lists_installed_engines(monkeypatch, capsys):
    monkeypatch.setattr(omr_engines, "discover_homr_python", lambda _p="": Path("python.exe"))
    monkeypatch.setattr(omr_engines, "discover_legato_python", lambda _p="": None)
    monkeypatch.setattr(omr_engines, "discover_audiveris", lambda _p="": None)
    from lento_convertpdf import cli

    monkeypatch.setattr(cli, "engines_found", omr_engines.engines_found)
    monkeypatch.delenv("FLAT_API_TOKEN", raising=False)
    assert cli_main(["--list-engines"]) == 0
    assert json.loads(capsys.readouterr().out) == {"engines": {"homr": True, "legato": False, "audiveris": False, "flat": False}}
    monkeypatch.setenv("FLAT_API_TOKEN", "tok")  # Flat counts as installed once its token is set
    assert cli_main(["--list-engines"]) == 0
    assert json.loads(capsys.readouterr().out)["engines"]["flat"] is True
