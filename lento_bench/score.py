"""Scores one engine's MusicXML against the answer key: whole score, cello part, bars and signatures.

Uses lento_bench/compare.py (music21, notes pooled per measure, measures aligned in order) so the numbers match the
earlier homr and Legato results. The cello part is paired by its printed name when the engine kept names, otherwise
by position: the cello is usually the lowest string part, and engines that guess part names (Clarity, page-by-page
readers) still keep the staff order.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .compare import PRF, _pitches, align, compare, load

CELLO_NAMES = ("cello", "violoncello", "vc", "vlc", "violoncelle", "violonchelo")


@dataclass
class Scores:
    pitch_f1: float
    strict_f1: float
    cello_pitch_f1: float | None
    cello_strict_f1: float | None
    bars_ref: int
    bars_out: int
    parts_ref: int
    parts_out: int
    keys_ok: bool
    times_ok: bool


def is_cello(name: str) -> bool:
    plain = name.lower().replace(".", " ").replace("+", " ")
    return any(word in CELLO_NAMES for word in plain.split()) or "cello" in plain


def cello_name(names: list[str]) -> str | None:
    hits = [n for n in names if is_cello(n)]
    return hits[0] if hits else None


def score(reference: Path, candidate: Path, single_part: bool = False) -> Scores:
    result = compare(reference, candidate)
    ref, cand = result.reference, result.candidate
    cello_p = cello_s = None
    ref_names = list(ref.by_part)
    want_name = cello_name(ref_names) or (ref_names[0] if len(ref_names) == 1 else None)
    if want_name:
        got_name = cello_name(list(cand.by_part))
        if not got_name and len(cand.by_part) == len(ref.by_part):
            got_name = list(cand.by_part)[ref_names.index(want_name)]
        if not got_name and len(cand.by_part) == 1:
            got_name = list(cand.by_part)[0]
        if got_name:
            want, got = ref.by_part[want_name], cand.by_part[got_name]
            pairs = align(want, got)
            pitch = strict = 0
            for i, j in pairs:
                if i is not None and j is not None:
                    strict += (want[i] & got[j]).total()
                    pitch += (_pitches(want[i]) & _pitches(got[j])).total()
            found, expected = sum(m.total() for m in got), sum(m.total() for m in want)
            cello_p, cello_s = PRF(pitch, found, expected).f1, PRF(strict, found, expected).f1
    return Scores(
        round(result.pitch.f1, 4), round(result.strict.f1, 4),
        None if cello_p is None else round(cello_p, 4), None if cello_s is None else round(cello_s, 4),
        len(ref.measures), len(cand.measures), ref.parts, cand.parts,
        ref.keys[:1] == cand.keys[:1], ref.times[:1] == cand.times[:1],
    )


def reference_is_single_part(reference: Path) -> bool:
    return load(reference).parts == 1
