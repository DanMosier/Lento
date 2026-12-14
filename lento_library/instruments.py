"""Reads which instruments a MusicXML score is for, so a piece's instrumentation can be filled in for the
Library when catalog.csv doesn't say.

What a MusicXML file says:
- <part-list> lists every part, in the score's own order (top staff first). Each <score-part> has a
  <part-name> ("Violoncello", "Violin I") and usually a <score-instrument><instrument-name>.
- There is no standard "ensemble" field. Two places can still name one: a <part-group> whose <group-name>
  brackets every part of the score ("String Quartet", "Orchestra"), or an
  <identification><miscellaneous><miscellaneous-field name="ensemble"> (or "instrumentation").

Rules (Daniel, 2026-12-14): the instruments in the score's order (MusicXML always defines one, so the
alphabetical fallback only applies to names with no order, such as several files of one piece read together and
compared as sets); more than 3 instruments become "Multiple", unless the file names an ensemble, which wins.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

MAX_LISTED = 3  # more instruments than this and the Library shows "Multiple", so the column stays narrow
MULTIPLE = "Multiple"
ENSEMBLE_FIELDS = ("ensemble", "instrumentation")

_PART_LIST = re.compile(rb"<part-list[\s>].*?</part-list>", re.DOTALL)
_MISC_FIELD = re.compile(rb'<miscellaneous-field\s+name="([^"]*)"[^>]*>([^<]*)</miscellaneous-field>')
# names that say nothing about the instrument: notation programs' defaults for an unnamed part
_GENERIC = re.compile(r"^(?:p\d*|part|staff|track|instrument|musicxml part|untitled|unnamed|unknown)\s*\d*$", re.IGNORECASE)
_SPACE = re.compile(r"\s+")


def _text(el: ET.Element | None) -> str:
    """An element's words, with line breaks and doubled spaces made single ("Violon-\\ncello" stays as written)."""
    return _SPACE.sub(" ", "".join(el.itertext())).strip() if el is not None else ""


def read_instruments(data: bytes, software: str = "") -> tuple[list[str], str]:
    """(instrument names in the score's order, the ensemble the file names or ""), from a MusicXML file's bytes.
    Only the part-list is parsed, so a big orchestral score costs no more than a solo. A part with no useful
    name is left out. homr calls every part "Voice", so that name is ignored in its files."""
    m = _PART_LIST.search(data)
    if not m:
        return [], ""
    try:
        part_list = ET.fromstring(m.group(0))
    except ET.ParseError:
        return [], ""
    homr = "homr" in software.lower()
    names: list[str] = []
    ids: list[str] = []
    for sp in part_list.iter("score-part"):
        ids.append(sp.get("id", ""))
        name = _text(sp.find("part-name"))
        if not name or _GENERIC.match(name) or (homr and name.lower() == "voice"):
            name = _text(sp.find("score-instrument/instrument-name"))
        if name and not _GENERIC.match(name) and not (homr and name.lower() == "voice") and name not in names:
            names.append(name)
    return names, _ensemble(part_list, len(ids), data)


def _ensemble(part_list: ET.Element, parts: int, data: bytes) -> str:
    for m in _MISC_FIELD.finditer(data[:20000]):  # <identification> sits near the top
        if m.group(1).decode("utf-8", "replace").strip().lower() in ENSEMBLE_FIELDS:
            v = _SPACE.sub(" ", m.group(2).decode("utf-8", "replace")).strip()
            if v:
                return v
    if parts < 2:
        return ""
    # a bracket around the whole score: part-group start ... stop with every score-part inside it
    open_groups: dict[str, tuple[str, int]] = {}
    seen = 0
    for el in part_list:
        if el.tag == "score-part":
            seen += 1
        elif el.tag == "part-group":
            num = el.get("number", "1")
            if el.get("type") == "start":
                open_groups[num] = (_text(el.find("group-name")), seen)
            elif el.get("type") == "stop" and num in open_groups:
                name, began = open_groups.pop(num)
                if name and began == 0 and seen == parts:
                    return name
    return ""


def instrumentation(names: list[str], ensemble: str = "", ordered: bool = True) -> str:
    """What the Library's Instrumentation column shows: the ensemble if the file names one, else the
    instruments ("Cello, Piano"), or "Multiple" for more than MAX_LISTED. Names without a defined order
    (ordered=False) are sorted A-Z."""
    if ensemble:
        return ensemble
    unique = list(dict.fromkeys(n for n in names if n))
    if not unique:
        return ""
    if len(unique) > MAX_LISTED:
        return MULTIPLE
    return ", ".join(unique if ordered else sorted(unique, key=str.casefold))
