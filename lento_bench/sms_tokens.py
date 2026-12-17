"""Sheet Music Scanner's line tokens (gregology/sheet-music-scanner-model, tokens.py) as one MusicXML part.

The tokens: `clef-G2`, `key-2b` (two flats), `key-3#`, `time-3/4`, `note-Bb4_8.`, `rest-4`, `rest-measure`,
`multirest` with `count-1` `count-2` digits (or `multirest-12`), `barline` and its kinds, `tie`, `chord` between two
notes played at once, `tremolo` between two notes played in turn, `grace-C5_8`. Lines follow one another in one part,
and every line starts with its own clef and key, as a printed part does.
"""

from __future__ import annotations

import json
from fractions import Fraction
from pathlib import Path

BARLINES = {"barline", "barline-double", "barline-end", "repeat-end", "repeat-start"}


def length(text: str) -> Fraction:
    """`8.` dotted eighth, `4..` double-dotted quarter, `8:3` triplet eighth, `8:2/3` an eighth of two in three. In
    quarter notes. The same rule as the scanner's own tokens.length."""
    text, _, tuplet = text.partition(":")
    value = Fraction(4, int(text.rstrip("."))) * (2 - Fraction(1, 2 ** text.count(".")))
    if not tuplet:
        return value
    count, _, time_of = tuplet.partition("/")
    return value * Fraction(int(time_of) if time_of else 2 ** (int(count).bit_length() - 1), int(count))


def _sharps(text: str) -> int:
    return 0 if text in ("0", "") else int(text[:-1]) * (1 if text[-1] == "#" else -1)


def measures_of(lines: list[list[str]]) -> list[dict]:
    """[{clef, key, time, events: [(pitches or None, length, tie_start)], whole_rest_count}] in order."""
    out: list[dict] = []
    state = {"clef": "G2", "key": 0, "time": "4/4"}
    current: dict | None = None

    def open_measure() -> dict:
        nonlocal current
        if current is None:
            current = {**state, "events": [], "rests": 0}
        return current

    def close() -> None:
        nonlocal current
        if current is not None and (current["events"] or current["rests"]):
            out.append(current)
        current = None

    for tokens in lines:
        digits: str | None = None
        stacked = False
        for token in [*tokens, ""]:
            kind, _, rest = token.partition("-")
            if digits is not None and kind == "count" and rest.isdigit():
                digits += rest
                continue
            if digits is not None:
                n = int(digits) if 0 < len(digits) < 4 else 1
                close()
                for _ in range(n):
                    out.append({**state, "events": [], "rests": 1})
                digits = None
            if not token:
                continue
            if token == "multirest":
                digits = ""
                continue
            if token in BARLINES:
                close()
                continue
            if token == "chord":
                stacked = True
                continue
            if token in ("tremolo",):
                continue
            if token == "tie":
                m = open_measure()
                if m["events"]:
                    p, d, _ = m["events"][-1]
                    m["events"][-1] = (p, d, True)
                continue
            try:
                if kind == "clef":
                    state["clef"] = rest
                    if current is not None:
                        current["clef"] = rest
                elif kind == "key":
                    state["key"] = _sharps(rest)
                    if current is not None and not current["events"]:
                        current["key"] = state["key"]
                elif kind == "time":
                    state["time"] = rest
                    if current is not None and not current["events"]:
                        current["time"] = rest
                elif kind == "note":
                    pitch, _, long = rest.partition("_")
                    m = open_measure()
                    if stacked and m["events"] and m["events"][-1][0]:
                        p, d, t = m["events"][-1]
                        m["events"][-1] = (p + [pitch], d, t)
                    else:
                        m["events"].append(([pitch], length(long), False))
                elif kind == "rest":
                    m = open_measure()
                    if rest == "measure":
                        m["rests"] += 1
                    else:
                        m["events"].append((None, length(rest), False))
                elif kind == "multirest" and rest.isdigit():
                    close()
                    for _ in range(int(rest)):
                        out.append({**state, "events": [], "rests": 1})
            except (ValueError, ZeroDivisionError):
                pass  # a malformed token is a wrong reading: it scores as a missing note
            stacked = False
        close()  # a line ends a measure
    return out


def to_score(lines: list[list[str]]):
    from music21 import chord, clef, key, meter, note, stream

    clefs = {"G2": clef.TrebleClef, "F4": clef.BassClef, "C3": clef.AltoClef, "C4": clef.TenorClef,
             "G2_8vb": clef.Treble8vbClef}
    part = stream.Part(id="P1")
    part.partName = "Part"
    previous = {"clef": None, "key": None, "time": None}
    for number, m in enumerate(measures_of(lines), start=1):
        measure = stream.Measure(number=number)
        if m["clef"] != previous["clef"]:
            measure.insert(0, clefs.get(m["clef"], clef.TrebleClef)())
        if m["key"] != previous["key"]:
            measure.insert(0, key.KeySignature(m["key"]))
        if m["time"] != previous["time"]:
            try:
                measure.insert(0, meter.TimeSignature(m["time"]))
            except Exception:  # noqa: BLE001
                pass
        previous = {"clef": m["clef"], "key": m["key"], "time": m["time"]}
        if m["rests"] and not m["events"]:
            ts = meter.TimeSignature(m["time"]) if "/" in m["time"] else meter.TimeSignature("4/4")
            measure.append(note.Rest(quarterLength=ts.barDuration.quarterLength))
        for pitches, dur, tied in m["events"]:
            ql = float(dur)
            if pitches is None:
                element = note.Rest(quarterLength=ql)
            else:
                spelled = [p[0] + p[1:].replace("b", "-") for p in pitches]  # Bb4 -> B-4, as music21 spells it
                element = note.Note(spelled[0], quarterLength=ql) if len(spelled) == 1 else chord.Chord(spelled, quarterLength=ql)
                if tied:
                    from music21 import tie

                    element.tie = tie.Tie("start")
            measure.append(element)
        part.append(measure)
    score = stream.Score([part])
    return score


def tokens_file_to_musicxml(tokens_json: Path, target: Path) -> Path:
    data = json.loads(tokens_json.read_text(encoding="utf-8"))
    lines = [line["tokens"] for page in data.get("pages", []) for line in page.get("lines", [])]
    to_score(lines).write("musicxml", fp=str(target))
    return target
