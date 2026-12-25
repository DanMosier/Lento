"""Checking each library PDF before it is converted: how good is the scan, which instruments does it hold, and how
likely is it to convert well? The PC watcher does it on its own for every new or changed PDF (newest first), a little
at a time between its other work, so the answer is waiting in the app before anyone queues a conversion.

This is the "determine PDF quality" and "likelihood of a good conversion" part of the import flow:

    import PDF -> details and instruments -> scan quality -> split? -> splitter -> likely to convert well?

Split pieces are new PDFs, so they are checked too once the splitter saves them.

What it measures on each page with music (drawn 1200 pixels across, the PDF's own size known):
- born-digital or scanned, and for a scan the resolution it was scanned at;
- how far apart the staff lines are at the 300 dpi the OMR engines read at (small print is the commonest cause of a
  bad reading; Audiveris gives up below about 10 pixels);
- how crooked the page is;
- contrast (faint or grey scans) and blur (lines smeared into greys);
- how many staves each line of music has (a full score is harder to read than a part).

The results go to requests/_scan_check.json, and library.json carries each PDF's grade ("scan": good / check / poor),
a short reason ("scan_note"), the likelihood of a good conversion in percent ("likely") and the instruments its own
text names ("scan_instruments"), for Convert PDF's lists to show:

    {"format": "lento-scan-check", "version": 1, "rules": 1, "at": "...", "total": 2818, "checked": 340,
     "files": {"<piece_id>/<pdf name>": {"size": .., "mtime": .., "pages": 4, "music_pages": 4, "grade": "check",
               "likely": 72, "reasons": ["..."], "instruments": ["Cello", "Piano"], "staves": 3,
               "features": {...}, "error": "..."}}}

How "likely" is worked out: a few measurements (features) are weighed and added up, then squeezed into 0-100% (a
logistic curve). The weights start as sensible guesses (DEFAULT_WEIGHTS). `lento-library scan-check --calibrate`
fits them to this library's own history, comparing each converted PDF's features with what the converter later said
about its MusicXML (OK, or REVIEW / UNRELIABLE), and saves them to requests/_scan_weights.json, which later checks use.
"""

from __future__ import annotations

import datetime
import json
import math
import time
from pathlib import Path
from typing import Callable

import numpy as np

from lento_library import filelog
from lento_library.library import REQUESTS, Library
from lento_library.split_detect import PageLayout, TextBit, analyze_page, ink_mask

RESULTS = "_scan_check.json"
WEIGHTS = "_scan_weights.json"
WIDTH = 1200  # pixels across each page is drawn at
MAX_PAGES = 40  # pages looked at per PDF (a book is judged on its first 40)
RULES = 1  # raise when the measurements change, so every PDF is read again
READ_DPI = 300  # what homr and Audiveris draw PDF pages at

GOOD_FROM = 80  # likely >= this: good
POOR_BELOW = 50  # likely < this: poor
TINY_SPACING = 8.0  # staff lines closer than this (pixels at 300 dpi) can't be read: poor whatever else
SMALL_SPACING = 13.0  # closer than this: small print
CROOKED = 0.6  # degrees
VERY_CROOKED = 2.0
LOW_CONTRAST = 110  # paper minus ink, of 255
LOW_SCAN_DPI = 200

# feature -> weight; "bias" is where a clean digital part starts. Positive features help, negative ones hurt.
DEFAULT_WEIGHTS: dict[str, float] = {
    "bias": 3.2,
    "small_print": -3.0,  # 0 (lines 16+ px apart) .. 1 (8 px or less)
    "crooked": -2.0,  # 0 (straight) .. 1 (3 degrees or more)
    "faint": -2.5,  # 0 (good contrast) .. 1 (none)
    "blurry": -2.0,  # 0 (sharp) .. 1 (mostly greys)
    "scanned": -0.8,  # 1 for a scan
    "low_dpi": -1.5,  # 0 (300 dpi or more) .. 1 (100 dpi or less)
    "full_score": -1.2,  # 0 (1-2 staves a line) .. 1 (8 or more)
}


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def key(pdf: Path) -> str:
    """The PDF's name in the results: <piece_id>/<pdf name>, as Convert PDF's lists know it."""
    return f"{pdf.parent.name}/{pdf.name}"


