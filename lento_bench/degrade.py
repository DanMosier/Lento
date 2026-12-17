"""Scan-like copies of clean PDFs, so engines are also tested on pages that look like old IMSLP scans.

Each page is drawn at 200 dpi in grey, tilted by up to about 1 degree, blurred slightly, given paper grain and a
little speckle, and saved through JPEG. The random choices come from the piece's name, so every engine and every run
sees exactly the same pages, and each piece gets its own wear.
"""

from __future__ import annotations

import hashlib
import io
import time
from pathlib import Path

DPI = 200


def _rng(name: str):
    import numpy as np

    return np.random.default_rng(int(hashlib.sha256(name.encode("utf-8")).hexdigest()[:12], 16))


def degrade_page(image, rng):
    """One page image (PIL, grey) made to look scanned."""
    import numpy as np
    from PIL import Image, ImageFilter

    angle = float(rng.uniform(-1.0, 1.0))
    page = image.convert("L").rotate(angle, resample=Image.BICUBIC, expand=False, fillcolor=255)
    page = page.filter(ImageFilter.GaussianBlur(radius=float(rng.uniform(0.4, 0.9))))
    pixels = np.asarray(page, dtype=np.int32)  # 16 bits overflow when multiplied by the tone: black pages
    grain = rng.normal(0.0, 6.0, size=pixels.shape).astype(np.int16)
    tone = int(rng.integers(225, 246))  # paper is never quite white
    pixels = np.clip(pixels * tone // 255 + grain, 0, 255).astype(np.uint8)
    speck = rng.random(pixels.shape) < 0.0008
    pixels[speck] = 40
    page = Image.fromarray(pixels, mode="L")
    buffer = io.BytesIO()
    page.save(buffer, "JPEG", quality=int(rng.integers(55, 80)))
    buffer.seek(0)
    return Image.open(buffer).convert("L")


def degrade_pdf(source: Path, target: Path, seed: str = "") -> Path:
    """seed: what the random choices come from (the piece's name); the file's name if not given."""
    import pypdfium2 as pdfium

    rng = _rng(seed or source.name)
    doc = pdfium.PdfDocument(str(source))
    try:
        pages = [degrade_page(doc[i].render(scale=DPI / 72, grayscale=True).to_pil(), rng) for i in range(len(doc))]
    finally:
        doc.close()
    target.parent.mkdir(parents=True, exist_ok=True)
    stamp = time.gmtime(0)  # a fixed date, or the same pages would give a different file every second
    pages[0].save(target, "PDF", resolution=DPI, save_all=True, append_images=pages[1:], creationDate=stamp,
                  modDate=stamp)
    return target
