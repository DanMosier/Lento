"""Builds the Example pieces that ship with the app (Practice > Example pieces).

Each piece is written out below in a short text notation, turned into MusicXML here, and engraved to PDF with
Verovio, so the PDF and the MusicXML always hold the same notes. All of the music is in the public domain and these
engravings are dedicated to the public domain (CC0 1.0), so anyone may copy them. See app/public/examples/LICENSE.md.

Run it from the repo root after changing a piece (needs: pip install verovio cairosvg pypdf):

    python app/scripts/build_examples.py

It writes app/public/examples/<id>.musicxml, <id>.pdf and index.json.

Notation, one token per note, with "|" between bars (checked, so a wrong rhythm stops the build):
    D3/q        a note: letter, optional # or b, octave (C4 = middle C), then /duration
    D3          same duration as the note before
    r/h         a rest
    [D4,F#4]/h  a chord
    (D3 E3)     a slur from the first note to the last
    D3~ D3      a tie
Durations: w h q e s, with "." for dotted (q. = dotted quarter).
"""

from __future__ import annotations

import io
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parents[1] / "public" / "examples"
DIV = 4  # divisions per quarter note
DUR = {"w": 16, "h": 8, "q": 4, "e": 2, "s": 1}
TYPE = {16: "whole", 8: "half", 4: "quarter", 2: "eighth", 1: "16th"}
STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
SHARPS = "FCGDAEB"
CLEF = {"bass": ("F", 4), "treble": ("G", 2), "tenor": ("C", 4)}


@dataclass
class Staff:
    music: str
    clef: str = "bass"


@dataclass
class Part:
    name: str
    staves: list[Staff]
    abbr: str = ""
    instrument: str = "cello"  # cello or piano: the sound the app picks


@dataclass
class Piece:
    id: str
    title: str
    composer: str
    level: str  # Beginner, Easy, Intermediate
    blurb: str
    key: int  # fifths
    time: tuple[int, int]
    tempo: int  # quarter notes per minute (dotted quarters in 6/8)
    tempo_word: str
    parts: list[Part]
    pickup: int = 0  # divisions in the first, short bar
    source: str = ""
    techniques: list[str] = field(default_factory=list)


# ---------------------------------------------------------------- the pieces

PIECES: list[Piece] = [
    Piece(
        id="minuet-in-g",
        title="Minuet in G, BWV Anh. 114",
        composer="Christian Petzold (once credited to J. S. Bach)",
        level="Easy",
        blurb="The minuet from the Notebook for Anna Magdalena Bach, two octaves down: steady eighth notes, string crossings and a C sharp in the second half.",
        key=1, time=(3, 4), tempo=104, tempo_word="Moderato",
        techniques=["first position", "string crossings", "extensions"],
        source="Notebook for Anna Magdalena Bach (1725). Melody set two octaves lower for cello. Engraved for Lento.",
        parts=[Part("Cello", [Staff(
            "D3/q G2/e A2 B2 C3 | D3/q G2 G2 | E3/q C3/e D3 E3 F#3 | G3/q G2 G2 | "
            "C3/q D3/e C3 B2 A2 | B2/q C3/e B2 A2 G2 | F#2/q G2/e A2 B2 G2 | A2/h. | "
            "D3/q G2/e A2 B2 C3 | D3/q G2 G2 | E3/q C3/e D3 E3 F#3 | G3/q G2 G2 | "
            "C3/q D3/e C3 B2 A2 | B2/q C3/e B2 A2 G2 | A2/q B2/e A2 G2 F#2 | G2/h. | "
            "B3/q G3/e A3 B3 G3 | A3/q D3/e E3 F#3 D3 | G3/q E3/e F#3 G3 D3 | C#3/q B2/e C#3 A2/q | "
            "A2/e B2 C#3 D3 E3 F#3 | G3/q F#3 E3 | F#3/q A2 C#3 | D3/h. | "
            "D3/q G2/e F#2 G2/q | E3/q G2/e F#2 G2/q | D3/q C3 B2 | A2/e G2 F#2 G2 A2/q | "
            "D2/e E2 F#2 G2 A2 B2 | C3/q B2 A2 | B2/e D3 G2/q F#2 | G2/h."
        )], "Vc.")],
    ),
]


