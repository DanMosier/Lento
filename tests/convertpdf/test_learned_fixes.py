"""Tests for comparing a reading with its corrected score (score_diff.py) and the fixes learned from it
(learned_fixes.py). Small hand-made scores, so every expected change is known."""

from __future__ import annotations

import copy
import json
import xml.etree.ElementTree as ET

from lento_convertpdf import learned_fixes, score_diff


def note(step: str, octave: int, dur: int = 1, alter: int = 0, rest: bool = False, staff: int = 0) -> str:
    pitch = "<rest/>" if rest else f"<pitch><step>{step}</step>{f'<alter>{alter}</alter>' if alter else ''}<octave>{octave}</octave></pitch>"
    return f"<note>{pitch}<duration>{dur}</duration><voice>1</voice>{f'<staff>{staff}</staff>' if staff else ''}</note>"


def attrs(beats: int = 4, fifths: int = 0, clef: str = "F4", divisions: int = 1) -> str:
    return (f"<attributes><divisions>{divisions}</divisions><key><fifths>{fifths}</fifths></key>"
            f"<time><beats>{beats}</beats><beat-type>4</beat-type></time>"
            f"<clef><sign>{clef[0]}</sign><line>{clef[1:]}</line></clef></attributes>")


def clef(c: str) -> str:
    return f"<attributes><clef><sign>{c[0]}</sign><line>{c[1:]}</line></clef></attributes>"


def score(*measures: str, name: str = "Violoncello", parts: int = 1) -> ET.Element:
    body = "".join(f'<measure number="{i}">{m}</measure>' for i, m in enumerate(measures, 1))
    plist = "".join(f'<score-part id="P{k}"><part-name>{name}</part-name></score-part>' for k in range(1, parts + 1))
    pbody = "".join(f'<part id="P{k}">{body}</part>' for k in range(1, parts + 1))
    return ET.fromstring(f"<score-partwise><part-list>{plist}</part-list>{pbody}</score-partwise>")


FOUR_C = note("C", 3) * 4


# --- score_diff -------------------------------------------------------------------------------------------------


def test_same_score_has_no_changes():
    s = score(attrs() + FOUR_C, note("D", 3) * 4)
    d = score_diff.diff(s, copy.deepcopy(s))
    assert d.mistakes == 0 and d.unchanged == 2 and d.matched == 2


def test_note_mistakes_are_sorted_by_kind():
    reading = score(attrs() + note("C", 3) + note("E", 3) + note("F", 3, alter=1) + note("G", 3), note("A", 3, 4))
    corrected = score(attrs() + note("C", 4) + note("D", 3) + note("F", 3) + note("G", 3), note("A", 3, 2) + note("B", 3, 2))
    d = score_diff.diff(reading, corrected)
    assert d.counts["octave"] == 1
    assert d.counts["pitch"] == 1
    assert d.counts["accidental"] == 1
    assert d.counts["rhythm"] == 1  # A held 4 beats, really 2
    assert d.counts["note_missed"] == 1  # the B
    oct_change = next(c for c in d.changes if c["kind"] == "octave")
    assert oct_change["by"] == 1 and oct_change["bar"] == 1


def test_dashed_line_read_as_barline():
    full = note("C", 3) + note("D", 3) + note("E", 3) + note("F", 3) + note("G", 3)
    corrected = score(attrs(5) + full, note("A", 3, 5), note("B", 3, 5))
    reading = score(attrs(5) + note("C", 3) + note("D", 3), note("E", 3) + note("F", 3) + note("G", 3),
                    note("A", 3, 5), note("B", 3, 5))
    d = score_diff.diff(reading, corrected)
    assert d.counts["barline_extra"] == 1
    assert next(c for c in d.changes if c["kind"] == "barline_extra")["bar"] == 1
    assert "bars_extra" not in d.counts


def test_missed_line_and_where_it_is():
    bars = [note(s, 3, 4) for s in "CDEFGABCDE"]
    corrected = score(attrs() + bars[0], *bars[1:])
    reading_bars = [attrs() + bars[0], *bars[1:3], *bars[7:]]  # bars 4-7 (a line) left out
    reading_bars[2] = '<print new-system="yes"/>' + reading_bars[2]
    reading = score(*reading_bars)
    d = score_diff.diff(reading, corrected)
    assert d.counts["line_missed"] == 1
    change = next(c for c in d.changes if c["kind"] == "line_missed")
    assert change["bars"] == 4 and change["bar"] == 3 and change["system"] == 2


def test_clef_misread_moves_the_notes():
    # tenor clef read as alto: every note two positions (a third) too high
    reading = score(attrs(clef="C3") + note("E", 4) + note("F", 4) + note("G", 4) + note("A", 4))
    corrected = score(attrs(clef="C4") + note("C", 4) + note("D", 4) + note("E", 4) + note("F", 4))
    d = score_diff.diff(reading, corrected)
    c = next(c for c in d.changes if c["kind"] == "clef")
    assert (c["was"], c["now"], c["family"], c["shift"]) == ("C3", "C4", "cello", -2)


