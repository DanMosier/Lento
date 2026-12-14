"""Split a part with two staves into two parts, one per staff.

homr decides by itself whether two staves joined at the left form a piano's grand staff. When it takes two
instruments for one (a violin and a cello on a bracket, say), it writes one part with two staves named "Piano", and
the two instruments can't be muted, shown or checked apart. Splitting gives each staff a part of its own: notes,
clefs and directions go with their staff, key, time and barlines go to both, and each measure's timing is written
again (<backup>/<forward>) for the notes that stayed.

The Review window has the same quick fix for the phone (app/src/convert/fixes.ts, splitPart).
"""

from __future__ import annotations

import copy
import re
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path

from .instruments import TWO_STAFF_FAMILIES, instrument_in_title, parse_name




def _staff(el: ET.Element) -> int:
    try:
        return int((el.findtext("staff") or "1").strip())
    except ValueError:
        return 1


def _duration(el: ET.Element) -> Fraction:
    try:
        return Fraction(int((el.findtext("duration") or "0").strip()))
    except ValueError:
        return Fraction(0)


def staff_count(part: ET.Element) -> int:
    return max((int(s.text or "1") for s in part.iter("staves") if (s.text or "").strip().isdigit()), default=1)


def two_staff_parts(root: ET.Element) -> list[str]:
    """Ids of the parts with exactly two staves."""
    return [p.get("id", "") for p in root.findall("part") if staff_count(p) == 2]


def _split_attributes(attrs: ET.Element, staff: int) -> ET.Element | None:
    """The attributes that apply to one staff, without the staff numbers."""
    out = ET.Element("attributes", attrs.attrib)
    for child in attrs:
        if child.tag in ("staves", "part-symbol"):
            continue
        number = child.get("number")
        if child.tag in ("clef", "key", "staff-details", "transpose") and number is not None:
            if int(number) != staff:
                continue
        elif child.tag == "clef" and staff != 1:  # a clef without a number is the first staff's
            continue
        child = copy.deepcopy(child)
        if child.tag in ("clef", "key", "staff-details", "transpose"):
            child.attrib.pop("number", None)
        out.append(child)
    return out if len(out) else None


def _measure_for(measure: ET.Element, staff: int) -> ET.Element:
    """The part of one measure that belongs to `staff`, with its timing written again."""
    out = ET.Element("measure", measure.attrib)
    cursor = Fraction(0)  # where the original measure is
    at = Fraction(0)  # where the new one is
    length = Fraction(0)
    last_start = Fraction(0)
    has_note = False

    def move_to(target: Fraction) -> None:
        nonlocal at
        if target > at:
            fwd = ET.SubElement(out, "forward")
            ET.SubElement(fwd, "duration").text = str(target - at)
        elif target < at:
            back = ET.SubElement(out, "backup")
            ET.SubElement(back, "duration").text = str(at - target)
        at = target

    for el in measure:
        if el.tag == "backup":
            cursor -= _duration(el)
            continue
        if el.tag == "forward":
            cursor += _duration(el)
            length = max(length, cursor)
            continue
        if el.tag == "note":
            chord = el.find("chord") is not None
            grace = el.find("grace") is not None
            start = last_start if chord else cursor
            if _staff(el) == staff:
                if not chord:
                    move_to(start)
                note = copy.deepcopy(el)
                for s in note.findall("staff"):
                    note.remove(s)
                out.append(note)
                has_note = True
                if not chord and not grace:
                    at = start + _duration(el)
            if not chord:
                last_start = cursor
                if not grace:
                    cursor += _duration(el)
            length = max(length, cursor)
            continue
        if el.tag == "attributes":
            attrs = _split_attributes(el, staff)
            if attrs is not None:
                move_to(cursor)
                out.append(attrs)
            continue
        if el.tag in ("direction", "harmony", "figured-bass"):
            if _staff(el) != staff:
                continue
            move_to(cursor)
            d = copy.deepcopy(el)
            for s in d.findall("staff"):
                d.remove(s)
            out.append(d)
            continue
        if el.tag in ("barline", "print", "sound"):
            if el.tag == "sound" and staff != 1:
                continue
            if el.tag == "barline" and el.get("location", "right") == "right":
                move_to(length)
            out.append(copy.deepcopy(el))
            continue
        if staff == 1:  # anything else stays with the upper staff
            out.append(copy.deepcopy(el))

    if not has_note and length:  # a staff that is silent here still needs a bar
        for moved in [c for c in out if c.tag in ("backup", "forward")]:
            out.remove(moved)
        rest = ET.Element("note")
        ET.SubElement(rest, "rest", {"measure": "yes"})
        ET.SubElement(rest, "duration").text = str(length)
        ET.SubElement(rest, "voice").text = "1"
        bar = next((k for k, c in enumerate(out) if c.tag == "barline" and c.get("location", "right") == "right"), None)
        out.insert(len(out) if bar is None else bar, rest)
    # a trailing backup/forward says nothing
    while len(out) and out[-1].tag in ("backup", "forward"):
        out.remove(out[-1])
    return out


