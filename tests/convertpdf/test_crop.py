"""Tests for "Crop score area": the converter reads a temporary copy of only the parts of the pages kept in the app,
and the PDF in the library stays as it was.

Run just these with:  python -m pytest tests/convertpdf/test_crop.py -v
"""

from __future__ import annotations

import base64
import hashlib
import json
import zlib
from pathlib import Path

import pypdf
import pytest

from lento_convertpdf import crop, omr_engines
from lento_convertpdf.homr_runner import EngineAvailability, OMRConfig
from lento_convertpdf.models import PdfConversionItem
from lento_convertpdf.quality import QualityReport


def make_pdf(path: Path, pages: int, rotate: dict[int, int] | None = None) -> Path:
    w = pypdf.PdfWriter()
    for i in range(pages):
        page = w.add_blank_page(width=600, height=800)
        if rotate and i + 1 in rotate:
            page.rotate(rotate[i + 1])
    with open(path, "wb") as f:
        w.write(f)
    return path


def set_note(pdf: Path, keep: list[dict], status: str = "set") -> None:
    crop.note_path(pdf).write_text(json.dumps({"format": "lento-crop", "version": 1, "status": status, "keep": keep}), encoding="utf-8")


def boxes(pdf: Path) -> list[list[float]]:
    return [[round(float(v), 1) for v in p.mediabox] for p in pypdf.PdfReader(str(pdf)).pages]


def test_no_note_or_cleared_reads_the_whole_pdf(tmp_path):
    pdf = make_pdf(tmp_path / "a.pdf", 3)
    assert crop.prepare(pdf, tmp_path / "work") is None
    set_note(pdf, [{"start": 2, "startY": 0, "end": 2, "endY": 1}], status="cleared")
    assert crop.prepare(pdf, tmp_path / "work") is None


def test_keeps_pages_and_part_pages_and_leaves_the_original_alone(tmp_path):
    pdf = make_pdf(tmp_path / "a.pdf", 5)
    before = hashlib.sha256(pdf.read_bytes()).hexdigest()
    set_note(pdf, [{"start": 2, "startY": 0.5, "end": 4, "endY": 0.25}])
    out = crop.prepare(pdf, tmp_path / "work")
    assert out is not None
    assert out.pages == [2, 3, 4]
    # page 2 from halfway down, page 3 whole, page 4 to a quarter of the way down
    assert boxes(out.path) == [[0, 0, 600, 400], [0, 0, 600, 800], [0, 600, 600, 800]]
    assert "pages 2-4 of 5" in out.note and "part of pages 2, 4" in out.note
    assert hashlib.sha256(pdf.read_bytes()).hexdigest() == before
    assert out.path.parent != pdf.parent


def test_skipping_a_middle_stretch_gives_a_page_its_own_two_parts(tmp_path):
    pdf = make_pdf(tmp_path / "a.pdf", 2)
    # everything but the bottom 40% of page 1 and the top 30% of page 2... and a page kept in two pieces
    set_note(pdf, [{"start": 1, "startY": 0, "end": 1, "endY": 0.3}, {"start": 1, "startY": 0.6, "end": 2, "endY": 1}])
    out = crop.prepare(pdf, tmp_path / "work")
    assert out.pages == [1, 1, 2]
    assert boxes(out.path) == [[0, 560, 600, 800], [0, 0, 600, 320], [0, 0, 600, 800]]


def test_turned_pages_are_cut_as_you_see_them(tmp_path):
    pdf = make_pdf(tmp_path / "a.pdf", 1, rotate={1: 90})
    set_note(pdf, [{"start": 1, "startY": 0, "end": 1, "endY": 0.5}])
    out = crop.prepare(pdf, tmp_path / "work")
    # turned clockwise: the top half as you see it is the left half of the page
    assert boxes(out.path) == [[0, 0, 300, 800]]


def test_a_note_that_keeps_nothing_fails_rather_than_reading_everything(tmp_path):
    pdf = make_pdf(tmp_path / "a.pdf", 2)
    set_note(pdf, [{"start": 7, "startY": 0, "end": 9, "endY": 1}])
    with pytest.raises(RuntimeError, match="keeps nothing"):
        crop.prepare(pdf, tmp_path / "work")


def test_page_numbers_map_back_to_the_original():
    pages = [3, 4, 4, 7]
    assert crop.map_pages("homr was unsure about staves on page 1-2", pages) == "homr was unsure about staves on page 3-4"
    assert crop.map_pages("3 staves could not be read (page 2, 4)", pages) == "3 staves could not be read (page 4, 7)"
    assert crop.map_pages("instruments were merged on page 2-3", pages) == "instruments were merged on page 4"
    assert crop.map_pages("parts differ in length (40 to 41 measures)", pages) == "parts differ in length (40 to 41 measures)"