def test_tempo_and_name_are_edits_not_mistakes():
    reading = score(attrs() + FOUR_C, name="Part 1")
    corrected = score(attrs() + '<direction><direction-type><metronome><beat-unit>quarter</beat-unit>'
                      '<per-minute>72</per-minute></metronome></direction-type><sound tempo="72"/></direction>' + FOUR_C)
    d = score_diff.diff(reading, corrected)
    assert d.counts["tempo"] == 1 and d.counts["instrument"] == 1
    assert d.mistakes == 0


# --- learned_fixes ----------------------------------------------------------------------------------------------


def test_cello_alto_clef_becomes_tenor_and_notes_move():
    # D major: E4 F#4 G4 A4 read in alto; really C#4 D4 E4 F#4 in tenor (C# and F# from the key)
    s = score(attrs(fifths=2, clef="C3") + note("E", 4) + note("F", 4, alter=1) + note("G", 4) + note("A", 4),
              note("B", 4, 2) + note("B", 4, 2, alter=-1),  # B natural (key) and an explicit B flat
              clef("F4") + note("D", 3, 4))
    done = learned_fixes.fix_clefs(s, learned_fixes.default_rules())
    assert len(done) == 1 and done[0]["bars"] == [1, 2]
    part = s.find("part")
    first = part.find("measure/attributes/clef")
    assert (first.findtext("sign"), first.findtext("line")) == ("C", "4")
    got = [(n.findtext("pitch/step"), n.findtext("pitch/octave"), n.findtext("pitch/alter")) for n in part.iter("note")]
    assert got[:4] == [("C", "4", "1"), ("D", "4", None), ("E", "4", None), ("F", "4", "1")]
    assert got[4] == ("G", "4", None)  # B (no accidental) -> G
    assert got[5] == ("G", "4", "-1")  # an explicit flat stays with the note
    assert got[6] == ("D", "3", None)  # after the bass clef: untouched


def test_violas_alto_clef_is_left_alone():
    s = score(attrs(clef="C3") + note("E", 4) * 4, name="Viola")
    assert learned_fixes.fix_clefs(s, learned_fixes.default_rules()) == []
    assert s.find("part/measure/attributes/clef/line").text == "3"


def test_clef_fix_skipped_when_notes_would_fall_below_the_cello():
    s = score(attrs(clef="C3") + note("D", 2) * 4)  # moved down a third this is B1, below a cello's C2
    assert learned_fixes.fix_clefs(s, learned_fixes.default_rules()) == []


def test_two_short_bars_are_joined_in_every_part():
    s = score(attrs(5) + FOUR_C + note("C", 3), note("C", 3) + note("D", 3), note("E", 3) * 3,
              FOUR_C + note("C", 3), FOUR_C + note("C", 3), parts=2)
    done = learned_fixes.merge_bars(s)
    assert done and done[0]["bars"] == [2]
    for part in s.findall("part"):
        measures = part.findall("measure")
        assert [m.get("number") for m in measures] == ["1", "2", "3", "4"]
        assert len(measures[1].findall("note")) == 5


def test_bars_before_a_repeat_are_not_joined():
    repeat = '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>'
    s = score(attrs() + FOUR_C, note("C", 3) * 2 + repeat, note("D", 3) * 2, FOUR_C, FOUR_C)
    assert learned_fixes.merge_bars(s) == []


def test_bars_short_in_one_part_only_are_not_joined():
    one = score(attrs(5) + FOUR_C + note("C", 3), note("C", 3) * 2, note("E", 3) * 3, FOUR_C + note("C", 3), FOUR_C + note("C", 3))
    other = score(attrs(5) + FOUR_C + note("C", 3), note("C", 3) * 5, note("E", 3) * 5, FOUR_C + note("C", 3), FOUR_C + note("C", 3))
    one.append(other.find("part"))
    one.find("part-list").append(other.find("part-list/score-part"))
    assert learned_fixes.merge_bars(one) == []


def test_rules_file_turns_fixes_off(tmp_path):
    rules = tmp_path / "rules.json"
    rules.write_text(json.dumps({"rules": [dict(r, on=False) for r in learned_fixes.default_rules()]}))
    assert learned_fixes.load_rules(rules) == []
    assert learned_fixes.load_rules(tmp_path / "missing.json") == learned_fixes.default_rules()
    assert learned_fixes.load_rules("off") == []


def test_apply_writes_the_file(tmp_path):
    path = tmp_path / "s.musicxml"
    ET.ElementTree(score(attrs(clef="C3") + note("E", 4) * 4)).write(path)
    done = learned_fixes.apply(path)
    assert done and ET.parse(path).getroot().find("part/measure/attributes/clef/line").text == "4"