def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if x < lo else hi if x > hi else x


# ---- measuring one page ----

def skew_degrees(mask: np.ndarray, limit: float = 4.0, step: float = 0.25) -> float:
    """How crooked the page is, in degrees: staff lines are long and straight, so the rows of ink line up best at the
    page's own angle. Each angle tried slants the rows by that much and scores how peaked they get."""
    ys, xs = np.nonzero(mask)
    if len(ys) < 200:
        return 0.0
    if len(ys) > 200_000:  # plenty to judge by
        pick = np.random.default_rng(0).choice(len(ys), 200_000, replace=False)
        ys, xs = ys[pick], xs[pick]
    h = mask.shape[0]
    xs = xs - mask.shape[1] / 2
    best, best_score = 0.0, -1.0
    for a in np.arange(-limit, limit + step / 2, step):
        rows = np.round(ys - xs * math.tan(math.radians(a))).astype(np.int64)
        rows = rows[(rows >= 0) & (rows < h)]
        score = float((np.bincount(rows, minlength=h).astype(np.float64) ** 2).sum())
        if score > best_score:
            best, best_score = float(a), score
    return best


CLEF_INK = 5.0 * 255  # a corner with less in it than a clef (a barline, a lone note) can't score as one
CLEFS = {  # 4 cells to a space between staff lines, from a space above the staff to a space below it
    "bass": """
............
............
............
............
.+####......
+#+++##..++.
#.+...##.##.
####..##....
####..##+...
.##+..##++#.
......##.##.
......##....
.....+#+....
.....##.....
....##......
...##.......
.##+........
+...........
............
............
............
............
............
............
""",
    "treble": """
.....+##+...
.....#+++...
....+#..#...
....++..#...
....++.##...
....+.+#+...
.....###....
....+##+....
...####.....
..####......
.###.+......
+##..+......
##+..###+...
#+..#####+..
#..##+#+##..
#..#+.+.+#..
#..#..+..#..
++..+.+..#..
.++...+.++..
...#+++#+...
....+++#....
.......+....
...+...+....
..###..+....
""",
    "C": """
##.+.###+...
##.+#..##+..
##.+##.+#+..
##.+...+##..
##.+...##+..
##.++####...
##.+##++....
##.##.......
##.#+.......
##.+#+......
##.++###+...
##.+...##+..
##.+...###..
##.++#.+#+..
##.+#+.##+..
##.+++###...
++...+++....
............
............
............
............
............
............
............
""",
}


def _shapes() -> list[np.ndarray]:
    """The clefs as arrays ready to be laid over the start of a staff: the C clef on both of its usual lines."""
    out = []
    for name, rows in CLEFS.items():
        cells = np.array([[{".": 0.0, "+": 0.5, "#": 1.0}[c] for c in row] for row in rows.split()], dtype=np.float32)
        for down in ((0, 4) if name == "C" else (0,)):  # tenor clef, and alto a line lower
            c = np.roll(cells, down, axis=0)
            c = c - c.mean(axis=1, keepdims=True)  # by rows, so that staff lines count for nothing
            out.append(c / np.sqrt((c * c).sum()))
    return out


def _clef(start: np.ndarray, shapes: list[np.ndarray]) -> float:
    """How much the start of a staff (24 rows of cells) looks like a clef: 1 exactly, 0 not at all."""
    best = 0.0
    padded = np.pad(start, ((1, 1), (0, 0)), mode="edge")
    for down in range(3):
        for x in range(start.shape[1] - 11):
            here = padded[down:down + 24, x:x + 12]
            here = here - here.mean(axis=1, keepdims=True)
            size = max(float(np.sqrt((here * here).sum())), CLEF_INK)
            best = max(best, *(float((here * s).sum()) / size for s in shapes))
    return best


