"""One PDF that holds a full score (the piano with the cello line printed small above it) and, before or after it, the
cello part on pages of its own. Read in one go, the music comes out twice, one after the other, and the change of
layout often costs the small cello line. Here the two are told apart by their pages, read separately, and joined into
one score: the cello line from its own part, the piano from the full score, lined up bar by bar
(lento_library/join.py). The PDF in the library is never changed.

Only the plain cases are taken: all the score's pages together and all the part's pages together. Anything else (a part
inside the score, two pieces that each have a score and a part, one page shared by both) is read whole, as before, and
so is a PDF whose two halves turn out not to be the same music: nothing printed is ever left out without a word.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

from . import crop
from .quality import QualityReport, _ranges, check_score

SCORE_STAVES = 3  # a line of a cello and piano score has three staves (or more)
MAX_PAGES = 400
MAX_MISREAD = 0.2  # share of pages that may look like the wrong kind
MAX_UNMATCHED = 0.25  # more bars than this on one side only: the two are not the same music
PART_PAGES = "lento-part-pages"  # miscellaneous fields saved in the MusicXML: where each of the two is in the PDF
SCORE_PAGES = "lento-score-pages"
# findings the checks make again on the joined score, so they are not carried over from the two readings
_FOUND_AGAIN = ("empty", "too long", "too short", "notes too ", "key signature ", "unusual clef")


@dataclass(frozen=True)
class Halves:
    score: list[int]  # pages of the PDF, from 1
    part: list[int]


def page_staves(pdf: Path) -> list[int]:
    """The usual number of staves in a line of music on each page (0: no music seen)."""
    import pypdfium2 as pdfium

    out: list[int] = []
    doc = pdfium.PdfDocument(str(pdf))
    try:
        for i in range(min(len(doc), MAX_PAGES)):
            page = doc[i]
            try:
                out.append(_staves_on(page))
            finally:
                page.close()
    finally:
        doc.close()
    return out


def _staves_on(page) -> int:
    import numpy as np

    from lento_library.split_detect import _find_staves, analyze_page, ink_mask
    from lento_library.split_scan import WIDTH

    bitmap = page.render(scale=WIDTH / page.get_size()[0], grayscale=True, fill_color=(255, 255, 255, 255))
    arr = bitmap.to_numpy()
    gray = np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr, dtype=np.uint8)
    counts = sorted(s.staves for s in analyze_page(gray).systems)
    if not counts:
        return 0
    usual = counts[len(counts) >> 1]
    if usual == 1:
        # The line at the left end that joins a score's staves can be too faint to see. Its piano still shows: the
        # barlines run on from the right hand's staff to the left hand's.
        mask = ink_mask(gray)
        staves = _find_staves(mask)
        pianos = sum(_barlines_between(mask, a, b) for a, b in zip(staves, staves[1:]))
        if pianos * 5 >= len(staves):  # one in three in a cello and piano score, with room for some missed
            return SCORE_STAVES
    return usual


def _barlines_between(mask, upper, lower) -> bool:
    """Whether two or more vertical lines run all the way from one staff to the next."""
    y0, y1 = round(upper.bottom) + 1, round(lower.top)
    x0, x1 = round(max(upper.left, lower.left)), round(min(upper.right, lower.right))
    if y1 - y0 < 2 or x1 <= x0:
        return False
    band = mask[y0:y1, x0:x1]
    # a line leans a little on a crooked scan: two columns side by side count together
    full = (band[:, :-1] | band[:, 1:]).mean(axis=0) >= 0.95
    lines = int((full[1:] & ~full[:-1]).sum()) + int(full[0])
    return lines >= 2


def halves(staves: list[int]) -> Halves | None:
    """The score's pages and the part's, when the PDF is one after the other (staves: see page_staves)."""
    music = [(page, n) for page, n in enumerate(staves, start=1) if n]
    # two staves: the piano alone, in a score
    kinds = ["part" if n == 1 else "score" for _, n in music]
    change = _change(kinds)
    if change is None:
        return None
    kinds = [kinds[0]] * change + [kinds[-1]] * (len(kinds) - change)
    score = [(p, n) for (p, n), k in zip(music, kinds) if k == "score"]
    if sum(n >= SCORE_STAVES for _, n in score) * 2 <= len(score):
        return None  # mostly two staves: piano music or a duet, not a score the part belongs to
    return Halves([p for p, _ in score], [p for (p, _), k in zip(music, kinds) if k == "part"])


def _change(kinds: list[str]) -> int | None:
    """Where the one kind of page gives way to the other. A few pages may look like the wrong kind (a faint line at
    the left end of the staves joins nothing), but not next to the change or at either end, where they may be right, nor
    two in a row: that is another piece's part or score."""
    if not kinds or kinds[0] == kinds[-1]:
        return None
    first, last = kinds[0], kinds[-1]

    def odd(at: int) -> list[int]:
        return [i for i, k in enumerate(kinds) if k != (first if i < at else last)]

    at = min(range(1, len(kinds)), key=lambda i: len(odd(i)))
    wrong = odd(at)
    beside = {at - 2, at - 1, at, at + 1, 1, len(kinds) - 2}
    in_a_row = any(b - a == 1 for a, b in zip(wrong, wrong[1:]))
    return None if len(wrong) > MAX_MISREAD * len(kinds) or beside & set(wrong) or in_a_row else at


