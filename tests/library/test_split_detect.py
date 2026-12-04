"""The PC's copy of the splitter's suggestions (lento_library/split_detect.py), on pages drawn pixel by pixel exactly as
app/test/split-detect.test.ts draws them, with the same expectations, so the two stay in step."""

from __future__ import annotations

import numpy as np

from lento_library.split_detect import TextBit, analyze_page, suggest_cuts

W, H = 800, 1040


def page(lines: list[dict], skew: float = 0) -> np.ndarray:
    """A page of sheet music: lines of music at these heights, some indented, a title above some, and so on."""
    g = np.full((H, W), 255, dtype=np.uint8)

    def rect(x0: int, y0: int, x1: int, y1: int) -> None:
        for y in range(y0, y1):
            for x in range(x0, x1):
                yy = int(np.floor(y + (x - W / 2) * skew + 0.5))
                if 0 <= x < W and 0 <= yy < H:
                    g[yy, x] = 20

    for line in lines:
        x0 = 110 if line.get("indent") else 50
        staves = line.get("staves", 1)
        for s in range(staves):
            top = line["y"] + s * 70
            for k in range(5):
                rect(x0, top + k * 8, 750, top + k * 8 + 1)
            for n in range(14):
                rect(x0 + 30 + n * 42, top + ((n * 5) % 7) * 4, x0 + 38 + n * 42, top + ((n * 5) % 7) * 4 + 6)
            if line.get("final"):
                rect(738, top, 739, top + 33)
                rect(743, top, 749, top + 33)
        if staves > 1:
            rect(x0, line["y"], x0 + 2, line["y"] + (staves - 1) * 70 + 33)
        if line.get("title"):
            rect(300, line["y"] - 70, 500, line["y"] - 46)
    return g


def flat(ys: list[int], extra: dict[int, dict] | None = None) -> list[dict]:
    extra = extra or {}
    return [{"y": y, **extra.get(i, {})} for i, y in enumerate(ys)]


def test_finds_each_line_where_it_starts_and_a_final_barline() -> None:
    l = analyze_page(page(flat([100, 200, 300], {1: {"final": True}, 2: {"indent": True}})))
    assert len(l.systems) == 3
    assert abs(l.systems[0].top - 100 / H) < 0.005
    assert abs(l.systems[0].bottom - 132 / H) < 0.005
    assert abs(l.systems[0].left - 50 / W) < 0.005
    assert abs(l.systems[2].left - 110 / W) < 0.005
    assert [s.final_bar for s in l.systems] == [False, True, False]


def test_copes_with_a_crooked_scan() -> None:
    assert len(analyze_page(page(flat([100, 220, 340, 460]), 0.006)).systems) == 4


def test_joins_staves_tied_by_a_barline() -> None:
    l = analyze_page(page([{"y": 80, "staves": 3}, {"y": 360, "staves": 3}]))
    assert [s.staves for s in l.systems] == [3, 3]


def test_cut_goes_in_the_clear_space_above_a_title() -> None:
    l = analyze_page(page(flat([100, 200, 450], {2: {"title": True}})))
    gap = l.gaps[2]
    assert gap.header > 1
    assert 232 < gap.cut * H < 380


def test_title_page_from_empty_page() -> None:
    g = np.full((H, W), 255, dtype=np.uint8)
    assert (analyze_page(g).systems, analyze_page(g).ink) == ([], False)
    g[300:360, 200:600] = 0
    assert (analyze_page(g).systems, analyze_page(g).ink) == ([], True)


def book() -> list:
    return [
        analyze_page(page(flat([180, 290, 400, 510, 620, 730, 840], {0: {"indent": True, "title": True}}))),
        analyze_page(page(flat([60, 170, 280, 520, 630, 740, 850], {2: {"final": True}, 3: {"indent": True, "title": True}}))),
        analyze_page(page(flat([60, 170, 280, 390, 500, 610, 720, 830], {7: {"final": True}}))),
        analyze_page(page(flat([180, 290, 400, 510, 620, 730, 840], {0: {"indent": True, "title": True}}))),
        analyze_page(page(flat([60, 170, 280, 390, 500, 610, 720, 830]))),
    ]


def test_finds_new_pieces_inside_and_at_the_top_of_a_page() -> None:
    found = suggest_cuts(book())
    assert [(f.page, 0 if f.y == 0 else "mid") for f in found] == [(2, "mid"), (4, 0)]
    assert "first line indented" in found[0].why
    assert "final barline before it" in found[0].why
    assert 312 < found[0].y * H < 450


def test_an_indented_line_or_a_title_alone_is_not_enough() -> None:
    pages = book()
    pages[4] = analyze_page(page(flat([60, 170, 280, 390, 500], {3: {"indent": True}})))
    assert [f.page for f in suggest_cuts(pages)] == [2, 4]


def test_starts_a_piece_on_the_title_page_before_its_music() -> None:
    g = np.full((H, W), 255, dtype=np.uint8)
    g[300:360, 200:600] = 0
    pages = book()
    pages.insert(3, analyze_page(g))
    found = suggest_cuts(pages)
    assert [f.page for f in found] == [2, 4]
    assert "title page" in found[1].why


def test_uses_large_text_as_the_title() -> None:
    pages = book()
    pages[4] = analyze_page(page(flat([100, 210, 470], {2: {"indent": True, "title": True}})), [
        TextBit("Gigue", 0.4, 400 / H, 0.03), TextBit("dolce", 0.2, 150 / H, 0.012), TextBit("cresc.", 0.2, 260 / H, 0.012)])
    last = next(f for f in suggest_cuts(pages) if f.page == 5)
    assert last.title == "Gigue"
    assert "tempo or movement name" in last.why


def test_a_single_piece_gets_no_suggestions() -> None:
    pages = [analyze_page(page(flat([180, 290, 400, 510], {0: {"indent": True, "title": True}}))),
             analyze_page(page(flat([60, 170, 280, 390, 500])))]
    assert suggest_cuts(pages) == []
    assert suggest_cuts([None, None]) == []
