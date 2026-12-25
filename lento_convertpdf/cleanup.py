"""Cleaning a poor scan before an engine reads it: turn sideways pages upright, make grey or uneven paper white, crop
the side margins so the music fills the page, sharpen a blurred one, and enlarge small print so the staff lines are far
enough apart for the engine.

The library's PDF is never changed: a cleaned copy is made in a scratch folder and read instead, and the quality
report says what was done. A PDF that needs none of it is read as it is (most born-digital PDFs).

Crooked pages are whitened and cropped but not straightened: homr follows each line's own slant, and turning a whole
page tilts the lines that were level (a copy from a thick book). homr also draws every page equally wide, so a page
without its side margins gets that much larger notes. Only the sides are cropped, never the top or bottom.

Enlarging works by drawing each page at more than the 300 dpi the engines use and saving it as a bigger page, so when
the engine draws it at 300 dpi it gets the extra pixels. Small born-digital print gains real detail that way; a
low-resolution scan gains only smoother edges, which still helps homr.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

READ_DPI = 300  # what the engines draw PDF pages at
TARGET_SPACING = 18.0  # staff lines this many pixels apart at READ_DPI reads well
SMALL_SPACING = 14.0  # enlarge when closer than this
MAX_ENLARGE = 2.0
CROOKED_FROM = 0.4  # degrees
FAINT_BELOW = 150  # contrast (paper minus ink) under this: stretched to black on white
GREY_PAPER = 215  # paper darker than this: whitened
WHITE_FROM = 0.92  # this share of the paper's own shade, or lighter, becomes white
BLURRY_FROM = 0.55  # scan_check's blur (0 sharp .. 1 smeared)
MAX_PAGES = 200
MAX_WIDTH = 4000  # pixels: a scan saved as a poster-sized page is drawn no larger (homr reads pages 1920 wide)
LOOK_WIDTH = 1200  # pixels across a page is drawn at to look at it
STROKE = 60  # a level stroke this long at LOOK_WIDTH is a staff line (or a dark scan edge, which is then kept)
MARGIN = 40  # kept beside the staves, at LOOK_WIDTH
LABEL_MARGIN = 130  # the same at the left when instrument names stand beside joined staves
MIN_CROP = 0.01  # leave a page alone when less of its width than this would go


@dataclass
class Plan:
    """What a PDF needs, worked out from a quick look at its pages."""

    enlarge: float = 1.0
    turn: dict[int, int] = field(default_factory=dict)  # page index -> degrees to turn it, anticlockwise (90 or 270)
    crop: dict[int, tuple[float, float]] = field(default_factory=dict)  # page index -> its music, left..right (0..1)
    music: set[int] = field(default_factory=set)  # page indexes with staves; the others are never whitened
    crooked: float = 0.0  # the most crooked page, in degrees
    whiten: bool = False
    sharpen: bool = False

    @property
    def needed(self) -> bool:
        return self.enlarge > 1.01 or bool(self.turn) or self.whiten or self.sharpen

    def describe(self) -> str:
        done = []
        if self.turn:
            pages = ", ".join(str(i + 1) for i in sorted(self.turn))
            done.append(f"turned sideways page{'s' if len(self.turn) > 1 else ''} {pages} upright")
        if self.whiten:
            done.append("made the paper white")
        if self.crop:
            done.append("cropped the margins")
        if self.sharpen:
            done.append("sharpened")
        if self.enlarge > 1.01:
            done.append(f"enlarged {self.enlarge:.1f}x for small print")
        return "cleaned before reading: " + ", ".join(done)


def _gray(page, dpi: float):
    import numpy as np

    arr = page.render(scale=dpi / 72, grayscale=True, fill_color=(255, 255, 255, 255)).to_numpy()
    return np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr, dtype=np.uint8)


def shadow(gray) -> float:
    """The paper's shade in the darker parts of the page: a shadow near the spine leaves the rest of it white."""
    import numpy as np

    blocks = [b for row in np.array_split(gray, 8) for b in np.array_split(row, 8, axis=1)]
    return float(np.percentile([np.percentile(b, 90) for b in blocks], 10))


def music_span(mask, systems=()) -> tuple[float, float] | None:
    """Where the staves begin and end across the page (0..1), with a little margin. None when the sides are hardly
    wider than that, or when too few staff lines show to go by. systems: the page's lines of music (split_detect), so
    that instrument names printed beside joined staves are kept."""
    import numpy as np

    h, w = mask.shape
    # three rows together, so a slightly slanting line is still one stroke
    on = mask.astype(bool)
    on[1:] |= mask[:-1].astype(bool)
    on[:-1] |= mask[1:].astype(bool)
    total = np.cumsum(np.pad(on, ((0, 0), (1, 0))), axis=1, dtype=np.int32)
    starts = np.nonzero(total[:, STROKE:] - total[:, :-STROKE] == STROKE)[1]
    if len(starts) < 100:
        return None
    left = float(np.percentile(starts, 0.2)) - MARGIN
    names = slice(max(0, int(left + MARGIN) - LABEL_MARGIN), max(0, int(left)))
    if any(s.staves > 1 and mask[int(s.top * h):int(s.bottom * h), names].mean() > 0.005
           for s in systems if names.stop > names.start):
        left = float(names.start)
    right = float(np.percentile(starts, 99.8)) + STROKE + MARGIN
    span = max(0.0, left / w), min(1.0, right / w)
    return span if span[1] - span[0] <= 1 - MIN_CROP else None


