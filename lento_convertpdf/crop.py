"""Reading only part of a PDF: the app's "Crop score area" (Import › Convert, Review) saves a small note beside the PDF,
<pdf stem>.crop.json, naming the parts of the pages to keep. The converter then reads a temporary copy holding only
those parts. The PDF in the library is never changed.

The note (written by app/src/split/crop-note.ts):

    {"format": "lento-crop", "version": 1, "status": "set", "at": "...", "pages": 12,
     "keep": [{"start": 3, "startY": 0.0, "end": 5, "endY": 0.42}, ...]}

Each kept span runs from `startY` of the way down page `start` to `endY` of the way down page `end` (pages from 1,
0 = the top of the page as you see it, 1 = the bottom). "status": "cleared" (or no note) reads the whole PDF.

A page is cut the way the app's splitter cuts one (app/src/split/crop.ts): its visible area (MediaBox and CropBox) is
made smaller, so the music stays sharp. Page numbers the converter reports about the copy are mapped back to the
original's (map_pages), so "homr was unsure about staves on page 2" names the page you see in the library's PDF.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

SUFFIX = ".crop.json"
MIN_SLICE = 0.01  # a part of a page thinner than this (a fraction of its height) is left out


@dataclass(frozen=True)
class Slice:
    page: int  # in the original PDF, from 1
    top: float  # 0..1 down the page as you see it
    bottom: float


def note_path(pdf: Path) -> Path:
    return pdf.with_name(f"{pdf.stem}{SUFFIX}")


def read_note(pdf: Path) -> dict | None:
    """The crop note beside this PDF, when one is set (else None: read the whole PDF)."""
    try:
        data = json.loads(note_path(pdf).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("status") != "set" or not isinstance(data.get("keep"), list):
        return None
    return data


def _num(v, default: float) -> float:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else default


def slices(note: dict, pages: int) -> list[Slice]:
    """The parts of pages to keep, in order, on pages that exist. Overlapping spans are kept once each."""
    out: list[Slice] = []
    for span in note.get("keep") or []:
        if not isinstance(span, dict):
            continue
        start, end = int(_num(span.get("start"), 0)), int(_num(span.get("end"), 0))
        y0 = min(1.0, max(0.0, _num(span.get("startY"), 0.0)))
        y1 = min(1.0, max(0.0, _num(span.get("endY"), 1.0)))
        start, end = max(1, start), min(pages, end)
        for p in range(start, end + 1):
            top = y0 if p == start else 0.0
            bottom = y1 if p == end else 1.0
            if bottom - top >= MIN_SLICE:
                out.append(Slice(p, round(top, 4), round(bottom, 4)))
    return out


def describe(sl: list[Slice], pages: int) -> str:
    """'pages 3-5 of 12 (from partway down page 3)', for the log and the quality report."""
    if not sl:
        return "nothing kept"
    nums = sorted({s.page for s in sl})
    from .quality import _ranges

    text = f"page{'s' if len(nums) > 1 else ''} {_ranges(nums)} of {pages}"
    partly = sorted({s.page for s in sl if s.top > 0 or s.bottom < 1})
    if partly:
        text += f" (part of page{'s' if len(partly) > 1 else ''} {_ranges(partly)})"
    return text


def cropped_box(box: tuple[float, float, float, float], rotate: int, top: float, bottom: float) -> list[float]:
    """The page's new box for the part you see between `top` and `bottom` (the same as crop.ts croppedBox)."""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    r = rotate % 360
    if r == 90:  # turned clockwise: the page's left edge is at the top
        return [x0 + top * w, y0, x0 + bottom * w, y1]
    if r == 180:
        return [x0, y0 + top * h, x1, y0 + bottom * h]
    if r == 270:
        return [x1 - bottom * w, y0, x1 - top * w, y1]
    return [x0, y1 - bottom * h, x1, y1 - top * h]


def write_crop(pdf: Path, dest: Path, sl: list[Slice]) -> Path:
    """A copy of the PDF with only these parts of pages, one page per part, in order."""
    import pypdf
    from pypdf.generic import RectangleObject

    from .pdf_splitter import open_pdf

    dest.parent.mkdir(parents=True, exist_ok=True)
    writer = pypdf.PdfWriter()
    reader = open_pdf(pdf)  # reads encrypted scores too
    for s in sl:
        # added afresh each time, so a page kept in two parts (skip a middle stretch) gets a page of its own per part
        writer.append(reader, pages=[s.page - 1], import_outline=False)
        page = writer.pages[-1]
        seen = page.cropbox  # the visible area: the CropBox, which defaults to the MediaBox
        box = (float(seen.left), float(seen.bottom), float(seen.right), float(seen.top))
        rect = RectangleObject(cropped_box(box, int(page.get("/Rotate", 0) or 0), s.top, s.bottom))
        page.mediabox = rect
        page.cropbox = rect
        for key in ("/TrimBox", "/BleedBox", "/ArtBox"):
            if key in page:
                del page[key]
    with open(dest, "wb") as f:
        writer.write(f)
    return dest


@dataclass
class Cropped:
    path: Path  # the PDF to read: the copy
    pages: list[int]  # the original page for each page of the copy (from 1)
    note: str  # what was kept, in words


def prepare(pdf: Path, work: Path) -> Cropped | None:
    """A cropped copy in `work` when a crop note is set beside the PDF, else None (read the PDF as it is).
    Raises when the note keeps nothing or the copy can't be made: reading the whole PDF instead would hand back a
    reading of music that was asked to be left out."""
    note = read_note(pdf)
    if note is None:
        return None
    from .pdf_splitter import open_pdf

    pages = len(open_pdf(pdf).pages)
    sl = slices(note, pages)
    if not sl:
        raise RuntimeError(f"the crop note ({note_path(pdf).name}) keeps nothing of this PDF's {pages} pages: change or clear it in the app")
    dest = write_crop(pdf, work / "cropped" / pdf.name, sl)
    return Cropped(dest, [s.page for s in sl], describe(sl, pages))


_PAGES_RE = re.compile(r"\b(pages?) (\d+(?:-\d+)?(?:, \d+(?:-\d+)?)*)")


def map_pages(text: str, pages: list[int]) -> str:
    """Page numbers in a sentence about the cropped copy, put back to the original PDF's ("page 1-2" -> "page 3-4")."""
    from .quality import _ranges

    def back(m: re.Match) -> str:
        nums: set[int] = set()
        for part in m.group(2).split(", "):
            a, _, b = part.partition("-")
            for n in range(int(a), int(b or a) + 1):
                nums.add(pages[n - 1] if 1 <= n <= len(pages) else n)
        return f"{m.group(1)} {_ranges(sorted(nums))}"

    return _PAGES_RE.sub(back, text)
