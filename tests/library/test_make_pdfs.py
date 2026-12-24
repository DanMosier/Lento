"""PDFs made from MusicXML (lento_library/make_pdfs.py): what gets one, that nothing else is ever overwritten, the
record that marks them, and that scan grading, the split scan and conversion leave them alone."""

from __future__ import annotations

import json
import os
import shutil
import stat
import sys
from pathlib import Path

import pytest

from lento_library import cli, make_pdfs, scan_check, split_scan, watch
from lento_library.library import Library, is_rendered, read_rendered

REAL_FIND_MAKER = make_pdfs.find_maker  # tests/library/conftest.py swaps in a stand-in for every test
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic"
TINY_PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " \
           b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"


def piece(root: Path, pid: str, *, xml: bool = True, pdf: bytes | None = None, suffix: str = ".musicxml") -> Path:
    folder = root / "pieces" / pid
    folder.mkdir(parents=True, exist_ok=True)
    if xml:
        shutil.copyfile(FIXTURES / "synthetic_waltz.musicxml", folder / f"{pid}__score{suffix}")
    if pdf is not None:
        (folder / f"{pid}__score.pdf").write_bytes(pdf)
    return folder


@pytest.fixture
def fake_maker(monkeypatch):
    """Pretends Verovio and a browser are installed; each "drawing" is a tiny PDF naming the MusicXML it came from."""
    drawn: list[str] = []

    def draw(browser, xml, out):
        drawn.append(xml.name)
        out.write_bytes(TINY_PDF + f"% from {xml.name} {xml.stat().st_size}\n".encode())

    monkeypatch.setattr(make_pdfs, "find_maker", lambda *a, **k: ("verovio", "fake-browser"))
    monkeypatch.setattr(make_pdfs, "verovio_pdf", draw)
    return drawn


def test_only_musicxml_without_a_pdf_needs_one(tmp_path):
    piece(tmp_path, "bach_suite-1")  # MusicXML only: needs a PDF
    piece(tmp_path, "bach_suite-2", pdf=TINY_PDF)  # has its scan
    ms = piece(tmp_path, "bach_suite-3")
    (ms / "bach_suite-3__score.mscz").write_bytes(b"PK")  # MuseScore's export makes this one
    empty = piece(tmp_path, "bach_suite-4", xml=False)
    (empty / "bach_suite-4__score.musicxml").write_bytes(b"")  # Drive still downloading
    piece(tmp_path, "bach_suite-5", suffix=".mxl")
    items = make_pdfs.todo(Library(tmp_path))
    assert [(x.name, p.name, r) for x, p, r in items] == [
        ("bach_suite-1__score.musicxml", "bach_suite-1__score.pdf", False),
        ("bach_suite-5__score.mxl", "bach_suite-5__score.pdf", False),
    ]


def test_makes_the_pdf_marks_it_and_adds_it_to_the_catalog_and_index(tmp_path, fake_maker):
    piece(tmp_path, "bach_suite-1")
    lib = Library(tmp_path)
    assert cli.main(["make-pdfs", "--root", str(tmp_path)]) == 0
    pdf = tmp_path / "pieces/bach_suite-1/bach_suite-1__score.pdf"
    assert pdf.read_bytes().startswith(b"%PDF-")
    rec = read_rendered(pdf)
    assert rec["by"] == "verovio" and rec["musicxml"] == "bach_suite-1__score.musicxml"
    assert is_rendered(pdf)
    row = next(r for r in lib.catalog() if r["file"] == pdf.name)
    assert row["source"] == "made from MusicXML (Verovio)"
    entry = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"][0]["files"][0]
    assert entry["rendered"] == "verovio" and entry["musicxml"] == "bach_suite-1__score.musicxml"
    assert "scan" not in entry
    # nothing left to do: a second run makes nothing
    assert make_pdfs.todo(lib) == []
    assert Library(tmp_path).check().problems == []


def test_never_replaces_a_pdf_it_did_not_make(tmp_path, fake_maker, monkeypatch):
    folder = piece(tmp_path, "bach_suite-1")
    lib = Library(tmp_path)
    real_draw = make_pdfs.verovio_pdf

    def draw_while_a_scan_arrives(browser, xml, out):  # a scan saved by hand while the PDF was being drawn
        (folder / "bach_suite-1__score.pdf").write_bytes(b"%PDF-1.4 the real scan")
        real_draw(browser, xml, out)

    monkeypatch.setattr(make_pdfs, "verovio_pdf", draw_while_a_scan_arrives)
    n = make_pdfs.run(lib, budget_s=None, say=lambda s: None)
    assert n["made"] == 0
    assert (folder / "bach_suite-1__score.pdf").read_bytes() == b"%PDF-1.4 the real scan"
    assert not is_rendered(folder / "bach_suite-1__score.pdf")
    assert not (folder / "bach_suite-1__score.pdf.part").exists()


