"""Finding where pieces start in a PDF of sheet music, from pictures of its pages: the PC's copy of the web app's
splitter suggestions (app/src/split/detect.ts), so the library scan (split_scan.py) recommends the same splits the
app's "Suggest splits" would mark. Keep the two in step: a change to the rules there belongs here too, and the tests in
tests/library/test_split_detect.py are the app's tests in app/test/split-detect.test.ts, drawn the same way.

It looks for what an engraver puts at the start of a piece: the lines of music (5-line staves), a first line that is
indented, a title block above a line, large text or a tempo word in the PDF's own text, and a final barline at the end
of the line before. Pages are measured one at a time (`analyze_page`), then the whole book at once (`suggest_cuts`).
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

import numpy as np


@dataclass
class TextBit:
    """A bit of the PDF's own text (none in a scan), as fractions of the page: y is the top of the text."""

    str: str
    x: float
    y: float
    size: float  # the text's height, as a fraction of the page's height


@dataclass
class System:
    top: float
    bottom: float
    left: float
    right: float
    staves: int
    space: float
    final_bar: bool


@dataclass
class Gap:
    top: float
    bottom: float
    cut: float
    header: float
    tall: float
    titles: list[tuple[str, float]]
    tempo: bool


@dataclass
class PageLayout:
    systems: list[System] = field(default_factory=list)
    gaps: list[Gap] = field(default_factory=list)
    ink: bool = False
    text_size: float = 0.0


@dataclass
class Suggestion:
    page: int
    y: float
    score: int
    why: str
    title: str | None = None


TEMPO = re.compile(
    r"^(allegr|andant|adagi|larg|lent|moderat|prest|vivac|grave|tempo\b|menuet|minuet|pr[ée]lud|allemand|courant|"
    r"sarabande|gigue|gavott|bourr|air\b|aria\b|rondo|scherz|th[eè]me|variat|sonat|[ée]tude|study|suite|no\.?\s*\d|"
    r"nr\.?\s*\d|op\.\s*\d|bwv|[ivx]+\.\s)",
    re.IGNORECASE,
)
LETTERS = re.compile(r"[^\W\d_]{2}")
STRIPS = 12


def jround(x: float) -> int:
    """JavaScript's Math.round (halves go up), so pixel positions match the app's."""
    return math.floor(x + 0.5)


def median(xs, fallback: float = 0):
    if not len(xs):
        return fallback
    s = sorted(xs)
    return s[len(s) >> 1]


def ink_mask(gray: np.ndarray) -> np.ndarray:
    """The dark pixels of a greyscale picture (0 = black, 255 = white), as 0/1. Grey-backed scans still work."""
    h, w = gray.shape
    hist = np.bincount(gray.ravel(), minlength=256)
    acc = np.cumsum(hist)
    paper = int(np.argmax(acc >= w * h * 0.9))
    limit = max(60, min(215, paper * 0.82))
    return (gray < limit).astype(np.uint8)


@dataclass
class _Staff:
    top: float
    bottom: float
    space: float
    left: float
    right: float
    lines: list[float]
    right_lines: list[float]


def _runs(on: np.ndarray) -> list[tuple[int, int]]:
    """[start, end) of each run of True."""
    d = np.diff(np.concatenate(([0], on.astype(np.int8), [0])))
    return list(zip(np.flatnonzero(d == 1).tolist(), np.flatnonzero(d == -1).tolist()))


def _find_staves(mask: np.ndarray) -> list[_Staff]:
    h, w = mask.shape
    sw = w // STRIPS
    max_thick = max(3, jround(w / 220))
    cands: list[tuple[int, float, float, float, list[float]]] = []  # strip, top, bottom, space, lines
    for s in range(STRIPS):
        x0 = s * sw
        counts = mask[:, x0:x0 + sw].sum(axis=1)
        lines = [(a + b - 1) / 2 for a, b in _runs(counts >= sw * 0.72) if b - a <= max_thick]
        i = 0
        while i + 4 < len(lines):
            g = [lines[i + k + 1] - lines[i + k] for k in range(4)]
            avg = sum(g) / 4
            if 3 <= avg <= h * 0.03 and all(abs(x - avg) <= max(1.5, avg * 0.25) for x in g):
                cands.append((s, lines[i], lines[i + 4], avg, lines[i:i + 5]))
                i += 5
            else:
                i += 1
    cands.sort(key=lambda c: c[1] + c[2])
    groups: list[list[tuple]] = []
    for c in cands:
        last = groups[-1][-1] if groups else None
        if last and abs((c[1] + c[2]) / 2 - (last[1] + last[2]) / 2) < 1.5 * c[3]:
            groups[-1].append(c)
        else:
            groups.append([c])
    staves = []
    for g in groups:
        if len({c[0] for c in g}) < 3:
            continue
        leftmost = min(g, key=lambda c: c[0])
        rightmost = max(g, key=lambda c: c[0])  # the first of the rightmost, as the app's reduce keeps
        rightmost = next(c for c in g if c[0] == rightmost[0])
        space = median([c[3] for c in g])
        staff = _Staff(median([c[1] for c in g]), median([c[2] for c in g]), space, leftmost[0] * sw,
                       (rightmost[0] + 1) * sw, leftmost[4], rightmost[4])
        staff.left = _edge(mask, leftmost[4], leftmost[0] * sw + sw, -1, staff.left, space)
        staff.right = _edge(mask, rightmost[4], rightmost[0] * sw, 1, staff.right, space)
        staves.append(staff)
    return staves