def _clefs_at_left(gray: np.ndarray, layout: PageLayout) -> float:
    """Above 0 when the lines of music start with their clefs at the left, below 0 on a page standing on its head."""
    from PIL import Image

    mask = ink_mask(gray) * np.uint8(255)
    h, w = mask.shape
    shapes = _shapes()
    score = 0.0
    for s in layout.systems[:12]:
        space = s.space * h
        left, right, n = round(s.left * w), round(s.right * w), round(space * 7)
        for top in {round(s.top * h - space), round(s.bottom * h - 5 * space)}:  # its top staff and its bottom one
            end = round(top + 6 * space)
            if top < 0 or end > h or right - left < 2 * n:
                continue
            for sign, patch in ((1, mask[top:end, left:left + n]), (-1, np.rot90(mask[top:end, right - n:right], 2))):
                cells = Image.fromarray(np.ascontiguousarray(patch)).resize((28, 24), Image.Resampling.BOX)
                score += sign * _clef(np.asarray(cells, dtype=np.float32), shapes)
    return score


def page_layout(gray: np.ndarray, text: list[TextBit] | None = None) -> PageLayout:
    """The lines of music on a page. When none show and the page is crooked, they are looked for once it is level."""
    layout = analyze_page(gray, text or [])
    if layout.systems:
        return layout
    angle = skew_degrees(ink_mask(gray))
    if abs(angle) < 0.5:
        return layout
    from PIL import Image

    level = Image.fromarray(gray).rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor=255)
    found = analyze_page(np.ascontiguousarray(np.asarray(level)), text or [])
    return found if found.systems else layout


def turned(gray: np.ndarray, degrees: int) -> np.ndarray:
    """The page turned anticlockwise by 90 or 270 degrees."""
    return np.ascontiguousarray(np.rot90(gray, degrees // 90))


def sideways(gray: np.ndarray) -> float | None:
    """None for a page that stands upright or has no music. For a page lying on its side: above 0 when turning it 90
    degrees anticlockwise puts it right, below 0 when 270 does. One page can be misjudged, so add up all the sideways
    pages of a PDF. Only for a page on which no staff shows as it is."""
    side = turned(gray, 90)
    layout = page_layout(side)
    return _clefs_at_left(side, layout) if len(layout.systems) >= 2 else None


def contrast_and_blur(gray: np.ndarray) -> tuple[float, float, float]:
    """(contrast, blur, paper): paper's grey minus the ink's (0-255), how blurred the print is (0 sharp .. 1 smeared)
    and the paper's own grey. Blur is judged by the edges of the ink: on a sharp print the grey jumps from paper to
    ink within a pixel or two, on a blurred one it fades over many."""
    flat = gray.ravel()
    paper = float(np.percentile(flat, 90))
    ink = float(np.percentile(flat, 0.5))
    contrast = paper - ink
    if contrast < 20:
        return contrast, 1.0, paper
    g = gray.astype(np.int16)
    step = np.abs(g[2:, :] - g[:-2, :])  # over two pixels, so a page drawn smaller still counts as sharp
    steep = float(np.percentile(step, 99.7))
    return contrast, round(clamp(1 - steep / contrast), 3), paper


def scan_dpi(page) -> float | None:
    """For a scanned page (a picture covering most of it), the resolution it was scanned at; None if born-digital."""
    try:
        import pypdfium2.raw as raw

        pw, ph = page.get_size()
        best = None
        for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE], max_depth=3):
            bounds = getattr(obj, "get_bounds", None) or getattr(obj, "get_pos")
            left, bottom, right, top = bounds()
            area = max(0.0, right - left) * max(0.0, top - bottom)
            if area < 0.5 * pw * ph:
                continue
            size = getattr(obj, "get_px_size", None) or getattr(obj, "get_size")
            px_w, _ = size()
            dpi = px_w / max(1e-6, (right - left) / 72)
            best = dpi if best is None else max(best, dpi)
        return best
    except Exception:
        return None


def page_text(page) -> list[TextBit]:
    pw, ph = page.get_size()
    out: list[TextBit] = []
    try:
        tp = page.get_textpage()
        try:
            for i in range(tp.count_rects()):
                left, bottom, right, top = tp.get_rect(i)
                s = tp.get_text_bounded(left, bottom, right, top)
                if s.strip():
                    out.append(TextBit(s, left / pw, (ph - top) / ph, max(0.0, top - bottom) / ph))
        finally:
            tp.close()
    except Exception:
        pass
    return out