# ---------------------------------------------------------------- pieces made by others (freely licensed MusicXML)

SOURCES = Path(__file__).resolve().parent / "example-sources"
GM = {"Violoncello": 43, "Violin": 41, "Viola": 42, "Contrabass": 44, "Harpsichord": 7, "Piano": 1}


@dataclass
class Imported:
    id: str
    title: str
    composer: str
    level: str
    blurb: str
    file: str  # in example-sources/, a .mxl or .musicxml
    parts: list[tuple[str, str, str]]  # (name, abbreviation, instrument) per part, in order
    source: str
    license: str
    rights: str  # written into the MusicXML
    techniques: list[str] = field(default_factory=list)
    drop_words: list[str] = field(default_factory=list)  # text labels the source wrote in place of part names
    measures: tuple[int, int] | None = None  # only these measures (0-based, end excluded): one movement of a longer file


IMPORTS: list[Imported] = [
    Imported(
        id="bach-prelude-1007",
        title="Prelude from Cello Suite No. 1, BWV 1007",
        composer="Johann Sebastian Bach",
        level="Intermediate",
        blurb="The famous G major prelude: flowing sixteenth notes, string crossings, and a climb to the high D at the end.",
        file="cellofun-bach-suite1-prelude-clean.mxl",
        parts=[("Cello", "Vc.", "Violoncello")],
        techniques=["string crossings", "shifting", "bariolage"],
        source="Clean playing edition by Cellofun.eu (2021), from IMSLP, dedicated by Cellofun.eu to the public domain: "
               "https://imslp.org/wiki/Cello_Suite_No.1_in_G_major,_BWV_1007_(Bach,_Johann_Sebastian)",
        license="Public domain (dedicated by Cellofun.eu)",
        rights="Edition by Cellofun.eu, dedicated to the public domain (IMSLP).",
    ),
    *[Imported(
        id=f"vivaldi-winter-{n}",
        title=f"Winter (L'inverno), RV 297: {name}",
        composer="Antonio Vivaldi",
        level=level,
        blurb=blurb + " Full score from The Four Seasons, with the solo part for cello, down a fourth in C minor: "
                      "solo cello, two violin parts, viola, cellos, bass and harpsichord.",
        file="cellofun-vivaldi-winter-full-score.mxl",
        measures=span,
        parts=[("Solo Cello", "Vc. solo", "Violoncello"), ("Violin I", "Vln. I", "Violin"), ("Violin II", "Vln. II", "Violin"),
               ("Viola", "Vla.", "Viola"), ("Cellos", "Vc.", "Violoncello"), ("Bass", "Cb.", "Contrabass"),
               ("Harpsichord", "Hpd.", "Harpsichord")],
        drop_words=["Vc Solo", "Vln I", "Vln II", "Vla", "Celli", "Bass", "Movt II: Largo", "Movt. III: Allegro"],
        techniques=["full score", "with strings"],
        source="Transcription for cello soloist and strings by Cellofun.eu (2026), from IMSLP, dedicated by Cellofun.eu to the "
               "public domain: https://imslp.org/wiki/Violin_Concerto_in_F_minor,_RV_297_(Vivaldi,_Antonio)",
        license="Public domain (dedicated by Cellofun.eu)",
        rights="Transcription by Cellofun.eu, dedicated to the public domain (IMSLP).",
    ) for n, name, span, level, blurb in (
        (1, "I. Allegro non molto", (0, 63), "Advanced", "Shivering repeated notes in the strings, then fast solo runs and broken chords."),
        (2, "II. Largo", (63, 81), "Intermediate", "The slow movement: a singing solo line over pizzicato \"raindrops\"."),
        (3, "III. Allegro", (81, 234), "Advanced", "The finale in 3/8: slippery scales on the ice, a brief Lento, and a stormy ending."),
    )],
]