def _edge(mask: np.ndarray, lines: list[float], start: int, step: int, fallback: float, space: float) -> float:
    """Follows a staff's lines from x towards one side of the page, to where they stop."""
    h, w = mask.shape
    covered = np.zeros(w, dtype=np.int32)
    for ly in lines:
        y = jround(ly)
        a, b = max(0, y - 2), min(h, y + 3)
        if a < b:
            covered += mask[a:b].any(axis=0)
    last = fallback
    miss = 0
    limit = max(3, space * 0.6)
    x = min(w - 1, max(0, start))
    while 0 <= x < w:
        if covered[x] >= 4:
            last = x
            miss = 0
        else:
            miss += 1
            if miss > limit:
                break
        x += step
    return last


def _joined(mask: np.ndarray, a: _Staff, b: _Staff) -> bool:
    """Whether a vertical line at the left joins two staves into one system."""
    h, w = mask.shape
    if abs(a.left - b.left) > 2 * a.space:
        return False
    y0 = math.ceil(a.bottom) + 1
    y1 = math.floor(b.top) - 1
    if y1 <= y0:
        return True
    x_from = max(0, jround(min(a.left, b.left) - a.space * 0.6))
    x_to = min(w - 1, jround(max(a.left, b.left) + a.space * 1.5))
    band = mask[y0:y1 + 1]
    for x in range(x_from, x_to + 1):
        n = int((band[:, x] | band[:, min(w - 1, x + 1)]).sum())
        if n >= (y1 - y0 + 1) * 0.9:
            return True
    return False


def _ends_with_final_bar(mask: np.ndarray, s: _Staff) -> bool:
    """A thin-thick double barline at the right end of a staff (and not a repeat sign, which has dots before it)."""
    h, w = mask.shape
    y0, y1 = jround(s.top), jround(s.bottom)
    full = mask[y0:y1 + 1].sum(axis=0) >= (y1 - y0 + 1) * 0.9
    runs: list[tuple[int, int]] = []
    stop = max(0, jround(s.right - 3 * s.space))
    x = min(w - 1, jround(s.right + 2))
    while x >= stop:
        if full[x]:
            to = x
            while x - 1 >= stop and full[x - 1]:
                x -= 1
            runs.append((x, to))
        x -= 1
    if len(runs) < 2:
        return False
    thick, thin = runs[0], runs[1]
    thick_w = thick[1] - thick[0] + 1
    thin_w = thin[1] - thin[0] + 1
    if thick_w < max(2, s.space * 0.3) or thin_w >= thick_w or thick[0] - thin[1] > 2 * s.space:
        return False

    def dot(y_mid: float) -> bool:
        r = max(1, jround(s.space * 0.25))
        xa = max(0, jround(thin[0] - 1.2 * s.space))
        xb = math.ceil(thin[0] - 1)  # x < thin - 1
        ya, yb = max(0, jround(y_mid) - r), min(h, jround(y_mid) + r + 1)
        return xb > xa and int(mask[ya:yb, xa:xb].sum()) >= 2

    return not (dot(s.top + 1.5 * s.space) and dot(s.top + 2.5 * s.space))


def analyze_page(gray: np.ndarray, text: list[TextBit] | None = None) -> PageLayout:
    """Measures one page (a 2-D uint8 array of greys): its systems, the gaps above them, and the text in those gaps."""
    text = text or []
    h, w = gray.shape
    mask = ink_mask(gray)
    ink_count = int(mask.sum())
    text_size = median([t.size for t in text])
    ink = ink_count > w * h * 0.0005 or len(text) > 0
    staves = _find_staves(mask)
    if not staves:
        return PageLayout([], [], ink, text_size)
    groups: list[list[_Staff]] = [[staves[0]]]
    for st in staves[1:]:
        if _joined(mask, groups[-1][-1], st):
            groups[-1].append(st)
        else:
            groups.append([st])
    x0, x1 = jround(w * 0.04), jround(w * 0.96)
    row_ink = mask[:, x0:x1].sum(axis=1).astype(np.int64)
    systems, gaps = [], []
    for i, g in enumerate(groups):
        space = median([s.space for s in g])
        top, bottom = g[0].top, g[-1].bottom
        systems.append(System(top / h, bottom / h, min(s.left for s in g) / w, max(s.right for s in g) / w, len(g),
                              space / h, _ends_with_final_bar(mask, g[0])))
        prev_bottom = groups[i - 1][-1].bottom if i else 0
        gaps.append(_measure_gap(row_ink, prev_bottom, top, space, i == 0, h, text))
    return PageLayout(systems, gaps, ink, text_size)


