"""The homr testbed's own decisions: when a line is doubtful, and when a new reading is kept. homr itself doesn't run."""

from __future__ import annotations

import pytest

from lento_bench import engines as eng
from lento_bench.homr_testbed import Doubts, Head, height_of, improve, mismatches, odd_bars


@pytest.mark.parametrize("pitch, clef, height", [
    ("G2", "clef_F4", 1), ("A3", "clef_F4", 9), ("C4", "clef_F4", 11), ("E4", "clef_G2", 1), ("C4", "clef_C4", 7),
    ("C4", "clef_C3", 5), ("C2", "clef_F4", -3),
])
def test_height_on_the_staff(pitch, clef, height):
    assert height_of(pitch, clef) == height


def test_no_height_without_a_pitch_or_clef():
    assert height_of("_", "clef_F4") is None
    assert height_of("C4", "percussion") is None


LINE = [Head(10, 1), Head(20, 3), Head(30, 5), Head(40, 7)]


def test_mismatches():
    assert mismatches(LINE, [Head(h.x + 2, h.height) for h in LINE], near=5) == 0
    assert mismatches(LINE, [LINE[0], Head(20, 4), *LINE[2:]], near=5) == 1  # another height
    assert mismatches(LINE[:2] + LINE[3:], LINE, near=5) == 1  # a printed head nobody read
    assert mismatches(LINE + [Head(60, 7)], LINE, near=5) == 1  # a note with nothing printed there
    assert mismatches([], LINE, near=5) == 4


def test_odd_bars():
    assert odd_bars([4, 4, 4, 4]) == 0
    assert odd_bars([1, 4, 4, 4, 3]) == 0  # an upbeat, and a bar cut by the line's end
    assert odd_bars([4, 4, 5, 4]) == 1
    assert odd_bars([5, 4, 4, 4]) == 1
    assert odd_bars([3, 4, 5]) == 0  # nothing to go by


def _readings(*doubts):
    """improve() on made-up readings, each its own Doubts, given in turn."""
    first, *rest = [Doubts(*d) for d in doubts]
    left = iter(rest)
    return improve(first, lambda r: r, lambda change: next(left), passes=3, variants=[[{"a": 1}, {"b": 1}]] * 2)


def test_a_clean_line_is_read_once():
    best, tried = _readings((0, 0))
    assert best == Doubts(0, 0) and len(tried) == 1


def test_the_better_reading_is_kept_and_a_clean_one_ends_it():
    best, tried = _readings((3, 1), (4, 0), (0, 0))
    assert best == Doubts(0, 0)
    assert [t["kept"] for t in tried] == [True, False, True]  # one kind better but the other worse is not better


def test_a_pass_that_brings_nothing_ends_it():
    best, tried = _readings((2, 0), (2, 0), (3, 0))
    assert best == Doubts(2, 0) and [t["pass"] for t in tried] == [1, 2, 2]


def test_passes_count_the_first_reading():
    assert improve(Doubts(5, 0), lambda r: r, lambda c: pytest.fail("read again"), passes=1)[0] == Doubts(5, 0)


def test_both_testbed_engines_share_one_copy_kept_apart_from_the_others():
    engines = eng.load_engines()
    one, three = engines["homr-testbed-1"], engines["homr-testbed"]
    assert (one.dir, one.commit) == (three.dir, three.commit)
    assert all(e.dir != three.dir for n, e in engines.items() if not n.startswith("homr-testbed"))
    assert three.round not in ("quick", "full")  # only runs when asked for by name


def test_a_full_run_leaves_the_testbed_out(monkeypatch, tmp_path):
    from lento_bench import run as runner

    asked = []
    monkeypatch.setattr(runner, "load_manifest", lambda root: None)
    monkeypatch.setattr(runner, "select", lambda *a: ["a page"])
    monkeypatch.setattr(eng, "check", lambda e: asked.append(e.name) or eng.Availability(False, "not here"))
    with pytest.raises(SystemExit):
        runner.run(root=tmp_path)
    assert "homr-lento" in asked and not [n for n in asked if n.startswith("homr-testbed")]
