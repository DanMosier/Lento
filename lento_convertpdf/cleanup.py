"""Cleaning a poor scan before an engine reads it: straighten crooked pages, lift faint or grey ones to black on
white, sharpen a blurred one, and enlarge small print so the staff lines are far enough apart for the engine.

The library's PDF is never changed: a cleaned copy is made in a scratch folder and read instead, and the quality
report says what was done. A PDF that needs none of it is read as it is (most born-digital PDFs).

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
STRAIGHTEN_FROM = 0.4  # degrees
FAINT_BELOW = 150  # contrast (paper minus ink) under this: stretched to black on white
GREY_PAPER = 215  # paper darker than this: whitened
BLURRY_FROM = 0.55  # scan_check's blur (0 sharp .. 1 smeared)
MAX_PAGES = 200


@dataclass
class Plan:
    """What a PDF needs, worked out from a quick look at its pages."""

    enlarge: float = 1.0
    straighten: dict[int, float] = field(default_factory=dict)  # page index -> degrees to turn back
    levels: bool = False
    sharpen: bool = False

    @property
    def needed(self) -> bool:
        return self.enlarge > 1.01 or bool(self.straighten) or self.levels or self.sharpen

    def describe(self) -> str:
        done = []
        if self.straighten:
            worst = max(abs(a) for a in self.straighten.values())
            done.append(f"straightened {len(self.straighten)} page{'s' if len(self.straighten) > 1 else ''} (up to {worst:.1f} degrees)")
        if self.levels:
            done.append("made black on white")
        if self.sharpen:
            done.append("sharpened")
        if self.enlarge > 1.01:
            done.append(f"enlarged {self.enlarge:.1f}x for small print")
        return "cleaned before reading: " + ", ".join(done)


def _gray(page, dpi: float):
    import numpy as np

    arr = page.render(scale=dpi / 72, grayscale=True, fill_color=(255, 255, 255, 255)).to_numpy()
    return np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr, dtype=np.uint8)


def plan(pdf_path: Path) -> Plan:
    """Looks at each page (drawn small, quickly) and decides what the PDF needs."""
    import numpy as np
    import pypdfium2 as pdfium

    from lento_library.scan_check import contrast_and_blur, skew_degrees
    from lento_library.split_detect import analyze_page, ink_mask

    out = Plan()
    spacings: list[float] = []
    faint = sharpen = 0
    music = 0
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        for i in range(min(len(doc), MAX_PAGES)):
            page = doc[i]
            try:
                pw, ph = page.get_size()
                gray = _gray(page, 1200 / pw * 72)
                layout = analyze_page(gray)
                if not layout.systems:
                    continue
                music += 1
                spaces = sorted(s.space for s in layout.systems)
                spacings.append(spaces[len(spaces) // 2] * ph * READ_DPI / 72)
                angle = skew_degrees(ink_mask(gray))
                if abs(angle) >= STRAIGHTEN_FROM:
                    out.straighten[i] = angle
                contrast, blur, paper = contrast_and_blur(gray)
                faint += contrast < FAINT_BELOW or paper < GREY_PAPER
                sharpen += blur > BLURRY_FROM
            finally:
                page.close()
    finally:
        doc.close()
    if spacings:
        spacing = float(np.median(spacings))
        if spacing < SMALL_SPACING:
            out.enlarge = round(min(MAX_ENLARGE, TARGET_SPACING / max(1.0, spacing)), 2)
    out.levels = music > 0 and faint * 2 >= music
    out.sharpen = music > 0 and sharpen * 2 >= music
    return out


def clean_page(img, angle: float, levels: bool, sharpen: bool):
    """One page picture (PIL, greys) cleaned as the plan says."""
    import numpy as np
    from PIL import Image, ImageFilter

    if levels:
        a = np.asarray(img, dtype=np.float32)
        ink, paper = np.percentile(a, 0.5), np.percentile(a, 90)
        if paper - ink > 10:
            a = np.clip((a - ink) / (paper - ink) * 255, 0, 255)
            img = Image.fromarray(a.astype(np.uint8))
    if sharpen:
        img = img.filter(ImageFilter.UnsharpMask(radius=2, percent=120, threshold=2))
    if angle:
        # the measured slant is of the ink against the page; turning by it straightens the lines
        img = img.rotate(-angle, resample=Image.Resampling.BICUBIC, fillcolor=255)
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
                img = Image.fromarray(_gray(page, dpi))
            finally:
                page.close()
            img = clean_page(img, p.straighten.get(i, 0.0), p.levels, p.sharpen)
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