def read_source(name: str) -> str:
    import zipfile
    path = SOURCES / name
    if path.suffix == ".mxl":
        z = zipfile.ZipFile(path)
        container = z.read("META-INF/container.xml").decode() if "META-INF/container.xml" in z.namelist() else ""
        m = re.search(r'full-path="([^"]+)"', container)
        inner = m.group(1) if m else next(n for n in z.namelist() if n.endswith((".musicxml", ".xml")) and not n.startswith("META-INF"))
        return z.read(inner).decode("utf-8")
    return path.read_text(encoding="utf-8")


def clean_import(p: Imported) -> str:
    """The source MusicXML with its title, composer, rights and part names set right (exports often leave them wrong)."""
    from xml.etree import ElementTree as ET
    raw = read_source(p.file)
    raw = re.sub(r"<!DOCTYPE[^>]*>", "", raw)
    root = ET.fromstring(raw.encode("utf-8"))
    for tag in ("work", "movement-number", "movement-title", "credit", "defaults"):
        for e in root.findall(tag):
            root.remove(e)
    work = ET.Element("work")
    ET.SubElement(work, "work-title").text = p.title
    root.insert(0, work)
    mt = ET.Element("movement-title")
    mt.text = p.title
    root.insert(1, mt)
    ident = root.find("identification")
    for i, (kind, text, y, just, size) in enumerate((("title", p.title, 2900, "center", 20), ("composer", p.composer, 2700, "right", 11))):
        cr = ET.Element("credit", page="1")
        ET.SubElement(cr, "credit-type").text = kind
        ET.SubElement(cr, "credit-words", {"default-x": "1050" if just == "center" else "1950", "default-y": str(y),
                                           "justify": just, "valign": "top" if just == "center" else "bottom", "font-size": str(size)}).text = text
        root.insert(list(root).index(root.find("part-list")), cr)
    if ident is None:
        ident = ET.Element("identification")
        root.insert(2, ident)
    for e in ident.findall("creator") + ident.findall("rights"):
        ident.remove(e)
    c = ET.Element("creator", type="composer")
    c.text = p.composer
    r = ET.Element("rights")
    r.text = p.rights
    ident.insert(0, c)
    ident.insert(1, r)
    sps = root.find("part-list").findall("score-part")
    if len(sps) != len(p.parts):
        raise ValueError(f"{p.id}: the source has {len(sps)} parts, the list names {len(p.parts)}")
    for sp, (name, abbr, inst) in zip(sps, p.parts):
        for tag, text in (("part-name", name), ("part-abbreviation", abbr)):
            e = sp.find(tag)
            if e is None:
                e = ET.SubElement(sp, tag)
            e.text = text
            e.attrib.pop("print-object", None)
        for e in sp.findall("part-name-display") + sp.findall("part-abbreviation-display"):
            sp.remove(e)
        for e in sp.findall("score-instrument/instrument-name"):
            e.text = inst
        for e in sp.findall("midi-instrument/midi-program"):
            e.text = str(GM[inst])
        for e in sp.findall("midi-instrument/midi-unpitched"):
            pass
    if p.drop_words:
        for part in root.findall("part"):
            for m in part.findall("measure"):
                for d in list(m.findall("direction")):
                    ws = [w for w in d.iter("words") if w.text]
                    if not ws or not all(w.text.strip() in p.drop_words for w in ws):
                        continue
                    if all(":" in w.text for w in ws):  # "Movt II: Largo" -> "Largo"
                        for w in ws:
                            w.text = w.text.split(":", 1)[1].strip()
                    else:
                        m.remove(d)
    for m in root.iter("measure"):  # the source's page layout: the app and the PDF lay out their own
        for e in m.findall("print"):
            m.remove(e)
        m.attrib.pop("width", None)
    if p.measures:
        keep_measures(root, *p.measures)
    body = ET.tostring(root, encoding="unicode")
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" '
            '"http://www.musicxml.org/dtds/partwise.dtd">\n' + body + "\n")


