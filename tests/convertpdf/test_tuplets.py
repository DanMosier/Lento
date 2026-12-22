"""Carrying triplets on where the print stops marking them (lento_convertpdf/tuplets.py)."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

from lento_convertpdf.tuplets import carry_tuplets


def note(step: str, duration: int, kind: str = "eighth", voice: str = "1", beam: str = "", triplet: bool = False,
         rest: bool = False, chord: bool = False) -> str:
    pitch = "<rest/>" if rest else f"<pitch><step>{step}</step><octave>3</octave></pitch>"
    tm = "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>" if triplet else ""
    beam_xml = f'<beam number="1">{beam}</beam>' if beam else ""
    chord_xml = "<chord/>" if chord else ""
    return (f"<note>{chord_xml}{pitch}<duration>{duration}</duration><voice>{voice}</voice>"
            f"<type>{kind}</type>{tm}{beam_xml}</note>")


def group(steps: str, duration: int, triplet: bool = False, voice: str = "1") -> str:
    beams = ["begin"] + ["continue"] * (len(steps) - 2) + ["end"]
    return "".join(note(s, duration, voice=voice, beam=b, triplet=triplet) for s, b in zip(steps, beams))


def score(tmp_path: Path, *measures: str, divisions: int = 6, time: str = "3/4") -> Path:
    beats, beat_type = time.split("/")
    first = (f"<attributes><divisions>{divisions}</divisions><time><beats>{beats}</beats>"
             f"<beat-type>{beat_type}</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>")
    body = "".join(f'<measure number="{i + 1}">{first if i == 0 else ""}{m}</measure>' for i, m in enumerate(measures))
    path = tmp_path / "score.musicxml"
    path.write_text(f'<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"><part-name>Cello</part-name>'
                    f'</score-part></part-list><part id="P1">{body}</part></score-partwise>')
    return path


def durations(path: Path, measure: int) -> list[int]:
    m = ET.parse(path).getroot().findall("part/measure")[measure - 1]
    return [int(n.findtext("duration")) for n in m.findall("note")]


def marked(path: Path, measure: int) -> list[bool]:
    m = ET.parse(path).getroot().findall("part/measure")[measure - 1]
    return [n.find("time-modification") is not None for n in m.findall("note")]


def test_unmarked_groups_after_a_marked_one_become_triplets(tmp_path):
    # 3/4, divisions 6: a triplet eighth is 2, a plain eighth 3. One marked group, then two read as plain eighths.
    path = score(tmp_path, group("CDE", 2, triplet=True) + group("FGA", 3) + group("BCD", 3))
    assert carry_tuplets(path) == 1
    assert durations(path, 1) == [2] * 9
    assert all(marked(path, 1))


def test_carries_into_later_bars(tmp_path):
    path = score(tmp_path, group("CDE", 2, triplet=True) * 3, group("FGA", 3) * 3)
    assert carry_tuplets(path) == 1
    assert durations(path, 2) == [2] * 9


def test_a_bar_that_fits_is_left_alone(tmp_path):
    plain = note("C", 6, "quarter") + group("DE", 3)  + note("F", 6, "quarter")
    path = score(tmp_path, group("CDE", 2, triplet=True) * 3, plain)
    before = path.read_text()
    assert carry_tuplets(path) == 0
    assert path.read_text() == before


def test_every_group_when_only_all_of_them_fit(tmp_path):
    bar = group("CDE", 2, triplet=True) + group("FGA", 3) + group("BCD", 3) + group("EFG", 3)  # 33 in 4/4 (24)
    path = score(tmp_path, bar, time="4/4")
    assert carry_tuplets(path) == 1
    assert durations(path, 1) == [2] * 12


def test_nothing_without_an_earlier_marked_triplet(tmp_path):
    path = score(tmp_path, group("CDE", 3) * 3)  # overfull, but nothing says it is triplets
    assert carry_tuplets(path) == 0


def test_ambiguous_bar_is_left_alone(tmp_path):
    # 5/4 (30) holds 33: overfull by one group's worth, with three candidate groups. Which one is the triplet?
    bar = group("CDE", 2, triplet=True) + group("FGA", 3) + group("BCD", 3) + group("EFG", 3)
    path = score(tmp_path, bar, time="5/4")
    assert carry_tuplets(path) == 0


def test_divisions_made_finer_when_needed(tmp_path):
    # bar 1 at divisions 3 has marked triplet eighths (1 each); bar 2 switches to divisions 2 and reads plain eighths
    # (1 each), so a triplet eighth there would be 2/3: the part's divisions become three times finer
    bar2 = "<attributes><divisions>2</divisions></attributes>" + group("FGA", 1) * 3
    path = score(tmp_path, group("CDE", 1, triplet=True) * 3, bar2, divisions=3)
    assert carry_tuplets(path) == 1
    root = ET.parse(path).getroot()
    assert [d.text for d in root.iter("divisions")] == ["9", "6"]
    assert durations(path, 1) == [3] * 9
    assert durations(path, 2) == [2] * 9


def test_scaling_keeps_whole_durations(tmp_path):
    # divisions 4, 2/4: marked triplet sixteenths can't be whole at 4, so the source uses 12; a later bar with
    # sixteenths read plain at divisions 12 is 3 each and turns into 2 each
    sixteenth = lambda s, d, b, t=False: note(s, d, "16th", beam=b, triplet=t)  # noqa: E731
    marked_group = "".join(sixteenth(s, 2, b, True) for s, b in zip("CDE", ["begin", "continue", "end"]))
    plain_group = "".join(sixteenth(s, 3, b) for s, b in zip("FGA", ["begin", "continue", "end"]))
    path = score(tmp_path, marked_group * 4, plain_group * 4, divisions=12, time="2/4")
    assert carry_tuplets(path) == 1
    assert durations(path, 2) == [2] * 12


def test_second_voice_keeps_its_start(tmp_path):
    lower = note("C", 18, "half", voice="2")  # dotted half in 3/4 = 18 at divisions 6
    bar1 = group("CDE", 2, triplet=True) * 3 + "<backup><duration>18</duration></backup>" + lower
    bar2 = group("FGA", 3) * 3 + "<backup><duration>27</duration></backup>" + lower
    path = score(tmp_path, bar1, bar2)
    assert carry_tuplets(path) == 1
    m = ET.parse(path).getroot().findall("part/measure")[1]
    assert m.findtext("backup/duration") == "18"


def test_not_carried_far_past_the_last_marked_triplet(tmp_path):
    # A misread time signature (2/4 for 3/4) makes every bar look a beat too long, which a carry from a triplet
    # far back would "fix" by squeezing plain notes into triplets (Brahms op. 51/1 in the benchmark).
    quarters = note("C", 6, "quarter") + note("D", 6, "quarter") + note("E", 6, "quarter")
    fits = note("C", 6, "quarter") + note("D", 6, "quarter")
    triplet_quarters = "".join(note(s, 4, "quarter", triplet=True) for s in "CDE")
    near = score(tmp_path, triplet_quarters, *[fits] * 3, quarters, time="2/4")
    assert carry_tuplets(near) == 1
    far = score(tmp_path, triplet_quarters, *[fits] * 40, quarters, time="2/4")
    assert carry_tuplets(far) == 0


def test_deduce_triplets_with_none_printed(tmp_path):
    fits = note("C", 6, "quarter") * 3  # good 3/4 bars, so the meter is trusted
    path = score(tmp_path, fits, fits, fits, group("CDE", 3) * 3)  # 9 eighths, no 3 anywhere
    assert carry_tuplets(path, deduce=False) == 0
    assert carry_tuplets(path, deduce=True) == 1
    assert durations(path, 4) == [2] * 9


def test_no_deducing_when_the_meter_is_suspect(tmp_path):
    # every bar is too long (the meter was misread): deducing would squeeze good bars
    path = score(tmp_path, *[group("CDE", 3) * 3] * 4)
    assert carry_tuplets(path, deduce=True) == 0


def test_deduce_needs_beamed_groups(tmp_path):
    fits = note("C", 6, "quarter") * 3
    flagged = "".join(note(s, 3) for s in "CDEFGABCD")  # unbeamed eighths: could be anything
    path = score(tmp_path, fits, fits, fits, flagged)
    assert carry_tuplets(path, deduce=True) == 0


def test_no_deducing_three_after_a_rest_of_their_value(tmp_path):
    # rest + three beamed sixteenths is a plain beat of four; Hensel's cello part read in 3/4 for 4/4 made those
    # bars look too long, and deducing squeezed them into triplets (benchmark, Dec 2026)
    fits = note("C", 12, "quarter") * 3
    rest16 = note("C", 3, "16th", rest=True)
    three = "".join(note(s, 3, "16th", beam=b) for s, b in zip("CDE", ("begin", "continue", "end")))
    path = score(tmp_path, fits, fits, fits, (rest16 + three) * 4, divisions=12)
    assert carry_tuplets(path, deduce=True) == 0
