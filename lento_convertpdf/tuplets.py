"""Carry triplets on where the print stops marking them.

Engravers often print the "3" over the first few triplet groups only and leave the rest unmarked ("simile"). homr reads
the unmarked groups as plain eighths (or sixteenths), so those bars come out too long and every note after the first
unmarked group lands at the wrong time: the pitches are right but the rhythm is not.

This pass reads the MusicXML after homr and, voice by voice, looks at every bar that is too long for its time
signature. Where the voice has had a marked tuplet earlier in the part (say 3 in the time of 2 on eighths), it looks
for unmarked groups of the same shape in that bar: a beamed group, or a run, of the same number of notes of the same
written value. If turning exactly one set of those groups into tuplets makes the bar exactly full, it does that, and
nothing else. A bar that already fits, a bar where no set or more than one set fits, and a bar whose other voices it
can't keep in step are left as read. A marked tuplet is carried on for at most MAX_GAP (32) bars: further on,
a bar that is too long more likely has a misread time signature (Brahms op. 51/1 read in 2/4 for 3/4 lost 0.02 to
carried "triplets" 34 to 91 bars after the last marked one).

What it writes: <time-modification> and the shorter <duration> on each note of a changed group (no printed bracket,
as in the print), the divisions of the part made finer when the shorter durations need it, and the <backup> that
brings the next voice back to the start of the bar.

It also deduces triplets where none is printed nearby (9 beamed eighths in a 3/4 bar):
only beamed groups of three, only 3 in the time of 2, only where exactly one written value and one set of groups
fills the bar, only in a voice where at least 70% of bars fit the meter (else the meter itself is the mistake), and
never a group right after a rest of its value (rest + three notes is four plain notes). LENTO_TUPLET_DEDUCE=0 turns
that part off.

The idea follows a pass in the yiduoke/homr fork, which did best in Lento's engine benchmark (Dec 2026); this is an
independent implementation for Lento's converter. LENTO_TUPLET_CARRY=0 turns it off.
"""

from __future__ import annotations

import os
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from fractions import Fraction
from itertools import combinations
from math import gcd, lcm
from pathlib import Path

MAX_GROUPS = 16  # candidate groups in one bar before we stop trying sets (2^16 subsets)
DEDUCE_MIN_FIT = 0.7  # deducing needs this share of the voice's other bars to fit the meter: else the meter is suspect
MAX_GAP = int(os.environ.get("LENTO_TUPLET_MAX_GAP", "32"))  # bars after the last marked tuplet that it still carries on


def deduce_enabled() -> bool:
    """Also deduce triplets where none is printed nearby (LENTO_TUPLET_DEDUCE=0 turns it off). Measured Dec 2026 on
    240 benchmark pages: 23 better, none worse."""
    return os.environ.get("LENTO_TUPLET_DEDUCE", "1").strip().lower() not in ("0", "false", "no", "off")


def enabled() -> bool:
    return os.environ.get("LENTO_TUPLET_CARRY", "1").strip().lower() not in ("0", "false", "no", "off")


@dataclass
class _Slot:
    """One note or rest in time (a chord counts once), with any chord notes that sound with it."""

    notes: list[ET.Element]
    duration: int
    type: str
    dots: int
    rest: bool
    tuplet: tuple[int, int] | None  # (actual, normal) if marked
    beam: str  # "begin", "continue", "end" or "" for the first beam level


@dataclass
class _Voice:
    slots: list[_Slot] = field(default_factory=list)


def _int(text: str | None, default: int = 0) -> int:
    try:
        return int((text or "").strip())
    except ValueError:
        return default


def _slot_of(note: ET.Element) -> _Slot:
    tm = note.find("time-modification")
    tuplet = None
    if tm is not None:
        actual, normal = _int(tm.findtext("actual-notes")), _int(tm.findtext("normal-notes"))
        if actual > 0 and normal > 0:
            tuplet = (actual, normal)
    beam = next((b.text or "" for b in note.findall("beam") if b.get("number", "1") == "1"), "")
    return _Slot([note], _int(note.findtext("duration")), (note.findtext("type") or "").strip(),
                 len(note.findall("dot")), note.find("rest") is not None, tuplet, beam.strip())


def _voices(measure: ET.Element) -> tuple[dict[str, _Voice], bool]:
    """The voices of a bar in order, and whether its layout is simple: every voice starts at the start of the bar
    (each <backup> goes back to 0) and nothing moves forward without a note."""
    voices: dict[str, _Voice] = {}
    pos = 0
    simple = True
    last: _Slot | None = None
    for el in measure:
        if el.tag == "note":
            if el.find("grace") is not None or el.find("cue") is not None:
                continue
            if el.find("chord") is not None and last is not None:
                last.notes.append(el)
                continue
            slot = _slot_of(el)
            voice = (el.findtext("voice") or "1").strip()
            voices.setdefault(voice, _Voice()).slots.append(slot)
            pos += slot.duration
            last = slot
        elif el.tag == "backup":
            back = _int(el.findtext("duration"))
            if back != pos:
                simple = False
            pos -= back
            last = None
        elif el.tag == "forward":
            simple = False
            pos += _int(el.findtext("duration"))
            last = None
    return voices, simple


