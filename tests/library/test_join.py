"""Joining a separate instrument part with the piano from the full score."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

from lento_library import join as J


def _measure(number: int, notes: list[tuple[str, int]], staves: int = 1, time: str | None = None, key: bool = False,
             double: bool = False, divisions: int = 1) -> str:
    attrs = ""
    if number == 1 or time or key:
        inner = f"<divisions>{divisions}</divisions>" if number == 1 else ""
        if number == 1 or key:
            inner += "<key><fifths>0</fifths></key>"
        if number == 1 or time:
            b, t = (time or "4/4").split("/")
            inner += f"<time><beats>{b}</beats><beat-type>{t}</beat-type></time>"
        if number == 1 and staves > 1:
            inner += f"<staves>{staves}</staves>"
        attrs = f"<attributes>{inner}</attributes>"
    body = ""
    for step, dur in notes:
        pitch = "<rest/>" if step == "r" else f"<pitch><step>{step}</step><octave>3</octave></pitch>"
        body += f"<note>{pitch}<duration>{dur * divisions}</duration><voice>1</voice></note>"
    if staves > 1:  # a left hand: same length on staff 2
        total = sum(d for _, d in notes) * divisions
        body += f"<backup><duration>{total}</duration></backup><note><pitch><step>C</step><octave>2</octave></pitch><duration>{total}</duration><voice>5</voice><staff>2</staff></note>"
    bar = '<barline location="right"><bar-style>light-light</bar-style></barline>' if double else ""
    return f'<measure number="{number}">{attrs}{body}{bar}</measure>'


def _score(parts: list[tuple[str, list[str]]]) -> str:
    plist = "".join(f'<score-part id="P{i}"><part-name>{name}</part-name></score-part>' for i, (name, _) in enumerate(parts, 1))
    body = "".join(f'<part id="P{i}">{"".join(ms)}</part>' for i, (_, ms) in enumerate(parts, 1))
    return f'<?xml version="1.0"?><score-partwise version="4.0"><movement-title>Sonata</movement-title><part-list>{plist}</part-list>{body}</score-partwise>'


def _bars(pattern: str, staves: int = 1, change_at: int | None = None) -> list[str]:
    """One measure per letter: a four-quarter bar of that note; 'r' a bar of rest. A 3/4 bar from change_at on."""
    out = []
    for i, ch in enumerate(pattern, 1):
        three = change_at is not None and i >= change_at
        notes = [(ch.upper() if ch != "r" else "r", 3 if three else 4)]
        out.append(_measure(i, notes, staves, time="3/4" if i == change_at else None, double=i == len(pattern)))
    return out


def _write(tmp: Path, name: str, text: str) -> Path:
    path = tmp / name
    path.write_text(text, encoding="utf-8")
    return path


def _steps(part: ET.Element) -> list[str]:
    out = []
    for m in part.findall("measure"):
        note = m.find("note")
        out.append("r" if note is None or note.find("rest") is not None else note.findtext("pitch/step", "").lower())
    return out


def test_same_bars_line_up_and_part_goes_first(tmp_path: Path) -> None:
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _bars("cdefgabc", change_at=5))]))
    score = _write(tmp_path, "score.musicxml", _score([("Piano", _bars("efgabcde", staves=2, change_at=5))]))
    out = tmp_path / "joined.musicxml"
    report = J.join(part, score, out, "Cello")
    assert report.joined_bars == 8 and not report.added_to_part and not report.added_to_score
    root = ET.parse(out).getroot()
    names = [sp.findtext("part-name") for sp in root.findall("part-list/score-part")]
    assert names == ["Cello", "Piano"]
    assert [p.get("id") for p in root.findall("part")] == ["P1", "P2"]
    assert root.findtext("movement-title") == "Sonata"
    assert [len(p.findall("measure")) for p in root.findall("part")] == [8, 8]


def test_bar_missing_from_the_part_gets_a_rest_bar(tmp_path: Path) -> None:
    # the part lost bar 5 (the first 3/4 bar); the score has all 10
    piano = _bars("cdefgabcde", staves=2, change_at=5)
    cello_full = _bars("cdefgabcde", change_at=5)
    cello = cello_full[:4] + cello_full[5:]
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", cello)]))
    score = _write(tmp_path, "score.musicxml", _score([("Piano", piano)]))
    out = tmp_path / "joined.musicxml"
    report = J.join(part, score, out, "Cello")
    assert report.part_bars == 9 and report.score_bars == 10 and report.joined_bars == 10
    assert len(report.added_to_part) == 1 and not report.added_to_score
    root = ET.parse(out).getroot()
    solo, piano_out = root.findall("part")
    assert len(solo.findall("measure")) == len(piano_out.findall("measure")) == 10
    assert [m.get("number") for m in solo.findall("measure")] == [str(n) for n in range(1, 11)]


def test_bar_missing_from_the_score_gets_a_rest_bar_on_both_staves(tmp_path: Path) -> None:
    cello = _bars("cdefgabcde", change_at=7)
    full = _bars("cdefgabcde", staves=2, change_at=7)
    piano = full[:2] + full[3:]
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", cello)]))
    score = _write(tmp_path, "score.musicxml", _score([("Piano", piano)]))
    out = tmp_path / "joined.musicxml"
    report = J.join(part, score, out, "Cello")
    assert report.joined_bars == 10 and len(report.added_to_score) == 1 and not report.added_to_part
    piano_out = ET.parse(out).getroot().findall("part")[1]
    added = piano_out.findall("measure")[report.added_to_score[0] - 1]
    assert [n.findtext("staff") for n in added.findall("note")] == ["1", "2"]


def test_score_parts_reading_the_same_line_are_dropped(tmp_path: Path) -> None:
    # the converter read the small cello line in the score as a one-staff part: the separate part replaces it
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _bars("cdef"))]))
    score = _write(tmp_path, "score.musicxml", _score([("Violoncello", _bars("cdrf")), ("Piano", _bars("efga", staves=2))]))
    out = tmp_path / "joined.musicxml"
    J.join(part, score, out, "Cello")
    root = ET.parse(out).getroot()
    assert [sp.findtext("part-name") for sp in root.findall("part-list/score-part")] == ["Cello", "Piano"]


def test_a_leading_rest_bar_keeps_the_clef_and_divisions(tmp_path: Path) -> None:
    piano = _bars("cdefg", staves=2)
    cello = _bars("defg")  # bar 1 is missing from the part
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", cello)]))
    score = _write(tmp_path, "score.musicxml", _score([("Piano", piano)]))
    out = tmp_path / "joined.musicxml"
    J.join(part, score, out, "Cello")
    first = ET.parse(out).getroot().find("part").find("measure")
    assert first.findtext("attributes/divisions") == "1"


def test_no_other_instrument_is_an_error(tmp_path: Path) -> None:
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _bars("cdef"))]))
    score = _write(tmp_path, "score.musicxml", _score([("Cello", _bars("cdef"))]))
    try:
        J.join(part, score, tmp_path / "joined.musicxml", "Cello")
    except ValueError as e:
        assert "no other instrument" in str(e)
    else:
        raise AssertionError("expected ValueError")


def test_align_handles_long_pieces_quickly() -> None:
    a = [J.Bar("4/4", J.Fraction(4)) for _ in range(1200)]
    b = a[:600] + a[610:]
    pairs = J.align(a, b)
    assert len(pairs) == 1200 and sum(1 for x, y in pairs if y is None) == 10


def test_ranges() -> None:
    assert J._ranges([3, 4, 5, 9, 11, 12]) == "3-5, 9, 11-12"


def test_cli_finds_part_and_score_in_the_piece_folder(tmp_path: Path) -> None:
    from lento_library import cli

    folder = tmp_path / "pieces" / "beethoven_sonata-op5-1"
    folder.mkdir(parents=True)
    _write(folder, "beethoven_sonata-op5-1__cello.musicxml", _score([("Violoncello", _bars("cdefg"))]))
    _write(folder, "beethoven_sonata-op5-1__score.musicxml", _score([("Piano", _bars("cdfg", staves=2))]))
    assert cli.main(["join", "beethoven_sonata-op5-1", "--root", str(tmp_path)]) == 0
    out = folder / "beethoven_sonata-op5-1__cello-score.musicxml"
    root = ET.parse(out).getroot()
    assert [sp.findtext("part-name") for sp in root.findall("part-list/score-part")] == ["Violoncello", "Piano"]
    assert [len(p.findall("measure")) for p in root.findall("part")] == [5, 5]
    # run again: the joined file is neither the part nor the score
    assert cli.main(["join", "beethoven_sonata-op5-1", "--root", str(tmp_path)]) == 0


def test_cli_says_which_file_is_missing(tmp_path: Path, capsys) -> None:
    from lento_library import cli

    folder = tmp_path / "pieces" / "beethoven_sonata-op5-1"
    folder.mkdir(parents=True)
    _write(folder, "beethoven_sonata-op5-1__cello.musicxml", _score([("Cello", _bars("cdefg"))]))
    assert cli.main(["join", "beethoven_sonata-op5-1", "--root", str(tmp_path)]) == 2
    assert "--score" in capsys.readouterr().err


def test_part_printed_after_the_score_is_left_out(tmp_path: Path) -> None:
    # a score PDF with the cello part on its last pages: those bars come out as piano bars with an empty left hand
    piano = _bars("cdefgabcdefgabcdefga", staves=2)
    appended = [_measure(21 + i, [("C", 4)]) for i in range(20)]
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _bars("cdefgabcdefgabcdefga"))]))
    score = _write(tmp_path, "score.musicxml", _score([("Piano", piano + appended)]))
    out = tmp_path / "joined.musicxml"
    report = J.join(part, score, out, "Cello")
    assert report.dropped_tail == 20 and report.joined_bars == 20 and not report.added_to_part
    assert "last 20 bars" in report.summary()
    assert [len(p.findall("measure")) for p in ET.parse(out).getroot().findall("part")] == [20, 20]


def test_a_short_one_hand_ending_is_kept() -> None:
    piano = _bars("cdefgabcdefgabcdefga", staves=2) + [_measure(21 + i, [("C", 4)]) for i in range(3)]
    part = ET.fromstring(_score([("Piano", piano)])).find("part")
    assert J.appended_part(part) == 0


def test_pages_told_apart_keep_a_long_one_hand_ending(tmp_path: Path) -> None:
    # what cost Goltermann's Notturno 33 bars of its piano
    piano = _bars("cdefgabcdefgabcdefga", staves=2) + [_measure(21 + i, [("C", 4)]) for i in range(20)]
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _bars("cdefgabcdefgabcdefga" * 2))]))
    score = _write(tmp_path, "score.musicxml", _score([("Piano", piano)]))
    report = J.join(part, score, tmp_path / "joined.musicxml", separated=True)
    assert report.joined_bars == 40 and not report.dropped_tail and not report.added_to_part


def _tune(skip: int | None = None, up: int = 0) -> list[str]:
    """Forty 4/4 bars whose rhythms differ, without bar `skip`, a few steps higher."""
    shapes = [[4], [2, 2], [1, 3], [3, 1], [1, 1, 2], [2, 1, 1], [1, 2, 1]]
    kept = [k for k in range(40) if k != skip]
    return [_measure(i, [("CDEFGAB"[(k + j + up) % 7], d) for j, d in enumerate(shapes[k * k % 7])]) for i, k in enumerate(kept, 1)]


def test_lines_up_by_the_scores_own_solo_line(tmp_path: Path) -> None:
    # every bar has the same length, so only the solo line tells which one is missing; the score prints it for an
    # instrument in another key, under another name, and it is dropped for the part's own
    part = _write(tmp_path, "cello.musicxml", _score([("Voice", _tune(skip=17))]))
    score = _write(tmp_path, "score.musicxml", _score([("Horn", _tune(up=4)), ("Part 2", _bars("c" * 40, staves=2))]))
    out = tmp_path / "joined.musicxml"
    report = J.join(part, score, out, separated=True)
    assert report.by_line and report.added_to_part == [18] and not report.added_to_score
    assert report.part_at[17] == 17 and report.part_at[18] == 19
    names = [n.text for n in ET.parse(out).getroot().findall("part-list/score-part/part-name")]
    assert names == ["Horn", "Piano"]


def test_another_instrument_in_the_score_is_kept(tmp_path: Path) -> None:
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _tune())]))
    violin = _bars("cdefgabc" * 5)
    score = _write(tmp_path, "score.musicxml", _score([("Violin", violin), ("Voice", _tune()), ("Piano", _bars("c" * 40, staves=2))]))
    out = tmp_path / "joined.musicxml"
    J.join(part, score, out, separated=True)
    names = [n.text for n in ET.parse(out).getroot().findall("part-list/score-part/part-name")]
    assert names == ["Cello", "Violin", "Piano"]


def test_a_solo_line_that_lost_bars_is_not_followed(tmp_path: Path) -> None:
    # Kol Nidrei: the score's own cello line was read four bars short, and following it pulled the piano off
    short = [m for k, m in enumerate(_tune()) if k not in (8, 14, 21, 30)] + [_measure(41 + i, [("r", 4)]) for i in range(4)]
    part = _write(tmp_path, "cello.musicxml", _score([("Cello", _tune())]))
    score = _write(tmp_path, "score.musicxml", _score([("Voice", short), ("Piano", _bars("c" * 40, staves=2))]))
    out = tmp_path / "joined.musicxml"
    report = J.join(part, score, out, separated=True)
    assert not report.by_line and report.joined_bars == 40
    assert not report.added_to_part and not report.added_to_score
    assert len(ET.parse(out).getroot().findall("part")) == 2