def test_made_again_when_the_musicxml_changes_but_not_after_a_hand_replacement(tmp_path, fake_maker):
    folder = piece(tmp_path, "bach_suite-1")
    lib = Library(tmp_path)
    xml, pdf = folder / "bach_suite-1__score.musicxml", folder / "bach_suite-1__score.pdf"
    make_pdfs.run(lib, budget_s=None, say=lambda s: None)
    first = pdf.read_bytes()

    xml.write_text(xml.read_text(encoding="utf-8") + "\n<!-- fixed in Review -->\n", encoding="utf-8")
    os.utime(xml, (xml.stat().st_atime, xml.stat().st_mtime + 5))
    n = make_pdfs.run(lib, budget_s=None, say=lambda s: None)
    assert n["refreshed"] == 1 and pdf.read_bytes() != first
    assert read_rendered(pdf)["musicxml_stamp"] == make_pdfs.stamp(xml)

    pdf.write_bytes(b"%PDF-1.4 a nicer edition saved over it by hand")
    xml.write_text(xml.read_text(encoding="utf-8") + "\n<!-- again -->\n", encoding="utf-8")
    os.utime(xml, (xml.stat().st_atime, xml.stat().st_mtime + 10))
    n = make_pdfs.run(lib, budget_s=None, say=lambda s: None)
    assert n["refreshed"] == 0
    assert pdf.read_bytes() == b"%PDF-1.4 a nicer edition saved over it by hand"


def test_a_failure_is_noted_and_not_retried_until_the_musicxml_changes(tmp_path, fake_maker, monkeypatch):
    folder = piece(tmp_path, "bach_suite-1")
    lib = Library(tmp_path)

    def broken(browser, xml, out):
        fake_maker.append(xml.name)
        raise ValueError("Verovio couldn't read this MusicXML")

    monkeypatch.setattr(make_pdfs, "verovio_pdf", broken)
    assert make_pdfs.run(lib, budget_s=None, say=lambda s: None)["failed"] == 1
    state = json.loads((tmp_path / "requests" / make_pdfs.STATE_FILE).read_text(encoding="utf-8"))
    assert "couldn't read" in state["files"]["bach_suite-1/bach_suite-1__score.musicxml"]["error"]
    assert make_pdfs.run(lib, budget_s=None, say=lambda s: None)["failed"] == 0  # not tried again
    assert len(fake_maker) == 1
    xml = folder / "bach_suite-1__score.musicxml"
    os.utime(xml, (xml.stat().st_atime, xml.stat().st_mtime + 5))
    assert make_pdfs.run(lib, budget_s=None, say=lambda s: None)["failed"] == 1  # changed: tried again
    assert not (folder / "bach_suite-1__score.pdf").exists()


def test_no_maker_makes_nothing_and_says_what_to_install(tmp_path, monkeypatch):
    piece(tmp_path, "bach_suite-1")
    monkeypatch.setattr(make_pdfs, "find_maker", REAL_FIND_MAKER)  # undo conftest's stand-in
    monkeypatch.setattr("lento_library.musescore.find", lambda explicit=None: None)
    monkeypatch.setattr(make_pdfs, "verovio_ok", lambda: False)
    monkeypatch.setattr(make_pdfs, "find_browser", lambda explicit=None: None)
    maker, why = make_pdfs.find_maker()
    assert maker is None and "MuseScore" in why and "Verovio" in why
    n = make_pdfs.run(Library(tmp_path), budget_s=None, say=lambda s: None)
    assert n["left"] == 1 and n["made"] == 0
    assert not (tmp_path / "pieces/bach_suite-1/bach_suite-1__score.pdf").exists()


def test_musescore_comes_first_when_installed(monkeypatch):
    monkeypatch.setattr(make_pdfs, "find_maker", REAL_FIND_MAKER)
    monkeypatch.setattr("lento_library.musescore.find", lambda explicit=None: "C:/MuseScore4.exe")
    assert make_pdfs.find_maker() == ("musescore", "C:/MuseScore4.exe")


