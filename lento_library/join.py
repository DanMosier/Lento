"""Join a separately printed instrument part with the piano from the full score, into one MusicXML.

A duo sonata usually comes as a piano score (the piano with the cello line printed small above it) and a cello
part. The converter reads the cello part well but often misses the small cello line in the score, so the score
comes out as piano only. This puts the two together: the part's measures are lined up with the score's, bar by
bar, and written as one score with a part each, so Practice can play one and show or hide the other.

The two readings rarely have exactly the same bars (a missed bar line, a multi-bar rest read as one bar), so the
measures are aligned like two sequences of words (Needleman-Wunsch), by time signature, length, key changes and
double bar lines. Where one side has a bar the other lacks, a bar of rest is put in, and the report says where.
Standard library only.
"""

from __future__ import annotations

import copy
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path

GAP = -2.0  # cost of a bar on one side only


@dataclass
class Bar:
    """What a measure looks like, for lining up: its time signature, length in quarter notes and landmarks."""

    time: str  # "3/4", the time signature in force
    length: Fraction  # quarter notes actually written (0 for an empty measure)
    time_change: bool = False
    key_change: bool = False
    double_bar: bool = False  # ends with a double, final or repeat bar line
    rest: bool = False  # nothing but rests


@dataclass
class JoinReport:
    part_bars: int = 0
    score_bars: int = 0
    joined_bars: int = 0
    added_to_part: list[int] = field(default_factory=list)  # joined bar numbers where the part got a rest bar
    added_to_score: list[int] = field(default_factory=list)  # ... where the score (piano) got one
    dropped_tail: int = 0  # bars cut from the end of the score: the part printed after it, read as the piano's top staff


    def summary(self) -> str:
        text = f"{self.joined_bars} bars (part {self.part_bars}, score {self.score_bars})"
        if self.dropped_tail:
            text += (f"; left out the score's last {self.dropped_tail} bars, which have music on one staff only"
                     " (the part printed after the score)")
        if self.added_to_part:
            text += f"; {len(self.added_to_part)} rest bars added to the part at m. {_ranges(self.added_to_part)}"
        if self.added_to_score:
            text += f"; {len(self.added_to_score)} rest bars added to the piano at m. {_ranges(self.added_to_score)}"
        return text


def _ranges(numbers: list[int], limit: int = 12) -> str:
    out: list[str] = []
    for n in sorted(numbers):
        if out and "-" not in out[-1] and int(out[-1]) == n - 1:
            out[-1] = f"{out[-1]}-{n}"
        elif out and "-" in out[-1] and int(out[-1].split("-")[1]) == n - 1:
            out[-1] = f"{out[-1].split('-')[0]}-{n}"
        else:
            out.append(str(n))
    return ", ".join(out[:limit]) + (" ..." if len(out) > limit else "")


def _local(el: ET.Element) -> str:
    return el.tag.rsplit("}", 1)[-1]


def bars(part: ET.Element) -> list[Bar]:
    """The measures of a part as Bars."""
    out: list[Bar] = []
    divisions, time = 1, "4/4"
    for measure in part.findall("measure"):
        time_change = key_change = False
        for attrs in measure.findall("attributes"):
            d = (attrs.findtext("divisions") or "").strip()
            if d.isdigit() and int(d) > 0:
                divisions = int(d)
            t = attrs.find("time")
            if t is not None and t.findtext("beats"):
                new = f"{t.findtext('beats', '').strip()}/{t.findtext('beat-type', '').strip()}"
                time_change = new != time or not out
                time = new
            if attrs.find("key") is not None and out:
                key_change = True
        # the length of the first voice: notes that are not chord tones or grace notes, up to the first backup
        length = Fraction(0)
        for el in measure:
            tag = _local(el)
            if tag == "backup":
                break
            if tag == "note" and el.find("chord") is None and el.find("grace") is None:
                length += Fraction(int(el.findtext("duration", "0") or 0), divisions)
            elif tag == "forward":
                length += Fraction(int(el.findtext("duration", "0") or 0), divisions)
        notes = [n for n in measure.findall("note") if n.find("grace") is None]
        styles = {(b.findtext("bar-style") or "") for b in measure.findall("barline")}
        double = bool(styles & {"light-light", "light-heavy", "heavy-light", "heavy-heavy"}) or measure.find("barline/repeat") is not None
        out.append(Bar(time, length, time_change, key_change, double, bool(notes) and all(n.find("rest") is not None for n in notes)))
    return out


