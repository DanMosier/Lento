"""Check marks: a small note written into the MusicXML above each measure the converter's checks flagged.

The Review window draws them right where the problem is ("check: measure length does not add up"), so the summary
at the top of the window isn't the only place to find them. Every mark is a <words> direction whose id starts with
"lento-check-", so it is easy to find again: the app leaves them out when it opens a score to practise, playback and
listening ignore words, and writing the marks again first takes the old ones away.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

MARK_ID = "lento-check-"
MARK_COLOR = "#C05600"
MAX_MARKS = 200  # a badly read score could flag every measure; that many marks would only hide the notes

# what repair.py left out, as said on the mark
_REPAIRED = {
    "slur": "broken slur left out",
    "tie": "broken tie left out",
    "tuplet": "broken tuplet left out",
    "octave-shift": "broken octave line left out",
    "ending": "1st/2nd ending closed",
}


def flags_from_report(data: dict[str, Any], extra: dict[int, list[str]] | None = None) -> dict[int, list[str]]:
    """Measure position (from 1) -> reasons, from a quality report (name.quality.json) and any extra findings."""
    flags: dict[int, list[str]] = {}

    def add(at: Any, reason: str) -> None:
        try:
            n = int(at)
        except (TypeError, ValueError):
            return
        if n >= 1 and reason and reason not in flags.setdefault(n, []):
            flags[n].append(reason)

    for at, reasons in (data.get("suspicious_measures") or {}).items():
        for reason in reasons if isinstance(reasons, list) else [reasons]:
            add(at, str(reason))
    for kind, measures in ((data.get("repairs") or {}).get("measures") or {}).items():
        for at in measures or []:
            add(at, _REPAIRED.get(kind, f"broken {kind} left out"))
    for at, reasons in (extra or {}).items():
        for reason in reasons:
            add(at, reason)
    return dict(sorted(flags.items()))


def _is_mark(direction: ET.Element) -> bool:
    return any((w.get("id") or "").startswith(MARK_ID) for w in direction.iter("words"))


def clear_marks(root: ET.Element) -> int:
    """Takes away every check mark. Returns how many there were."""
    gone = 0
    for measure in root.iter("measure"):
        for d in [d for d in measure.findall("direction") if _is_mark(d)]:
            measure.remove(d)
            gone += 1
    return gone


def mark_tree(root: ET.Element, flags: dict[int, list[str]]) -> int:
    """Replaces the check marks with one for each flagged measure, in the top part. Returns how many were written."""
    clear_marks(root)
    part = root.find("part")
    if part is None:
        return 0
    measures = part.findall("measure")
    written = 0
    for at, reasons in sorted(flags.items())[:MAX_MARKS]:
        if not 1 <= at <= len(measures) or not reasons:
            continue
        measure = measures[at - 1]
        d = ET.Element("direction", placement="above")
        dt = ET.SubElement(d, "direction-type")
        w = ET.SubElement(dt, "words", {"id": f"{MARK_ID}{at}", "color": MARK_COLOR, "font-size": "8"})
        w.text = f"check m. {measure.get('number') or at}: " + "; ".join(reasons)
        # after the measure's clef/key/time, before its first note, so it sits at the start of the measure
        children = list(measure)
        place = next((k for k, c in enumerate(children) if c.tag not in ("attributes", "print")), len(children))
        measure.insert(place, d)
        written += 1
    return written


def mark_measures(xml_path: Path, flags: dict[int, list[str]]) -> int:
    """Writes the check marks into a MusicXML file in place (only if anything changes). Returns how many."""
    tree = ET.parse(xml_path)
    root = tree.getroot()
    had = sum(1 for m in root.iter("measure") for d in m.findall("direction") if _is_mark(d))
    if not had and not flags:
        return 0
    written = mark_tree(root, flags)
    partial = xml_path.with_name(xml_path.name + ".marks")
    tree.write(partial, encoding="UTF-8", xml_declaration=True)
    partial.replace(xml_path)
    return written