def _set_instrument(score_part: ET.Element, name: str, sounds: dict[str, tuple[int, str]]) -> None:
    program, sound = sounds.get(name.lower(), (0, ""))
    pn = score_part.find("part-name")
    if pn is None:
        pn = ET.Element("part-name")
        score_part.insert(0, pn)
    pn.text = name
    abbreviation = score_part.find("part-abbreviation")
    if abbreviation is not None:
        score_part.remove(abbreviation)
    for el in score_part.findall("score-instrument/instrument-name"):
        el.text = name
    for el in score_part.findall("score-instrument/instrument-sound"):
        el.text = sound or el.text
    for el in score_part.findall("midi-instrument/midi-program"):
        if program:
            el.text = str(program)


def _renumber(root: ET.Element) -> None:
    """Part ids P1, P2, ... in order, and the instrument ids that hang off them."""
    mapping = {p.get("id", ""): f"P{k}" for k, p in enumerate(root.findall("part-list/score-part"), start=1)}
    for sp in root.findall("part-list/score-part"):
        old = sp.get("id", "")
        new = mapping[old]
        sp.set("id", new)
        for el in sp.iter():
            for attr in ("id",):
                value = el.get(attr)
                if el is not sp and value and value.startswith(old + "-"):
                    el.set(attr, new + value[len(old):])
    for part in root.findall("part"):
        old = part.get("id", "")
        if old in mapping:
            part.set("id", mapping[old])
        for el in part.iter("instrument"):
            value = el.get("id", "")
            if value.startswith(old + "-"):
                el.set("id", mapping.get(old, old) + value[len(old):])


def split_part(root: ET.Element, part_id: str, names: tuple[str, str] = ("", ""),
               sounds: dict[str, tuple[int, str]] | None = None) -> tuple[str, str]:
    """Split the two-staff part `part_id` of the score in place. Parts are numbered P1, P2, ... again afterwards.

    names: the instrument of the upper and lower staff; "" keeps the upper part's name and names the lower one
    after its position ("Part 3"), which the Review window asks about. Returns the new ids of the two parts."""
    sounds = sounds or {}
    parts = root.findall("part")
    part = next((p for p in parts if p.get("id") == part_id), None)
    part_list = root.find("part-list")
    score_part = next((sp for sp in root.findall("part-list/score-part") if sp.get("id") == part_id), None)
    if part is None or part_list is None or score_part is None:
        raise ValueError(f"there is no part {part_id}")
    if staff_count(part) != 2:
        raise ValueError(f"part {part_id} does not have two staves")

    lower_id = part_id + "-lower"
    upper = ET.Element("part", part.attrib)
    lower = ET.Element("part", {**part.attrib, "id": lower_id})
    for measure in part.findall("measure"):
        upper.append(_measure_for(measure, 1))
        lower.append(_measure_for(measure, 2))

    lower_sp = copy.deepcopy(score_part)
    lower_sp.set("id", lower_id)
    for el in lower_sp.iter():
        value = el.get("id")
        if el is not lower_sp and value and value.startswith(part_id + "-"):
            el.set("id", lower_id + value[len(part_id):])
    for el in lower.iter("instrument"):
        value = el.get("id", "")
        if value.startswith(part_id + "-"):
            el.set("id", lower_id + value[len(part_id):])

    children = list(part_list)
    part_list.insert(children.index(score_part) + 1, lower_sp)
    children = list(root)
    index = children.index(part)
    root.remove(part)
    root.insert(index, upper)
    root.insert(index + 1, lower)

    position = [sp.get("id") for sp in part_list.findall("score-part")].index(lower_id) + 1
    upper_name, lower_name = names
    current = (score_part.findtext("part-name") or "").strip()
    if upper_name:
        _set_instrument(score_part, upper_name, sounds)
    elif current.lower() == "piano":  # homr's name for any two staves: not known after all
        _set_instrument(score_part, f"Part {position - 1}", {})
    _set_instrument(lower_sp, lower_name or f"Part {position}", sounds)

    _renumber(root)
    ids = [sp.get("id", "") for sp in part_list.findall("score-part")]
    return ids[position - 2], ids[position - 1]