def test_conversion_reads_the_copy_and_reports_original_pages(tmp_path, monkeypatch):
    pdf = make_pdf(tmp_path / "piece.pdf", 6)
    set_note(pdf, [{"start": 4, "startY": 0, "end": 5, "endY": 1}])
    read: list[int] = []

    def run_engine(engine, pdf_path, target, config, status):
        read.append(len(pypdf.PdfReader(str(pdf_path)).pages))
        assert pdf_path != pdf
        target.write_text("<score-partwise/>", encoding="utf-8")
        return ["Cello"], QualityReport(0.7, "unreliable", 10, problems=["homr was unsure about staves on page 2"])

    monkeypatch.setattr(omr_engines, "run_engine", run_engine)
    monkeypatch.setattr(omr_engines, "check_engine", lambda config, engine=None: EngineAvailability(engine or "homr", True, "", "Ready", "", cuda=True))
    item = omr_engines.convert_single_pdf(PdfConversionItem(pdf_path=pdf, relative_path=pdf.name), OMRConfig(cleanup="off"))
    assert item.status == "converted", item.error_message
    assert read == [2]
    report = json.loads((tmp_path / "piece.quality.json").read_text(encoding="utf-8"))
    assert report["crop"] == {"pages": [4, 5]}
    assert report["problems"][0].startswith("read only the cropped area: pages 4-5 of 6")
    assert "homr was unsure about staves on page 5" in report["problems"]
    assert len(pypdf.PdfReader(str(pdf)).pages) == 6


# three blank pages, AES-encrypted with no password, as many downloaded scores are (making one needs `cryptography`)
AES_PDF = (
    "eNq1U81u2zAMvuspdMlxtX4oSgKCAF2aAMNWtEi2XoYdZP20GTq7cJyh3UvusDfYXmS026XBsuNqwYT4ifxI058ml2fLV/JEs8nP"
    "X99/MMkFb+vPbDpl1WXXpl3MHZ8iSBC+BoUY0EKoowHnwHpZIhTvrUNlEXPtbUzJgYkyF5GN0T66GGHGZjOWmzQwq4MK7x/uMq8u"
    "w3Xesmre7pqea1a93aQt/8iBAlfcjBZH++mARh/RzEMfbttr9sjHhzqrgwT4Z11WrfK23XWRMuiEwqvznDbhdXtPLYgTMb4oFbde"
    "UQOU1GVq829286Ls+KLs9oD9igPRDuZdbq77Gy6Vo0QOyoNHq7xi1XJz25MqqnUfmhS6xKoLPjWIJTirc9Y62kEHuvYCSgqpOAmh"
    "BA2p+KBdwZxA1t5BVhFTUCFgMdT8Bz6NvkYZQQUvnCJtyVo6Z7NJyoLPtVGuLpBNhmyNCyARhCAfSylBSOGIZb4chkHNpafd6a6/"
    "WXwdPrw6a+PFXW6GoHNenS7WV+r5Q3EYyTDEdf9lyR8JBqfbO88ju+9yYYI7JvYPR5K74YXvMUmiGE+aPSalPsYcHGFKH8dpZY8w"
    "UPIIM4d1+y5sbnM3/tv15lumlqtV29I9G0VQvWlKy+XT/oxkM9WIWjvtaSmUg4eGltY0bC0QaK80ajdidO+10JasGU8Nytn/oCCx"
    "LprYPdz13P5R67YPXT8O3inFJpPFxZL9BkXNL98="
)


def test_encrypted_pdfs_are_cut_without_the_cryptography_package(tmp_path, monkeypatch):
    import pypdf._encryption as enc
    from pypdf.errors import DependencyError

    def missing(*_a, **_k):
        raise DependencyError("cryptography>=3.1 is required for AES algorithm")

    monkeypatch.setattr(enc, "CryptAES", missing)
    pdf = tmp_path / "a.pdf"
    pdf.write_bytes(zlib.decompress(base64.b64decode(AES_PDF)))
    before = pdf.read_bytes()
    with pytest.raises(DependencyError):  # what the converter ran into
        pypdf.PdfWriter().append(pypdf.PdfReader(str(pdf)))

    out = crop.write_crop(pdf, tmp_path / "part.pdf", [crop.Slice(3, 0, 1)])
    assert boxes(out) == [[0, 0, 612, 792]]
    set_note(pdf, [{"start": 1, "startY": 0, "end": 2, "endY": 0.5}])
    cut = crop.prepare(pdf, tmp_path / "work")
    assert cut.pages == [1, 2]
    assert boxes(cut.path) == [[0, 0, 612, 792], [0, 396, 612, 792]]
    assert pdf.read_bytes() == before
