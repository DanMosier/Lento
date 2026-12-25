"""The homr testbed: homr with repeat passes on doubtful lines. Runs inside the testbed's own copy of homr (engines.json,
"homr-testbed"), never in the converter.

    python homr_testbed.py score.pdf --passes 3

homr finds the note heads on a page twice, in two ways that know nothing of each other: once as blobs when it looks for
the staves, and once when it reads each line of music. So the first can check the second. For every line, the notes read
are laid beside the note heads found, left to right; notes at another height, notes with nothing printed there and heads
nobody read are doubts, and so are bars that don't add up to the line's usual length.

A line with doubts is read again from a slightly changed picture (homr gives the same answer to the same picture every
time). The new reading is kept only if it has fewer doubts and is no worse in either kind. It ends when the line is
clean, when a whole pass brought nothing, or after --passes passes. What happened to each line goes to <score>.passes.json.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Sequence

BARS_END = ("barline", "doublebarline", "bolddoublebarline", "repeatEnd", "repeatEndStart")
STEPS = "CDEFGAB"
CLEF_NOTE = {"G": 4 * 7 + 4, "F": 3 * 7 + 3, "C": 4 * 7}  # the note a clef names, counted as letters from C0

# What a line's picture is changed by, pass by pass: small enough that every note stays readable.
VARIANTS: tuple[tuple[dict[str, float], ...], ...] = (
    ({"turn": 0.6}, {"wide": 0.93}, {"down": 6}),
    ({"turn": -0.6}, {"tall": 0.94}, {"down": -6}),
    ({"wide": 0.96, "turn": 0.3}, {"tall": 1.05}, {"wide": 0.9, "turn": -0.3}),
)


@dataclass(frozen=True)
class Head:
    """A note head: how far along the line's picture, and its height (1 = the bottom line, 2 = the space above it)."""

    x: float
    height: int


@dataclass(frozen=True)
class Doubts:
    notes: int  # notes read that aren't printed so, and printed heads that weren't read
    bars: int  # bars whose length isn't the line's usual one

    @property
    def total(self) -> int:
        return self.notes + 2 * self.bars

    def better_than(self, other: "Doubts") -> bool:
        return self.total < other.total and self.notes <= other.notes and self.bars <= other.bars


def height_of(pitch: str, clef: str) -> int | None:
    """Where a written pitch such as "F3" stands under a clef such as "clef_F4"; None if either isn't one."""
    name = clef.removeprefix("clef_")
    if len(pitch) != 2 or pitch[0] not in STEPS or not pitch[1].isdigit() or name[:1] not in CLEF_NOTE:
        return None
    line = int(name[1])
    return STEPS.index(pitch[0]) + 7 * int(pitch[1]) - CLEF_NOTE[name[0]] + 2 * line - 1


def mismatches(read: Sequence[Head], printed: Sequence[Head], near: float) -> int:
    """How many notes don't agree, lining the two up left to right. Notes further apart than `near` are never the same
    note, whatever their height."""
    a = sorted(read, key=lambda n: (n.x, n.height))
    b = sorted(printed, key=lambda n: (n.x, n.height))
    row = list(range(len(b) + 1))
    for i, p in enumerate(a, start=1):
        last, row[0] = row[0], i
        for j, q in enumerate(b, start=1):
            same = last + (0 if p.height == q.height else 1) if abs(p.x - q.x) <= near else last + 2
            last, row[j] = row[j], min(same, row[j] + 1, row[j - 1] + 1)
    return row[-1]


def odd_bars(lengths: Sequence[Any]) -> int:
    """Bars of another length than most. The first and last may be short: an upbeat, or a bar cut by the line's end."""
    if len(lengths) < 3:
        return 0
    usual, count = Counter(lengths).most_common(1)[0]
    if count * 2 <= len(lengths):
        return 0  # no usual length to go by
    return sum(1 for i, n in enumerate(lengths) if n != usual and not (i in (0, len(lengths) - 1) and n < usual))


def improve(first: Any, judge: Callable[[Any], Doubts], again: Callable[[dict[str, float]], Any], passes: int,
            variants: Sequence[Sequence[dict[str, float]]] = VARIANTS) -> tuple[Any, list[dict[str, Any]]]:
    """The best reading of a line, and what was tried. `passes` counts the first reading too."""
    best, doubts = first, judge(first)
    tried: list[dict[str, Any]] = [{"pass": 1, "notes": doubts.notes, "bars": doubts.bars, "kept": True}]
    for number, changes in enumerate(variants[: max(0, passes - 1)], start=2):
        before = doubts
        for change in changes:
            if doubts.total == 0:
                return best, tried
            new = again(change)
            seen = judge(new)
            kept = seen.better_than(doubts)
            tried.append({"pass": number, "change": change, "notes": seen.notes, "bars": seen.bars, "kept": kept})
            if kept:
                best, doubts = new, seen
        if doubts == before:
            break
    return best, tried


# ---- the part that needs homr -------------------------------------------------------------------------------------


