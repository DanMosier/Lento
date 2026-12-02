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
import functools
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parents[1] / "public" / "examples"
DIV = 24  # divisions per quarter note (24 so triplets come out whole)
DUR = {"w": 96, "h": 48, "q": 24, "e": 12, "s": 6, "t": 3}
TYPE = {96: "whole", 48: "half", 24: "quarter", 12: "eighth", 6: "16th", 3: "32nd"}
ACC = {-1: "flat", 0: "natural", 1: "sharp", 2: "double-sharp"}
STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
SHARPS = "FCGDAEB"
CLEF = {"bass": ("F", 4), "treble": ("G", 2), "tenor": ("C", 4)}


@dataclass
class Staff:
    music: str
    clef: str = "bass"
    voice2: str = ""  # a second, lower voice on the same staff (x = a hidden rest to fill its gaps)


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
    license: str = "Public domain music; engraving CC0 1.0"
    rights: str = "Public domain. This engraving: CC0 1.0, Lento example pieces."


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
    Piece(
        id="saint-saens-swan",
        title="The Swan (Le Cygne), from The Carnival of the Animals",
        composer="Camille Saint-Sa\u00ebns",
        level="Intermediate",
        blurb="The most famous cello solo of all, with its rippling piano part: a long, slow melody that needs smooth bows, "
              "shifts up to the high D and a singing tone.",
        key=1, time=(6, 4), tempo=56, tempo_word="Adagio",
        techniques=["legato", "shifting", "tenor clef", "with piano"],
        source="Edition for violin and piano in G by Shin-Itchiro Yokoyama, from IMSLP "
               "(https://imslp.org/wiki/Le_carnaval_des_animaux_(Saint-Sa%C3%ABns,_Camille)), licensed CC BY 3.0. "
               "Solo line set an octave lower for cello (the original cello register) and re-engraved for Lento.",
        license="Edition \u00a9 Shin-Itchiro Yokoyama, CC BY 3.0; changes for Lento under CC BY 3.0",
        rights="Edition by Shin-Itchiro Yokoyama (CC BY 3.0, https://creativecommons.org/licenses/by/3.0/). "
               "Cello version and engraving for Lento example pieces, CC BY 3.0.",
        parts=[
            Part("Cello", [Staff(
            "R | (G4/q F#4 B3) (E4 D4 G3) | (A3~/h A3/e B3) C4/h r/q | E3/h (F#3/e G3) (A3 B3 C4 D4 E4 F#4) | "
            "B4~/h. B4/e r/e r/q r/q | (G4/q F#4 B3) (E4 D4 G3) | (A#3~/h A#3/e B3) C#4/h. | "
            "(F#3/q. G#3/e A#3 B3) (C#4 D4 E4 F#4 G#4 A#4) | D5~/h. D5/e r/e r/q r/q | (D5/q B4 G4) (E4 F#4 G4) | "
            "(D4~/h D4/e E4) F#4/h r/q | (C5/q A4 F4) (D4 E4 F4) | (C4~/h C4/e D4) E4/h r/q | "
            "(E4/q A3 B3) C4/h (D4/e E4 | F#4/h. E4/h) r/q | (E4/q A3 B3) C#4/h (D4/e E4 | F4/h. F#4/h.) | "
            "(G4/q F#4 B3) (E4 D4 G3) | (A3~/h A3/e B3) C4/h r/q | E3/h (F#3/e G3) (A3 B3 C4 D4 E4 F#4) | "
            "B4/w. | (B4/q A4 E4) (G4 F#4 C4) | (E4/q D4 G3) (A3 B3 G3) | B3/h. (C4/q D4 B3) | "
            "E4/h. %tempo=Lento:40 (E4/q F#4 D4) | %tempo=a_tempo:56 (G4~/w. | G4/h. G4/e) r/e r/q r/q | R!",
                clef="tenor",
            )], "Vc."),
            Part("Piano", [Staff(
            "B3/s D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 | "
            "B3/s D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 | "
            "C4/s E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 | "
            "C4/s E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 F#4 C5 A4 C4 F#4 C5 A4 C4 F#4 C5 A4 | "
            "B3/s D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 | "
            "B3/s D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 | "
            "C#4/s E4 C#5 A#4 C#4 E4 C#5 A#4 C#4 E4 C#5 A#4 C#4 E4 C#5 A#4 C#4 E4 C#5 A#4 C#4 E4 C#5 A#4 | "
            "B3/s D4 B4 F#4 B3 D4 B4 F#4 B3 D4 B4 F#4 A#3 E4 A#4 F#4 A#3 E4 A#4 F#4 A#3 E4 A#4 F#4 | "
            "D4/s F#4 B4 F#4 D4 F#4 B4 F#4 D4 F#4 B4 F#4 D4 F#4 B4 F#4 D4 F#4 B4 F#4 D4 F#4 B4 F#4 | "
            "D4/s G4 D5 B4 D4 G4 D5 B4 D4 G4 D5 B4 C#4 E4 C#5 G4 C#4 E4 C#5 G4 C#4 E4 C#5 G4 | "
            "C4/s D4 C5 G4 C4 D4 C5 G4 C4 D4 C5 G4 C4 D4 C5 F#4 C4 D4 C5 F#4 C4 D4 C5 F#4 | "
            "C4/s F4 C5 A4 C4 F4 C5 A4 C4 F4 C5 A4 B3 D4 B4 F4 B3 D4 B4 F4 B3 D4 B4 F4 | "
            "Bb3/s C4 Bb4 F4 Bb3 C4 Bb4 F4 Bb3 C4 Bb4 F4 Bb3 C4 Bb4 E4 Bb3 C4 Bb4 E4 Bb3 C4 Bb4 E4 | "
            "A3/s E4 A4 E4 A3 E4 A4 E4 A3 B3 A4 D4 A3 C4 A4 E4 A3 C4 A4 E4 A3 C4 A4 E4 | "
            "A3/s D4 A4 F#4 A3 D4 A4 F#4 A3 D4 A4 F#4 A3 C4 A4 E4 A3 C4 A4 E4 A3 C4 A4 E4 | "
            "A3/s B3 A4 D4 A3 B3 A4 D4 A3 B3 A4 D4 A3 C#4 A4 E4 A3 C#4 A4 E4 A3 C#4 A4 E4 | "
            "A3/s D4 A4 F4 B3 D4 A4 F4 C4 D4 A4 F4 C4 D4 A4 F#4 C4 D4 B4 F#4 C4 D4 C5 F#4 | "
            "B3/s D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 | "
            "C4/s E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 | "
            "C4/s E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 F#4 C5 A4 C4 F#4 C5 A4 C4 F#4 C5 A4 | "
            "B3/s D4 B4 F4 B3 D4 B4 F4 B3 D4 B4 A4 D4 G#4 D5 B4 D4 G#4 D5 B4 D4 G#4 D5 B4 | "
            "C4/s E4 C5 A4 C4 E4 C5 A4 C4 E4 C5 A4 C4 F#4 C5 A4 C4 F#4 C5 A4 C4 F#4 C5 A4 | "
            "B3/s D4 B4 G4 B3 D4 B4 G4 B3 D4 B4 G4 [A3,C4,G4]/h. | "
            "B3/s D4 B4 G4 D4 G4 D5 B4 G4 B4 G5 D5 r/h. | "
            "B3/s E4 B4 G4 E4 G4 E5 B4 G4 B4 G5 E5 [A4,C5]/e r/e r/q r/q | "
            "r/q E6/s G6 E7 B6 D6 G6 D7 B6 B5 E6 B6 G6 B5 D6 B6 G6 E5 G5 E6 B5 | "
            "D5/s G5 D6 B5 B4 E5 B5 G5 B4 D5 B5 G5 E4 G4 E5 B4 D4 G4 D5 B4 B3 D4 B4 G4 | "
            "B3/e r/e r/q r/q r/h.!",
                clef="treble",
            ), Staff(
            "G2/e D3 G3 D3 G2 D3 G2 D3 G3 D3 G2 D3 | "
            "G2/e D3 G3 D3 G2 D3 G2 D3 G3 D3 G2 D3 | "
            "G2/e E3 A3 E3 G2 E3 G2 E3 A3 E3 G2 E3 | "
            "G2/e E3 A3 E3 G2 E3 G2 D3 A3 D3 G2 D3 | "
            "G2/e D3 G3 D3 G2 D3 G2 D3 G3 D3 G2 D3 | "
            "G2/e D3 G3 D3 G2 D3 G2 D3 G3 D3 G2 D3 | "
            "G2/e E3 A#3 E3 G2 E3 F#2 E3 A#3 E3 F#2 E3 | "
            "F#2/e D3 F#3 D3 F#2 D3 F#2 C#3 F#3 C#3 F#2 C#3 | "
            "B2/e F#3 B3 F#3 B2 F#3 B2 F#3 B3 F#3 B2 F#3 | "
            "B2/e D3 B3 D3 B2 D3 Bb2 D3 Bb3 D3 Bb2 D3 | "
            "A2/e D3 A3 D3 A2 D3 D2 D3 A3 D3 D2 D3 | "
            "A2/e C3 A3 C3 A2 C3 Ab2 C3 Ab3 C3 Ab2 C3 | "
            "G2/e C3 G3 C3 G2 C3 C2 C3 G3 C3 C2 C3 | "
            "F2/e A2 F3 A2 F2 A2 E2 A2 E3 A2 E2 A2 | "
            "D2/e A2 D3 A2 D2 A2 E2 A2 E3 A2 E2 A2 | "
            "F2/e A2 F3 A2 F2 A2 E2 A2 E3 A2 E2 A2 | "
            "D2/e A2 D3 A2 D2 A2 C3 C2 B2 B1 A2 A1 | "
            "G2/e D3 G3 D3 G2 D3 G2 D3 G3 D3 G2 D3 | "
            "G2/e E3 A3 E3 G2 E3 G2 E3 A3 E3 G2 E3 | "
            "G2/e E3 A3 E3 G2 E3 G2 D3 A3 D3 G2 D3 | "
            "G2/e D3 G3 D3 F2 B2 E2 B2 G#3 B2 E2 B2 | "
            "A2/e E3 A3 E3 A2 E3 A2 F#3 A3 F#3 A2 F#3 | "
            "B2/e D3 G3 D3 B2 D3 [E2,E3]/h. | "
            "^D2 D3/e G3 B3 G3 D4 B3 r/h. | "
            "[D2,D3]/q r/q r/q D4/e r/e r/q r/q | "
            "r/q %clef=treble B5/e E5 B5 D5 E5 B4 D5 B4 B4 E4 | "
            "B4/e D4 %clef=bass E4 B3 D4 B3 B3 E3 B3 D3 G3 D3 | "
            "G2/e r/e r/q r/q r/h.!",
            )], "Pno.", instrument="piano"),
        ],
    ),
    Piece(
        id="elgar-concerto-1",
        title="Cello Concerto in E minor, Op. 85: I. Adagio \u2013 Moderato",
        composer="Edward Elgar",
        level="Advanced",
        blurb="The solo part of the first movement: the famous opening chords and recitative, the 9/8 theme that climbs "
              "through tenor and treble clef, the lyrical E major middle section and the return of the opening.",
        key=1, time=(4, 4), tempo=56, tempo_word="Adagio",
        techniques=["chords", "tenor clef", "treble clef", "shifting", "high positions"],
        source="Solo part arranged by Duncan McIntyre, from IMSLP "
               "(https://imslp.org/wiki/Cello_Concerto,_Op.85_(Elgar,_Edward)), licensed CC BY 3.0. "
               "Re-engraved for Lento from McIntyre's part; the 1919 Novello first edition is the public domain original.",
        license="Arrangement \u00a9 Duncan McIntyre, CC BY 3.0",
        rights="Solo part arranged by Duncan McIntyre (CC BY 3.0, https://creativecommons.org/licenses/by/3.0/). "
               "This engraving for Lento example pieces, CC BY 3.0.",
        parts=[Part("Cello", [Staff(
            "[G2,E3,B3]/h [E2,B2,G3,E4]/h | "
            "[C2,G2,E3,D4]/e C4 B3 C4 [D#2,B2,F#3,A3~]/q A3/q | "
            "A3/e G3 F#3 ^A3 G3/e C3~/h | "
            "C3/e B2 A2 ^D3 C3/e ^E2 B2/h! | "
            "%tempo=a_tempo E2/h r/h | "
            "r/h r/q r/e! (B2/s C#3) | "
            "D#3/s E3 F#3~/e F#3/e (D#3/s E3) F#3/s G3 A3~/e A3/e (F#3/s G3) | "
            "A3/e B3 (C4 D4) (D#4 E4) E#4 F#4~ | "
            "%time=9/8 %tempo=Moderato:66:q. F#4/e r/e r/e r/q. r/q. | "
            "R*5 | "
            "%clef=tenor (F#4/q G4/e F#4/q A4/e B4/q A4/e) | "
            "(G4/q E4/e D4/q E4/e C4/q B3/e) | "
            "(A3/q B3/e A3/q C4/e D4/q C4/e) | "
            "(B3/q G3/e F#3/q G3/e E3/q D3/e) | "
            "%clef=bass (C#3/q D3/e C#3/q E3/e F#3/q E3/e) | "
            "(D3/q B2/e A#2/q B2/e G2/q F#2/e) | "
            "B2~/h. B2~/q. | "
            "B2/h. (E3/q G3/e) | "
            "(C4/q A3/e) (C4/q B3/e) (A3/q E3/e) | "
            "(D#3/q E3/e) (B3/q A3/e) G3~/q G3/s E4/s | "
            "E4/h. %clef=tenor A4/q. | "
            "B3/h. (D#4~/q D#4/s E4/s) | "
            "(E4/q F#4/e) (E4/q G4/e) (A4/q G4/e) | "
            "(F#4/q D4/e) (C4/q D4/e) %clef=treble (B4/q A4/e) | "
            "(G4/q A4/e) (G4/q B4/e) (C5/q B4/e) | "
            "(A4/q F#4/e) (E4/q F#4/e) (D#4/q B4/e) | "
            "B4/q. A4/q. A#4/q. | "
            "(B4/s B3 C#4 D#4 E4 F#4) G4 A4 B4 C#5 D#5 E5 F#5 G5 A5 B5 C#6 D#6 | "
            "%tempo=a_tempo E6/q r/e r/q. r/q. | "
            "R*5 | "
            "%clef=tenor (F#4/q G4/e F#4/q A4/e B4/q A4/e) | "
            "(G4/q E4/e D4/q E4/e C4/q B3/e) | "
            "(A3/q B3/e A3/q C4/e D4/q C4/e) | "
            "(B3/q G3/e F#3/q G3/e E3/q D3/e) | "
            "%clef=bass (C3/q D3/e C3/q E3/e F#3/q E3/e) | "
            "(D3/q B2/e A2/q B2/e G2/q F#2/e) | "
            "B2/q r/e G2/q r/e F#2/q r/e | "
            "E2~/h. E2/q r/e! | "
            "%time=12/8 %tempo=a_tempo R | "
            "%clef=tenor (E4/q. D#4/q.) (E4/q. D#4/q A3/e) | "
            "G3/q r/e r/q. r/h. | "
            "G4/q. F#4/q. G4/q. F#4/q. | "
            "%clef=treble (B4/e D5/e.) (C#5/s F#5/q E5/e) (D5/q B4/e) (A#4/q G4/e) | "
            "F#4~/q. F#4/q G4/e F#4/q B3/e %clef=bass (A#3/q G3/e) | "
            "F#3/q r/e (A3/q. F#3/q.) A3/q. | "
            "(F#3~/h. F#3/q. Fx3/q.) | "
            "%key=4 (G#3/e. A3/s G#3/e) %clef=tenor (C#4/q F#4/e) (F#4/q. E4/q.) | "
            "D#4/q. C#4/q D#4/e B3/q. A#3/q B3/e | "
            "G#3/q r/e r/q. r/q. E4/q. | "
            "(D#4/q. Fx3/e. G#3/s Fx3/e) G#3/q. (A#3/q B3/e) | "
            "(B3/e. C4/s B3/e) (E4/q A4/e) (A4/q. G4/q.) | "
            "F#4/q. (E4/e G4/e. F#4/s) D4/q. (C#4/e E4/e. D4/s) | "
            "(B3~/q. B3/q A3/e) (F#3/q G3/e) G4/q. | "
            "%clef=treble (F#4/e. G4/s F#4/e) (B4/q E5/e) E5/q. D5/q. | "
            "%tempo=poco_stringendo (C#5~/q. C#5/q B4/e) (A4/q E4/e) (D#4/s E4 F#4 G4 A4 B4) | "
            "(C5~/q. C5/q B4/e) (A4/q C4/e) (B3/s D#4 F#4 B4 D#5 F#5) | "
            "(G5~/q. G5/q F#5/e) (D5/e D4/e. F4/s) (E4/e G#4 B4) | "
            "%time=6/8 (C5/e C4/e. E4/s) B3~/q. | "
            "%time=12/8 %tempo=a_tempo B3/q. C#4/q D#4~/e D#4/q E4/e A#4/q. | "
            "(B4/q. Fx4/q.) (G#4/q D#4/e) (C#4/e A#3 B3) | "
            "(B3/e. C4/s B3/e) (E4/q A4/e) (A4/q D4/e) G4/q. | "
            "(F#4/e. G4/s F#4/e) (B4/q E5/e) E5/q. D5/q. | "
            "C#5/e (E4/e. G4/s) (D4/e F#4 B4) (A4/e C4/e. E4/s) (D#4/s E4 F#4 G4 A4 B4) | "
            "C5/e (E4/e. G4/s) (D#4/e F#4 B4) (A4/e C4/e. E4/s) (B3/s F#4 A4 B4 D#5 F#5) | "
            "(G5~/q. G5/q F#5/e) (D5/e D4/e. F4/s) (E4/e G#4 B4) | "
            "%time=6/8 (C5/e C4/e. E4/s) B3~/q. | "
            "%time=12/8 %key=1 %tempo=a_tempo B3~/h. B3/q r/e r/q. | "
            "(G4/q. F#4/q.) (G4/q. F#4/q.) | "
            "(B4/e D5/e.) (C#5/s F#5/q E5/e) (D5/q B4/e) (A#4/q G4/e) | "
            "^F#4 (B4/e D5/e. C#5/s) F#5/q! E5/e (D5/q B4/e) (A#4/q F#4~/e) | "
            "F#4/q. A4/q. F#4/q. A4/q. | "
            "%time=9/8 %tempo=Come_prima:66:q. (F#4/q G4/e F#4/q A4/e B4/q A4/e) | "
            "(G4/q E4/e D4/q E4/e C4/q B3/e) | "
            "%clef=tenor (A3/q B3/e A3/q C4/e D4/q C4/e) | "
            "(B3/q G3/e F#3/q G3/e E3/q D3/e) | "
            "%clef=bass (C#3/q D3/e C#3/q E3/e F#3/q E3/e) | "
            "(D3/q B2/e A#2/q B2/e G2/q F#2/e) | "
            "B2~/h. B2~/q. | "
            "B2/h. (E3/q G3/e) | "
            "(C4/e. B3/s A3/e) (C4/q B3/e) A3/e (D#4 E4) | "
            "%clef=treble B4/q B4/e (C5/q D#5/e) (E5/q D5/e) | "
            "(D5/e C5) G4 (F#4 E4) G4 (B4 A4) A4~ | "
            "A4/s (B3 C#4 D#4 E4 F#4) G4 A4 B4 C#5 D#5 E5 F#5 G5 A5 B5 C#6 D#6 | "
            "E6/q r/e r/q. r/q. | "
            "R | "
            "r/q. r/q. C5~/q. | "
            "C5/q. A4/q. F#4/q. | "
            "E4/q. E5/q. A#4/q. | "
            "B4/h. D#4~/q D#4/s F#4/s | "
            "(F#4/q G4/e F#4/q A4/e) (B4/q A4/e) | "
            "(G4/q E4/e D4/q E4/e) (C4/q B3/e) | "
            "%clef=tenor (A3/q B3/e A3/q C4/e) (D4/q C4/e) | "
            "(B3/q G3/e F#3/q G3/e) (E3/q D3/e) | "
            "%clef=bass (C3/q D3/e C3/q E3/e) (F#3/q E3/e) | "
            "(D3/q B2/e A2/q B2/e) (G2/q F#2/e) | "
            "B2/q r/e G2/q r/e F#2/q r/e | "
            "E2/q r/e r/q. r/q.! | "
            "%time=4/4 %tempo=Adagio:56 [G2,E3,B3]/h [E2,B2,G3,E4]/h | "
            "[C2,G2,E3,D4]/e C4 [C2,G2,E3,B3] C4 [D#2,B2,F#3,A3~]/q A3/q | "
            "A3/e G3 F#3 ^A3 G3/e C3~/h | "
            "C3/e B2 A2 ^D3 C3/e ^E2 B2/h! | "
            "%time=2/4 %tempo=Allegro_molto:132 E2/h | "
            "C3/q. D#2/e | "
            "E2/h | "
            "[A2,F#3,C4]/q. D#4/e | "
            "%clef=tenor E4/h | "
            "C5/q. D#4/e | "
            "E4/h | "
            "[E3,C4,A4]/q. E5/e | "
            "%tempo=a_tempo E5/e r/e G4/q | "
            "F#4/e E4/s F#4 D#4/e E4/s F#4 | "
            "G4/e A3/s B3 C4/e D4/s E4 | "
            "F4/e G4/s A4 B4/e C#5/s D#5 | "
            "E5/q r/e E4/s G4 | "
            "B4/q r/e B3/s D#4 | "
            "E4/q r/q | "
            "r/h %clef=bass | "
            "[E2,B2,G3,E4]/e r/e r/q!"
        )], "Vc.")],
    ),
    Piece(
        id="bach-arioso",
        title="Arioso (Sinfonia from Cantata BWV 156)",
        composer="Johann Sebastian Bach, arr. D. S. Zelinsky",
        level="Intermediate",
        blurb="Bach's slow, singing Arioso arranged for cello alone, in F major: a long melody with double stops, "
              "a short tenor clef passage and lots of tied notes to sustain.",
        key=-1, time=(4, 4), tempo=50, tempo_word="Adagio",
        techniques=["double stops", "tenor clef", "legato", "phrasing"],
        source="Arrangement for cello solo by D. S. Zelinsky, from IMSLP "
               "(https://imslp.org/wiki/Ich_steh_mit_einem_Fu%C3%9F_im_Grabe,_BWV_156_(Bach,_Johann_Sebastian)), "
               "licensed CC BY-SA 4.0. Re-engraved for Lento from Zelinsky's score.",
        license="Arrangement © D. S. Zelinsky, CC BY-SA 4.0",
        rights="Arrangement by D. S. Zelinsky, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). "
               "This engraving: CC BY-SA 4.0, Lento example pieces.",
        parts=[Part("Cello", [Staff(
            "[F3,A3~]/q A3/s (Bb3 C4 D4) [E3,G3~]/q G3/s (A3 Bb3 C4) | "
            "F3/e (F4/s D4) [D3,Bb3~]/q Bb3/s (G4 E4 C4) [E3,Bb3]/e* (A3/s Bb3) | "
            "A3/e (G3/s F3) r/q [D3,F4~]/q F4/s (D4 E4 F4) | "
            "[B2,G3~]/q G3/s (B3 D4 F4) [G3,E4~]/q E4/s (C4 A3 G3) | "
            "[A2,F3~]/q F3/s (A3 C4 E4) [F3,D4~]/q D4/s (B3 G3 F3) | "
            "(E3/s G3) (B3 C4) [E3,C4~]/q C4/s (D4 F4 A4) B3/e. C4/s | "
            "[E3,C4]/q Bb2/e A2 [A3,Eb4~]/q Eb4/s (C4 A3 G3) | "
            "[D3,F#3~]/q F#3/s (G3 A3 Bb3) (C4 D4 Eb4 F#4) A4/e C4 | "
            "[G3,Bb3]/e (A3/s G3) %clef=tenor [D3,Bb4~]/q (Bb4/s A4 G4 A4/t F#4) [Bb3,G4~]/q | "
            "G4/s (F4 Eb4 D4) (C4 Bb3 A3) F#4 (G4/e. A4/s) (A4/e. G4/s) | "
            "[G3,G4]/q r/e %clef=bass F3/e [E3,Bb3~]/q Bb3/s (A3 G3 Bb3) | "
            "[F3,A3~]/q A3/s (F3 G3 A3) (Bb3 C4 D4 Eb4) (F4/s Eb4/t D4) Eb4~/e | "
            "Eb4/e D4 r/s (G3 A3 Bb3) (E3/s3 D3 E3) (F3 E3 F3) (G3 F3 G3) (A3 G3 A3) | "
            "(Bb3/s3 A3 Bb3) G4~/e G4/s (A3 Bb3 G3) (A3/s C4) (F4 D4) (C4 Bb3) (E4 F4) | "
            "A3/e G3 r/e E3/e [F3,A3~]/q A3/s (Bb3 C4 D4) | "
            "[E3,G3~]/q G3/s (A3 Bb3 C4) F3/e (F4/s D4) Bb3~/q | "
            "Bb3/s (G4 E4 C4) Bb3/e (A3/s Bb3) (A3/s C4) (A3 F3) Eb3/e (D3/s Eb3) | "
            "(D3/s E3) (E3 F3) [Ab2,F3~]/q F3/s (E3 F3 D3) E3/e. F3~/s | "
            "F3/s (A3 D4 B3) C4~/q C4/s (F4 D4 Bb3) [C3,A3]/e (G3/s F3) | "
            "[A2,F3]/w",
            voice2="X*5 | x/h x/q G2/q | X*3 | x/h D4/e x/e D3/e x/e | X*5 | x/h x/q D3/e C3 | X | x/h x/q C3/e x/e | X*2",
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
    parts: list[tuple[str, str, str]] | None  # (name, abbreviation, instrument) per part, in order; None = keep the source's
    source: str
    license: str
    rights: str  # written into the MusicXML
    techniques: list[str] = field(default_factory=list)
    drop_words: list[str] = field(default_factory=list)  # text labels the source wrote in place of part names
    measures: tuple[int, int] | None = None  # only these measures (0-based, end excluded): one movement of a longer file
    drop_empty: bool = False  # leave out parts with no notes in those measures (a symphony's choir in an instrumental movement)
    pdf_pages: tuple[str, list[int]] | None = None  # use these pages (0-based) of a PDF in example-sources/ instead of engraving one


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
        id=f"beethoven-9-{key}",
        title=f"Symphony No. 9, Op. 125: {name}",
        composer="Ludwig van Beethoven",
        level=level,
        blurb=blurb + " The whole movement in full score, so it is large and slow to open; the app shows the cellos.",
        file="openscore-beethoven-symphony-9.mxl",
        measures=span,
        drop_empty=True,
        parts=None,
        # OpenScore's own PDF: its title and credits pages, then the movement's pages.
        pdf_pages=("openscore-beethoven-symphony-9.pdf", [0, 1, *range(*pages)]),
        techniques=["full score", "orchestra"],
        source="OpenScore edition (2019), engraved from the public domain Breitkopf & H\u00e4rtel score and released under CC0: "
               "https://musescore.com/user/13033246/scores/5733014. Split here into its four movements; parts with nothing to play in a movement are left out. "
               "The PDF is the matching pages of OpenScore's own PDF.",
        license="Public domain (OpenScore, CC0)",
        rights="OpenScore (CC0).",
    ) for key, name, span, pages, level, blurb in (
        ("1", "I. Allegro ma non troppo, un poco maestoso", (0, 547), (4, 52), "Advanced",
         "The misty opening on bare fifths, the crashing D minor theme and a long, stormy development."),
        ("2", "II. Molto vivace", (547, 1517), (52, 89), "Advanced",
         "The scherzo: a driving fugue on a dotted rhythm with timpani hits, and a pastoral trio in D major."),
        ("3", "III. Adagio molto e cantabile", (1517, 1674), (89, 105), "Intermediate",
         "The slow movement: two long, singing themes that keep coming back in new variations."),
        ("4", "IV. Finale (Ode to Joy)", (1674, 2617), (105, 193), "Advanced",
         "The cello and bass recitatives, the Ode to Joy (first heard in the cellos and basses alone), soloists and choir."),
    )],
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


@functools.lru_cache(maxsize=2)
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
    if p.drop_empty and p.measures:
        a, b = p.measures
        pl = root.find("part-list")
        for part in root.findall("part"):
            if not any(n.find("rest") is None for m in part.findall("measure")[a:b] for n in m.iter("note")):
                root.remove(part)
                pl.remove(next(sp for sp in pl.findall("score-part") if sp.get("id") == part.get("id")))
        for g in pl.findall("part-group"):  # brackets would point at parts that are gone
            pl.remove(g)
    sps = root.find("part-list").findall("score-part")
    if p.parts is None:
        pass
    elif len(sps) != len(p.parts):
        raise ValueError(f"{p.id}: the source has {len(sps)} parts, the list names {len(p.parts)}")
    for sp, (name, abbr, inst) in zip(sps, p.parts or []):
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


def source_part_names(xml: str) -> list[str]:
    return [re.sub(r"\s+", " ", n).strip() for n in re.findall(r"<part-name[^>]*>([^<]*)</part-name>", xml)]


def write_mxl(path: Path, xml: str) -> None:
    """A compressed MusicXML (.mxl): big scores load faster, and the app reads either kind."""
    import zipfile

    def fixed(name: str) -> zipfile.ZipInfo:  # a fixed date, so rebuilding an unchanged piece leaves its file unchanged
        zi = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
        zi.compress_type = zipfile.ZIP_DEFLATED
        return zi

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/vnd.recordare.musicxml", compress_type=zipfile.ZIP_STORED)
        z.writestr(fixed("META-INF/container.xml"), '<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles>'
                   '<rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>\n')
        z.writestr(fixed("score.musicxml"), xml)


# ---------------------------------------------------------------- notation -> events

@dataclass
class Ev:
    pitches: list[tuple[str, int, int]]  # (letter, alter, octave); empty = rest
    dur: int
    tie_start: set = field(default_factory=set)  # indices into pitches that tie on to the next note
    tie_stop: set = field(default_factory=set)  # indices into pitches tied from the note before
    slur_start: bool = False
    slur_stop: bool = False
    grace: bool = False
    fermata: bool = False
    whole_bar: bool = False  # a rest filling the bar, whatever its length
    hidden: bool = False  # a rest that isn't printed (x), to fill a second voice's gaps
    triplet: bool = False
    trill: bool = False


@dataclass
class Ctl:
    """A change inside a bar: clef, time signature or tempo."""
    kind: str
    value: object
    dur: int = 0


TOKEN = re.compile(r"^(\()?(\^)?(r|x|\[[^\]]+\]|[A-G][#bx]?\d)(~)?(?:/([whqest])(\.|3)?)?(!)?(\*)?(\))?$")


def parse_pitch(s: str) -> tuple[str, int, int]:
    m = re.fullmatch(r"([A-G])([#bx]?)(\d)", s.strip())
    if not m:
        raise ValueError(f"bad pitch {s!r}")
    return m.group(1), {"": 0, "#": 1, "b": -1, "x": 2}[m.group(2)], int(m.group(3))


def parse_staff(music: str, bar: int, pickup: int, where: str) -> list[list]:
    """Bars of events (Ev) and changes (Ctl). Also: R = a bar's rest, R*5 = five of them, ^A4 = a grace note,
    ! after a note = fermata, * = trill, /s3 = a sixteenth triplet note, x = hidden rest, [E3,C4~] = tie one note
    of a chord, %clef=tenor, %time=9/8 and %key=4 (fifths; at the start of a bar), Fx3 = F double sharp, %tempo=Moderato:66:q. (word:bpm:unit)."""
    bars: list[list] = []
    dur = DIV
    triplet = False
    tie_next: set = set()  # pitches tied on from the last note
    chunks = music.split("|")
    for n, chunk in enumerate(chunks):
        toks = chunk.split()
        repeat = 1
        evs: list = []
        for tok in toks:
            if tok.startswith("%"):
                kind, _, val = tok[1:].partition("=")
                if kind == "time":
                    b, u = (int(v) for v in val.split("/"))
                    bar = b * DIV * 4 // u
                    evs.append(Ctl("time", (b, u)))
                elif kind == "clef":
                    evs.append(Ctl("clef", val))
                elif kind == "key":
                    evs.append(Ctl("key", int(val)))
                elif kind == "tempo":
                    word, bpm, unit = (val.split(":") + ["", "q"][len(val.split(":")) - 1:])[:3]
                    evs.append(Ctl("tempo", (word.replace("_", " "), int(bpm) if bpm else 0, unit)))
                else:
                    raise ValueError(f"{where}: unknown {tok!r}")
                continue
            if re.fullmatch(r"[RX](\*\d+)?!?", tok):  # X = a hidden bar's rest, for a second voice; R! = with a fermata
                repeat = int(tok[2:].rstrip("!")) if len(tok.rstrip("!")) > 1 else 1
                evs.append(Ev([], bar, whole_bar=True, hidden=tok[0] == "X", fermata=tok.endswith("!")))
                continue
            m = TOKEN.match(tok)
            if not m:
                raise ValueError(f"{where}: can't read {tok!r}")
            open_, grace, body, tie, d, dot, ferm, trill, close = m.groups()
            if grace:
                evs.append(Ev([parse_pitch(body)], 0, grace=True))
                continue
            if d:
                dur = DUR[d] * 3 // 2 if dot == "." else DUR[d] * 2 // 3 if dot == "3" else DUR[d]
                triplet = dot == "3"
            ties: set = set()
            if body in ("r", "x"):
                pitches = []
            elif body.startswith("["):
                names = body[1:-1].split(",")
                pitches = [parse_pitch(p.rstrip("~")) for p in names]
                ties = {i for i, p in enumerate(names) if p.endswith("~")}
            else:
                pitches = [parse_pitch(body)]
            if tie:
                ties = set(range(len(pitches)))
            evs.append(Ev(pitches, dur, tie_start=ties, tie_stop={i for i, p in enumerate(pitches) if p in tie_next},
                          slur_start=bool(open_), slur_stop=bool(close), fermata=bool(ferm), hidden=body == "x",
                          triplet=triplet, trill=bool(trill)))
            tie_next = {pitches[i] for i in ties}
        want = pickup if (n == 0 and pickup) else bar
        last = n == len(chunks) - 1
        got = sum(e.dur for e in evs)
        # The last bar of a piece with a pickup is short by the pickup.
        if got != want and not (last and pickup and got == bar - pickup):
            raise ValueError(f"{where}: bar {len(bars) + (0 if pickup else 1)} has {got} divisions, wants {want}: {chunk.strip()}")
        bars.append(evs)
        for _ in range(repeat - 1):
            bars.append([Ev([], bar, whole_bar=True, hidden=evs[-1].hidden)])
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
    groups: dict[tuple[int, int], list[int]] = {}
    for i, e in enumerate(evs):
        if isinstance(e, Ev) and 0 < e.dur < DIV and e.pitches:
            # a triplet is beamed on its own
            groups.setdefault((t // beat, t // (e.dur * 3) if e.triplet else -1), []).append(i)
        t += e.dur
    for idx in groups.values():
        # split at rests already excluded; need consecutive indices
        runs: list[list[int]] = []
        for i in idx:
            if runs and runs[-1][-1] == i - 1:
                runs[-1].append(i)
            else:
                runs.append([i])
        merged: list[list[int]] = []
        for r in runs:  # a clef change or grace note between two beamed notes doesn't break the beam
            if merged and all(not isinstance(evs[j], Ev) or evs[j].grace for j in range(merged[-1][-1] + 1, r[0])):
                merged[-1] += r
            else:
                merged.append(r)
        runs = merged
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
                        out: list[str], stem: str = "", seen: dict | None = None) -> None:
    seen = {} if seen is None else seen  # accidentals already shown in this bar
    trip = 0  # notes into the current triplet
    beams = beam_groups(evs, beat)
    for e, beam in zip(evs, beams):
        if isinstance(e, Ctl):
            if e.kind == "clef":
                sign, line = CLEF[e.value]
                out.append(f'<attributes><clef{f" number={chr(34)}{staff_no}{chr(34)}" if staff_no else ""}><sign>{sign}</sign><line>{line}</line></clef></attributes>')
            elif e.kind == "key":
                key.clear()
                key.update(key_alters(e.value))
                seen.clear()
                out.append(f"<attributes><key><fifths>{e.value}</fifths></key></attributes>")
            elif e.kind == "time":
                b, u = e.value
                out.append(f"<attributes><time><beats>{b}</beats><beat-type>{u}</beat-type></time></attributes>")
            elif e.kind == "tempo":
                word, bpm, unit = e.value
                q = round(bpm * {"q": 1, "q.": 1.5, "h": 2, "e": 0.5}[unit]) if bpm else 0
                out.append(f'<direction placement="above"><direction-type><words font-weight="bold">{escape(word)}</words></direction-type>'
                           + (f'<sound tempo="{q}"/>' if q else "") + "</direction>")
            continue
        if e.whole_bar:
            out.append(f'<note{" print-object=" + chr(34) + "no" + chr(34) if e.hidden else ""}><rest measure="yes"/><duration>{e.dur}</duration><voice>{voice}</voice>'
                       + (f"<staff>{staff_no}</staff>" if staff_no else "")
                       + ('<notations><fermata type="upright"/></notations>' if e.fermata else "") + "</note>")
            continue
        if e.grace:
            L, a, o = e.pitches[0]
            current = seen.get((L, o), key[L])
            acc = f"<accidental>{ACC[a]}</accidental>" if a != current else ""
            seen[(L, o)] = a
            out.append(f'<note><grace slash="yes"/><pitch><step>{L}</step>{f"<alter>{a}</alter>" if a else ""}<octave>{o}</octave></pitch>'
                       f"<voice>{voice}</voice><type>eighth</type>{acc}" + (f"<staff>{staff_no}</staff>" if staff_no else "") + "</note>")
            continue
        if e.triplet:
            typ, dotted = note_type(e.dur * 3 // 2)
            trip += 1
        else:
            typ, dotted = note_type(e.dur)
            trip = 0
        chord_notes = e.pitches or [None]
        for k, p in enumerate(chord_notes):
            x = ["<note>"]
            if k:
                x.append("<chord/>")
            if p is None:
                x[0] = '<note print-object="no">' if e.hidden else "<note>"
                x.append("<rest/>")
            else:
                L, a, o = p
                x.append(f"<pitch><step>{L}</step>{f'<alter>{a}</alter>' if a else ''}<octave>{o}</octave></pitch>")
            x.append(f"<duration>{e.dur}</duration>")
            tie_stop, tie_start = k in e.tie_stop, k in e.tie_start
            if tie_stop:
                x.append('<tie type="stop"/>')
            if tie_start:
                x.append('<tie type="start"/>')
            x.append(f"<voice>{voice}</voice><type>{typ}</type>")
            if dotted:
                x.append("<dot/>")
            if p is not None:
                L, a, o = p
                current = seen.get((L, o), key[L])
                if a != current and not tie_stop:
                    x.append(f"<accidental>{ACC[a]}</accidental>")
                seen[(L, o)] = a
            if e.triplet:
                x.append("<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>")
            if stem and p is not None:
                x.append(f"<stem>{stem}</stem>")
            if staff_no:
                x.append(f"<staff>{staff_no}</staff>")
            if beam and k == 0:
                x.append(f'<beam number="1">{beam}</beam>')
            nots = []
            if tie_stop:
                nots.append('<tied type="stop"/>')
            if tie_start:
                nots.append('<tied type="start"/>')
            if k == 0 and e.triplet and trip % 3 == 1:
                nots.append('<tuplet type="start" bracket="no"/>')
            if k == 0 and e.triplet and trip % 3 == 0:
                nots.append('<tuplet type="stop"/>')
            if k == 0 and e.slur_start:
                nots.append('<slur type="start" number="1"/>')
            if k == 0 and e.slur_stop:
                nots.append('<slur type="stop" number="1"/>')
            if k == 0 and e.fermata:
                nots.append('<fermata type="upright"/>')
            if k == 0 and e.trill:
                nots.append("<ornaments><trill-mark/></ornaments>")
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
    lower = [[parse_staff(s.voice2, bar, p.pickup, f"{p.id}/{part.name}/staff {i + 1} voice 2") if s.voice2 else None
              for i, s in enumerate(part.staves)] for part in p.parts]
    for staves, low in zip(parsed, lower):
        for st, lo in zip(staves, low):
            if lo is not None and len(lo) != len(st):
                raise ValueError(f"{p.id}: voice 2 has {len(lo)} bars, voice 1 has {len(st)}")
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
         f"<rights>{escape(p.rights)}</rights>",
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

    keys: dict = {}
    beats_now: dict = {}
    for i, (part, staves, low) in enumerate(zip(p.parts, parsed, lower), 1):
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
            for s, evs in enumerate([st[b] for st in staves], 1):
                if s > 1:
                    x.append(f"<backup><duration>{sum(e.dur for e in staves[s - 2][b])}</duration></backup>")
                staff_no = s if len(staves) > 1 else None
                lo = low[s - 1]
                seen: dict = {}
                kd = keys.setdefault((i, s), dict(key))  # each staff follows its own key changes
                for e in evs:  # a time change also changes how notes are beamed
                    if isinstance(e, Ctl) and e.kind == "time":
                        tb, tu = e.value
                        beats_now[(i, s)] = DIV * 3 // 2 if (tu == 8 and tb % 3 == 0) else DIV * 4 // tu
                bt = beats_now.get((i, s), beat)
                write_staff_measure(evs, staff_no, 2 * s - 1, kd, bt, x, "up" if lo else "", seen)
                if lo:
                    x.append(f"<backup><duration>{sum(e.dur for e in evs)}</duration></backup>")
                    write_staff_measure(lo[b], staff_no, 2 * s, dict(kd), bt, x, "down", seen)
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


def split_pdf(file: str, pages: list[int], title: str, composer: str, license: str) -> bytes:
    from pypdf import PdfReader, PdfWriter
    reader = PdfReader(SOURCES / file)
    writer = PdfWriter()
    for i in pages:
        writer.add_page(reader.pages[i])
    writer.add_metadata({"/Title": title, "/Author": composer, "/Subject": f"Lento example piece. {license}"})
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def score_size(xml: str) -> tuple[int, int]:
    """(instruments, bars): how many parts the score has, and how many bars (a pickup bar not counted)."""
    parts = len(re.findall(r"<score-part\b", xml))
    first = re.search(r"<part\b.*?</part>", xml, re.S)
    bars = len(re.findall(r"<measure\b(?![^>]*implicit=\"yes\")", first.group(0))) if first else 0
    return parts, bars


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    index = []
    for p in PIECES:
        xml = musicxml(p)
        name = f"{p.id}.mxl" if len(xml) > 40_000 else f"{p.id}.musicxml"  # bigger scores go compressed
        for old in (OUT / f"{p.id}.mxl", OUT / f"{p.id}.musicxml"):
            old.unlink(missing_ok=True)
        if name.endswith(".mxl"):
            write_mxl(OUT / name, xml)
        else:
            (OUT / name).write_text(xml, encoding="utf-8")
        (OUT / f"{p.id}.pdf").write_bytes(engrave_pdf(xml, p.title, p.composer, p.license))
        index.append({
            "id": p.id, "title": p.title, "composer": p.composer, "level": p.level, "blurb": p.blurb,
            "parts": [part.name for part in p.parts], "instruments": score_size(xml)[0], "bars": score_size(xml)[1],
            "techniques": p.techniques,
            "musicxml": name, "pdf": f"{p.id}.pdf",
            "bytes": (OUT / name).stat().st_size + (OUT / f"{p.id}.pdf").stat().st_size,
            "source": p.source, "license": p.license,
        })
        print(f"{p.id}: {(OUT / name).stat().st_size // 1024} KB {name}, PDF written")
    for p in IMPORTS:
        xml = clean_import(p)
        write_mxl(OUT / f"{p.id}.mxl", xml)
        if p.pdf_pages:
            pdf = split_pdf(*p.pdf_pages, p.title, p.composer, p.license)
        else:
            pdf = engrave_pdf(xml, p.title, p.composer, p.license, 45 if len(source_part_names(xml)) < 3 else 30)
        (OUT / f"{p.id}.pdf").write_bytes(pdf)
        index.append({
            "id": p.id, "title": p.title, "composer": p.composer, "level": p.level, "blurb": p.blurb,
            "parts": [name for name, _, _ in p.parts] if p.parts else source_part_names(xml),
            "instruments": score_size(xml)[0], "bars": score_size(xml)[1], "techniques": p.techniques,
            "musicxml": f"{p.id}.mxl", "pdf": f"{p.id}.pdf",
            "bytes": (OUT / f"{p.id}.mxl").stat().st_size + (OUT / f"{p.id}.pdf").stat().st_size,
            "source": p.source, "license": p.license,
        })
        print(f"{p.id}: {(OUT / f'{p.id}.mxl').stat().st_size // 1024} KB .mxl, PDF written")
    order = {"Beginner": 0, "Easy": 1, "Intermediate": 2, "Advanced": 3}
    index.sort(key=lambda e: order.get(e["level"], 9))
    (OUT / "index.json").write_text(json.dumps({"version": 1, "pieces": index}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
