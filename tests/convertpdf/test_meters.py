"""Putting back time signature changes that were missed (lento_convertpdf/meters.py)."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from lento_convertpdf.meters import fix_meters

LENGTHS = {"8": 2, "4": 4, "4.": 6, "2": 8, "2.": 12, "1": 16}  # divisions = 4
TYPES = {"8": "eighth", "4": "quarter", "2": "half", "1": "whole"}


def bar(notes: str, time: str = "", first: bool = False) -> str:
    """'4 8 r4 4.' : notes by value, r = rest, t = in a triplet, R16 = a whole-bar rest of that length."""
    attributes = "<divisions>4</divisions>" if first else ""
    if time:
        beats, beat_type = time.split("/")
        attributes += f"<time><beats>{beats}</beats><beat-type>{beat_type}</beat-type></time>"
    out = f"<attributes>{attributes}</attributes>" if attributes else ""
    for word in notes.split():
        if word[0] == "R":
            out += f"<note><rest measure='yes'/><duration>{word[1:]}</duration><voice>1</voice></note>"
            continue
        value = word.lstrip("rt")
        pitch = "<rest/>" if word[0] == "r" else "<pitch><step>D</step><octave>3</octave></pitch>"
        triplet = "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>"
        out += (f"<note>{pitch}<duration>{LENGTHS[value]}</duration><voice>1</voice><type>{TYPES[value[0]]}</type>"
                f"{'<dot/>' if '.' in value else ''}{triplet if word[0] == 't' else ''}</note>")
    return out


def score(tmp_path: Path, *parts: list[str]) -> Path:
    body = "".join(f'<part id="P{k}">' + "".join(f'<measure number="{i}">{m}</measure>' for i, m in enumerate(bars, 1)) + "</part>"
                   for k, bars in enumerate(parts))
    path = tmp_path / "score.musicxml"
    path.write_text(f"<score-partwise>{body}</score-partwise>")
    return path


def times(path: Path, part: int = 0) -> dict[int, str]:
    measures = ET.parse(path).getroot().findall("part")[part].findall("measure")
    return {i: f"{t.findtext('beats')}/{t.findtext('beat-type')}" for i, m in enumerate(measures, 1)
            for t in m.findall("attributes/time")}


def test_a_missed_change_is_put_back_and_ends_where_the_old_time_returns(tmp_path: Path) -> None:
    path = score(tmp_path, [bar("4 4 4", "3/4", True)] + [bar("4 2")] * 3 + [bar("4 4 2")] * 5 + [bar("R12")] + [bar("4 4 4")] * 3)
    assert fix_meters(path) == [(5, (4, 4))]
    assert times(path) == {1: "3/4", 5: "4/4", 11: "3/4"}
    rest = ET.parse(path).getroot().findall("part/measure")[9]
    assert rest.findtext("note/duration") == "16"  # a whole-bar rest lasts a bar of the new time
    assert fix_meters(path) == []


def test_a_misread_signature_is_replaced(tmp_path: Path) -> None:
    path = score(tmp_path, [bar("4 4", "2/4", True)] * 1 + [bar("2")] * 3 + [bar("4 4 8", "3/4")] + [bar("4 4 2")] * 3)
    assert fix_meters(path) == [(5, (4, 4))]
    assert times(path) == {1: "2/4", 5: "4/4"}


def test_a_few_wrong_bars_are_reading_mistakes(tmp_path: Path) -> None:
    path = score(tmp_path, [bar("4 4 4", "3/4", True)] * 1 + [bar("4 2")] * 3 + [bar("4 4 2")] * 3 + [bar("4 2")] * 3)
    before = path.read_text()
    assert fix_meters(path) == []
    assert path.read_text() == before


@pytest.mark.parametrize("time, notes", [
    ("2/4", "8 8 8 8 8 8"),  # triplets without a 3
    ("2/4", "4 8 4 8"),
    ("6/8", "t8 t8 t8 t8"),  # plain eighths taken for triplets
    ("4/4", "4 4"),  # barlines read too often
    ("2/4", "2 2"),  # barlines missed
])
def test_runs_with_another_explanation_are_left_alone(tmp_path: Path, time: str, notes: str) -> None:
    fits = {"2/4": "4 4", "6/8": "4. 4.", "4/4": "2 2"}[time]
    assert fix_meters(score(tmp_path, [bar(fits, time, True)] + [bar(fits)] * 3 + [bar(notes)] * 6)) == []


def test_three_quarters_or_six_eighths(tmp_path: Path) -> None:
    start = [bar("2 2", "4/4", True)] + [bar("1")] * 3
    assert fix_meters(score(tmp_path, start + [bar("4. 4.")] * 4)) == [(5, (6, 8))]
    assert fix_meters(score(tmp_path, start + [bar("4 4 4")] * 4)) == [(5, (3, 4))]


def test_all_parts_change_together_or_not_at_all(tmp_path: Path) -> None:
    cello = [bar("2.", "3/4", True)] + [bar("2.")] * 3 + [bar("4 4 2")] * 4
    piano = [bar("2.", "3/4", True)] + [bar("2.")] * 3 + [bar("2 2")] * 4
    path = score(tmp_path, cello, piano)
    assert fix_meters(path) == [(5, (4, 4))]
    assert times(path, 0) == times(path, 1) == {1: "3/4", 5: "4/4"}
    assert fix_meters(score(tmp_path, cello, [bar("2.", "3/4", True)] + [bar("2.")] * 7)) == []
