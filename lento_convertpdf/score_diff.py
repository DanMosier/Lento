"""What changed between an engine's reading of a score and the corrected score: the mistakes the engine made.

Daniel corrects homr's readings in several ways (the app's Review fixes, a MuseScore edit, a better reading from
Soundslice). Each corrected score, set beside homr's own reading, says exactly what homr got wrong. This works out
those differences and sorts them into kinds that can be counted across the library, so that mistakes homr keeps
making stand out (lento_library/corrections.py) and the safe ones can be put right after every conversion
(learned_fixes.py).

The bars are lined up first, as in agreement.py, so a bar homr left out or added costs only itself. Then:
- a corrected bar made of two of homr's bars is a barline homr saw where there was none (a dashed line, say), and
  one of homr's bars split in two is a barline it missed;
- runs of bars only the corrected score has are bars (or whole lines) homr left out;
- in bars that line up, notes are compared one by one: wrong octave, wrong accidental, wrong pitch, wrong length,
  a note too many or too few;
- clefs, key and time signatures are compared part by part, and for a clef, whether the notes moved with it;
- tempo and instrument names are edits, not reading mistakes, and are counted apart.

Plain ElementTree, no music21, so it runs in the converter's own environment and on the PC watcher.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from collections import Counter
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Any

from .agreement import AGREE, MAX_BARS, align, similarity
from .musicxml_parser import _read_musicxml_root

GRID = 12  # onsets and durations on a 1/12-quarter grid, as agreement.py
LINE_RUN = 3  # this many bars in a row homr left out: probably a whole line (system)
MAX_CHANGES = 400  # changes listed one by one in a record; the counts cover them all

_STEPS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_LETTERS = "CDEFGAB"

# Kinds of change. The first group are reading mistakes; EDITS are changes Daniel made for other reasons.
KINDS = {
    "barline_extra": "a barline where there is none (often a dashed line)",
    "barline_missed": "a barline missed, two bars read as one",
    "line_missed": "a whole line of music left out",
    "bars_missed": "bars left out",
    "bars_extra": "bars that aren't in the score",
    "clef": "wrong clef",
    "key": "wrong key signature",
    "time": "wrong time signature",
    "octave": "note in the wrong octave",
    "accidental": "wrong sharp, flat or natural",
    "pitch": "wrong note",
    "rhythm": "wrong note length",
    "note_extra": "a note that isn't there",
    "note_missed": "a note left out",
}
EDITS = {"tempo": "tempo changed", "instrument": "instrument name changed"}


@dataclass
class Note:
    onset: int  # grid steps from the start of the bar
    duration: int  # grid steps
    midi: int
    diatonic: int  # 7 * octave + letter index: counts staff positions, so a clef mistake shows as a fixed shift


@dataclass
class Bar:
    notes: list[Note] = field(default_factory=list)
    length: Fraction = Fraction(0)  # quarters actually filled
    clefs: dict[str, str] = field(default_factory=dict)  # staff number -> "C3", in force at the start of the bar
    key: int | None = None  # fifths in force
    time: str = ""  # "4/4" in force
    tempo: str = ""  # a tempo marked in this bar
    plain_end: bool = True  # ends with an ordinary barline (no repeat, double bar, volta)
    page: int = 0  # page and line of music it is on, where the file says (homr writes new-page/new-system)
    system: int = 0

    def pooled(self) -> Counter:
        return Counter((n.onset, n.midi, n.duration) for n in self.notes)


@dataclass
class Part:
    name: str
    bars: list[Bar]


def _num(text: str | None, default: Fraction = Fraction(0)) -> Fraction:
    try:
        return Fraction((text or "").strip())
    except (ValueError, ZeroDivisionError):
        return default


def _pitch(el: ET.Element) -> tuple[int, int] | None:
    step = (el.findtext("step") or "").strip()
    try:
        octave = int(el.findtext("octave") or "")
        alter = round(float(el.findtext("alter") or 0))
    except ValueError:
        return None
    if step not in _STEPS:
        return None
    return 12 * (octave + 1) + _STEPS[step] + alter, 7 * octave + _LETTERS.index(step)


def read_parts(path: Path | str | ET.Element) -> list[Part]:
    """Every part's bars, with the notes, the clef, key and time in force, and where the bar is on the page."""
    # .mxl scores are zipped: read them the same way as plain MusicXML.
    root = path if isinstance(path, ET.Element) else _read_musicxml_root(Path(path))
    names = {sp.get("id"): (sp.findtext("part-name") or "").strip() for sp in root.iter("score-part")}
    parts: list[Part] = []
    for part_el in root.findall("part"):
        divisions = Fraction(1)
        clefs: dict[str, str] = {}
        key: int | None = None
        time = ""
        page, system = 1, 1
        bars: list[Bar] = []
        for i, measure in enumerate(part_el.findall("measure")[:MAX_BARS]):
            for pr in measure.findall("print"):
                if pr.get("new-page") == "yes":
                    page, system = page + 1, 1
                elif pr.get("new-system") == "yes":
                    system += 1
            bar = Bar(page=page if i or page > 1 else 1, system=system)
            pos = Fraction(0)
            last_start = Fraction(0)
            end = Fraction(0)
            first_note = True
            for el in measure:
                if el.tag == "attributes":
                    if el.findtext("divisions"):
                        divisions = _num(el.findtext("divisions"), Fraction(1)) or Fraction(1)
                    for clef in el.findall("clef"):
                        sign = f"{(clef.findtext('sign') or '').strip()}{(clef.findtext('line') or '').strip()}"
                        clefs[clef.get("number", "1")] = sign
                        if first_note:
                            bar.clefs[clef.get("number", "1")] = sign
                    if el.find("key/fifths") is not None:
                        try:
                            key = int(el.findtext("key/fifths") or "0")
                        except ValueError:
                            pass
                    if el.find("time/beats") is not None:
                        time = f"{(el.findtext('time/beats') or '').strip()}/{(el.findtext('time/beat-type') or '').strip()}"
                elif el.tag == "direction":
                    tempo = el.find("sound")
                    per = el.findtext("direction-type/metronome/per-minute")
                    if (tempo is not None and tempo.get("tempo")) or per:
                        bar.tempo = (tempo.get("tempo") if tempo is not None and tempo.get("tempo") else per or "").strip()
                elif el.tag == "sound" and el.get("tempo"):
                    bar.tempo = el.get("tempo", "")
                elif el.tag == "barline":
                    if el.get("location", "right") == "right" and (
                        el.find("repeat") is not None or el.find("ending") is not None
                        or (el.findtext("bar-style") or "regular") not in ("regular", "dashed", "dotted")
                    ):
                        bar.plain_end = False
                    if el.get("location") == "left" and (el.find("repeat") is not None or el.find("ending") is not None):
                        bar.plain_end = False  # a volta or repeat starts here: the bar before isn't plain either
                length = _num(el.findtext("duration")) / divisions
                if el.tag == "backup":
                    pos -= length
                elif el.tag == "forward":
                    pos += length
                    end = max(end, pos)
                elif el.tag == "note":
                    if el.find("grace") is not None:
                        continue
                    chord = el.find("chord") is not None
                    start = last_start if chord else pos
                    if not chord:
                        last_start = pos
                        pos += length
                        end = max(end, pos)
                    first_note = False
                    p = el.find("pitch")
                    got = _pitch(p) if p is not None else None
                    if got:
                        bar.notes.append(Note(round(start * GRID), round(length * GRID), *got))
            for staff, sign in clefs.items():
                bar.clefs.setdefault(staff, sign)
            bar.key, bar.time, bar.length = key, time, end
            bars.append(bar)
        parts.append(Part(names.get(part_el.get("id"), ""), bars))
    return parts


