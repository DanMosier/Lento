"""A live look at the PDF converting now, for the app's Queue (Watch live): the page being read, drawn small, and,
for engines that read line by line (Legato), the bars read so far.

Everything goes in requests/_live/ and is overwritten as it goes, so it never grows:
- page.jpg: the page the engine is on, about 700 pixels wide (drawn by the watcher when the engine starts a page),
- bars.musicxml: the reading so far (written by Legato's bridge, lento_convertpdf/legato_bridge.py, through the
  LENTO_LIVE_XML environment variable; homr writes its MusicXML only at the end, so there are none for it),
- requests/_live.json: {"pdf", "page", "pages", "at", "image", "bars"} saying which is which.
"""

from __future__ import annotations

import datetime
import json
from pathlib import Path

from lento_library.library import REQUESTS, Library

LIVE = "_live"
STATE = "_live.json"
WIDTH = 700  # pixels: enough to see the page on a phone, small enough to sync in a moment
BARS = "bars.musicxml"


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def folder(lib: Library) -> Path:
    return lib.data / REQUESTS / LIVE


def bars_path(lib: Library) -> Path:
    return folder(lib) / BARS


def start(lib: Library, pdf: Path) -> None:
    """A new PDF starts: forget the last one's bars, so they never show under the wrong piece."""
    bars_path(lib).unlink(missing_ok=True)
    write_state(lib, {"pdf": pdf.name, "page": 0, "pages": 0})


def page(lib: Library, pdf: Path, number: int, pages: int) -> None:
    """The engine started page `number` of `pages`: draw it small for the app."""
    out = folder(lib) / "page.jpg"
    image = ""
    try:
        import pypdfium2 as pdfium

        doc = pdfium.PdfDocument(str(pdf))
        try:
            pg = doc[max(0, min(number, len(doc)) - 1)]
            w, _ = pg.get_size()
            img = pg.render(scale=WIDTH / w, grayscale=True, fill_color=(255, 255, 255, 255)).to_pil()
            pg.close()
        finally:
            doc.close()
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp")
        img.convert("L").save(tmp, "JPEG", quality=70)
        tmp.replace(out)
        image = f"{REQUESTS}/{LIVE}/page.jpg"
    except Exception:  # no pypdfium2, or an odd page: the app shows the page number alone
        pass
    write_state(lib, {"pdf": pdf.name, "page": number, "pages": pages, "image": image})


def write_state(lib: Library, state: dict) -> None:
    bars = bars_path(lib)
    try:
        state = {**state, "at": _now(), "bars": f"{REQUESTS}/{LIVE}/{BARS}" if bars.is_file() else ""}
        path = lib.data / REQUESTS / STATE
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state) + "\n", encoding="utf-8")
        tmp.replace(path)
    except OSError:
        pass


def clear(lib: Library) -> None:
    """Nothing converting: the app stops showing a live view."""
    write_state(lib, {"pdf": "", "page": 0, "pages": 0})