def plan(pdf_path: Path) -> Plan:
    """Looks at each page (drawn small, quickly) and decides what the PDF needs."""
    import numpy as np
    import pypdfium2 as pdfium

    from lento_library.scan_check import contrast_and_blur, page_layout, sideways, skew_degrees, turned
    from lento_library.split_detect import ink_mask

    out = Plan()
    spacings: list[float] = []
    side: dict[int, float] = {}
    faint = sharpen = 0
    doc = pdfium.PdfDocument(str(pdf_path))

    def draw(i: int, lying: bool = False):  # lying: a sideways page, LOOK_WIDTH across once it is turned
        page = doc[i]
        try:
            wide = page.get_size()[1 if lying else 0]
            return _gray(page, LOOK_WIDTH / wide * 72), wide / LOOK_WIDTH
        finally:
            page.close()

    def look(i: int, gray, layout, points: float) -> None:  # points: the size of one pixel of gray
        nonlocal faint, sharpen
        out.music.add(i)
        spaces = sorted(s.space for s in layout.systems)
        spacings.append(spaces[len(spaces) // 2] * gray.shape[0] * points * READ_DPI / 72)
        mask = ink_mask(gray)
        out.crooked = max(out.crooked, abs(skew_degrees(mask)))
        span = music_span(mask, layout.systems)
        if span:
            out.crop[i] = span
        contrast, blur, paper = contrast_and_blur(gray)
        faint += contrast < FAINT_BELOW or paper < GREY_PAPER or shadow(gray) < GREY_PAPER
        sharpen += blur > BLURRY_FROM

    try:
        for i in range(min(len(doc), MAX_PAGES)):
            gray, points = draw(i)
            layout = page_layout(gray)
            if layout.systems:
                look(i, gray, layout, points)
            else:
                way = sideways(gray)
                if way is not None:
                    side[i] = way
        turn = 90 if sum(side.values()) >= 0 else 270  # the pages of one PDF were scanned the same way round
        for i in side:
            out.turn[i] = turn
            gray, points = draw(i, lying=True)
            gray = turned(gray, turn)
            look(i, gray, page_layout(gray), points)
    finally:
        doc.close()
    music = len(out.music)
    if spacings:
        spacing = float(np.median(spacings))
        if spacing < SMALL_SPACING:
            out.enlarge = round(min(MAX_ENLARGE, TARGET_SPACING / max(1.0, spacing)), 2)
    out.sharpen = music > 0 and sharpen * 2 >= music
    out.whiten = music > 0 and (faint * 2 >= music or out.crooked >= CROOKED_FROM or out.sharpen or bool(out.turn))
    return out


def whiten(img):
    """Evens the paper out to white and the ink to black (PIL, greys). The paper's own shade is measured around each
    spot, so a shadow towards the spine or a yellowed edge goes too."""
    import numpy as np
    from PIL import Image, ImageFilter

    # the paper changes slowly: a small picture of it is enough, and quick
    small = img.resize((300, max(1, round(img.height * 300 / img.width))), Image.Resampling.BOX)
    paper = small.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.MedianFilter(9))
    a = np.asarray(img, dtype=np.float32) / np.maximum(np.asarray(paper.resize(img.size, Image.Resampling.BILINEAR)), 1)
    ink = min(float(np.percentile(a, 0.5)), 0.8)
    a = np.clip((a - ink) / (WHITE_FROM - ink) * 255, 0, 255)
    return Image.fromarray(a.astype(np.uint8))


def clean_page(img, i: int, p: Plan):
    """One page picture (PIL, greys) cleaned as the plan says."""
    from PIL import ImageFilter

    if i in p.turn:
        img = img.rotate(p.turn[i], expand=True)
    if i not in p.music:
        return img
    if i in p.crop:
        left, right = p.crop[i]
        img = img.crop((round(left * img.width), 0, round(right * img.width), img.height))
    if p.whiten:
        img = whiten(img)
    if p.sharpen:
        img = img.filter(ImageFilter.UnsharpMask(radius=2, percent=120, threshold=2))
    return img


def prepare(pdf_path: Path, work: Path, mode: str = "auto") -> tuple[Path, str | None]:
    """The PDF an engine should read: a cleaned copy in `work` when the pages need it (mode "auto"), else the PDF
    itself. Returns (path, what was done or None). Never fails a conversion: if cleaning goes wrong the original is
    read."""
    if mode != "auto" or pdf_path.suffix.lower() != ".pdf":
        return pdf_path, None
    try:
        p = plan(pdf_path)
        if not p.needed:
            return pdf_path, None
        return write_clean(pdf_path, work / pdf_path.name, p), p.describe()
    except Exception:
        return pdf_path, None


def write_clean(pdf_path: Path, dest: Path, p: Plan) -> Path:
    """Draws, cleans and saves one page at a time (a page at 600 dpi is tens of MB), then joins them."""
    import pypdf
    import pypdfium2 as pdfium
    from PIL import Image

    dpi = READ_DPI * p.enlarge
    dest.parent.mkdir(parents=True, exist_ok=True)
    parts: list[Path] = []
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        for i in range(len(doc)):
            page = doc[i]
            try:
                img = Image.fromarray(_gray(page, min(dpi, MAX_WIDTH * 72 / min(page.get_size()))))
            finally:
                page.close()
            img = clean_page(img, i, p)
            part = dest.with_name(f"{dest.stem}.page{i:04d}.pdf")
            # saved at 300 dpi: an enlarged page is a bigger page, which the engine draws with the extra pixels
            img.save(part, "PDF", resolution=READ_DPI)
            parts.append(part)
    finally:
        doc.close()
    writer = pypdf.PdfWriter()
    for part in parts:
        writer.append(str(part))
    with open(dest, "wb") as f:
        writer.write(f)
    for part in parts:
        part.unlink(missing_ok=True)
    return dest
