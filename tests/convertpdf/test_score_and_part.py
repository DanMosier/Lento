"""Tests for a PDF that holds a full score and a separate part: telling the pages apart, reading the two on their own
and joining them into one score.

Run just these with:  python -m pytest tests/convertpdf/test_score_and_part.py -v
"""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace

import pypdf
import pytest
from PIL import Image, ImageDraw

from lento_convertpdf import layout_check, omr_engines, piano_only
from lento_convertpdf import score_and_part as S
from lento_convertpdf.homr_runner import EngineAvailability, OMRConfig
from lento_convertpdf.models import PdfConversionItem
from lento_convertpdf.quality import QualityReport

NOTES = "cdefgabcdefgabcdefgabcde"


@pytest.mark.parametrize("staves, score, part", [
    ([3, 3, 1], [1, 2], [3]),
    ([1, 3, 3], [2, 3], [1]),
    ([1, 1, 0, 3, 3, 2, 0], [4, 5, 6], [1, 2]),  # blank pages belong to neither; two staves: the piano alone
    ([3, 3, 3, 1, 3, 3, 3, 1, 1], [1, 2, 3, 4, 5, 6, 7], [8, 9]),  # one page misread
])
def test_tells_the_pages_apart(staves, score, part):
    assert S.halves(staves) == S.Halves(score, part)


@pytest.mark.parametrize("staves", [
    [], [0, 0], [1, 1, 1], [3, 3, 3], [2, 2, 1],  # no music, a part, a score, piano music and something else
    [1, 3, 3, 1],  # a part on both sides
    [3, 1, 3, 1],  # several pieces, each with its part
    [0] + [3] * 7 + [1] * 3 + [0] + [3] * 7 + [1] * 3,  # the same, with few enough part pages to look like misread ones
])
def test_reads_anything_else_whole(staves):
    assert S.halves(staves) is None


def draw_page(systems: int, staves: int, left_line: bool = True) -> Image.Image:
    img = Image.new("L", (1240, 1754), 255)
    d = ImageDraw.Draw(img)
    y = 150
    for _ in range(systems):
        tops = [y + 110 * k for k in range(staves)]
        for top in tops:
            for line in range(5):
                d.line([(100, top + 12 * line), (1140, top + 12 * line)], fill=0, width=2)
            for x in range(300, 1141, 210):
                d.line([(x, top), (x, top + 48)], fill=0, width=3)
        if staves > 1:
            if left_line:
                d.line([(100, tops[0]), (100, tops[-1] + 48)], fill=0, width=3)
            for x in range(300, 1141, 210):  # the piano's barlines run through both of its staves
                d.line([(x, tops[-2]), (x, tops[-1] + 48)], fill=0, width=3)
        y = tops[-1] + 150
    return img


def draw_pdf(path: Path, pages: list[Image.Image]) -> Path:
    pages[0].save(path, "PDF", resolution=150, save_all=True, append_images=pages[1:])
    return path


def test_counts_staves_on_real_pages_even_without_the_line_at_the_left(tmp_path):
    pdf = draw_pdf(tmp_path / "piece.pdf", [draw_page(4, 3), draw_page(4, 3, left_line=False), draw_page(9, 1)])
    assert S.page_staves(pdf) == [3, 3, 1]
    assert S.find(pdf) == S.Halves([1, 2], [3])


# ---- the conversion ----

def score_xml(parts: list[tuple[str, str, int]]) -> str:
    """One bar of a whole note per letter; two staves add a left hand."""
    names = "".join(f'<score-part id="P{i}"><part-name>{n}</part-name></score-part>' for i, (n, _, _) in enumerate(parts, 1))
    body = ""
    for i, (_, notes, staves) in enumerate(parts, 1):
        body += f'<part id="P{i}">'
        for k, step in enumerate(notes, 1):
            attrs = "" if k > 1 else ("<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>"
                                      f"<staves>{staves}</staves></attributes>")
            left = "" if staves == 1 else ("<backup><duration>4</duration></backup><note><pitch><step>C</step><octave>2</octave>"
                                           "</pitch><duration>4</duration><voice>5</voice><staff>2</staff></note>")
            body += (f'<measure number="{k}">{attrs}<note><pitch><step>{step.upper()}</step><octave>3</octave></pitch>'
                     f"<duration>4</duration><voice>1</voice></note>{left}</measure>")
        body += "</part>"
    return f'<?xml version="1.0"?><score-partwise version="4.0"><part-list>{names}</part-list>{body}</score-partwise>'