def _groups(slots: list[_Slot], size: int, value: str, beamed_only: bool = False) -> list[list[int]]:
    """Unmarked groups of `size` notes of written value `value`: whole beamed groups first, else runs."""
    out: list[list[int]] = []
    i = 0
    while i < len(slots):
        s = slots[i]
        if s.tuplet or s.type != value or s.dots:
            i += 1
            continue
        if s.beam == "begin":  # a beamed group: take it whole, if it is exactly the right size
            j = i
            while j < len(slots) and slots[j].beam in ("begin", "continue", "end") and not slots[j].tuplet:
                if slots[j].beam == "end":
                    break
                j += 1
            members = list(range(i, j + 1))
            if j < len(slots) and slots[j].beam == "end" and len(members) == size and all(
                    slots[k].type == value and not slots[k].dots for k in members):
                out.append(members)
            i = j + 1
            continue
        if not s.beam and not beamed_only:  # unbeamed run (rests, or flagged notes): consecutive slots of the value, cut in sizes
            j = i
            while j < len(slots) and not slots[j].beam and not slots[j].tuplet and slots[j].type == value and not slots[j].dots:
                j += 1
            run = list(range(i, j))
            if len(run) % size == 0:
                out.extend(run[k:k + size] for k in range(0, len(run), size))
            i = j
            continue
        i += 1
    return out


def _bar_length(divisions: int, beats: int, beat_type: int) -> Fraction:
    return Fraction(divisions * beats * 4, beat_type)


def _find_fit(groups: list[list[int]], slots: list[_Slot], over: Fraction, ratio: tuple[int, int]) -> list[int] | None:
    """The one set of groups whose shortening removes exactly `over`; None if no set or several sets do."""
    actual, normal = ratio
    savings = [sum(Fraction(slots[k].duration) * (actual - normal) / actual for k in g) for g in groups]
    if len(groups) > MAX_GROUPS:
        return None
    # cheap first: when every group saves the same, the count is fixed; unique only if it is all of them
    if len(set(savings)) == 1 and savings:
        need = over / savings[0]
        if need.denominator == 1 and int(need) == len(groups):
            return list(range(len(groups)))
        return None
    fits = []
    for r in range(1, len(groups) + 1):
        for combo in combinations(range(len(groups)), r):
            if sum(savings[c] for c in combo) == over:
                fits.append(list(combo))
                if len(fits) > 1:
                    return None
    return fits[0] if fits else None


def _insert_time_modification(note: ET.Element, actual: int, normal: int) -> None:
    tm = ET.Element("time-modification")
    ET.SubElement(tm, "actual-notes").text = str(actual)
    ET.SubElement(tm, "normal-notes").text = str(normal)
    # schema order: ... type, dot, accidental, time-modification, stem, notehead, staff, beam, notations ...
    after = {"type", "dot", "accidental"}
    children = list(note)
    index = max((i for i, c in enumerate(children) if c.tag in after), default=None)
    if index is None:
        index = max((i for i, c in enumerate(children) if c.tag in ("duration", "tie", "instrument", "voice")), default=len(children) - 1)
    note.insert(index + 1, tm)


def _scale_part(part: ET.Element, factor: int) -> None:
    """Make the divisions of a part `factor` times finer, so shorter tuplet durations are whole numbers."""
    for el in part.iter():
        if el.tag in ("note", "backup", "forward"):
            d = el.find("duration")
            if d is not None and d.text:
                d.text = str(_int(d.text) * factor)
        elif el.tag == "divisions" and el.text:
            el.text = str(_int(el.text) * factor)


def _fit_share(part: ET.Element) -> dict[str, float]:
    """Per voice, the share of its bars that fill the meter exactly. Low means the meter itself was misread (homr
    reading 3/4 as 2/4 makes every bar look too long), and then no triplets are deduced."""
    divisions, beats, beat_type = 1, 4, 4
    fit: dict[str, list[int]] = {}
    for measure in part.findall("measure"):
        for attrs in measure.findall("attributes"):
            divisions = _int(attrs.findtext("divisions"), divisions) or divisions
            beats = _int(attrs.findtext("time/beats"), beats) or beats
            beat_type = _int(attrs.findtext("time/beat-type"), beat_type) or beat_type
        voices, _ = _voices(measure)
        length = _bar_length(divisions, beats, beat_type)
        for name, voice in voices.items():
            total = sum(sl.duration for sl in voice.slots)
            fit.setdefault(name, [0, 0])
            fit[name][0] += total == length
            fit[name][1] += 1
    return {k: a / b for k, (a, b) in fit.items() if b}


DEDUCE_VALUES = ("eighth", "16th", "quarter")