def pooled(parts: list[Part]) -> list[Counter]:
    n = max((len(p.bars) for p in parts), default=0)
    out = [Counter() for _ in range(n)]
    for p in parts:
        for i, b in enumerate(p.bars):
            out[i] += b.pooled()
    return out


def _joined(parts: list[Part], i: int, j: int) -> Counter:
    """Bars i and j (j = i + 1) of every part read as one bar: j's notes start where i ends."""
    out: Counter = Counter()
    for p in parts:
        if j >= len(p.bars):
            continue
        a, b = p.bars[i], p.bars[j]
        shift = round(a.length * GRID)
        out += a.pooled()
        out += Counter((n.onset + shift, n.midi, n.duration) for n in b.notes)
    return out


@dataclass
class Diff:
    reading_bars: int
    corrected_bars: int
    matched: int = 0  # bars that line up
    unchanged: int = 0  # of those, bars with every note the same
    changes: list[dict[str, Any]] = field(default_factory=list)
    counts: Counter = field(default_factory=Counter)

    def add(self, kind: str, bar: int, n: int = 1, **detail: Any) -> None:
        self.counts[kind] += n
        if len(self.changes) < MAX_CHANGES:
            self.changes.append({"kind": kind, "bar": bar, **({"n": n} if n != 1 else {}), **detail})

    @property
    def mistakes(self) -> int:
        return sum(n for k, n in self.counts.items() if k in KINDS)

    def to_dict(self) -> dict[str, Any]:
        return {
            "bars": {"reading": self.reading_bars, "corrected": self.corrected_bars, "matched": self.matched,
                     "unchanged": self.unchanged},
            "mistakes": self.mistakes,
            "counts": dict(sorted(self.counts.items())),
            "changes": self.changes,
        }