def convert(tmp_path, monkeypatch, part: str, score: str, reports: dict | None = None, **config):
    """Converts a three-page PDF (score, score, part) with a stand-in engine. Returns (item, pages of each reading)."""
    pdf = draw_pdf(tmp_path / "piece.pdf", [draw_page(4, 3), draw_page(4, 3), draw_page(9, 1)])
    read: list[int] = []

    def run_engine(engine, pdf_path, target, cfg, status):
        pages = len(pypdf.PdfReader(str(pdf_path)).pages)
        read.append(pages)
        assert pdf_path.name == "piece.pdf"
        if cfg.on_page:
            cfg.on_page(pdf_path, pages, pages)
        target.write_text({1: part, 2: score, 3: score_xml([("Whole", NOTES, 1)])}[pages], encoding="utf-8")
        return ["x"], (reports or {}).get(pages) or QualityReport(1.0, "good", len(NOTES))

    monkeypatch.setattr(omr_engines, "run_engine", run_engine)
    monkeypatch.setattr(omr_engines, "check_engine", lambda config, engine=None: EngineAvailability(engine or "homr", True, "", "Ready", "", cuda=True))
    item = omr_engines.convert_single_pdf(PdfConversionItem(pdf_path=pdf, relative_path=pdf.name), OMRConfig(cleanup="off", **config))
    assert item.status == "converted", item.error_message
    return item, read


def test_reads_the_two_apart_and_joins_them(tmp_path, monkeypatch):
    seen: list[tuple[int, int]] = []
    item, read = convert(tmp_path, monkeypatch, score_xml([("Cello", NOTES, 1)]), score_xml([("Voice", NOTES, 1), ("Piano", NOTES, 2)]),
                         on_page=lambda pdf, page, pages: seen.append((page, pages)))
    assert read == [1, 2]
    assert seen == [(1, 3), (3, 3)]  # progress counts through the whole PDF
    root = ET.parse(tmp_path / "piece.musicxml").getroot()
    assert [n.text for n in root.findall("part-list/score-part/part-name")] == ["Cello", "Piano"]
    assert [len(p.findall("measure")) for p in root.findall("part")] == [len(NOTES)] * 2
    fields = {f.get("name"): f.text for f in root.iter("miscellaneous-field")}
    assert fields == {S.PART_PAGES: "3", S.SCORE_PAGES: "1-2"}
    assert item.detected_instruments == ["Cello", "Piano"]
    assert item.quality.level == "good"
    assert "were read on their own and joined" in item.quality.problems[0]
    assert (tmp_path / "piece.source.json").is_file()


def test_a_bar_only_one_of_them_has_is_flagged(tmp_path, monkeypatch):
    missing = NOTES[:10] + NOTES[11:]
    item, _ = convert(tmp_path, monkeypatch, score_xml([("Cello", missing, 1)]), score_xml([("Voice", NOTES, 1), ("Piano", NOTES, 2)]))
    assert item.quality.level == "review"
    assert item.quality.suspicious[11] == ["not in the separate part, so a bar of rest was put in"]
    report = json.loads((tmp_path / "piece.quality.json").read_text(encoding="utf-8"))
    assert list(report["suspicious_measures"]) == ["11"]


def test_findings_move_to_the_joined_bars_and_the_pdfs_pages(tmp_path, monkeypatch):
    missing = NOTES[:4] + NOTES[5:]  # the part's bar 5 is the joined score's bar 6
    reports = {
        1: QualityReport(0.9, "review", 23, suspicious={5: ["Audiveris reads it differently", "too short"]},
                         problems=["homr was unsure about staves on page 1"]),
        2: QualityReport(0.97, "good", 24, problems=["homr was unsure about staves on page 2"]),
    }
    item, _ = convert(tmp_path, monkeypatch, score_xml([("Cello", missing, 1)]), score_xml([("Voice", NOTES, 1), ("Piano", NOTES, 2)]), reports)
    assert item.quality.suspicious[6] == ["Audiveris reads it differently"]  # "too short" isn't true of the joined bar
    assert "separate part: homr was unsure about staves on page 3" in item.quality.problems
    assert "full score: homr was unsure about staves on page 2" in item.quality.problems
    assert item.quality.level == "review" and item.quality.estimate <= 0.9


def test_two_that_are_not_the_same_music_are_read_whole(tmp_path, monkeypatch):
    item, read = convert(tmp_path, monkeypatch, score_xml([("Cello", "cde", 1)]), score_xml([("Piano", NOTES, 2)]))
    assert read == [1, 2, 3]
    assert item.detected_instruments == ["x"]


def test_can_be_turned_off(tmp_path, monkeypatch):
    _, read = convert(tmp_path, monkeypatch, "", "", score_and_part="off")
    assert read == [3]


def test_the_scores_missing_solo_line_is_no_problem_but_a_missing_line_of_music_is():
    trace = {"pages": [{"systems": [1, 1, 1], "staves": 6}]}  # three lines of piano, read without the solo above
    assert layout_check.missing_staves([9], trace) == [(1, 6, 9)]
    assert layout_check.missing_staves([9], trace, part_apart=True) == []
    assert layout_check.missing_staves([12], trace, part_apart=True) == [(1, 6, 12)]