def keep_measures(root, start: int, end: int) -> None:
    """Cuts the score down to measures [start, end) in every part, renumbered from 1. The first kept measure gets the
    key, time, clefs and tempo in force there, so a movement taken from the middle of a file reads on its own."""
    import copy
    from xml.etree import ElementTree as ET
    order = ["divisions", "key", "time", "staves", "clef", "transpose"]
    for part in root.findall("part"):
        ms = part.findall("measure")
        state: dict[str, object] = {}
        clefs: dict[str, object] = {}
        tempo = None
        for m in ms[:start]:
            for a in m.findall("attributes"):
                for e in a:
                    if e.tag == "clef":
                        clefs[e.get("number", "1")] = e
                    elif e.tag in order:
                        state[e.tag] = e
            for snd in m.iter("sound"):
                if snd.get("tempo"):
                    tempo = snd.get("tempo")
        for m in ms[:start] + ms[end:]:
            part.remove(m)
        kept = ms[start:end]
        first = kept[0]
        have = first.find("attributes")
        if have is None:
            have = ET.Element("attributes")
            first.insert(0, have)
        present = {e.tag for e in have} | {f"clef{e.get('number', '1')}" for e in have.findall("clef")}
        add = []
        for tag in order:
            if tag == "clef":
                add += [copy.deepcopy(c) for n, c in sorted(clefs.items()) if f"clef{n}" not in present]
            elif tag in state and tag not in present:
                add.append(copy.deepcopy(state[tag]))
        rest = list(have)
        for e in rest:
            have.remove(e)
        for e in sorted(add + rest, key=lambda e: order.index(e.tag) if e.tag in order else len(order)):
            have.append(e)
        if tempo and not any(snd.get("tempo") for snd in first.iter("sound")):
            d = ET.Element("direction")
            ET.SubElement(d, "direction-type")
            d[0].append(ET.Element("words"))
            ET.SubElement(d, "sound", tempo=tempo)
            first.insert(list(first).index(have) + 1, d)
        for i, m in enumerate(kept, 1):
            m.set("number", str(i))
            for k in ("implicit", "text"):
                m.attrib.pop(k, None)


def write_mxl(path: Path, xml: str) -> None:
    """A compressed MusicXML (.mxl): big scores load faster, and the app reads either kind."""
    import zipfile
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/vnd.recordare.musicxml", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles>'
                   '<rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>\n')
        z.writestr("score.musicxml", xml)


# ---------------------------------------------------------------- notation -> events

@dataclass
class Ev:
    pitches: list[tuple[str, int, int]]  # (letter, alter, octave); empty = rest
    dur: int
    tie_start: bool = False
    tie_stop: bool = False
    slur_start: bool = False
    slur_stop: bool = False


TOKEN = re.compile(r"^(\()?(r|\[[^\]]+\]|[A-G][#b]?\d)(~)?(?:/([whqes])(\.)?)?(\))?$")


def parse_pitch(s: str) -> tuple[str, int, int]:
    m = re.fullmatch(r"([A-G])([#b]?)(\d)", s.strip())
    if not m:
        raise ValueError(f"bad pitch {s!r}")
    return m.group(1), {"": 0, "#": 1, "b": -1}[m.group(2)], int(m.group(3))


