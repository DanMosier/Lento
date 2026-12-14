"""Splitting a part that homr read as a piano's grand staff into two instruments (staff_split.py)."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path

import pytest

from lento_convertpdf import homr_runner
from lento_convertpdf import staff_split as ss

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic"


def note(step: str, octave: int, duration: int, staff: int, voice: int, chord: bool = False) -> str:
    return (f"<note>{'<chord/>' if chord else ''}<pitch><step>{step}</step><octave>{octave}</octave></pitch>"
            f"<duration>{duration}</duration><voice>{voice}</voice><type>quarter</type><staff>{staff}</staff></note>")


def score(*measures: str, extra_parts: str = "", extra_list: str = "") -> ET.Element:
    """A cello part (P1) and a two-staff 'Piano' part (P2), as homr writes them."""
    cello = "".join(f'<measure number="{k}">{"<attributes><divisions>1</divisions></attributes>" if k == 1 else ""}'
                    f'<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure>'
                    for k in range(1, len(measures) + 1))
    body = "".join(f'<measure number="{k}">{m}</measure>' for k, m in enumerate(measures, start=1))
    xml = f"""<score-partwise version="4.0"><part-list>
      <score-part id="P1"><part-name>Cello</part-name><score-instrument id="P1-I1"><instrument-name>Cello</instrument-name></score-instrument></score-part>
      <score-part id="P2"><part-name>Piano</part-name><score-instrument id="P2-I1"><instrument-name>Piano</instrument-name>
        <instrument-sound>keyboard.piano</instrument-sound></score-instrument>
        <midi-instrument id="P2-I1"><midi-program>1</midi-program></midi-instrument></score-part>{extra_list}
    </part-list><part id="P1">{cello}</part><part id="P2">{body}</part>{extra_parts}</score-partwise>"""
    return ET.fromstring(xml)


FIRST = ("<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>"
         "<staves>2</staves><clef number=\"1\"><sign>G</sign><line>2</line></clef><clef number=\"2\"><sign>F</sign><line>4</line></clef></attributes>"
         "<direction placement=\"below\"><direction-type><dynamics><p/></dynamics></direction-type><staff>2</staff></direction>"
         + note("C", 5, 2, 1, 1) + note("E", 5, 2, 1, 1)
         + "<backup><duration>4</duration></backup>"
         + note("C", 3, 1, 2, 5) + note("G", 3, 1, 2, 5, chord=True) + note("D", 3, 3, 2, 5)
         + '<barline location="right"><bar-style>light-heavy</bar-style></barline>')
SILENT_LOWER = note("D", 5, 4, 1, 1)


def timing(measure: ET.Element) -> Fraction:
    """Where a measure ends, following its notes, backups and forwards."""
    at, end, last = Fraction(0), Fraction(0), Fraction(0)
    for el in measure:
        d = Fraction(int(el.findtext("duration") or 0))
        if el.tag == "backup":
            at -= d
        elif el.tag == "forward":
            at += d
        elif el.tag == "note" and el.find("chord") is None:
            last = at
            at += d if el.find("grace") is None else 0
        end = max(end, at)
    return end


def test_split_moves_each_staff_into_a_part_of_its_own():
    root = score(FIRST, SILENT_LOWER)
    assert ss.two_staff_parts(root) == ["P2"]
    upper, lower = ss.split_part(root, "P2", ("Violin", "Cello"), homr_runner.SOUNDS)
    assert (upper, lower) == ("P2", "P3")
    assert [sp.get("id") for sp in root.findall("part-list/score-part")] == ["P1", "P2", "P3"]
    assert [p.get("id") for p in root.findall("part")] == ["P1", "P2", "P3"]
    assert [sp.findtext("part-name") for sp in root.findall("part-list/score-part")] == ["Cello", "Violin", "Cello"]
    p2, p3 = root.findall("part")[1:]
    sp3 = root.find("part-list/score-part[@id='P3']")
    assert sp3.find("score-instrument").get("id") == "P3-I1"
    assert sp3.findtext("score-instrument/instrument-sound") == "strings.cello"
    assert sp3.findtext("midi-instrument/midi-program") == "43"
    for part in (p2, p3):
        assert not list(part.iter("staff")) and not list(part.iter("staves"))
        assert all(c.get("number") is None for c in part.iter("clef"))
        assert part.findtext("measure/attributes/time/beats") == "4"
        assert part.find("measure/barline") is not None
        assert [timing(m) for m in part.findall("measure")] == [4, 4]
    assert p2.findtext("measure/attributes/clef/sign") == "G"
    assert p3.findtext("measure/attributes/clef/sign") == "F"
    assert [n.findtext("pitch/step") for n in p2.find("measure").findall("note")] == ["C", "E"]
    assert [n.findtext("pitch/step") for n in p3.find("measure").findall("note")] == ["C", "G", "D"]
    assert p3.find("measure/direction/direction-type/dynamics/p") is not None
    assert p2.find("measure/direction") is None
    # the barline still ends the measure, after the notes
    assert list(p3.find("measure"))[-1].tag == "barline"
    # the lower staff has nothing in measure 2: a whole-measure rest keeps the bar
    rest = p3.findall("measure")[1].find("note")
    assert rest.find("rest").get("measure") == "yes" and rest.findtext("duration") == "4"


def test_split_without_names_asks_in_review():
    root = score(FIRST)
    ss.split_part(root, "P2")
    assert [sp.findtext("part-name") for sp in root.findall("part-list/score-part")] == ["Cello", "Part 2", "Part 3"]


def test_split_keeps_offsets_of_later_voices():
    # upper staff: a half rest then a half note; lower staff starts at once
    measure = (FIRST.split("<direction")[0] + "<forward><duration>2</duration></forward>" + note("A", 4, 2, 1, 1)
               + "<backup><duration>4</duration></backup>" + note("C", 3, 4, 2, 5))
    root = score(measure)
    ss.split_part(root, "P2")
    upper = root.findall("part")[1].find("measure")
    assert [c.tag for c in upper if c.tag != "attributes"] == ["forward", "note"]
    assert upper.findtext("forward/duration") == "2"


def test_split_fixture_with_backups():
    root = ET.parse(FIXTURES / "synthetic_waltz.musicxml").getroot()
    before = sum(1 for _ in root.iter("note"))
    (pid,) = ss.two_staff_parts(root)
    ss.split_part(root, pid, ("Violin", "Cello"))
    assert sum(1 for _ in root.iter("note")) >= before
    for part in root.findall("part"):
        assert {timing(m) for m in part.findall("measure")} == {3 * 10080}


def test_one_staff_part_is_refused():
    root = score(FIRST)
    with pytest.raises(ValueError):
        ss.split_part(root, "P1")


@pytest.mark.parametrize(
    ("labels", "expected"),
    [
        (["Violino", "Violoncello"], ("Violin", "Cello")),
        (["Vl.", "Vc."], ("Violin", "Cello")),
        (["Piano", None], None),
        (["Violin", None], None),
        (["Pianoforte", "Violoncello"], None),
        (["Allegro", "Violoncello"], None),
    ],
)
def test_labelled_split(labels, expected):
    assert ss.labelled_split(labels) == expected


def test_doubtful_grand_staves():
    root = score(FIRST)
    # cello + piano sonata: the cello has its own part, the piano is a real piano
    assert ss.doubtful_grand_staves(root, "Brahms Cello Sonata 1") is None
    assert ss.doubtful_grand_staves(root, "Brahms Sonata 1") is None
    # a duet read as the cello and one 'piano': one instrument too few
    note_ = ss.doubtful_grand_staves(root, "Duo for Violin and Cello")
    assert note_ and "Piano" in note_ and "Violin and Cello" in note_
    ss.split_part(root, "P2")
    assert ss.doubtful_grand_staves(root, "Duo for Violin and Cello") is None


def test_runner_splits_by_trace(tmp_path):
    path = tmp_path / "score.musicxml"
    ET.ElementTree(score(FIRST)).write(path, encoding="UTF-8", xml_declaration=True)
    # pair_labels counts parts from 0: the second part is homr's P2
    lines = homr_runner._split_pairs(path, {"pair_labels": {"1": ["Violino", "Violoncello"]}})
    assert lines and "Violin and Cello" in lines[0]
    root = ET.parse(path).getroot()
    assert [sp.findtext("part-name") for sp in root.findall("part-list/score-part")] == ["Cello", "Violin", "Cello"]
    # nothing to go by: nothing changes
    assert homr_runner._split_pairs(path, {"pair_labels": {"0": ["Piano", None]}}) == []
    assert homr_runner._split_pairs(path, None) == []


def test_silent_staff_before_a_final_barline():
    measure = note("D", 5, 4, 1, 1) + '<barline location="right"><bar-style>light-heavy</bar-style></barline>'
    root = score(FIRST, measure)
    ss.split_part(root, "P2")
    lower = root.findall("part")[2].findall("measure")[1]
    assert [c.tag for c in lower] == ["note", "barline"]
    assert timing(lower) == 4
