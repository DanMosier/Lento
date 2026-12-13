"""Fixes for mistakes homr keeps making, put right in every new reading before it is checked and saved.

Each kind of fix here is one that can be made from the reading alone, without looking at the page again, and that
is safe: it changes the score only where the mistake is near certain. Which fixes are on comes from the rules file
the PC watcher keeps from Daniel's corrections (lento_library/corrections.py, corrections/rules.json in the library):
a fix Daniel undoes in two scores is turned off, and a clef mistake he has corrected the same way in three scores
(and never seen as right) is turned on. Without a rules file the built-in fixes below are on.

Kinds of fix:
- clef: homr reads a cello's tenor clef as an alto clef. The notes it then writes follow the wrong clef, two staff
  positions (a third) too high. For instruments that never use the clef it read, the clef is put right and the
  notes move with it; a key's sharps and flats are applied to the new note names, written accidentals are kept.
  A stretch whose notes would then fall below the instrument's range is left alone.
- merge_bars: homr takes a dashed or dotted line in the middle of a long bar (as in 15/8) for a barline. Where two
  bars in a row are both short and together make exactly one full bar, in every part at once, with a plain line
  between them (no repeat, volta, double bar or new key or time), they are joined.

What was fixed is listed in the quality report (learned_fixes), so the Review window shows it and a later
correction that undoes it can be told from a new mistake.
"""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path
from typing import Any

from .instruments import parse_name, written_range

RULES_VERSION = 1
_LETTERS = "CDEFGAB"
_SEMITONES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_SHARPS = "FCGDAEB"

# Built in: low instruments that use the tenor clef but never the alto clef. homr's alto reading puts each note
# two staff positions too high, so the notes come down two positions with the clef.
BUILT_IN: list[dict[str, Any]] = [
    *({"id": f"clef:{family}:C3>C4", "kind": "clef", "family": family, "from": "C3", "to": "C4", "shift": -2,
       "why": "homr reads tenor clefs as alto clefs"} for family in ("cello", "double bass", "bassoon", "trombone")),
    {"id": "merge_bars", "kind": "merge_bars", "why": "homr takes dashed lines inside long bars for barlines"},
]


def default_rules() -> list[dict[str, Any]]:
    return [dict(r, on=True, built_in=True) for r in BUILT_IN]


def load_rules(path: Path | str | None) -> list[dict[str, Any]]:
    """The rules that are on: from the rules file the watcher keeps, or the built-in ones when there is none or it
    can't be read. "off" turns every learned fix off."""
    if path == "off":
        return []
    if path:
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
            rules = data.get("rules") if isinstance(data, dict) else None
            if isinstance(rules, list):
                return [r for r in rules if isinstance(r, dict) and r.get("on") and r.get("kind") in ("clef", "merge_bars")]
        except (OSError, ValueError):
            pass
    return default_rules()


def _key_alter(step: str, fifths: int) -> int:
    if fifths > 0 and step in _SHARPS[:fifths]:
        return 1
    if fifths < 0 and step in _SHARPS[::-1][: -fifths]:
        return -1
    return 0


def _family(name: str) -> str:
    parsed = parse_name(name) if name else None
    return (parsed.family or "") if parsed else ""


def _int(text: str | None, default: int = 0) -> int:
    try:
        return int((text or "").strip())
    except ValueError:
        return default


def _moved(pitch: ET.Element, shift: int, fifths: int) -> tuple[str, int, int] | None:
    """The pitch `shift` staff positions away: (step, octave, alter). A written or carried accidental (one the key
    doesn't give) stays; otherwise the key's sharp or flat for the new note applies."""
    step = (pitch.findtext("step") or "").strip()
    if step not in _LETTERS:
        return None
    octave = _int(pitch.findtext("octave"), -99)
    if octave == -99:
        return None
    try:
        alter = round(float(pitch.findtext("alter") or 0))
    except ValueError:
        return None
    pos = 7 * octave + _LETTERS.index(step) + shift
    new_step, new_octave = _LETTERS[pos % 7], pos // 7
    new_alter = _key_alter(new_step, fifths) if alter == _key_alter(step, fifths) else alter
    return new_step, new_octave, new_alter


def _midi(step: str, octave: int, alter: int) -> int:
    return 12 * (octave + 1) + _SEMITONES[step] + alter