def _deduce(slots: list[_Slot], over: Fraction) -> tuple[list[list[int]], str] | None:
    """Unmarked beamed groups of three that, made triplets (3 in the time of 2), fill the bar exactly; only if
    exactly one written value and one set of its groups does it."""
    found = []
    for value in DEDUCE_VALUES:
        # a rest of the same value just before makes the three an ordinary group of four (rest + three sixteenths
        # is a plain beat), which a misread meter or an extra rest then makes look too long: never deduce it
        groups = [g for g in _groups(slots, 3, value, beamed_only=True)
                  if not (g[0] and slots[g[0] - 1].rest and slots[g[0] - 1].type == value and not slots[g[0] - 1].dots)]
        if groups:
            fit = _find_fit(groups, slots, over, (3, 2))
            if fit is not None:
                found.append(([groups[f] for f in fit], value))
    return found[0] if len(found) == 1 else None


def _part_needs(part: ET.Element, deduce: bool = False) -> list[tuple[ET.Element, str, list[list[int]], tuple[int, int], dict[str, _Voice]]]:
    """Bars of the part to change: (measure, voice, groups to turn, ratio, voices)."""
    plan = []
    trusted = _fit_share(part) if deduce else {}
    divisions, beats, beat_type = 1, 4, 4
    marked: dict[tuple[str, str], tuple[int, int, int, int]] = {}  # (voice, value) -> (actual, normal, size, bar) last marked
    for index, measure in enumerate(part.findall("measure")):
        for attrs in measure.findall("attributes"):
            divisions = _int(attrs.findtext("divisions"), divisions) or divisions
            beats = _int(attrs.findtext("time/beats"), beats) or beats
            beat_type = _int(attrs.findtext("time/beat-type"), beat_type) or beat_type
        voices, simple = _voices(measure)
        length = _bar_length(divisions, beats, beat_type)
        for name, voice in voices.items():
            slots = voice.slots
            # learn the marked tuplets of this voice (a run of slots with the same ratio and value)
            i = 0
            while i < len(slots):
                t = slots[i].tuplet
                if t:
                    j = i
                    while j < len(slots) and slots[j].tuplet == t and slots[j].type == slots[i].type:
                        j += 1
                    size = t[0] if (j - i) % t[0] == 0 else j - i
                    marked[(name, slots[i].type)] = (t[0], t[1], size, index)
                    i = j
                else:
                    i += 1
            total = sum(s.duration for s in slots)
            over = Fraction(total) - length
            if over <= 0 or not simple or measure.find("attributes/measure-style/multiple-rest") is not None:
                continue
            carried = False
            for (vname, value), (actual, normal, size, seen) in marked.items():
                if vname != name or index - seen > MAX_GAP:
                    continue
                groups = _groups(slots, size, value)
                if not groups:
                    continue
                fit = _find_fit(groups, slots, over, (actual, normal))
                if fit is not None:
                    plan.append((measure, name, [groups[f] for f in fit], (actual, normal), voices))
                    carried = True
                    break
            if not carried and deduce and trusted.get(name, 0.0) >= DEDUCE_MIN_FIT:
                hit = _deduce(slots, over)
                if hit:
                    plan.append((measure, name, hit[0], (3, 2), voices))
    return plan


def carry_tuplets(xml_path: Path | str, deduce: bool | None = None) -> int:
    """Carries tuplets in place; returns the number of bars changed. deduce: also where none is printed nearby
    (default: LENTO_TUPLET_DEDUCE)."""
    if deduce is None:
        deduce = deduce_enabled()
    path = Path(xml_path)
    tree = ET.parse(path)
    root = tree.getroot()
    changed = 0
    for part in root.findall("part"):
        plan = _part_needs(part, deduce)
        if not plan:
            continue
        factor = 1
        # the shorter durations must be whole numbers: find how much finer the divisions must be
        for measure, name, groups, (actual, normal), voices in plan:
            for g in groups:
                for k in g:
                    d = voices[name].slots[k].duration * factor
                    if (d * normal) % actual:
                        factor = lcm(factor, actual // gcd(d * normal, actual))
        if factor > 1:
            _scale_part(part, factor)
            plan = _part_needs(part, deduce)  # read again with the finer durations
        for measure, name, groups, (actual, normal), voices in plan:
            saved = 0
            for g in groups:
                for k in g:
                    slot = voices[name].slots[k]
                    new = slot.duration * normal // actual
                    saved += slot.duration - new
                    for note in slot.notes:
                        note.find("duration").text = str(new)
                        if note.find("time-modification") is None:
                            _insert_time_modification(note, actual, normal)
            _fix_backups(measure, name, saved)
            changed += 1
    if changed:
        tree.write(path, encoding="UTF-8", xml_declaration=True)
    return changed


def _fix_backups(measure: ET.Element, voice: str, saved: int) -> None:
    """The voice got `saved` shorter: the <backup> right after it goes back that much less."""
    current = None
    for el in measure:
        if el.tag == "note" and el.find("chord") is None and el.find("grace") is None:
            current = (el.findtext("voice") or "1").strip()
        elif el.tag == "backup" and current == voice:
            d = el.find("duration")
            d.text = str(_int(d.text) - saved)
            return


def apply_if_enabled(xml_path: Path | str) -> int:
    return carry_tuplets(xml_path) if enabled() else 0
