"""Page helpers for the benchmark: PDF pages to images, an image to a PDF, and several MusicXML pages joined into one.

Joining keeps the first page's parts and appends each later page's measures to the part in the same place (part 1
to part 1 and so on), numbering measures on. Engines that read page by page don't agree on part names from one page
to the next, so position is the only thing that lines up.
"""

from __future__ import annotations

import re
import shutil
import zipfile
from pathlib import Path

RENDER_DPI = 300


def natural_key(name: str) -> list:
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


def page_count(path: Path) -> int:
    if path.suffix.lower() != ".pdf":
        return 1
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(str(path))
    try:
        return len(doc)
    finally:
        doc.close()


def render(pdf: Path, folder: Path, dpi: int = RENDER_DPI) -> list[Path]:
    """Every page of the PDF as a grey PNG, page_0001.png and on."""
    import pypdfium2 as pdfium

    folder.mkdir(parents=True, exist_ok=True)
    doc = pdfium.PdfDocument(str(pdf))
    out: list[Path] = []
    try:
        for i in range(len(doc)):
            image = doc[i].render(scale=dpi / 72, grayscale=True).to_pil()
            path = folder / f"page_{i + 1:04d}.png"
            image.save(path)
            out.append(path)
    finally:
        doc.close()
    return out


def upright_copy(image: Path, folder: Path) -> Path:
    """A copy of the picture the right way up. Phones save photos sideways with a note to turn them (EXIF), which some
    engines ignore; and some write files beside their input, which must not land in the frozen benchmark."""
    from PIL import Image, ImageOps

    folder.mkdir(parents=True, exist_ok=True)
    target = folder / image.name
    with Image.open(image) as im:
        if im.getexif().get(0x0112, 1) == 1:
            shutil.copyfile(image, target)
        else:
            ImageOps.exif_transpose(im).save(target, quality=95)
    return target


def image_to_pdf(image: Path, pdf: Path) -> Path:
    from PIL import Image

    with Image.open(image) as im:
        im.convert("RGB").save(pdf, "PDF", resolution=RENDER_DPI)
    return pdf


def to_musicxml(source: Path, target: Path) -> Path:
    """Copy a MusicXML file to target as plain .musicxml (unzipping a compressed .mxl)."""
    if source.suffix.lower() == ".mxl":
        with zipfile.ZipFile(source) as z:
            names = [n for n in z.namelist() if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")]
            target.write_bytes(z.read(names[0]))
    elif source.resolve() != target.resolve():
        shutil.copyfile(source, target)
    return target


def join(page_files: list[Path], target: Path) -> Path:
    """One score from page-by-page MusicXML files, in the order given."""
    from music21 import converter, stream

    scores = []
    for path in page_files:
        try:
            parsed = converter.parse(str(path), forceSource=True)
        except Exception:  # noqa: BLE001 - an unreadable page is left out, the rest still count
            continue
        scores.append(parsed if isinstance(parsed, stream.Score) else stream.Score([parsed]))
    if not scores:
        raise ValueError("none of the pages could be read")
    joined = scores[0]
    parts = list(joined.parts)
    for later in scores[1:]:
        for index, part in enumerate(later.parts):
            if index >= len(parts):
                break
            number = len(parts[index].getElementsByClass(stream.Measure))
            for measure in part.getElementsByClass(stream.Measure):
                number += 1
                measure.number = number
                parts[index].append(measure)
    joined.write("musicxml", fp=str(target))
    return target
