"""Grading library PDFs before conversion (lento_library/scan_check.py): what it measures on a page, the grade and
likelihood it gives, reading PDFs a few at a time (newest first), the grades in library.json, and fitting the
likelihood to the library's own history."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageFilter

from lento_library import scan_check
from lento_library.library import REQUESTS, Library

EXAMPLES = Path(__file__).parents[2] / "app" / "public" / "examples"


def staff_page(space: int = 20, systems: int = 8, w: int = 1700, h: int = 2200) -> np.ndarray:
    """A page drawn at 200 dpi: lines of music (5 staff lines `space` pixels apart) with some note heads."""
    g = np.full((h, w), 255, dtype=np.uint8)
    top = 200
    step = (h - 400) // systems
    for s in range(systems):
        y0 = top + s * step
        for k in range(5):
            g[y0 + k * space: y0 + k * space + 2, 120: w - 120] = 20
        for n in range(24):
            x = 200 + n * ((w - 400) // 24)
            y = y0 + ((n * 3) % 9) * space // 2
            g[y: y + space - 4, x: x + int(space * 1.3)] = 20
    return g


def save_pdf(path: Path, pages: list[np.ndarray], dpi: int = 200) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    ims = [Image.fromarray(p).convert("RGB") for p in pages]
    ims[0].save(path, "PDF", resolution=dpi, save_all=True, append_images=ims[1:])
    return path


def rotated(g: np.ndarray, degrees: float) -> np.ndarray:
    return np.asarray(Image.fromarray(g).rotate(degrees, resample=Image.Resampling.BICUBIC, fillcolor=255))


def test_a_clean_scan_is_good(tmp_path: Path) -> None:
    res = scan_check.check_pdf(save_pdf(tmp_path / "a.pdf", [staff_page(), staff_page()]))
    assert res["grade"] == "good", res
    assert res["scanned"] and res["dpi"] == 200
    assert res["likely"] >= scan_check.GOOD_FROM
    # 20 px apart in a 200 dpi scan: the engines draw it at 300 dpi, but the scan holds no more detail than 20 px
    assert 18 <= res["spacing"] <= 22
    assert res["music_pages"] == 2 and res["staves"] == 1


def test_tiny_print_is_poor_and_says_so(tmp_path: Path) -> None:
    small = np.asarray(Image.fromarray(staff_page()).resize((567, 733)))  # the same page scanned at 67 dpi
    res = scan_check.check_pdf(save_pdf(tmp_path / "a.pdf", [small], dpi=67))
    assert res["grade"] == "poor"
    assert any("too small" in r for r in res["reasons"])
    assert any("only 67 dpi" in r for r in res["reasons"])


def test_measures_how_crooked_a_page_is() -> None:
    from lento_library.split_detect import ink_mask

    assert abs(scan_check.skew_degrees(ink_mask(staff_page()))) < 0.3
    assert 1.2 <= abs(scan_check.skew_degrees(ink_mask(rotated(staff_page(), 1.5)))) <= 1.8


def test_crooked_and_faint_scans_are_marked_down(tmp_path: Path) -> None:
    clean = scan_check.check_pdf(save_pdf(tmp_path / "clean.pdf", [staff_page()]))
    crooked = scan_check.check_pdf(save_pdf(tmp_path / "crooked.pdf", [rotated(staff_page(), 1.5)]))
    faint = scan_check.check_pdf(save_pdf(tmp_path / "faint.pdf", [(255 - (255 - staff_page()) * 0.45).astype(np.uint8)]))
    for bad, word in ((crooked, "crooked"), (faint, "faint")):
        assert bad["likely"] < clean["likely"] and bad["grade"] != "good", bad
        assert any(word in r for r in bad["reasons"]), bad["reasons"]


def test_blur_is_seen() -> None:
    sharp = scan_check.contrast_and_blur(staff_page())[1]
    blurred = scan_check.contrast_and_blur(np.asarray(Image.fromarray(staff_page()).filter(ImageFilter.GaussianBlur(3))))[1]
    assert sharp < 0.3 and blurred > 0.6


def test_a_page_without_music_is_noted_and_an_empty_pdf_is_poor(tmp_path: Path) -> None:
    blank = np.full((2200, 1700), 255, dtype=np.uint8)
    res = scan_check.check_pdf(save_pdf(tmp_path / "a.pdf", [staff_page(), blank]))
    assert any("page 2 has no music" in r for r in res["reasons"])
    res = scan_check.check_pdf(save_pdf(tmp_path / "b.pdf", [blank]))
    assert res["grade"] == "poor" and "no staves" in res["reasons"][0]


@pytest.mark.skipif(not (EXAMPLES / "bach-arioso.pdf").exists(), reason="example PDFs not here")
def test_born_digital_part_reads_its_instrument() -> None:
    res = scan_check.check_pdf(EXAMPLES / "bach-arioso.pdf")
    assert not res["scanned"] and res["grade"] == "good"
    assert res["instruments"] == ["Cello"]
    swan = scan_check.check_pdf(EXAMPLES / "saint-saens-swan.pdf")
    assert set(swan["instruments"]) == {"Cello", "Piano"} and swan["staves"] == 3


def test_likelihood_falls_as_trouble_grows() -> None:
    clean = {k: 0.0 for k in scan_check.DEFAULT_WEIGHTS if k != "bias"}
    worse = {**clean, "small_print": 0.5}
    worst = {**worse, "crooked": 1.0, "faint": 1.0, "scanned": 1.0}
    a, b, c = (scan_check.likelihood(f) for f in (clean, worse, worst))
    assert a > b > c and a >= 90 and c < 10


def make_lib(tmp_path: Path) -> Library:
    root = tmp_path / "lib"
    save_pdf(root / "pieces" / "bach-js_air" / "bach-js_air__cello.pdf", [staff_page()])
    old = save_pdf(root / "pieces" / "faure-g_elegie" / "faure-g_elegie__cello.pdf", [staff_page()])
    past = time.time() - 3600
    os.utime(old, (past, past))
    return Library(root)


def test_scan_grades_newest_first_and_marks_each_checked(tmp_path: Path) -> None:
    lib = make_lib(tmp_path)
    seen = []
    n = scan_check.scan(lib, budget_s=0, on_file=lambda p, e: seen.append(p.parent.name))
    assert n == {"checked": 1, "poor": 0, "left": 1}
    assert seen == ["bach-js_air"]  # the newer one first
    n = scan_check.scan(lib)
    assert n["checked"] == 1 and n["left"] == 0
    assert scan_check.scan(lib)["checked"] == 0  # nothing new: nothing read
    data = json.loads((lib.root / REQUESTS / scan_check.RESULTS).read_text(encoding="utf-8"))
    assert data["checked"] == 2 and data["grades"]["good"] == 2
    pdf = lib.root / "pieces" / "bach-js_air" / "bach-js_air__cello.pdf"
    save_pdf(pdf, [staff_page(), staff_page()])  # changed: read again
    assert scan_check.scan(lib)["checked"] == 1


def test_library_json_carries_the_grade(tmp_path: Path) -> None:
    lib = make_lib(tmp_path)
    scan_check.scan(lib)
    lib.write_index()
    index = json.loads((lib.root / "library.json").read_text(encoding="utf-8"))
    f = index["pieces"][0]["files"][0]
    assert f["scan"] == "good" and f["likely"] >= 80
    assert "likely to convert well" in f["scan_note"]


def test_instrumentation_from_the_score_fills_a_blank_catalog(tmp_path: Path) -> None:
    from lento_library.library import add_scan

    entry: dict = {}
    add_scan(entry, {"grade": "check", "likely": 70, "reasons": ["small print on page 1"], "instruments": ["Cello", "Piano"]})
    assert entry == {"scan": "check", "likely": 70, "scan_note": "70% likely to convert well: small print on page 1",
                     "scan_instruments": ["Cello", "Piano"]}
    add_scan(entry := {}, {"grade": "nonsense"})
    assert entry == {}


def test_fit_learns_which_feature_matters() -> None:
    rng = np.random.default_rng(1)
    samples = []
    for _ in range(200):
        f = {k: 0.0 for k in scan_check.DEFAULT_WEIGHTS if k != "bias"}
        f["crooked"] = float(rng.random())
        samples.append((f, int(f["crooked"] < 0.5)))
    w = scan_check.fit(samples, pull=0.0)
    assert w["crooked"] < scan_check.DEFAULT_WEIGHTS["crooked"] - 1  # learned that crooked pages fail more often


def test_calibrate_needs_enough_history(tmp_path: Path) -> None:
    lib = make_lib(tmp_path)
    scan_check.scan(lib)
    res = scan_check.calibrate(lib)
    assert res["samples"] == 0 and not res["saved"]
    assert not (lib.root / REQUESTS / scan_check.WEIGHTS).exists()


def test_calibrate_saves_weights_that_later_checks_use(tmp_path: Path, monkeypatch) -> None:
    lib = make_lib(tmp_path)
    scan_check.scan(lib)
    good = {k: 0.0 for k in scan_check.DEFAULT_WEIGHTS if k != "bias"}
    bad = {**good, "faint": 1.0}
    monkeypatch.setattr(scan_check, "history", lambda _lib: [(good, 1)] * 20 + [(bad, 0)] * 10)
    res = scan_check.calibrate(lib)
    assert res["saved"] and res["matched_after"] >= res["matched_before"]
    w = scan_check.read_weights(lib)
    assert w is not None and set(w) == set(scan_check.DEFAULT_WEIGHTS)
