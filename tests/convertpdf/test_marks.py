"""Tests for the check marks written above flagged measures (marks.py)."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

from lento_convertpdf.marks import MARK_ID, clear_marks, flags_from_report, mark_measures, mark_tree
from lento_convertpdf.quality import assess, recheck

from test_repair import note, octave, score


def marks(path: Path) -> dict[str, str]:
    root = ET.parse(path).getroot()
    return {w.get("id"): w.text for w in root.iter("words") if (w.get("id") or "").startswith(MARK_ID)}


def test_flags_combine_suspicious_measures_repairs_and_extra():
    data = {"suspicious_measures": {"2": ["measure length does not add up"]}, "repairs": {"measures": {"slur": [2, 5], "tie": [5]}}}
    assert flags_from_report(data, {7: ["notes too low for cello"]}) == {
        2: ["measure length does not add up", "broken slur left out"],
        5: ["broken slur left out", "broken tie left out"],
        7: ["notes too low for cello"],
    }
    assert flags_from_report({}) == {}


def test_marks_are_written_once_and_replaced(tmp_path: Path):
    path = tmp_path / "a.musicxml"
    ET.ElementTree(score(note() * 4, note() * 4, note() * 4)).write(path)
    assert mark_measures(path, {2: ["a", "b"], 9: ["outside the score"]}) == 1
    assert marks(path) == {f"{MARK_ID}2": "check m. 2: a; b"}
    # the mark sits before the measure's first note, and leaves its rhythm alone
    m2 = ET.parse(path).getroot().find("part").findall("measure")[1]
    assert m2[0].tag == "direction"
    assert not assess(path).suspicious
    # written again: the old ones go first
    mark_measures(path, {3: ["c"]})
    assert marks(path) == {f"{MARK_ID}3": "check m. 3: c"}
    mark_measures(path, {})
    assert marks(path) == {}


def test_clear_leaves_other_words_alone():
    root = score(note() * 4)
    m = root.find("part/measure")
    m.insert(0, ET.fromstring('<direction><direction-type><words>dolce</words></direction-type></direction>'))
    mark_tree(root, {1: ["x"]})
    assert clear_marks(root) == 1 and [w.text for w in root.iter("words")] == ["dolce"]


def test_recheck_marks_the_measures_it_flags(tmp_path: Path):
    path = tmp_path / "a.musicxml"
    ET.ElementTree(score(octave("down") + note() * 4, note("A", 1) + note() * 3)).write(path)
    recheck(path)
    assert marks(path) == {f"{MARK_ID}1": "check m. 1: broken octave line left out", f"{MARK_ID}2": "check m. 2: notes too low for cello"}
    recheck(path)  # again: still one mark per measure
    assert len(marks(path)) == 2
    assert json.loads((tmp_path / "a.quality.json").read_text())["level"] == "review"
