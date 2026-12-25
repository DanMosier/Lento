"""Put back a time signature change that homr missed or misread.

When a change is missed, every bar after it has the same wrong length: a line of bars in 4/4 still counted as 3/4 is one
beat too long from start to end. One bar of the wrong length is a reading mistake, but MIN_RUN bars in a row that agree
with each other and not with the time signature say that the signature is wrong. Right after a printed signature that no bar
has agreed with yet, MIN_RUN_AT_SIGNATURE are enough: there was a change, only its numbers are in doubt.

This pass reads the MusicXML after homr (and after tuplets.py) and, between two printed signatures, looks for such a run.
The bars it covers get the time signature they add up to, whole-bar rests among them get its length, and the old
signature comes back where two bars in a row fit it again. A signature followed by bars that don't fit it either is
replaced; otherwise the new one is written where the run starts.

It leaves the score alone where something else explains the run just as well:
- bars half or twice as long as the signature says: barlines read too often or missed;
- bars half as long again (3/4 counted as 2/4), which may be unmarked triplets, unless the score was in that time
  before, or notes a triplet can't hold (a dotted quarter) are in them;
- bars two thirds as long (6/8 that adds up to 2/4) full of triplets: homr took plain notes in threes for triplets;
- a length that is no common time signature;
- parts that disagree with each other.

LENTO_METER_RUNS=0 turns it off.
"""

from __future__ import annotations

import os
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

MIN_RUN = 4  # bars with notes, in a row, that agree on another length
MIN_RUN_AT_SIGNATURE = 3

Meter = tuple[int, int]

# The time signatures a run may turn into, by length in quarters: with beats of a quarter or half, and in dotted quarters
_METERS: dict[Fraction, tuple[Meter, Meter | None]] = {
    Fraction(3, 2): ((3, 8), None),
    Fraction(2): ((2, 4), None),
    Fraction(3): ((3, 4), (6, 8)),
    Fraction(4): ((4, 4), None),
    Fraction(9, 2): ((9, 8), None),
    Fraction(5): ((5, 4), None),
    Fraction(6): ((3, 2), (12, 8)),
}


def enabled() -> bool:
    return os.environ.get("LENTO_METER_RUNS", "1").strip().lower() not in ("0", "false", "no", "off")


@dataclass
class _Bar:
    length: Fraction | None  # in quarters; None when it holds only rests, or the parts disagree
    rests: bool  # nothing but rests, in every part
    meter: Meter  # in force
    printed: bool  # a time signature stands in this bar
    dotted: bool  # a dotted quarter without a tuplet
    crosses: bool  # a note lasts across the second dotted-quarter beat, as in 3/4 but hardly ever in 6/8
    tuplets: bool


def _length(meter: Meter) -> Fraction:
    return Fraction(4 * meter[0], meter[1])


def _meter_of(attributes: ET.Element) -> Meter | None:
    beats, beat_type = attributes.findtext("time/beats") or "", attributes.findtext("time/beat-type") or ""
    return (int(beats), int(beat_type)) if beats.isdigit() and beat_type.isdigit() and int(beats) and int(beat_type) else None


def _bars(parts: list[ET.Element]) -> list[_Bar] | None:
    """The bars of the score, all parts together. None when the parts can't be laid side by side, or a signature
    can't be read (3+2/8)."""
    columns = [p.findall("measure") for p in parts]
    if not columns or not columns[0] or len({len(c) for c in columns}) != 1:
        return None
    divisions = [1] * len(parts)
    meter: Meter | None = None
    bars: list[_Bar] = []
    for row in zip(*columns):
        lengths: set[Fraction] = set()
        printed = dotted = crosses = tuplets = False
        for k, measure in enumerate(row):
            position = end = Fraction(0)
            sounds = False
            for el in measure:
                if el.tag == "attributes":
                    divisions[k] = int(el.findtext("divisions") or divisions[k])
                    if el.find("time") is not None:
                        meter = _meter_of(el)
                        printed = True
                        if meter is None or position:  # or a change in the middle of a bar
                            return None
                elif el.tag in ("note", "backup", "forward"):
                    if el.find("grace") is not None or el.find("chord") is not None:
                        continue
                    began = position
                    position += Fraction(el.findtext("duration") or 0) / divisions[k] * (-1 if el.tag == "backup" else 1)
                    end = max(end, position)
                    if el.tag == "note":
                        crosses |= began < Fraction(3, 2) < position
                        tuplets |= el.find("time-modification") is not None
                        if el.find("rest") is None:
                            sounds = True
                            dotted |= el.findtext("type") == "quarter" and len(el.findall("dot")) == 1
            if sounds:
                lengths.add(end)
        if meter is None:
            return None
        bars.append(_Bar(lengths.pop() if len(lengths) == 1 else None, not lengths and not _any_notes(row), meter, printed,
                         dotted, crosses, tuplets))
    return bars


def _any_notes(row: tuple[ET.Element, ...]) -> bool:
    return any(n.find("rest") is None for measure in row for n in measure.findall("note"))


