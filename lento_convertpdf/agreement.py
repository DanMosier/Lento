"""Cross-checking one engine's reading with another's: where two engines that work differently read a bar the same
way, it is very likely right; where they disagree, one of them is wrong, and the bar is worth a look. This finds the
mistakes an engine is blind to on its own, such as a whole line of music left out (the other engine has bars there
that this reading lacks) or a dashed line taken for a barline.

The bars are lined up first (a bar one reading has and the other lacks costs only itself, rather than shifting
everything after it), then compared by their notes: when each starts, its pitch and how long it lasts, pooled over
every part and voice. Plain ElementTree, no music21, so it runs in the converter's own environment.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from collections import Counter
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path

GRID = 12  # onsets and durations on a 1/12-quarter grid
AGREE = 0.6  # bars at least this alike count as the same reading
MAX_BARS = 1200  # longer scores are compared in their first 1200 bars (the alignment is quadratic)
MISSING_RUN = 3  # this many bars in a row that only the other engine has: probably a line left out
REVIEW_SHARE = 0.15  # more bars than this disagreeing puts a good score up for review

_STEPS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def _midi(pitch: ET.Element) -> int | None:
    try:
        alter = round(float(pitch.findtext("alter") or 0))
        return 12 * (int(pitch.findtext("octave") or "") + 1) + _STEPS[(pitch.findtext("step") or "").strip()] + alter
    except (KeyError, ValueError):
        return None


def bars(path: Path) -> list[Counter]:
    """One Counter of (onset, midi, duration) per bar, every part pooled. Rests and grace notes are left out."""
    root = ET.parse(path).getroot()
    out: list[Counter] = []
    for part in root.findall("part"):
        divisions = Fraction(1)
        for i, measure in enumerate(part.findall("measure")[:MAX_BARS]):
            while len(out) <= i:
                out.append(Counter())
            pos = Fraction(0)
            last_start = Fraction(0)
            for el in measure:
                if el.tag == "attributes" and el.findtext("divisions"):
                    divisions = Fraction(el.findtext("divisions"))
                length = Fraction(el.findtext("duration") or 0) / divisions
                if el.tag == "backup":
                    pos -= length
                elif el.tag == "forward":
                    pos += length
                elif el.tag == "note":
                    if el.find("grace") is not None:
                        continue
                    start = last_start if el.find("chord") is not None else pos
                    if el.find("chord") is None:
                        last_start = pos
                        pos += length
                    pitch = el.find("pitch")
                    midi = _midi(pitch) if pitch is not None else None
                    if midi is not None:
                        out[i][(round(start * GRID), midi, round(length * GRID))] += 1
    return out


def _pitches(c: Counter) -> Counter:
    p: Counter = Counter()
    for (_, midi, _), n in c.items():
        p[midi] += n
    return p


def similarity(a: Counter, b: Counter) -> float:
    total = sum(a.values()) + sum(b.values())
    if total == 0:
        return 1.0  # two empty bars (rests) agree
    strict = 2 * sum((a & b).values()) / total
    pitch = 2 * sum((_pitches(a) & _pitches(b)).values()) / total
    return (strict + pitch) / 2


def align(a: list[Counter], b: list[Counter]) -> list[tuple[int | None, int | None]]:
    """Pairs of bar indexes (None where one reading has no bar), keeping the order, most alike overall."""
    n, m = len(a), len(b)
    best = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        row, nxt = best[i], best[i + 1]
        for j in range(m - 1, -1, -1):
            row[j] = max(nxt[j + 1] + similarity(a[i], b[j]), nxt[j], row[j + 1])
    pairs: list[tuple[int | None, int | None]] = []
    i = j = 0
    while i < n and j < m:
        if best[i][j] == best[i + 1][j + 1] + similarity(a[i], b[j]):
            pairs.append((i, j))
            i, j = i + 1, j + 1
        elif best[i][j] == best[i + 1][j]:
            pairs.append((i, None))
            i += 1
        else:
            pairs.append((None, j))
            j += 1
    pairs += [(k, None) for k in range(i, n)] + [(None, k) for k in range(j, m)]
    return pairs


@dataclass
class Agreement:
    """How a reading compares with a second engine's. Bar numbers are 1-based, in the first reading."""

    other: str
    bars: int
    agreed: int
    differ: dict[int, list[str]] = field(default_factory=dict)  # bar -> reasons
    missing_runs: list[tuple[int, int]] = field(default_factory=list)  # (after bar, how many bars the other has there)

    @property
    def share(self) -> float:
        return self.agreed / self.bars if self.bars else 1.0

    @property
    def worth_review(self) -> bool:
        return any(n >= MISSING_RUN for _, n in self.missing_runs) or (1 - self.share) > REVIEW_SHARE

    def summary(self) -> str:
        text = f"{self.other} agrees on {self.share:.0%} of bars"
        big = [(at, n) for at, n in self.missing_runs if n >= MISSING_RUN]
        if big:
            text += "; " + ", ".join(f"it read {n} more bars after m. {at} (a line may be missing)" for at, n in big[:3])
        return text


def compare(first: Path, second: Path, other: str = "the second engine") -> Agreement:
    a, b = bars(first), bars(second)
    pairs = align(a, b)
    out = Agreement(other, len(a), 0)
    run = 0
    last_a = 0  # 1-based bar of the first reading most recently passed
    for i, j in pairs:
        if i is None:
            run += 1
            continue
        if run:
            out.missing_runs.append((last_a, run))
            out.differ.setdefault(max(1, last_a), []).append(f"{other} read {run} bar{'s' if run > 1 else ''} here that this reading lacks")
            run = 0
        last_a = i + 1
        if j is None:
            out.differ.setdefault(i + 1, []).append(f"{other} has no bar here")
        elif similarity(a[i], b[j]) >= AGREE:
            out.agreed += 1
        else:
            out.differ.setdefault(i + 1, []).append(f"{other} read the notes differently")
    if run:
        out.missing_runs.append((last_a, run))
        out.differ.setdefault(max(1, last_a), []).append(f"{other} read {run} more bar{'s' if run > 1 else ''} at the end")
    return out