def find(pdf: Path) -> Halves | None:
    """What this PDF holds, or None: read it whole. Never fails a conversion."""
    if pdf.suffix.lower() != ".pdf":
        return None
    try:
        return halves(page_staves(pdf))
    except Exception:  # noqa: BLE001 - a PDF this can't look at is still worth reading
        return None


def write_pages(pdf: Path, pages: list[int], folder: Path) -> Path:
    """A copy of only these pages, under the PDF's own name (the engines look for the instrument in it)."""
    return crop.write_crop(pdf, folder / pdf.name, [crop.Slice(p, 0.0, 1.0) for p in pages])


class NotTheSameMusic(RuntimeError):
    """The two halves don't line up."""


@dataclass
class Reading:
    path: Path  # MusicXML
    report: QualityReport
    pages: list[int]  # of the PDF in the library


def join(part: Reading, score: Reading, out: Path, review_below: float) -> tuple[list[str], QualityReport]:
    """Joins the two readings into `out` and says how good the result is. Raises NotTheSameMusic when too few bars
    line up."""
    from lento_library import join as joiner

    joined = joiner.join(part.path, score.path, out, separated=True)
    alone = len(joined.added_to_part) + len(joined.added_to_score)
    if alone > max(2, MAX_UNMATCHED * joined.joined_bars):
        raise NotTheSameMusic(f"{alone} of {joined.joined_bars} bars are in only one of the two")
    if (part.report.left_out or score.report.left_out) and not joined.by_line:
        # what is left can have about as many bars as another piece's part: only the same notes say it belongs to it
        raise NotTheSameMusic("some of the music was left out of one of the two, and their notes can't be matched")
    _write_fields(out, {PART_PAGES: _ranges(part.pages, limit=MAX_PAGES), SCORE_PAGES: _ranges(score.pages, limit=MAX_PAGES)})

    report = check_score(out, None, review_below)
    for at in joined.added_to_part:
        _flag(report, at, "not in the separate part, so a bar of rest was put in")
    for at in joined.added_to_score:
        _flag(report, at, "not in the full score, so a bar of rest was put in")
    for half, places in ((part, joined.part_at), (score, joined.score_at)):
        for bar, reasons in half.report.suspicious.items():
            if bar in places:
                for reason in reasons:
                    if not reason.rsplit(": ", 1)[-1].startswith(_FOUND_AGAIN):
                        _flag(report, places[bar], reason)
    # a reading that was in doubt before joining still is
    report.estimate = min(report.estimate, part.report.estimate, score.report.estimate)
    report.level = min((r.level for r in (report, part.report, score.report)), key=("unreliable", "review", "good").index)
    if alone and report.level == "good":
        report.level = "review"
    confidences = [r.symbol_confidence for r in (part.report, score.report) if r.symbol_confidence is not None]
    report.symbol_confidence = min(confidences, default=None)

    note = (f"the separate part (page {_ranges(part.pages)}) and the full score (page {_ranges(score.pages)}) were read "
            f"on their own and joined: {joined.summary()}")
    report.problems.insert(0, note)
    for name, half in (("separate part", part), ("full score", score)):
        report.problems += [f"{name}: {crop.map_pages(p, half.pages)}" for p in half.report.problems]
    root = ET.parse(out).getroot()
    names = [(p.findtext("part-name") or "").strip() for p in root.findall("part-list/score-part")]
    return [n or f"Part {i}" for i, n in enumerate(names, start=1)], report


def _flag(report: QualityReport, bar: int, reason: str) -> None:
    reasons = report.suspicious.setdefault(bar, [])
    if reason not in reasons:
        reasons.append(reason)


def _write_fields(path: Path, fields: dict[str, str]) -> None:
    tree = ET.parse(path)
    root = tree.getroot()
    ident = root.find("identification")
    if ident is None:
        ident = ET.Element("identification")
        place = next((i for i, el in enumerate(root) if el.tag not in ("work", "movement-number", "movement-title")), 0)
        root.insert(place, ident)
    misc = ident.find("miscellaneous")
    if misc is None:
        misc = ET.SubElement(ident, "miscellaneous")
    for name, value in fields.items():
        ET.SubElement(misc, "miscellaneous-field", name=name).text = value
    tree.write(path, encoding="UTF-8", xml_declaration=True)