def _score(a: Bar, b: Bar) -> float:
    s = 1.0 if a.time == b.time else -1.0
    if a.length and b.length:
        s += 1.0 if a.length == b.length else -0.5
    if a.time_change and b.time_change:
        s += 3.0
    elif a.time_change != b.time_change:
        s -= 1.0
    if a.key_change and b.key_change:
        s += 3.0
    if a.double_bar and b.double_bar:
        s += 3.0
    elif a.double_bar != b.double_bar:
        s -= 0.5
    return s


def align(a: list[Bar], b: list[Bar]) -> list[tuple[int | None, int | None]]:
    """Pairs of measure indexes (None where one side has no bar), in order. Needleman-Wunsch, kept to a band
    around the diagonal so a long piece stays quick."""
    n, m = len(a), len(b)
    band = max(40, abs(n - m) + 40)
    neg = float("-inf")
    score = [[neg] * (m + 1) for _ in range(n + 1)]
    move = [[0] * (m + 1) for _ in range(n + 1)]  # 0 diagonal, 1 up (bar in a only), 2 left (bar in b only)
    score[0][0] = 0.0
    for i in range(n + 1):
        lo, hi = max(0, i * m // max(n, 1) - band), min(m, i * m // max(n, 1) + band)
        for j in range(lo, hi + 1):
            if i == 0 and j == 0:
                continue
            best, how = neg, 0
            if i and j and score[i - 1][j - 1] > neg:
                best, how = score[i - 1][j - 1] + _score(a[i - 1], b[j - 1]), 0
            if i and score[i - 1][j] > neg and score[i - 1][j] + GAP > best:
                best, how = score[i - 1][j] + GAP, 1
            if j and score[i][j - 1] > neg and score[i][j - 1] + GAP > best:
                best, how = score[i][j - 1] + GAP, 2
            score[i][j], move[i][j] = best, how
    pairs: list[tuple[int | None, int | None]] = []
    i, j = n, m
    while i or j:
        how = move[i][j] if score[i][j] > neg else (1 if i else 2)
        if how == 0 and i and j:
            pairs.append((i - 1, j - 1))
            i, j = i - 1, j - 1
        elif how == 1 or not j:
            pairs.append((i - 1, None))
            i -= 1
        else:
            pairs.append((None, j - 1))
            j -= 1
    pairs.reverse()
    return pairs


class _Filler:
    """Makes bars of rest for a part, in its own divisions, time signature and number of staves."""

    def __init__(self, part: ET.Element) -> None:
        self.divisions, self.beats, self.beat_type, self.staves = 1, 4, 4, 1
        self.first_attributes: ET.Element | None = None
        for measure in part.findall("measure"):
            attrs = measure.find("attributes")
            if attrs is not None:
                self.first_attributes = attrs
                break
        if self.first_attributes is not None:
            self.read_attributes(self.first_attributes)

    def read_attributes(self, attrs: ET.Element) -> None:
        for tag, name in (("divisions", "divisions"), ("time/beats", "beats"), ("time/beat-type", "beat_type"), ("staves", "staves")):
            text = (attrs.findtext(tag) or "").strip()
            if text.isdigit() and int(text) > 0:
                setattr(self, name, int(text))

    def read(self, measure: ET.Element) -> None:
        for attrs in measure.findall("attributes"):
            self.read_attributes(attrs)

    def rest_bar(self, leading: bool) -> ET.Element:
        measure = ET.Element("measure")
        if leading and self.first_attributes is not None:
            measure.append(copy.deepcopy(self.first_attributes))  # the part starts here now: it needs its clef
        duration = str(self.divisions * self.beats * 4 // self.beat_type)
        for staff in range(1, self.staves + 1):
            if staff > 1:
                ET.SubElement(ET.SubElement(measure, "backup"), "duration").text = duration
            note = ET.SubElement(measure, "note")
            ET.SubElement(note, "rest", measure="yes")
            ET.SubElement(note, "duration").text = duration
            ET.SubElement(note, "voice").text = str(1 + 4 * (staff - 1))
            if self.staves > 1:
                ET.SubElement(note, "staff").text = str(staff)
        return measure


def _rebuild(part: ET.Element, picks: list[int | None]) -> list[int]:
    """Lays the part's measures out as picks says (an index, or None for a new bar of rest); renumbers 1..n.
    Returns the joined bar numbers that got a rest bar."""
    old = part.findall("measure")
    for m in old:
        part.remove(m)
    filler = _Filler(part)
    added: list[int] = []
    started = False
    for number, pick in enumerate(picks, start=1):
        if pick is None:
            measure = filler.rest_bar(leading=not started)
            added.append(number)
        else:
            measure = old[pick]
            filler.read(measure)
            if not started and measure.find("attributes") is None and filler.first_attributes is not None:
                measure.insert(0, copy.deepcopy(filler.first_attributes))
        started = True
        measure.set("number", str(number))
        part.append(measure)
    return added


MIN_TAIL = 16  # an appended part is at least this many bars, and a tenth of the file


def appended_part(part: ET.Element) -> int:
    """How many bars at the end of a two-staff part have notes on the top staff only. A score PDF often has the
    instrument's part printed after it, and the converter reads those pages as more of the piano. 0 if none."""
    measures = part.findall("measure")
    if _one_staff(part):
        return 0
    tail = 0
    for measure in reversed(measures):
        if any(n.findtext("staff", "1").strip() != "1" and n.find("rest") is None for n in measure.findall("note")):
            break
        tail += 1
    if tail < MIN_TAIL or tail < len(measures) // 10 or tail == len(measures):
        return 0
    return tail


def _one_staff(part: ET.Element) -> bool:
    return all((s.text or "1").strip() == "1" for s in part.iter("staves"))


def _name(score: ET.Element, part_id: str) -> str:
    for sp in score.findall("part-list/score-part"):
        if sp.get("id") == part_id:
            return (sp.findtext("part-name") or "").strip()
    return ""


def join(part_xml: Path, score_xml: Path, out: Path, instrument: str = "") -> JoinReport:
    """Writes out: the score's parts (without one-staff parts named like the instrument, or with no name, which
    are the converter's missed or partial reading of the same line) plus the separate part, lined up bar by bar.
    The part goes first, as it does in a printed duo score."""
    part_root = ET.parse(part_xml).getroot()
    score_root = ET.parse(score_xml).getroot()
    solo = part_root.find("part")
    if solo is None:
        raise ValueError(f"{part_xml.name} has no part")
    solo_name = instrument or _name(part_root, solo.get("id", "")) or "Solo"
    keep = []
    for p in score_root.findall("part"):
        name = _name(score_root, p.get("id", "")).lower()
        same = solo_name.lower() in name or (name in ("", "voice") or re.fullmatch(r"part \d+", name)) and _one_staff(p)
        if not (same and _one_staff(p)):
            keep.append(p)
    if not keep:
        raise ValueError(f"{score_xml.name} has no other instrument to join with")

    guide = max(keep, key=lambda p: len(p.findall("measure")))  # usually the piano
    tail = appended_part(guide)
    if tail:
        end = len(guide.findall("measure")) - tail
        for p in keep:
            for m in p.findall("measure")[end:]:
                p.remove(m)
    pairs = align(bars(solo), bars(guide))
    report = JoinReport(len(solo.findall("measure")), len(guide.findall("measure")) + tail, len(pairs), dropped_tail=tail)
    report.added_to_part = _rebuild(solo, [a for a, _ in pairs])
    report.added_to_score = []
    for p in keep:
        own = len(p.findall("measure"))
        # every kept part follows the guide's bars; one with fewer bars is padded at the end
        picks = [b if b is not None and b < own else None for _, b in pairs]
        added = _rebuild(p, picks)
        if p is guide:
            report.added_to_score = added

    # one score: the part first, then the score's parts, with fresh ids
    out_root = ET.Element("score-partwise", version=score_root.get("version", "4.0"))
    for tag in ("work", "movement-title", "identification"):
        el = score_root.find(tag)
        if el is not None:
            out_root.append(copy.deepcopy(el))
    part_list = ET.SubElement(out_root, "part-list")
    parts_out: list[ET.Element] = []
    sources = [(part_root, solo, solo_name)] + [(score_root, p, None) for p in keep]
    for k, (root, p, rename) in enumerate(sources, start=1):
        pid = f"P{k}"
        sp = next((s for s in root.findall("part-list/score-part") if s.get("id") == p.get("id")), None)
        sp = copy.deepcopy(sp) if sp is not None else ET.Element("score-part")
        old_id = sp.get("id", "")
        sp.set("id", pid)
        for el in sp.iter():
            if el.get("id", "").startswith(old_id + "-"):
                el.set("id", pid + el.get("id", "")[len(old_id):])
        if rename:
            name = sp.find("part-name")
            if name is None:
                name = ET.SubElement(sp, "part-name")
            name.text = rename
        part_list.append(sp)
        p.set("id", pid)
        parts_out.append(p)
    out_root.extend(parts_out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".part")
    ET.ElementTree(out_root).write(tmp, encoding="UTF-8", xml_declaration=True)
    tmp.replace(out)
    return report