def _run(bars: list[_Bar], start: int, stop: int, was: Fraction, agreed: bool) -> tuple[int, Fraction] | None:
    """The first run of bars between start and stop that agree on another length: (its first bar, the length).
    Bars of rests neither add to a run nor end it. agreed: a bar before start fits the signature."""
    first, length, count = 0, None, 0
    for i in range(start, stop):
        bar = bars[i]
        if bar.rests:
            continue
        if bar.length is None or bar.length == was:
            agreed = agreed or bar.length == was
            length, count = None, 0
        elif bar.length == length:
            count += 1
        else:
            first, length, count = i, bar.length, 1
        if count == (MIN_RUN if agreed else MIN_RUN_AT_SIGNATURE):
            return first, length
    return None


def _end(bars: list[_Bar], start: int, stop: int, was: Fraction) -> int:
    """Where the old signature is back: the first of two bars in a row, rests aside, that fit it."""
    back: int | None = None
    for i in range(start, stop):
        if bars[i].rests:
            continue
        if bars[i].length != was:
            back = None
        elif back is None:
            back = i
        else:
            return back
    return stop


def _choose(bars: list[_Bar], first: int, end: int, old: Meter, length: Fraction, earlier: list[Meter]) -> Meter | None:
    """The time signature of a run, or None when it is better left alone."""
    was = _length(old)
    if length not in _METERS or length in (was / 2, was * 2):
        return None
    run = [b for b in bars[first:end] if b.length == length]
    known = next((m for m in reversed(earlier) if _length(m) == length), None)
    dotted = 2 * sum(b.dotted and not b.tuplets for b in run) >= len(run)
    if length == was * 3 / 2 and old[1] < 8 and known is None and not dotted:
        return None  # as likely triplets that are not marked
    if length == was * 2 / 3 and 2 * sum(b.tuplets for b in run) >= len(run):
        return None  # plain notes in threes, read as triplets
    plain, compound = _METERS[length]
    if compound is None:
        return known or plain
    return compound if 2 * sum(b.crosses for b in run) < len(run) else plain


def find_changes(bars: list[_Bar]) -> list[tuple[int, int, Meter]]:
    """The signatures to put right: (first bar, the bar after the last, time signature)."""
    changes: list[tuple[int, int, Meter]] = []
    earlier: list[Meter] = []
    start = 0
    while start < len(bars):
        stop = next((i for i in range(start + 1, len(bars)) if bars[i].printed), len(bars))
        meter = bars[start].meter
        was = _length(meter)
        at = start
        agreed = False  # some bar fits the signature as read
        while (found := _run(bars, at, stop, was, agreed)) is not None:
            first, length = found
            end = _end(bars, first, stop, was)
            agreed = agreed or any(b.length == was for b in bars[at:first])
            chosen = _choose(bars, first, end, meter, length, earlier + ([meter] if agreed else []))
            if chosen:
                misread = not agreed and any(not b.rests for b in bars[at:first])
                changes.append((at if misread else first, end, chosen))
                earlier.append(chosen)
            at = end
            agreed = True
        if any(b.length == was for b in bars[start:stop]):
            earlier.append(meter)
        start = stop
    return changes


def _set_time(measure: ET.Element, meter: Meter) -> None:
    attributes = measure.find("attributes")
    if attributes is None:
        attributes = ET.Element("attributes")
        children = list(measure)
        measure.insert(1 if children and children[0].tag == "print" else 0, attributes)
    time = attributes.find("time")
    if time is None:
        time = ET.Element("time")
        # schema order: footnote, level, divisions, key, time, staves, ...
        index = sum(1 for c in attributes if c.tag in ("footnote", "level", "divisions", "key"))
        attributes.insert(index, time)
    time.attrib.pop("symbol", None)
    for child in list(time):
        time.remove(child)
    ET.SubElement(time, "beats").text = str(meter[0])
    ET.SubElement(time, "beat-type").text = str(meter[1])


def _fit_rests(measure: ET.Element, divisions: int, meter: Meter) -> None:
    """A bar with nothing but a whole-bar rest in each voice lasts as long as the time signature says."""
    notes = measure.findall("note")
    if not notes or any(n.find("rest") is None for n in notes) or measure.find("forward") is not None:
        return
    voices = [(n.findtext("voice"), n.findtext("staff")) for n in notes]
    duration = _length(meter) * divisions
    if len(set(voices)) != len(voices) or duration.denominator != 1:
        return  # several rests one after the other: written out, not a whole-bar rest
    for el in measure:
        if el.tag in ("note", "backup") and el.find("duration") is not None:
            el.find("duration").text = str(int(duration))


def fix_meters(xml_path: Path | str) -> list[tuple[int, Meter]]:
    """Puts missed time signatures back in place. Returns them as (bar counted from 1, time signature)."""
    path = Path(xml_path)
    tree = ET.parse(path)
    parts = tree.getroot().findall("part")
    bars = _bars(parts)
    changes = find_changes(bars) if bars else []
    if not bars or not changes:
        return []
    for part in parts:
        measures = part.findall("measure")
        divisions, at = 1, 0
        for first, end, meter in changes:
            old = bars[first].meter
            _set_time(measures[first], meter)
            if end < len(measures) and not bars[end].printed:
                _set_time(measures[end], old)
            for i in range(at, end):
                divisions = int(measures[i].findtext("attributes/divisions") or divisions)
                if i >= first:
                    _fit_rests(measures[i], divisions, meter)
            at = end
    tree.write(path, encoding="UTF-8", xml_declaration=True)
    return [(first + 1, meter) for first, _, meter in changes]


def apply_if_enabled(xml_path: Path | str) -> list[tuple[int, Meter]]:
    return fix_meters(xml_path) if enabled() else []