def test_made_pdfs_are_not_graded_split_scanned_or_converted(tmp_path, fake_maker):
    piece(tmp_path, "bach_suite-1")
    piece(tmp_path, "bach_suite-2", pdf=TINY_PDF, xml=False)  # a real scan waiting for conversion
    lib = Library(tmp_path)
    make_pdfs.run(lib, budget_s=None, say=lambda s: None)
    made = tmp_path / "pieces/bach_suite-1/bach_suite-1__score.pdf"
    scan = tmp_path / "pieces/bach_suite-2/bach_suite-2__score.pdf"
    assert scan_check.library_pdfs(lib) == [scan]
    assert split_scan.library_pdfs(lib) == [scan]
    assert lib.pdfs_without_musicxml() == [scan]
    # a conversion asked for anyway is set aside with a reason, and the MusicXML is untouched
    (tmp_path / "requests").mkdir(exist_ok=True)
    (tmp_path / "requests" / "convert__bach_suite-1__score.json").write_text("{}", encoding="utf-8")
    before = (made.parent / "bach_suite-1__score.musicxml").read_bytes()
    failed = cli.convert_pdfs(lib, [made], ["false"], "no", requested_only=True)
    assert failed == ["bach_suite-1__score.pdf"]
    assert "made from its MusicXML" in (lib.failure_reason("bach_suite-1__score") or "")
    assert (made.parent / "bach_suite-1__score.musicxml").read_bytes() == before


def test_exercise_pdfs_made_earlier_are_adopted(tmp_path):
    folder = piece(tmp_path, "exercises_circle-of-fifths", pdf=TINY_PDF)
    other = piece(tmp_path, "bach_suite-1", pdf=TINY_PDF)
    assert make_pdfs.adopt_exercises(Library(tmp_path)) == ["exercises_circle-of-fifths/exercises_circle-of-fifths__score.pdf"]
    assert read_rendered(folder / "exercises_circle-of-fifths__score.pdf")["by"] == "earlier"
    assert not is_rendered(other / "bach_suite-1__score.pdf")  # anything else with MusicXML and a PDF is a scan


def test_the_watcher_makes_pdfs_while_idle(tmp_path, fake_maker, monkeypatch):
    import threading

    piece(tmp_path, "bach_suite-1")
    stop = threading.Event()
    real = watch.make_pdfs

    def make_then_stop(*a, **k):  # the background jobs take turns: run until it is this one's turn, then quit
        n = real(*a, **k)
        stop.set()
        return n

    monkeypatch.setattr(watch, "make_pdfs", make_then_stop)
    assert watch.run(Library(tmp_path), ["true"], "no", interval=0, stop=stop) == 0
    assert is_rendered(tmp_path / "pieces/bach_suite-1/bach_suite-1__score.pdf")
    index = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert index["pieces"][0]["files"][0]["rendered"] == "verovio"


@pytest.mark.skipif(sys.platform == "win32", reason="the fake MuseScore is a shell script")
def test_musescore_batch_writes_each_pdf(tmp_path):
    fake = tmp_path / "mscore"
    fake.write_text(f"#!{sys.executable}\nimport json, sys\n"
                    "job = json.load(open(sys.argv[-1]))\n"
                    "for j in job:\n"
                    "    if 'bad' not in j['in']:\n"
                    "        open(j['out'][0], 'wb').write(b'%PDF-1.4 from MuseScore')\n", encoding="utf-8")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    good, bad = tmp_path / "good.musicxml", tmp_path / "bad.musicxml"
    good.write_text("<score-partwise/>", encoding="utf-8")
    bad.write_text("<score-partwise/>", encoding="utf-8")
    errors = make_pdfs.musescore_pdfs(str(fake), [(good, tmp_path / "g.pdf"), (bad, tmp_path / "b.pdf")])
    assert list(errors) == [bad]
    assert (tmp_path / "g.pdf").read_bytes().startswith(b"%PDF-")


def test_musescore_gets_scores_with_uneven_bars_and_wrong_extensions_in_a_form_it_reads(tmp_path, monkeypatch):
    calls = []

    def run(cmd, **k):
        calls.append(cmd)
        for j in json.loads(Path(cmd[-1]).read_text(encoding="utf-8")):
            zipped = Path(j["in"]).read_bytes()[:2] == b"PK"
            assert zipped == j["in"].endswith(".mxl")  # else MuseScore stops at a question nobody sees
            Path(j["out"][0]).write_bytes(TINY_PDF)

    monkeypatch.setattr(make_pdfs.subprocess, "run", run)
    (tmp_path / "text.mxl").write_text("<score-partwise/>")
    (tmp_path / "zip.musicxml").write_bytes(b"PK..")
    (tmp_path / "fine.musicxml").write_text("<score-partwise/>")
    jobs = [(p, p.with_suffix(".pdf")) for p in sorted(tmp_path.iterdir())]
    assert make_pdfs.musescore_pdfs("ms", jobs) == {}
    assert "-f" in calls[0]  # draws bars whose notes don't add up


