"""How hard a score is to *read* (for an OMR engine, not to play), from its answer-key MusicXML.

There is no one accepted measure. This follows the ladder used in OMR research (Byrd & Simonsen's test-bed
proposal; Calvo-Zaragoza et al., "Understanding Optical Music Recognition", 2020):

    1 monophonic   one voice per staff (a cello part)
    2 homophonic   chords, but every note of a chord starts and ends together
    3 polyphonic   two or more independent voices on one staff (divisi, double stops in two rhythms)
    4 pianoform    several voices across a grand staff (piano, harp, organ)

and adds, within a level, what makes a page harder: notes per bar on each staff, number of parts, tuplets,
accidentals outside the key, ledger lines, grace notes, clef changes and hidden (condensed) staves. Each counts
towards a 0-100 score with the weights in WEIGHTS, so the order of the test pages can be read and argued with.

Scan quality is deliberately left out: that is what the imported vs imported-scan sets compare.

    python -m lento_bench.difficulty score.musicxml [more.musicxml ...]
"""

from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

LEVELS = {1: "monophonic", 2: "homophonic", 3: "polyphonic", 4: "pianoform"}
LEVEL_BASE = {1: 0, 2: 15, 3: 35, 4: 55}
# (feature, points at full weight, value that earns all the points)
WEIGHTS = (
    ("notes_per_bar", 10, 16.0),  # per staff, averaged over bars that have notes
    ("parts", 8, 12),
    ("tuplet_share", 4, 0.2),
    ("accidental_share", 5, 0.2),
    ("ledger_share", 5, 0.25),
    ("grace_share", 3, 0.05),
    ("clef_changes_per_100_bars", 3, 10.0),
    ("hidden_staves", 4, 1),
    ("chord_share", 3, 0.5),
)
POLYPHONIC_SHARE = 0.10  # bars with two voices on one staff, of bars with notes, to count as polyphonic
STEPS = {"C": 0, "D": 1, "E": 2, "F": 3, "G": 4, "A": 5, "B": 6}
# the diatonic step of each clef's middle staff line (C4 = 28)
CLEF_MIDDLE = {("G", 2): 34, ("F", 4): 22, ("C", 3): 28, ("C", 4): 26, ("C", 1): 32, ("C", 2): 30, ("G", 1): 36,
               ("F", 3): 24, ("F", 5): 20, ("C", 5): 24}


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _find(el: ET.Element, name: str) -> ET.Element | None:
    return next((c for c in el if _local(c.tag) == name), None)


def _text(el: ET.Element | None, name: str, default: str = "") -> str:
    c = _find(el, name) if el is not None else None
    return (c.text or "").strip() if c is not None and c.text else default


def features(path: Path) -> dict:
    root = ET.parse(path).getroot()
    parts = [p for p in root.iter() if _local(p.tag) == "part"]
    names = {sp.get("id"): _text(sp, "part-name") for sp in root.iter() if _local(sp.tag) == "score-part"}
    notes = chords = tuplets = graces = accidentals = ledgers = 0
    clef_changes = hidden = 0
    staff_bars = poly_bars = 0
    bar_notes: list[int] = []
    multi_staff_parts = 0
    bars_total = 0
    for part in parts:
        measures = [m for m in part if _local(m.tag) == "measure"]
        bars_total = max(bars_total, len(measures))
        clefs: dict[str, tuple[str, int]] = {}
        seen_clef = False
        staves_used: set[str] = set()
        for m in measures:
            per_staff_voices: dict[str, set[str]] = defaultdict(set)
            per_staff_notes: dict[str, int] = defaultdict(int)
            for el in m.iter():
                tag = _local(el.tag)
                if tag == "clef":
                    key = (_text(el, "sign"), int(_text(el, "line", "0") or 0))
                    clefs[el.get("number", "1")] = key
                    if seen_clef:
                        clef_changes += 1
                elif tag == "staff-details" and el.get("print-object") == "no":
                    hidden += 1
                elif tag == "note":
                    if _find(el, "rest") is not None:
                        continue
                    staff = _text(el, "staff", "1")
                    staves_used.add(staff)
                    if _find(el, "grace") is not None:
                        graces += 1
                        continue
                    notes += 1
                    per_staff_notes[staff] += 1
                    if _find(el, "chord") is not None:
                        chords += 1
                    else:
                        per_staff_voices[staff].add(_text(el, "voice", "1"))
                    if _find(el, "time-modification") is not None:
                        tuplets += 1
                    if _find(el, "accidental") is not None:
                        accidentals += 1
                    pitch = _find(el, "pitch")
                    clef = clefs.get(staff) or clefs.get("1") or ("G", 2)
                    if pitch is not None and clef in CLEF_MIDDLE:
                        step = STEPS.get(_text(pitch, "step"), 0) + 7 * int(_text(pitch, "octave", "4") or 4)
                        if abs(step - CLEF_MIDDLE[clef]) > 5:  # above the top line or below the bottom one
                            ledgers += 1
            seen_clef = seen_clef or bool(clefs)
            for staff, count in per_staff_notes.items():
                staff_bars += 1
                bar_notes.append(count)
                if len(per_staff_voices[staff]) > 1:
                    poly_bars += 1
        if len(staves_used) > 1:
            multi_staff_parts += 1
    share = (lambda n: round(n / notes, 4) if notes else 0.0)
    return {
        "parts": len(parts), "part_names": [names.get(p.get("id"), "") for p in parts], "bars": bars_total,
        "notes": notes, "notes_per_bar": round(sum(bar_notes) / len(bar_notes), 2) if bar_notes else 0.0,
        "polyphonic_share": round(poly_bars / staff_bars, 4) if staff_bars else 0.0,
        "multi_staff_parts": multi_staff_parts, "chord_share": share(chords), "tuplet_share": share(tuplets),
        "accidental_share": share(accidentals), "ledger_share": share(ledgers),
        "grace_share": round(graces / (notes + graces), 4) if notes + graces else 0.0,
        "clef_changes_per_100_bars": round(100 * clef_changes / bars_total, 2) if bars_total else 0.0,
        "hidden_staves": hidden,
    }


def level_of(f: dict) -> int:
    poly = f["polyphonic_share"] >= POLYPHONIC_SHARE
    if poly and f["multi_staff_parts"]:
        return 4
    if poly:
        return 3
    return 2 if f["chord_share"] >= 0.02 else 1


def difficulty(path: Path) -> dict:
    """{'level', 'level_name', 'score' (0-100), and the features} for one answer key."""
    f = features(path)
    level = level_of(f)
    points = LEVEL_BASE[level]
    for name, weight, full in WEIGHTS:
        points += weight * min(1.0, float(f[name]) / full) if full else 0
    f.pop("part_names", None)
    return {"level": level, "level_name": LEVELS[level], "score": round(min(100.0, points), 1), **f}


def band(score: float) -> str:
    """Coarse groups for the report, so each holds enough pages to say something."""
    return "easy (<25)" if score < 25 else "medium (25-50)" if score < 50 else "hard (50+)"


if __name__ == "__main__":
    rows = [(difficulty(Path(p)), p) for p in sys.argv[1:]]
    for d, p in sorted(rows, key=lambda r: r[0]["score"]):
        print(f"{d['score']:5.1f}  {d['level_name']:11} parts {d['parts']:2}  notes/bar {d['notes_per_bar']:5.1f}  "
              f"poly {d['polyphonic_share']:.2f}  {p}")