def test_when_the_best_readings_do_not_line_up_another_engines_does(tmp_path, monkeypatch):
    """Audiveris looks surer of the score but lost most of its bars: homr's reading of it is the one to join."""
    pdf = draw_pdf(tmp_path / "piece.pdf", [draw_page(4, 3), draw_page(4, 3), draw_page(9, 1)])
    read: list[tuple[str, int]] = []

    def run_engine(engine, pdf_path, target, cfg, status):
        pages = len(pypdf.PdfReader(str(pdf_path)).pages)
        read.append((engine, pages))
        target.parent.mkdir(parents=True, exist_ok=True)
        if pages == 1:
            target.write_text(score_xml([("Cello", NOTES, 1)]), encoding="utf-8")
            return ["Cello"], QualityReport(1.0, "good", len(NOTES))
        notes, report = {"homr": (NOTES, QualityReport(0.85, "review", 24)), "audiveris": (NOTES[:9], QualityReport(0.99, "review", 9))}[engine]
        target.write_text(score_xml([("Piano", notes, 2)]), encoding="utf-8")
        return ["Piano"], report

    monkeypatch.setattr(omr_engines, "run_engine", run_engine)
    monkeypatch.setattr(omr_engines, "check_engine", lambda config, engine=None: EngineAvailability(engine or "homr", True, "", "Ready", "", cuda=True))
    config = OMRConfig(cleanup="off", engines=("homr", "audiveris"), fallback="review")
    item = omr_engines.convert_single_pdf(PdfConversionItem(pdf_path=pdf, relative_path=pdf.name), config)
    assert item.status == "converted", item.error_message
    assert read == [("homr", 1), ("homr", 2), ("audiveris", 2)]  # never read whole
    root = ET.parse(tmp_path / "piece.musicxml").getroot()
    assert [len(p.findall("measure")) for p in root.findall("part")] == [len(NOTES)] * 2
    assert item.engine_used == "homr"
    assert "the score by homr" in item.quality.problems[1]
    assert sorted(p.name for p in tmp_path.glob("*.musicxml")) == ["piece.musicxml"]


@pytest.mark.parametrize("line, joins", [("Voice", True), (None, False)])
def test_a_reading_with_music_left_out_joins_only_by_its_notes(tmp_path, line, joins):
    """The first movement alone can have as many bars as another piece's part."""
    part, score = tmp_path / "part.musicxml", tmp_path / "score.musicxml"
    part.write_text(score_xml([("Cello", NOTES, 1)]), encoding="utf-8")
    score.write_text(score_xml([*([(line, NOTES, 1)] if line else []), ("Piano", NOTES[::-1], 2)]), encoding="utf-8")
    readings = [S.Reading(part, QualityReport(1.0, "good", 24), [3]),
                S.Reading(score, QualityReport(0.9, "review", 24, left_out=True), [1, 2])]
    if joins:
        assert S.join(*readings, tmp_path / "out.musicxml", 0.8)[0] == ["Cello", "Piano"]
    else:
        with pytest.raises(S.NotTheSameMusic, match="left out"):
            S.join(*readings, tmp_path / "out.musicxml", 0.8)


class Staff:
    def __init__(self, top: float, size: float = 14.0, grand: bool = False) -> None:
        self.min_y, self.average_unit_size, self.is_grandstaff = top, size, grand

    def merge(self, other: Staff) -> Staff:
        return Staff(self.min_y, self.average_unit_size, True)


def rows(*systems: list[Staff]) -> list[SimpleNamespace]:
    return [SimpleNamespace(staffs=s) for s in systems]


def test_picks_the_piano_whether_or_not_the_small_line_above_it_was_found():
    page = rows(
        [Staff(100, 9.4), Staff(200, grand=True)],
        [Staff(500, grand=True)],
        [Staff(800, 9.4), Staff(900), Staff(1000)],
        [Staff(1200), Staff(1300)],
        [Staff(1500, 9.4)],
    )
    found = piano_only.pianos(page)
    assert [(s.min_y, s.is_grandstaff) for s in found] == [(200, True), (500, True), (900, True), (1200, True)]


@pytest.mark.parametrize("page", [
    rows([Staff(100), Staff(200, grand=True)], [Staff(500), Staff(600)]),  # the solo line is as big as the piano's
    rows([Staff(100, 9.4), Staff(200, grand=True)], [Staff(500, 9.4), Staff(600)]),  # one of the piano's is missing
    rows([Staff(100, 9.4), Staff(200, grand=True)], [Staff(500)]),
    rows([Staff(100, grand=True), Staff(300, grand=True)]),
    rows([Staff(100)], [Staff(200)]),
])
def test_never_guesses_which_staves_are_the_pianos(page):
    assert piano_only.pianos(page) is None