def _where(parts: list[Part], i: int) -> dict[str, int]:
    for p in parts:
        if i < len(p.bars) and p.bars[i].page:
            return {"page": p.bars[i].page, "system": p.bars[i].system}
    return {}


def _notes_diff(a: list[Note], b: list[Note], out: Diff, bar: int, where: dict[str, int]) -> None:
    """Pair the notes of two readings of one bar and count how they differ."""
    left = list(a)
    right = list(b)

    def take(match) -> list[tuple[Note, Note]]:
        pairs = []
        for x in list(left):
            y = next((y for y in right if match(x, y)), None)
            if y is not None:
                left.remove(x)
                right.remove(y)
                pairs.append((x, y))
        return pairs

    take(lambda x, y: (x.onset, x.midi, x.duration) == (y.onset, y.midi, y.duration))
    rhythm = take(lambda x, y: x.onset == y.onset and x.midi == y.midi)
    rhythm += take(lambda x, y: x.midi == y.midi and abs(x.onset - y.onset) <= GRID)  # moved by a dot or so
    for _ in rhythm:
        out.add("rhythm", bar, **where)
    for x, y in take(lambda x, y: x.onset == y.onset):
        delta = y.midi - x.midi
        if delta % 12 == 0:
            out.add("octave", bar, by=delta // 12, **where)
        elif x.diatonic % 7 == y.diatonic % 7:
            out.add("accidental", bar, by=delta, **where)
        else:
            out.add("pitch", bar, steps=y.diatonic - x.diatonic, **where)
    if left:
        out.add("note_extra", bar, n=len(left), **where)
    if right:
        out.add("note_missed", bar, n=len(right), **where)


def _family(name: str) -> str:
    try:
        from .instruments import parse_name

        parsed = parse_name(name)
        return (parsed.family or "") if parsed else ""
    except Exception:  # a label that can't be parsed: no family
        return ""


def _shift(a: list[Note], b: list[Note]) -> int | None:
    """How many staff positions the notes of a bar moved, if they all moved alike (None if they didn't)."""
    moves = Counter()
    for x in a:
        y = next((y for y in b if y.onset == x.onset and y.duration == x.duration), None)
        if y is not None:
            moves[y.diatonic - x.diatonic] += 1
    if not moves:
        return None
    step, n = moves.most_common(1)[0]
    return step if n >= 0.7 * sum(moves.values()) else None


def _part_pairs(reading: list[Part], corrected: list[Part]) -> list[tuple[Part, Part]]:
    if len(reading) == len(corrected):
        return list(zip(reading, corrected))
    by_name = {p.name.lower(): p for p in corrected if p.name}
    return [(p, by_name[p.name.lower()]) for p in reading if p.name.lower() in by_name]


def diff(reading: Path | str | ET.Element, corrected: Path | str | ET.Element) -> Diff:
    """Everything that differs between an engine's reading and the corrected score."""
    ra, cb = read_parts(reading), read_parts(corrected)
    a, b = pooled(ra), pooled(cb)
    out = Diff(len(a), len(b))
    pairs = align(a, b)
    matched = {i: j for i, j in pairs if i is not None and j is not None}
    only_a = sorted(i for i, j in pairs if j is None and i is not None)
    only_b = sorted(j for i, j in pairs if i is None and j is not None)
    used_a: set[int] = set()
    used_b: set[int] = set()

    # barlines: two of homr's bars that make one corrected bar, or one of homr's bars that makes two
    for i, j in sorted(matched.items()):
        base = similarity(a[i], b[j])
        for k in (i + 1, i - 1):
            if k in only_a and k not in used_a and 0 <= min(i, k):
                lo = min(i, k)
                joined = similarity(_joined(ra, lo, lo + 1), b[j])
                if joined >= AGREE and joined > base + 0.1:
                    out.add("barline_extra", lo + 1, **_where(ra, lo))
                    used_a.add(k)
                    break
        for k in (j + 1, j - 1):
            if k in only_b and k not in used_b and k >= 0:
                lo = min(j, k)
                joined = similarity(a[i], _joined(cb, lo, lo + 1))
                if joined >= AGREE and joined > base + 0.1:
                    out.add("barline_missed", i + 1, **_where(ra, i))
                    used_b.add(k)
                    break

    # bars only one side has, in runs
    def runs(items: list[int]) -> list[list[int]]:
        out_runs: list[list[int]] = []
        for x in items:
            if out_runs and x == out_runs[-1][-1] + 1:
                out_runs[-1].append(x)
            else:
                out_runs.append([x])
        return out_runs

    before = {}  # corrected bar -> the reading bar it comes after
    last = 0
    for i, j in pairs:
        if i is not None:
            last = i + 1
        elif j is not None:
            before[j] = last
    for run in runs([j for j in only_b if j not in used_b]):
        at = before.get(run[0], 0)
        kind = "line_missed" if len(run) >= LINE_RUN else "bars_missed"
        out.add(kind, max(1, at), n=len(run) if kind == "bars_missed" else 1, bars=len(run), **_where(ra, max(0, at - 1)))
    for run in runs([i for i in only_a if i not in used_a]):
        out.add("bars_extra", run[0] + 1, n=len(run), **_where(ra, run[0]))

    # notes, bar by bar, every part pooled
    out.matched = len(matched)
    for i, j in sorted(matched.items()):
        if a[i] == b[j]:
            out.unchanged += 1
            continue
        an = [n for p in ra if i < len(p.bars) for n in p.bars[i].notes]
        bn = [n for p in cb if j < len(p.bars) for n in p.bars[j].notes]
        _notes_diff(an, bn, out, i + 1, _where(ra, i))

    # clefs, keys, times, tempo and names, part by part; one change per run of bars
    for pa, pb in _part_pairs(ra, cb):
        family = _family(pb.name or pa.name)
        if pa.name != pb.name and pb.name:
            out.add("instrument", 1, was=pa.name, now=pb.name)
        open_clef: dict[str, tuple[str, str]] = {}
        open_key = open_time = None
        for i, j in sorted(matched.items()):
            if i >= len(pa.bars) or j >= len(pb.bars):
                continue
            x, y = pa.bars[i], pb.bars[j]
            for staff in set(x.clefs) | set(y.clefs):
                was, now = x.clefs.get(staff, ""), y.clefs.get(staff, "")
                if was and now and was != now:
                    if open_clef.get(staff) != (was, now):
                        shift = _shift(x.notes, y.notes)
                        out.add("clef", i + 1, was=was, now=now, family=family, part=pa.name,
                                **({"shift": shift} if shift is not None else {}), **_where(ra, i))
                    open_clef[staff] = (was, now)
                else:
                    open_clef.pop(staff, None)
            if x.key is not None and y.key is not None and x.key != y.key:
                if open_key != (x.key, y.key):
                    out.add("key", i + 1, was=x.key, now=y.key, part=pa.name, **_where(ra, i))
                open_key = (x.key, y.key)
            else:
                open_key = None
            if x.time and y.time and x.time != y.time:
                if open_time != (x.time, y.time):
                    out.add("time", i + 1, was=x.time, now=y.time, part=pa.name, **_where(ra, i))
                open_time = (x.time, y.time)
            else:
                open_time = None
            if y.tempo and y.tempo != x.tempo:
                out.add("tempo", i + 1, was=x.tempo, now=y.tempo)
    return out