def parse_staff(music: str, bar: int, pickup: int, where: str) -> list[list[Ev]]:
    bars: list[list[Ev]] = []
    dur = DIV
    tie_next = False
    for n, chunk in enumerate(music.split("|")):
        evs: list[Ev] = []
        for tok in chunk.split():
            m = TOKEN.match(tok)
            if not m:
                raise ValueError(f"{where}: can't read {tok!r}")
            open_, body, tie, d, dot, close = m.groups()
            if d:
                dur = DUR[d] * 3 // 2 if dot else DUR[d]
            if body == "r":
                pitches = []
            elif body.startswith("["):
                pitches = [parse_pitch(p) for p in body[1:-1].split(",")]
            else:
                pitches = [parse_pitch(body)]
            evs.append(Ev(pitches, dur, tie_start=bool(tie), tie_stop=tie_next, slur_start=bool(open_), slur_stop=bool(close)))
            tie_next = bool(tie)
        want = pickup if (n == 0 and pickup) else bar
        last = n == len(music.split("|")) - 1
        got = sum(e.dur for e in evs)
        # The last bar of a piece with a pickup is short by the pickup.
        if got != want and not (last and pickup and got == bar - pickup):
            raise ValueError(f"{where}: bar {n + (0 if pickup else 1)} has {got} divisions, wants {want}")
        bars.append(evs)
    return bars


# ---------------------------------------------------------------- events -> MusicXML

def key_alters(fifths: int) -> dict[str, int]:
    out = {L: 0 for L in STEP}
    for L in (SHARPS[:fifths] if fifths > 0 else SHARPS[::-1][:-fifths]):
        out[L] = 1 if fifths > 0 else -1
    return out


