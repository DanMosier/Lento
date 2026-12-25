"""Did the engine read every line of music on every page? homr sometimes drops a whole system (line of music)
without a word: the bars just aren't there, and nothing in the MusicXML looks wrong. So the page itself is looked at:
its staves are counted (the same staff finder as the PDF splitter, lento_library/split_detect.py) and compared with
the staves of the systems homr says it read on that page (its trace). A page where homr read fewer is flagged.
Staves rather than lines of music are counted, because where a piano's two staves join into one line is easy for
either side to judge differently, while a staff is a staff.
"""

from __future__ import annotations

from pathlib import Path

WIDTH = 1000  # pixels across each page is drawn at


def systems_on_pages(pdf_path: Path) -> list[list[int]]:
    """How many staves each system on each page of the PDF has (an empty list for a page without music)."""
    import numpy as np
    import pypdfium2 as pdfium

    from lento_library.split_detect import analyze_page

    counts: list[list[int]] = []
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        for i in range(len(doc)):
            page = doc[i]
            try:
                pw, _ = page.get_size()
                arr = page.render(scale=WIDTH / pw, grayscale=True, fill_color=(255, 255, 255, 255)).to_numpy()
                gray = np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr, dtype=np.uint8)
                counts.append([s.staves for s in analyze_page(gray).systems])
            finally:
                page.close()
    finally:
        doc.close()
    return counts


def staves_on_pages(pdf_path: Path) -> list[int]:
    """How many staves each page of the PDF shows (0 for a page without music)."""
    return [sum(systems) for systems in systems_on_pages(pdf_path)]


MIN_LONE = 3  # lines of music to go by before a piece counts as one line per system


def one_line_per_system(pdf_path: Path) -> bool:
    """Whether every line of music in the PDF stands alone: no two staves on any page are joined by a line at the
    left, as they would be in a duet, a piano score or a full score. homr can take a dark scan edge for that line and
    then plays two lines of a solo part at the same time. False when unsure."""
    if pdf_path.suffix.lower() != ".pdf":
        return False
    try:
        staves = [n for page in systems_on_pages(pdf_path) for n in page]
    except Exception:
        return False
    return len(staves) >= MIN_LONE and set(staves) == {1}


def missing_staves(page_staves: list[int], trace: dict | None, part_apart: bool = False) -> list[tuple[int, int, int]]:
    """(page, staves homr read, staves the page shows) for each page where homr read fewer than the page has.
    Pages are matched in order among the pages with music (homr leaves out pages with no staves). Nothing is said
    when the two can't be matched page for page. part_apart: one staff in each line of music may be missing, the
    instrument's own line, which is read from its separate part instead (score_and_part.py)."""
    pages = (trace or {}).get("pages") or []
    if not pages or trace.get("by_system") is not None:  # read system by system: its own checks cover lost staves
        return []
    music = [(n, c) for n, c in enumerate(page_staves, start=1) if c]
    read = [p.get("staves", sum(p.get("systems") or [])) for p in pages]
    spare = [len(p.get("systems") or []) if part_apart else 0 for p in pages]
    if len(read) == len(page_staves):  # homr had every page
        pairs = [(n, read[n - 1], c, spare[n - 1]) for n, c in music]
    elif len(read) == len(music):
        pairs = [(n, r, c, s) for (n, c), r, s in zip(music, read, spare)]
    else:
        return []
    return [(n, r, c) for n, r, c, s in pairs if r + s < c]


def describe(missing: list[tuple[int, int, int]]) -> str:
    parts = [f"page {n}: {r} of {c} staves" for n, r, c in missing[:5]]
    more = f" and {len(missing) - 5} more pages" if len(missing) > 5 else ""
    return f"homr read fewer staves than the page shows ({', '.join(parts)}{more}); a line of music may be missing"


def check(pdf_path: Path, trace: dict | None, part_apart: bool = False) -> str | None:
    """A problem to report, or None. Never fails a conversion: a page that won't draw just isn't checked."""
    if not trace or pdf_path.suffix.lower() != ".pdf":
        return None
    try:
        missing = missing_staves(staves_on_pages(pdf_path), trace, part_apart)
    except Exception:
        return None
    return describe(missing) if missing else None