def test_a_score_musescore_cannot_draw_is_tried_alone_then_with_verovio(tmp_path, monkeypatch):
    for n in (1, 2, 3):
        piece(tmp_path, f"bach_suite-{n}")
    lib = Library(tmp_path)
    runs = []

    def musescore_pdfs(exe, jobs, timeout=None):  # suite-2 crashes it, so suite-3 after it isn't drawn either
        names = [x.name for x, _ in jobs]
        runs.append(names)
        bad = {}
        for x, out in jobs:
            if bad or "suite-2" in x.name:
                bad[x] = "MuseScore made no PDF"
            else:
                out.write_bytes(TINY_PDF)
        return bad

    monkeypatch.setattr(make_pdfs, "find_maker", lambda m=None, engine="auto", browser=None: ("verovio", "b") if engine == "verovio" else ("musescore", "ms"))
    monkeypatch.setattr(make_pdfs, "musescore_pdfs", musescore_pdfs)
    monkeypatch.setattr(make_pdfs, "verovio_pdf", lambda browser, xml, out: out.write_bytes(TINY_PDF))
    n = make_pdfs.run(lib, budget_s=None, say=lambda s: None)
    assert (n["made"], n["failed"]) == (3, 0) and [len(r) for r in runs] == [3, 1, 1]
    by = [read_rendered(tmp_path / f"pieces/bach_suite-{i}/bach_suite-{i}__score.pdf")["by"] for i in (1, 2, 3)]
    assert by == ["musescore", "verovio", "musescore"]


def test_a_failure_from_an_older_way_of_making_pdfs_is_tried_again(tmp_path):
    xml = piece(tmp_path, "bach_suite-1") / "bach_suite-1__score.musicxml"
    old = {"files": {make_pdfs.key(xml): {"musicxml": make_pdfs.stamp(xml), "error": "MuseScore made no PDF"}}}
    assert len(make_pdfs.todo(Library(tmp_path), None, old)) == 1
    old["files"][make_pdfs.key(xml)]["recipe"] = make_pdfs.RECIPE
    assert make_pdfs.todo(Library(tmp_path), None, old) == []


def _real_browser() -> str | None:
    found = make_pdfs.find_browser()
    if found:
        return found
    pw = sorted(Path("/opt/pw-browsers").glob("chromium-*/chrome-linux*/chrome"))
    return str(pw[-1]) if pw else None


def test_waits_for_a_browser_that_returns_before_the_pdf_is_written(tmp_path, monkeypatch):
    """Edge on Windows: the command returns at once and the PDF comes a moment later, in pieces."""
    import subprocess
    import threading
    import time

    out = tmp_path / "late.pdf"

    def later() -> None:
        time.sleep(0.2)
        out.write_bytes(b"%PDF-1.4 half")
        time.sleep(0.3)
        out.write_bytes(b"%PDF-1.4 whole\n%%EOF\n")

    def run(cmd, **kw):
        threading.Thread(target=later, daemon=True).start()
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(make_pdfs.subprocess, "run", run)
    make_pdfs.browser_print("edge", tmp_path / "page.html", out)
    assert out.read_bytes().endswith(b"%%EOF\n")

    monkeypatch.setattr(make_pdfs, "PDF_WAIT", 0.2)
    monkeypatch.setattr(make_pdfs.subprocess, "run", lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0))
    with pytest.raises(RuntimeError, match="made no PDF"):
        make_pdfs.browser_print("edge", tmp_path / "page.html", tmp_path / "never.pdf")


@pytest.mark.skipif(not make_pdfs.verovio_ok() or not _real_browser(), reason="needs Verovio and Edge/Chrome/Chromium")
def test_real_verovio_and_browser_make_a_readable_pdf(tmp_path):
    import pypdfium2

    out = tmp_path / "waltz.pdf"
    make_pdfs.verovio_pdf(_real_browser(), FIXTURES / "synthetic_waltz.musicxml", out)
    doc = pypdfium2.PdfDocument(str(out))
    assert len(doc) >= 1
    w, h = doc[0].get_size()
    assert abs(w - 595) < 3 and abs(h - 842) < 3  # A4