def _measure_gap(row_ink: np.ndarray, frm: float, to: float, space: float, page_top: bool, h: int,
                 text: list[TextBit]) -> Gap:
    a = math.ceil(frm) + 1
    b = math.floor(to) - 1
    blocks: list[tuple[int, int]] = []
    close_up = max(1, space * 0.3)
    y = a
    while y <= b:
        if row_ink[y] < 2:
            y += 1
            continue
        start = end = y
        for k in range(y + 1, b + 1):
            if row_ink[k] >= 2:
                end = k
            elif k - end > close_up:
                break
        blocks.append((start, end))
        y = end + 1
    own = [(s, e) for s, e in blocks if not (not page_top and s - frm < 2.5 * space) and not (to - e < 3 * space)]
    header = sum(e - s + 1 for s, e in own) / space
    tall = max([(e - s + 1) / space for s, e in own], default=0)
    cut = 0.0
    if not page_top:
        limit = own[-1][0] if own else b
        best = (a, a)
        y = a
        while y <= limit:
            if row_ink[y] > 1:
                y += 1
                continue
            s = y
            while y <= limit and row_ink[y] <= 1:
                y += 1
            if y - s > best[1] - best[0]:
                best = (s, y)
        cut = (best[0] + best[1]) / 2 if best[1] > best[0] else (frm + to) / 2
    in_gap = [t for t in text if frm + (0 if page_top else space) < t.y * h < to and t.str.strip()]
    titles = sorted((t for t in in_gap if LETTERS.search(t.str)), key=lambda t: -t.size)[:3]
    return Gap(frm / h, to / h, cut / h, header, tall, [(t.str.strip(), t.size) for t in titles],
               any(TEMPO.search(t.str.strip()) for t in in_gap))


def suggest_cuts(layouts: list[PageLayout | None]) -> list[Suggestion]:
    """Where pieces start in the whole book: three or more points of the signs of a new piece makes a suggestion.
    Page layouts left out (None: couldn't be read) are skipped."""
    every = [s for l in layouts if l for s in l.systems]
    if not every:
        return []

    def left_for(n: int) -> float:
        return median([s.left for s in every if s.staves == n])

    def pct(xs: list[float], q: float) -> float:
        s = sorted(xs)
        return s[math.floor((len(s) - 1) * q)] if s else 0

    tops = [l.gaps[0] for l in layouts if l and l.gaps]
    top_header = pct([g.header for g in tops], 0.1)
    top_tall = pct([g.tall for g in tops], 0.1)
    between = [s.top - l.systems[i].bottom for l in layouts if l for i, s in enumerate(l.systems[1:])]
    gap = median(between, 0.05)
    text_size = median([l.text_size for l in layouts if l and l.text_size])

    out: list[Suggestion] = []
    before: System | None = None
    for p, l in enumerate(layouts):
        if not l:
            before = None
            continue
        staves = median([s.staves for s in l.systems])
        mates = [s for s in l.systems if s.staves >= staves]
        for i, sys in enumerate(l.systems):
            g = l.gaps[i]
            why: list[str] = []
            score = 0
            others = [s.left for s in mates if s is not sys]
            usual = median(others) if others else left_for(sys.staves)
            if sys.staves >= staves and sys.left - usual > 0.022:
                score += 2
                why.append("first line indented")
            header = 0
            if i == 0:
                extra = g.header - top_header
                if extra >= 1.5:
                    header = 2 if extra >= 3.5 or g.tall - top_tall >= 1 else 1
            elif sys.top - l.systems[i - 1].bottom > gap * 1.4 + sys.space and g.header >= 1:
                header = 2 if g.header >= 3 or g.tall >= 1.8 else 1
            if header:
                score += header
                why.append("title at the top" if i == 0 else "title between the lines")
            big = next((t for t in g.titles if text_size > 0 and t[1] >= text_size * 1.35), None)
            if big:
                score += 1
                if not header:
                    why.append("large text above")
            if g.tempo:
                score += 1
                why.append("tempo or movement name")
            if before and before.final_bar:
                score += 1
                why.append("final barline before it")
            before = sys
            if p == 0 and i == 0:
                continue
            if score >= 3:
                out.append(Suggestion(p + 1, 0 if i == 0 else g.cut, score, ", ".join(why), big[0] if big else None))
    for s in out:  # a page with no music (a title page) belongs to the piece that starts on the next page
        if s.y != 0 or s.page < 2:
            continue
        prev = layouts[s.page - 2]
        if prev and not prev.systems and prev.ink and not any(o.page == s.page - 1 for o in out):
            s.page -= 1
            s.why = f"{s.why}, title page before it"
    return out