def beam_groups(evs: list[Ev], beat: int) -> list[str | None]:
    """begin/continue/end for runs of eighths and shorter inside one beat."""
    out: list[str | None] = [None] * len(evs)
    t = 0
    groups: dict[int, list[int]] = {}
    for i, e in enumerate(evs):
        if e.dur < DIV and e.pitches:
            groups.setdefault(t // beat, []).append(i)
        t += e.dur
    for idx in groups.values():
        # split at rests already excluded; need consecutive indices
        runs: list[list[int]] = []
        for i in idx:
            if runs and runs[-1][-1] == i - 1:
                runs[-1].append(i)
            else:
                runs.append([i])
        for r in runs:
            if len(r) < 2:
                continue
            for k, i in enumerate(r):
                out[i] = "begin" if k == 0 else "end" if k == len(r) - 1 else "continue"
    return out


def note_type(dur: int) -> tuple[str, bool]:
    if dur in TYPE:
        return TYPE[dur], False
    base = dur * 2 // 3
    if base in TYPE and base * 3 // 2 == dur:
        return TYPE[base], True
    raise ValueError(f"no note value for {dur} divisions")


def write_staff_measure(evs: list[Ev], staff_no: int | None, voice: int, key: dict[str, int], beat: int,
                        out: list[str]) -> None:
    seen: dict[tuple[str, int], int] = {}  # accidentals already shown in this bar
    beams = beam_groups(evs, beat)
    for e, beam in zip(evs, beams):
        typ, dotted = note_type(e.dur)
        chord_notes = e.pitches or [None]
        for k, p in enumerate(chord_notes):
            x = ["<note>"]
            if k:
                x.append("<chord/>")
            if p is None:
                x.append("<rest/>")
            else:
                L, a, o = p
                x.append(f"<pitch><step>{L}</step>{f'<alter>{a}</alter>' if a else ''}<octave>{o}</octave></pitch>")
            x.append(f"<duration>{e.dur}</duration>")
            if p is not None and e.tie_stop:
                x.append('<tie type="stop"/>')
            if p is not None and e.tie_start:
                x.append('<tie type="start"/>')
            x.append(f"<voice>{voice}</voice><type>{typ}</type>")
            if dotted:
                x.append("<dot/>")
            if p is not None:
                L, a, o = p
                current = seen.get((L, o), key[L])
                if a != current and not e.tie_stop:
                    x.append(f"<accidental>{ {-1: 'flat', 0: 'natural', 1: 'sharp'}[a] }</accidental>")
                seen[(L, o)] = a
            if staff_no:
                x.append(f"<staff>{staff_no}</staff>")
            if beam and k == 0:
                x.append(f'<beam number="1">{beam}</beam>')
            nots = []
            if p is not None and e.tie_stop:
                nots.append('<tied type="stop"/>')
            if p is not None and e.tie_start:
                nots.append('<tied type="start"/>')
            if k == 0 and e.slur_start:
                nots.append('<slur type="start" number="1"/>')
            if k == 0 and e.slur_stop:
                nots.append('<slur type="stop" number="1"/>')
            if nots:
                x.append(f"<notations>{''.join(nots)}</notations>")
            x.append("</note>")
            out.append("".join(x))


def musicxml(p: Piece) -> str:
    beats, unit = p.time
    bar = beats * DIV * 4 // unit
    beat = DIV * 3 // 2 if (unit == 8 and beats % 3 == 0) else DIV
    key = key_alters(p.key)
    parsed = [[parse_staff(s.music, bar, p.pickup, f"{p.id}/{part.name}/staff {i + 1}") for i, s in enumerate(part.staves)]
              for part in p.parts]
    counts = {len(b) for staves in parsed for b in staves}
    if len(counts) != 1:
        raise ValueError(f"{p.id}: parts have different numbers of bars: {counts}")
    nbars = counts.pop()

    x = ['<?xml version="1.0" encoding="UTF-8"?>',
         '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
         '<score-partwise version="4.0">',
         f"<work><work-title>{escape(p.title)}</work-title></work>",
         f'<movement-title>{escape(p.title)}</movement-title>',
         "<identification>",
         f'<creator type="composer">{escape(p.composer)}</creator>',
         "<rights>Public domain. This engraving: CC0 1.0, Lento example pieces.</rights>",
         "<encoding><software>Lento build_examples.py</software></encoding>",
         "</identification>",
         f'<credit page="1"><credit-type>title</credit-type><credit-words default-x="1050" default-y="2900" justify="center" valign="top" font-size="20">{escape(p.title)}</credit-words></credit>',
         f'<credit page="1"><credit-type>composer</credit-type><credit-words default-x="1950" default-y="2700" justify="right" valign="bottom" font-size="11">{escape(p.composer)}</credit-words></credit>',
         "<part-list>"]
    for i, part in enumerate(p.parts, 1):
        program = 43 if part.instrument == "cello" else 1
        x.append(f'<score-part id="P{i}"><part-name>{escape(part.name)}</part-name>'
                 f"<part-abbreviation>{escape(part.abbr or part.name)}</part-abbreviation>"
                 f'<score-instrument id="P{i}-I1"><instrument-name>{"Violoncello" if part.instrument == "cello" else "Piano"}</instrument-name></score-instrument>'
                 f'<midi-instrument id="P{i}-I1"><midi-channel>{i}</midi-channel><midi-program>{program}</midi-program></midi-instrument>'
                 "</score-part>")
    x.append("</part-list>")

    for i, (part, staves) in enumerate(zip(p.parts, parsed), 1):
        x.append(f'<part id="P{i}">')
        for b in range(nbars):
            num = b if p.pickup else b + 1
            implicit = ' implicit="yes"' if (p.pickup and b == 0) else ""
            x.append(f'<measure number="{num}"{implicit}>')
            if b == 0:
                attrs = [f"<divisions>{DIV}</divisions>", f"<key><fifths>{p.key}</fifths></key>",
                         f"<time><beats>{beats}</beats><beat-type>{unit}</beat-type></time>"]
                if len(staves) > 1:
                    attrs.append(f"<staves>{len(staves)}</staves>")
                for s, st in enumerate(part.staves, 1):
                    sign, line = CLEF[st.clef]
                    attrs.append(f'<clef{f" number={chr(34)}{s}{chr(34)}" if len(staves) > 1 else ""}><sign>{sign}</sign><line>{line}</line></clef>')
                x.append(f"<attributes>{''.join(attrs)}</attributes>")
                if i == 1:
                    q_tempo = p.tempo * 3 // 2 if beat != DIV else p.tempo
                    # A tempo word rather than a metronome mark: the PDF engraver has no font for the note glyph.
                    x.append(f'<direction placement="above"><direction-type><words font-weight="bold">{escape(p.tempo_word)}</words></direction-type>'
                             f'<sound tempo="{q_tempo}"/></direction>')
            for s, evs in enumerate(staves[b] if False else [st[b] for st in staves], 1):
                if s > 1:
                    x.append(f"<backup><duration>{sum(e.dur for e in staves[s - 2][b])}</duration></backup>")
                write_staff_measure(evs, s if len(staves) > 1 else None, s, key, beat, x)
            if b == nbars - 1:
                x.append('<barline location="right"><bar-style>light-heavy</bar-style></barline>')
            x.append("</measure>")
        x.append("</part>")
    x.append("</score-partwise>")
    return "\n".join(x) + "\n"


# ---------------------------------------------------------------- MusicXML -> PDF

def engrave_pdf(xml: str, title: str, composer: str, license: str = "Public domain; engraving CC0 1.0.", scale: int = 45) -> bytes:
    import cairosvg
    import verovio
    from pypdf import PdfReader, PdfWriter

    tk = verovio.toolkit()
    k = 45 / scale  # a smaller scale fits more music on each page: lay out a bigger page, then shrink it to A4
    tk.setOptions({
        "pageWidth": round(2100 * k), "pageHeight": round(2970 * k),  # A4, tenths of a mm
        "pageMarginLeft": round(120 * k), "pageMarginRight": round(120 * k), "pageMarginTop": round(100 * k), "pageMarginBottom": round(100 * k),
        "scale": 45, "adjustPageHeight": False, "breaks": "auto", "footer": "none", "header": "auto",
        "spacingSystem": 10, "justifyVertically": False, "mnumInterval": 1,
    })
    if not tk.loadData(xml):
        raise RuntimeError(f"Verovio could not read {title}")
    writer = PdfWriter()
    for page in range(1, tk.getPageCount() + 1):
        svg = tk.renderToSVG(page)
        pdf = cairosvg.svg2pdf(bytestring=svg.encode(), output_width=595, output_height=842)
        writer.add_page(PdfReader(io.BytesIO(pdf)).pages[0])
    writer.add_metadata({"/Title": title, "/Author": composer, "/Subject": f"Lento example piece. {license}"})
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    index = []
    for p in PIECES:
        xml = musicxml(p)
        (OUT / f"{p.id}.musicxml").write_text(xml, encoding="utf-8")
        (OUT / f"{p.id}.pdf").write_bytes(engrave_pdf(xml, p.title, p.composer))
        index.append({
            "id": p.id, "title": p.title, "composer": p.composer, "level": p.level, "blurb": p.blurb,
            "parts": [part.name for part in p.parts], "techniques": p.techniques,
            "musicxml": f"{p.id}.musicxml", "pdf": f"{p.id}.pdf",
            "bytes": (OUT / f"{p.id}.musicxml").stat().st_size + (OUT / f"{p.id}.pdf").stat().st_size,
            "source": p.source, "license": "Public domain music; engraving CC0 1.0",
        })
        print(f"{p.id}: {len(xml) // 1024} KB MusicXML, PDF written")
    for p in IMPORTS:
        xml = clean_import(p)
        write_mxl(OUT / f"{p.id}.mxl", xml)
        (OUT / f"{p.id}.pdf").write_bytes(engrave_pdf(xml, p.title, p.composer, p.license, 45 if len(p.parts) < 3 else 30))
        index.append({
            "id": p.id, "title": p.title, "composer": p.composer, "level": p.level, "blurb": p.blurb,
            "parts": [name for name, _, _ in p.parts], "techniques": p.techniques,
            "musicxml": f"{p.id}.mxl", "pdf": f"{p.id}.pdf",
            "bytes": (OUT / f"{p.id}.mxl").stat().st_size + (OUT / f"{p.id}.pdf").stat().st_size,
            "source": p.source, "license": p.license,
        })
        print(f"{p.id}: {(OUT / f'{p.id}.mxl').stat().st_size // 1024} KB .mxl, PDF written")
    (OUT / "index.json").write_text(json.dumps({"version": 1, "pieces": index}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