def measure_page(gray: np.ndarray, page_h_pt: float, dpi: float | None, text: list[TextBit] | None = None) -> dict:
    """What one page (drawn in greys, `page_h_pt` points tall) shows. dpi: the scan's resolution, None if
    born-digital. `music` False when it has no staves (a title page, a blank page)."""
    layout: PageLayout = page_layout(gray, text)
    out: dict = {"music": bool(layout.systems)}
    if not layout.systems:
        if sideways(gray) is not None:  # the converter turns it upright first, so it is judged that way
            wide = page_h_pt * gray.shape[1] / gray.shape[0]
            return {**measure_page(turned(gray, 90), wide, dpi), "sideways": True}
        return out
    spaces = sorted(s.space for s in layout.systems)
    space_pt = spaces[len(spaces) // 2] * page_h_pt
    read_dpi = min(READ_DPI, dpi) if dpi else READ_DPI  # a scan holds no more detail than it was scanned with
    contrast, blur, paper = contrast_and_blur(gray)
    out.update(
        spacing=round(space_pt * read_dpi / 72, 1),
        skew=round(abs(skew_degrees(ink_mask(gray))), 2),
        contrast=round(contrast, 1),
        blur=round(blur, 3),
        paper=round(paper, 1),
        staves=int(np.median([s.staves for s in layout.systems])),
        systems=len(layout.systems),
    )
    return out


# ---- the whole PDF ----

def features(pages: list[dict], dpi: float | None) -> dict[str, float]:
    """The PDF's features for the likelihood (0 = no trouble, 1 = the worst), from its pages with music. A typical
    page counts (the median), not the single worst, so one smudged page doesn't sink a long part."""
    music = [p for p in pages if p.get("music")]
    if not music:
        return {}

    def med(k: str) -> float:
        return float(np.median([p[k] for p in music]))

    return {
        "small_print": round(clamp((16 - med("spacing")) / 8), 3),
        "crooked": round(clamp(med("skew") / 3), 3),
        "faint": round(clamp((160 - med("contrast")) / 120), 3),
        "blurry": round(clamp((med("blur") - 0.45) / 0.4), 3),
        "scanned": 1.0 if dpi else 0.0,
        "low_dpi": round(clamp((300 - dpi) / 200), 3) if dpi else 0.0,
        "full_score": round(clamp((med("staves") - 2) / 6), 3),
    }


def likelihood(feats: dict[str, float], weights: dict[str, float] | None = None) -> int:
    """Chance of a good conversion, 0-100 (a logistic curve over the weighed features)."""
    w = weights or DEFAULT_WEIGHTS
    z = w.get("bias", 0.0) + sum(w.get(k, 0.0) * v for k, v in feats.items())
    return int(round(100 / (1 + math.exp(-z))))


def _pages_text(nums: list[int]) -> str:
    return ("page " if len(nums) == 1 else "pages ") + ", ".join(map(str, nums[:6])) + (" and more" if len(nums) > 6 else "")


def reasons_for(pages: list[dict], dpi: float | None) -> tuple[list[str], bool]:
    """Plain reasons for the grade, worst first, and whether one of them alone makes the PDF poor."""
    music = [(i, p) for i, p in enumerate(pages, start=1) if p.get("music")]
    if not music:
        return ["no staves found on any page (not sheet music, or too faint to see)"], True
    out: list[str] = []
    hard = False
    tiny = [i for i, p in music if p["spacing"] < TINY_SPACING]
    small = [i for i, p in music if TINY_SPACING <= p["spacing"] < SMALL_SPACING]
    spacing = float(np.median([p["spacing"] for _, p in music]))
    if tiny:
        out.append(f"print too small to read on {_pages_text(tiny)} (staff lines {min(pages[i - 1]['spacing'] for i in tiny):.0f} px apart; "
                   + ("rescan at 400 dpi or more)" if dpi else "an engine needs about 10)"))
        hard = len(tiny) * 2 > len(music)
    if small:
        out.append(f"small print on {_pages_text(small)} (staff lines {spacing:.0f} px apart)")
    if dpi and dpi < LOW_SCAN_DPI:
        out.append(f"scanned at only {dpi:.0f} dpi (300 is best)")
    bent = [i for i, p in music if p["skew"] >= CROOKED]
    if bent:
        worst = max(pages[i - 1]["skew"] for i in bent)
        out.append(f"crooked scan on {_pages_text(bent)} ({worst:.1f} degrees)" + (": scan it again straighter if you can" if worst >= VERY_CROOKED else ""))
    faint = [i for i, p in music if p["contrast"] < LOW_CONTRAST]
    if faint:
        out.append(f"faint or grey on {_pages_text(faint)}")
    blurry = [i for i, p in music if p["blur"] > 0.6]
    if blurry:
        out.append(f"blurry on {_pages_text(blurry)}")
    staves = int(np.median([p["staves"] for _, p in music]))
    if staves >= 4:
        out.append(f"full score with {staves} staves a line (harder to read than a part)")
    side = [i for i, p in music if p.get("sideways")]
    if side:
        out.append(f"{_pages_text(side)} {'lies' if len(side) == 1 else 'lie'} sideways and will be turned upright")
    empty = [i for i, p in enumerate(pages, start=1) if not p.get("music")]
    if empty and len(empty) < len(pages):
        out.append(f"{_pages_text(empty)} {'has' if len(empty) == 1 else 'have'} no music and will be left out")
    return out, hard


def grade_of(likely: int, hard: bool) -> str:
    if hard or likely < POOR_BELOW:
        return "poor"
    return "good" if likely >= GOOD_FROM else "check"


def instruments_in(texts: list[list[TextBit]], piece_name: str = "") -> list[str]:
    """Instruments the PDF's own words name (part labels beside the staves, a title like "Violoncello"), in the
    order first seen. Scans have no words, so only the PDF's name can say there."""
    from lento_convertpdf.instruments import instrument_in_title, parse_name

    found: list[str] = []
    for n, bits in enumerate(texts):
        for b in bits:
            words = b.str.strip()
            # part labels sit left of the staves; a part's title ("Violoncello") at the top of the first page
            if not words or len(words) > 30 or len(words.split()) > 4 or not (b.x < 0.18 or (n == 0 and b.y < 0.2)):
                continue
            try:
                name = parse_name(words)
            except Exception:
                name = None
            family = getattr(name, "family", None) if name else None
            if family and family not in ("voice", "soprano", "alto", "tenor", "baritone"):
                label = family.capitalize()
                if label not in found:
                    found.append(label)
    if not found and piece_name:
        guess = instrument_in_title(piece_name.replace("-", " ").replace("_", " "))
        if guess:
            found.append(guess.capitalize())
    return found


def check_pdf(path: Path, stop: Callable[[], bool] = lambda: False, weights: dict[str, float] | None = None) -> dict | None:
    """Reads a PDF's pages and grades it. None if stopped partway (nothing is kept)."""
    import pypdfium2 as pdfium

    start = time.monotonic()
    try:
        doc = pdfium.PdfDocument(str(path))
    except Exception as e:
        return {"pages": 0, "grade": "poor", "likely": 0, "reasons": [f"couldn't open it ({e})"], "error": str(e)[:200]}
    pages: list[dict] = []
    texts: list[list[TextBit]] = []
    dpis: list[float] = []
    try:
        n = len(doc)
        for i in range(min(n, MAX_PAGES)):
            if stop():
                return None
            try:
                page = doc[i]
                try:
                    pw, ph = page.get_size()
                    bitmap = page.render(scale=WIDTH / pw, grayscale=True, fill_color=(255, 255, 255, 255))
                    arr = bitmap.to_numpy()
                    gray = np.ascontiguousarray(arr[..., 0] if arr.ndim == 3 else arr, dtype=np.uint8)
                    dpi = scan_dpi(page)
                    if dpi:
                        dpis.append(dpi)
                    text = page_text(page) if i < 3 else []
                    texts.append(text)
                    pages.append(measure_page(gray, ph, dpi, text))
                finally:
                    page.close()
            except Exception:
                pages.append({"music": False, "error": True})
    finally:
        doc.close()
    dpi = float(np.median(dpis)) if dpis and len(dpis) * 2 >= len(pages) else None
    feats = features(pages, dpi)
    likely = likelihood(feats, weights) if feats else 0
    reasons, hard = reasons_for(pages, dpi)
    music = [p for p in pages if p.get("music")]
    out: dict = {
        "pages": n,
        "music_pages": len(music),
        "grade": grade_of(likely, hard),
        "likely": likely,
        "reasons": reasons,
        "scanned": bool(dpi),
        "hard": hard,
        "seconds": round(time.monotonic() - start, 2),
    }
    if dpi:
        out["dpi"] = round(dpi)
    if music:
        out["staves"] = int(np.median([p["staves"] for p in music]))
        out["spacing"] = round(float(np.median([p["spacing"] for p in music])), 1)
    out["features"] = feats
    found = instruments_in(texts, path.parent.name)
    if found:
        out["instruments"] = found
    return out


def note_for(entry: dict) -> str:
    """The one line the app shows for a checked PDF."""
    reasons = entry.get("reasons") or []
    if entry.get("grade") == "good" and not reasons:
        return f"clean {'scan' if entry.get('scanned') else 'PDF'}, {entry.get('likely', 0)}% likely to convert well"
    head = f"{entry.get('likely', 0)}% likely to convert well"
    return head + (": " + "; ".join(reasons[:3]) if reasons else "")


# ---- the results file ----

def read_results(lib: Library) -> dict:
    try:
        data = json.loads((lib.data / REQUESTS / RESULTS).read_text(encoding="utf-8"))
        if data.get("format") == "lento-scan-check" and isinstance(data.get("files"), dict):
            if data.get("rules") != RULES:
                data["files"] = {}
            return data
    except (OSError, ValueError, AttributeError):
        pass
    return {"format": "lento-scan-check", "version": 1, "files": {}}


def write_results(lib: Library, data: dict, pdfs: list[Path] | None = None) -> None:
    files = data["files"]
    if pdfs is not None:
        names = {key(p) for p in pdfs}
        for k in [k for k in files if k not in names]:
            del files[k]
        data["total"] = len(pdfs)
    counts = {g: sum(1 for e in files.values() if e.get("grade") == g) for g in ("good", "check", "poor")}
    data.update(rules=RULES, at=_now(), checked=len(files), grades=counts)
    path = lib.data / REQUESTS / RESULTS
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(path)
    filelog.wrote(path, "scan grades for the app's PDF review")


def read_weights(lib: Library) -> dict[str, float] | None:
    try:
        data = json.loads((lib.data / REQUESTS / WEIGHTS).read_text(encoding="utf-8"))
        w = data.get("weights")
        if isinstance(w, dict) and all(isinstance(v, (int, float)) for v in w.values()):
            return {k: float(v) for k, v in w.items()}
    except (OSError, ValueError, AttributeError):
        pass
    return None


def library_pdfs(lib: Library) -> list[Path]:
    """Every library PDF except those made from their MusicXML (make_pdfs.py): those aren't scans."""
    from lento_library.library import is_rendered

    return [p for folder in lib.folders() for p in sorted(folder.iterdir())
            if p.is_file() and p.suffix.lower() == ".pdf" and not is_rendered(p)]


def _stamp(p: Path) -> tuple[int, int]:
    st = p.stat()
    return st.st_size, int(st.st_mtime)


def to_check(data: dict, pdfs: list[Path]) -> list[Path]:
    """PDFs not checked yet, or changed since, newest first (a fresh download or split is what you'll look at next)."""
    out: list[tuple[float, Path]] = []
    for p in pdfs:
        e = data["files"].get(key(p))
        try:
            st = p.stat()
            if not e or (e.get("size"), e.get("mtime")) != (st.st_size, int(st.st_mtime)):
                out.append((st.st_mtime, p))
        except OSError:
            continue
    return [p for _, p in sorted(out, key=lambda t: -t[0])]


def left_to_check(lib: Library) -> int:
    return len(to_check(read_results(lib), library_pdfs(lib)))


def scan(lib: Library, budget_s: float = 20.0, stop: Callable[[], bool] = lambda: False,
         on_file: Callable[[Path, dict], None] | None = None) -> dict:
    """Checks library PDFs not checked yet until budget_s seconds have passed (one PDF always finishes unless `stop`
    says so). Returns {"checked": n this time, "poor": n of them graded poor, "left": n}."""
    data = read_results(lib)
    pdfs = library_pdfs(lib)
    todo = to_check(data, pdfs)
    weights = read_weights(lib)
    end = time.monotonic() + budget_s
    checked = poor = 0
    for p in todo:
        if stop() or (checked and time.monotonic() >= end):
            break
        try:
            size, mtime = _stamp(p)
        except OSError:
            continue
        res = check_pdf(p, stop, weights)
        if res is None:
            break
        entry = {"size": size, "mtime": mtime, **res}
        data["files"][key(p)] = entry
        checked += 1
        poor += entry.get("grade") == "poor"
        if on_file:
            on_file(p, entry)
    if checked or len(data["files"]) != len(pdfs) or data.get("total") != len(pdfs):
        write_results(lib, data, pdfs)
    return {"checked": checked, "poor": poor, "left": len(todo) - checked}


# ---- fitting the weights to this library's history ----

def history(lib: Library) -> list[tuple[dict[str, float], int]]:
    """(features, 1 if its MusicXML came out OK else 0) for every checked PDF that has been converted. A MuseScore
    export doesn't count: it wasn't read by an engine."""
    from lento_library.library import quality_info

    data = read_results(lib)
    out = []
    for folder in lib.folders():
        musescore = {p.stem for p in folder.iterdir() if p.suffix.lower() in (".mscz", ".mscx")}
        for pdf in folder.glob("*.pdf"):
            e = data["files"].get(key(pdf))
            if not e or not e.get("features") or pdf.stem in musescore:
                continue
            if not any((folder / f"{pdf.stem}{ext}").is_file() for ext in (".musicxml", ".mxl", ".xml")):
                continue
            level, _ = quality_info(folder / f"{pdf.stem}.quality.json")
            out.append((e["features"], 0 if level in ("REVIEW", "UNRELIABLE") else 1))
    return out


def fit(samples: list[tuple[dict[str, float], int]], start: dict[str, float] | None = None,
        steps: int = 3000, rate: float = 0.3, pull: float = 0.05) -> dict[str, float]:
    """Logistic regression by gradient descent, pulled gently towards the starting weights so a small or lopsided
    history can't send them anywhere silly."""
    start = dict(start or DEFAULT_WEIGHTS)
    names = [k for k in start if k != "bias"]
    x = np.array([[s.get(k, 0.0) for k in names] for s, _ in samples], dtype=np.float64)
    y = np.array([lab for _, lab in samples], dtype=np.float64)
    w0 = np.array([start[k] for k in names])
    w, b = w0.copy(), start["bias"]
    for _ in range(steps):
        p = 1 / (1 + np.exp(-(x @ w + b)))
        g = p - y
        w -= rate * (x.T @ g / len(y) + pull * (w - w0))
        b -= rate * (g.mean() + pull * (b - start["bias"]))
    return {"bias": round(float(b), 3), **{k: round(float(v), 3) for k, v in zip(names, w)}}


def calibrate(lib: Library) -> dict:
    """Fits the weights to the library's converted PDFs and saves them, if there are enough of each kind. Returns a
    summary: how many PDFs, and how often the grade matched what the converter later said, before and after."""
    samples = history(lib)
    good = sum(lab for _, lab in samples)
    bad = len(samples) - good
    summary: dict = {"samples": len(samples), "came_out_ok": good, "flagged": bad}

    def agree(w: dict[str, float]) -> float:
        hits = sum((likelihood(f, w) >= POOR_BELOW) == bool(lab) for f, lab in samples)
        return round(hits / len(samples), 3) if samples else 0.0

    old = read_weights(lib) or DEFAULT_WEIGHTS
    summary["matched_before"] = agree(old)
    if good < 10 or bad < 5:
        summary["saved"] = False
        summary["why"] = "too few converted PDFs to learn from yet (need 10 that came out OK and 5 that were flagged)"
        return summary
    w = fit(samples, old)
    summary.update(weights=w, matched_after=agree(w), saved=True)
    path = lib.data / REQUESTS / WEIGHTS
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"at": _now(), **summary}, indent=1) + "\n", encoding="utf-8")
    data = read_results(lib)  # grades change with the weights: work them out again from the saved features
    for e in data["files"].values():
        if e.get("features"):
            e["likely"] = likelihood(e["features"], w)
            e["grade"] = grade_of(e["likely"], bool(e.get("hard")))
    write_results(lib, data)
    return summary