def _set_pitch(pitch: ET.Element, step: str, octave: int, alter: int) -> None:
    pitch.find("step").text = step  # type: ignore[union-attr]
    pitch.find("octave").text = str(octave)  # type: ignore[union-attr]
    el = pitch.find("alter")
    if alter:
        if el is None:
            el = ET.Element("alter")
            pitch.insert(1, el)
        el.text = str(alter)
    elif el is not None:
        pitch.remove(el)


def fix_clefs(root: ET.Element, rules: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Put right clefs homr misread, for parts of the instruments the rules name. Returns what was changed."""
    by_family: dict[tuple[str, str], dict[str, Any]] = {}
    for r in rules:
        if r.get("kind") == "clef" and isinstance(r.get("from"), str) and isinstance(r.get("to"), str):
            by_family[(r.get("family", ""), r["from"])] = r
    if not by_family:
        return []
    names = {sp.get("id"): (sp.findtext("part-name") or "").strip() for sp in root.iter("score-part")}
    done: list[dict[str, Any]] = []
    for part in root.findall("part"):
        name = names.get(part.get("id"), "")
        family = _family(name)
        wanted = {frm: r for (fam, frm), r in by_family.items() if fam == family}
        if not wanted:
            continue
        low = (written_range(name) or (0, 127))[0]
        # stretches: (clef element, rule, [(note pitch element, fifths)], [bar numbers]) per staff, ended by the next clef
        stretches: list[tuple[ET.Element, dict[str, Any], list[tuple[ET.Element, int]], list[int]]] = []
        current: dict[str, int] = {}  # staff -> index into stretches, while a misread clef is in force
        fifths = 0
        for number, measure in enumerate(part.findall("measure"), start=1):
            for el in measure:
                if el.tag == "attributes":
                    if el.find("key/fifths") is not None:
                        fifths = _int(el.findtext("key/fifths"))
                    for clef in el.findall("clef"):
                        staff = clef.get("number", "1")
                        current.pop(staff, None)
                        sign = f"{(clef.findtext('sign') or '').strip()}{(clef.findtext('line') or '').strip()}"
                        if sign in wanted:
                            stretches.append((clef, wanted[sign], [], [number]))
                            current[staff] = len(stretches) - 1
                elif el.tag == "note":
                    staff = (el.findtext("staff") or "1").strip()
                    pitch = el.find("pitch")
                    if staff in current and pitch is not None:
                        s = stretches[current[staff]]
                        s[2].append((pitch, fifths))
                        if s[3][-1] != number:
                            s[3].append(number)
        for clef, rule, notes, bars in stretches:
            shift = int(rule.get("shift", 0))
            moved = [(p, _moved(p, shift, f)) for p, f in notes]
            if any(m is None for _, m in moved) or any(_midi(*m) < low for _, m in moved if m):
                continue  # can't be sure, or the notes would go below what the instrument plays: leave it
            to = rule["to"]
            clef.find("sign").text = to[0]  # type: ignore[union-attr]
            line = clef.find("line")
            if line is None:
                line = ET.SubElement(clef, "line")
            line.text = to[1:]
            for p, m in moved:
                _set_pitch(p, *m)  # type: ignore[misc]
            done.append({"rule": rule.get("id", f"clef:{family}"), "part": name, "bars": [bars[0], bars[-1]],
                         "notes": len(moved), "text": f"{name or 'a part'}: {rule['from']} clef read as {to} in m. "
                                                      f"{bars[0]}" + (f"-{bars[-1]}" if bars[-1] != bars[0] else "")})
    return done


class _Bar:
    def __init__(self, measure: ET.Element, divisions: Fraction, full: Fraction):
        self.measure, self.divisions, self.full = measure, divisions, full
        pos = end = Fraction(0)
        for el in measure:
            d = Fraction(_int(el.findtext("duration"))) / divisions if el.find("duration") is not None else Fraction(0)
            if el.tag == "backup":
                pos -= d
            elif el.tag == "forward":
                pos += d
                end = max(end, pos)
            elif el.tag == "note" and el.find("chord") is None and el.find("grace") is None:
                pos += d
                end = max(end, pos)
        self.length, self.cursor = end, pos
        notes = measure.findall("note")
        self.rests_only = bool(notes) and all(n.find("rest") is not None for n in notes)


def _parts_bars(root: ET.Element) -> list[list[_Bar]] | None:
    out = []
    for part in root.findall("part"):
        divisions, beats, beat_type = Fraction(1), 4, 4
        bars = []
        for measure in part.findall("measure"):
            for attrs in measure.findall("attributes"):
                if attrs.findtext("divisions"):
                    divisions = Fraction(_int(attrs.findtext("divisions"), 1) or 1)
                if attrs.find("time/beats") is not None:
                    beats = _int(attrs.findtext("time/beats"), 0)
                    beat_type = _int(attrs.findtext("time/beat-type"), 0)
            if beats <= 0 or beat_type <= 0:
                return None  # a compound "3+2" time: leave such scores alone
            bars.append(_Bar(measure, divisions, Fraction(4 * beats, beat_type)))
        out.append(bars)
    return out


def _plain_join(a: ET.Element, b: ET.Element) -> bool:
    """Nothing between bars a and b but an ordinary line: no repeat, volta, double bar, or new key or time in b."""
    for bl in a.findall("barline"):
        if bl.find("repeat") is not None or bl.find("ending") is not None:
            return False
        if (bl.findtext("bar-style") or "regular") not in ("regular", "dashed", "dotted"):
            return False
    for bl in b.findall("barline"):
        if bl.find("repeat") is not None or bl.find("ending") is not None:
            return False
    for attrs in b.findall("attributes"):
        if attrs.find("key") is not None or attrs.find("time") is not None or attrs.find("divisions") is not None:
            return False
    return not any(m.find("attributes/measure-style") is not None for m in (a, b))


def merge_bars(root: ET.Element) -> list[dict[str, Any]]:
    """Join two short bars that make one full bar, in every part at once. Returns what was joined."""
    parts = _parts_bars(root)
    if not parts or len({len(p) for p in parts}) != 1:
        return []
    n = len(parts[0])
    joins: list[int] = []  # 0-based index of the first bar of each pair
    i = 1  # never the first bar: it may be a pick-up
    while i < n - 2:  # never the last bar, which may complete a pick-up
        short = 0
        ok = True
        for bars in parts:
            a, b = bars[i], bars[i + 1]
            if not _plain_join(a.measure, b.measure):
                ok = False
                break
            if a.rests_only and b.rests_only:
                continue
            if 0 < a.length < a.full and 0 < b.length < b.full and a.length + b.length == a.full:
                short += 1
                continue
            ok = False
            break
        if ok and short:
            joins.append(i)
            i += 2
        else:
            i += 1
    if not joins:
        return []
    for part_el, bars in zip(root.findall("part"), parts):
        for i in reversed(joins):
            a, b = bars[i], bars[i + 1]
            if a.rests_only and b.rests_only:
                part_el.remove(b.measure)
                continue
            gap = a.length - a.cursor
            if gap:
                move = ET.Element("forward" if gap > 0 else "backup")
                ET.SubElement(move, "duration").text = str(int(abs(gap) * a.divisions))
                a.measure.append(move)
            for el in list(b.measure):
                if el.tag != "print":
                    a.measure.append(el)
            part_el.remove(b.measure)
    numbers = [m.get("number", "") for m in root.find("part").findall("measure")]  # type: ignore[union-attr]
    if all(x.isdigit() for x in numbers):
        first = int(numbers[0]) if numbers else 1
        for part_el in root.findall("part"):
            for k, m in enumerate(part_el.findall("measure")):
                m.set("number", str(first + k))
    after = [i - t + 1 for t, i in enumerate(joins)]  # the joined bars' numbers in the saved score
    shown = ", ".join(map(str, after[:8])) + ("…" if len(after) > 8 else "")
    return [{"rule": "merge_bars", "bars": after,
             "text": f"joined {len(joins)} bar{'s' if len(joins) > 1 else ''} homr split at a dashed line: m. {shown}"}]


def apply(xml_path: Path | str, rules: list[dict[str, Any]] | None = None, write: bool = True) -> list[dict[str, Any]]:
    """Apply the fixes that are on to a fresh reading, in place. Returns what was fixed, for the quality report."""
    rules = default_rules() if rules is None else rules
    if not rules:
        return []
    tree = ET.parse(xml_path)
    root = tree.getroot()
    done = fix_clefs(root, rules)
    if any(r.get("kind") == "merge_bars" for r in rules):
        done += merge_bars(root)
    if done and write:
        tree.write(xml_path, encoding="utf-8", xml_declaration=True)
    return done