def _center(symbol: Any) -> tuple[float, float] | None:
    import numpy as np

    if symbol.coordinates is None:
        return None
    at = np.asarray(symbol.coordinates, dtype=np.float64).reshape(-1)
    return None if len(at) < 2 or np.isnan(at[:2]).any() else (float(at[0]), float(at[1]))


def read_heads(symbols: Sequence[Any], grand: bool) -> list[Head]:
    """The notes of a reading. Grace notes are left out on neither side: they are printed heads too."""
    clefs = {"upper": "clef_G2", "lower": "clef_F4"}
    out: list[Head] = []
    x = 0.0
    for s in symbols:
        staff = "lower" if grand and s.position == "lower" else "upper"
        if s.rhythm.startswith("clef"):
            clefs[staff] = s.rhythm
        elif s.rhythm.startswith("note"):
            at = _center(s)
            x = at[0] if at else x
            height = height_of(s.pitch, clefs[staff])
            if height is not None:
                out.append(Head(x, height + (10 if grand and staff == "upper" else 0)))
    return out


def bar_lengths(symbols: Sequence[Any]) -> list[Any]:
    """How long each bar is: from one moment to the next, the shortest note or rest that starts there."""
    lengths: list[Any] = []
    total: Any = 0
    moment: list[Any] = []
    joined = False

    def close() -> None:
        nonlocal total, moment
        if moment:
            total += min(moment)
        moment = []

    for s in symbols:
        if s.rhythm == "chord":
            joined = True
        elif s.rhythm.startswith(("note", "rest")):
            if not joined:
                close()
            joined = False
            if "G" not in s.rhythm.split("_", 1)[1]:  # grace notes take no time
                moment.append(s.get_duration().fraction)
        elif s.rhythm in BARS_END:
            close()
            lengths.append(total)
            total, joined = 0, False
    close()
    if total:
        lengths.append(total)
    return lengths


def changed(image: Any, change: dict[str, float]) -> tuple[Any, Callable[[tuple[float, float]], tuple[float, float]]]:
    """The picture with the change made, and the way back from a point on it to the same point on the old one."""
    import cv2
    import numpy as np

    h, w = image.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), change.get("turn", 0.0), 1.0)
    m[0] *= change.get("wide", 1.0)  # from the left edge, where the clef is
    tall = change.get("tall", 1.0)
    m[1] *= tall
    m[1, 2] += (1 - tall) * h / 2 + change.get("down", 0.0)
    white = 255 if image.ndim == 2 else (255,) * image.shape[2]
    out = cv2.warpAffine(image, m, (w, h), flags=cv2.INTER_CUBIC, borderValue=white)
    back = cv2.invertAffineTransform(m)

    def undo(p: tuple[float, float]) -> tuple[float, float]:
        x, y = back @ np.array([p[0], p[1], 1.0])
        return float(x), float(y)

    return out, undo


def install(passes: int, log: list[dict[str, Any]]) -> None:
    """Puts the repeat passes in the place where homr reads one line's picture. homr's files are not changed."""
    import numpy as np
    from homr import staff_parsing

    read = staff_parsing.parse_staff_tromr

    def read_well(staff_image: Any, staff: Any, config: Any) -> Any:
        printed = [Head(float(n.center[0]), int(n.position)) for n in staff.get_notes()]
        near = 3 * float(staff.average_unit_size)

        def judge(symbols: Any) -> Doubts:
            return Doubts(mismatches(read_heads(symbols, staff.is_grandstaff), printed, near), odd_bars(bar_lengths(symbols)))

        def again(change: dict[str, float]) -> Any:
            picture, undo = changed(staff_image, change)
            symbols = read(staff_image=picture, staff=staff, config=config)
            for s in symbols:
                at = _center(s)
                if at:
                    s.coordinates = np.array(undo(at))
            return symbols

        best, tried = improve(read(staff_image=staff_image, staff=staff, config=config), judge, again, passes)
        log.append({"line": len(log) + 1, "printed": len(printed), "tried": tried})
        return best

    staff_parsing.parse_staff_tromr = read_well


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("score", type=Path)
    ap.add_argument("--passes", type=int, default=3)
    ap.add_argument("--gpu", choices=("auto", "force", "no"), default="auto")
    a = ap.parse_args()
    # this file's folder holds names such as "pages" and "run" that homr's own imports must not find
    sys.path[:] = [p for p in sys.path if Path(p or ".").resolve() != Path(__file__).resolve().parent]
    import homr.main as homr_main

    log: list[dict[str, Any]] = []
    install(a.passes, log)
    sys.argv = ["homr", str(a.score), "--gpu", a.gpu]
    try:
        homr_main.main()
    finally:
        a.score.with_suffix(".passes.json").write_text(json.dumps({"passes": a.passes, "lines": log}, indent=1), encoding="utf-8")
        again = [entry for entry in log if len(entry["tried"]) > 1]
        better = sum(1 for entry in again if any(t["kept"] for t in entry["tried"][1:]))
        print(f"Testbed: {len(log)} lines, {len(again)} read again, {better} with a better reading kept")
    return 0


if __name__ == "__main__":
    sys.exit(main())