# ---- deciding --------------------------------------------------------------------------------------------------


def labelled_split(labels: list[str | None]) -> tuple[str, str] | None:
    """The instruments of the upper and lower staff of a pair homr joined, when each staff carries a label of its
    own that names an instrument and neither names a keyboard instrument (a piano part has one name for both)."""
    if len(labels) != 2 or not all(labels):
        return None
    names = [parse_name(text or "") for text in labels]
    if not all(n and n.family for n in names):
        return None
    if any(n.family in TWO_STAFF_FAMILIES for n in names if n):
        return None
    upper, lower = (n.family.title() for n in names if n and n.family)
    return upper, lower


def instruments_in_name(source_name: str) -> list[str]:
    """The one-staff instruments a file name names, such as ["Violin", "Cello"] for "Duo for violin and cello"."""
    found: list[str] = []
    for word in re.findall(r"[^\W\d_]+", source_name):
        one = instrument_in_title(word)
        if one and one not in found:
            found.append(one)
    return found


def doubtful_grand_staves(root: ET.Element, source_name: str) -> str | None:
    """A note for the Review window when a part with two staves is probably two instruments: the file name names
    more one-staff instruments than the score has one-staff parts ("Duo for violin and cello" read as one piano
    part). None when there is nothing to say."""
    pairs = two_staff_parts(root)
    named = instruments_in_name(source_name)
    single = [p for p in root.findall("part") if staff_count(p) == 1]
    if not pairs or len(single) >= len(named):
        return None
    names = {sp.get("id"): (sp.findtext("part-name") or "").strip() for sp in root.findall("part-list/score-part")}
    which = ", ".join(names.get(p) or p for p in pairs)
    return (f"{which} was read as one part with two staves, as for a piano, but the file name names "
            f"{' and '.join(named)}: if the staves are two instruments, use Split into two instruments in Review")


def apply_labels(xml_path: Path, splits: dict[str, list[str]], sounds: dict[str, tuple[int, str]]) -> list[str]:
    """Split the parts the labels say are two instruments. splits: part id -> [upper label, lower label] as homr's
    bridge found them. Returns one line per split, for the report. A part that can't be split is left as it is."""
    if not splits:
        return []
    tree = ET.parse(xml_path)
    root = tree.getroot()
    done: list[str] = []
    order = [sp.get("id") for sp in root.findall("part-list/score-part")]
    # last part first: splitting renumbers only the parts after the one split
    for part_id in sorted((p for p in splits if p in order), key=order.index, reverse=True):
        names = labelled_split(splits[part_id])
        if not names:
            continue
        try:
            split_part(root, part_id, names, sounds)
        except ValueError:
            continue
        done.append(f"{names[0]} and {names[1]} were read as one piano part; split into two parts by their labels")
    if done:
        tree.write(xml_path, encoding="UTF-8", xml_declaration=True)
    return list(reversed(done))
