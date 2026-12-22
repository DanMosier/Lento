from __future__ import annotations

import csv
import json
from pathlib import Path

from lento_library.cli import main
from lento_library.library import COLUMNS, Library


def make_library(root: Path) -> None:
    (root / "pieces" / "bach_cello-suite-1-prelude_bwv1007").mkdir(parents=True)
    (root / "pieces" / "saint-saens_the-swan").mkdir(parents=True)
    (root / "pieces" / "empty_piece").mkdir(parents=True)
    (root / "pieces" / "Bad__Folder").mkdir(parents=True)  # neither an id nor a readable "Composer - Title"
    p = root / "pieces" / "bach_cello-suite-1-prelude_bwv1007"
    (p / "bach_cello-suite-1-prelude_bwv1007__barenreiter.pdf").write_bytes(b"%PDF /Type /Page /Type /Page")
    (p / "bach_cello-suite-1-prelude_bwv1007__barenreiter.musicxml").write_text("<score-partwise/>")
    (p / "notes.txt").write_text("ignored")
    (root / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__imslp.mxl").write_bytes(b"PK")
    (root / "tags.md").write_text("- shifting\n- vibrato\n- string-crossings\n")
    with (root / "catalog.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        row = {c: "" for c in COLUMNS}
        row.update(piece_id="bach_cello-suite-1-prelude_bwv1007", file="bach_cello-suite-1-prelude_bwv1007__barenreiter.pdf",
                   variant="barenreiter", composer="J. S. Bach", title="Cello Suite No. 1: Prelude", catalog_no="BWV 1007",
                   edition="Bärenreiter", pages="2", key="G major", tags="string-crossings; shifting")
        w.writerow(row)


def test_index_combines_folders_and_catalog(tmp_path: Path) -> None:
    make_library(tmp_path)
    data = Library(tmp_path).index()
    assert data["format"] == "lento-library" and data["version"] == 1
    ids = [p["id"] for p in data["pieces"]]
    assert ids == ["bach_cello-suite-1-prelude_bwv1007", "saint-saens_the-swan"]  # empty and invalid folders left out
    bach, swan = data["pieces"]
    assert bach["title"] == "Cello Suite No. 1: Prelude" and bach["composer"] == "J. S. Bach"
    assert bach["tags"] == ["shifting", "string-crossings"]
    # when the library found each file (tested in test_discovered_*)
    assert bach["discovered"] == bach["files"][0].pop("discovered") and bach["files"][0].pop("musicxml_discovered")
    # the MusicXML beside a PDF (same name) is attached to it, not listed on its own
    assert bach["files"] == [{
        "name": "bach_cello-suite-1-prelude_bwv1007__barenreiter.pdf", "kind": "pdf", "variant": "barenreiter",
        "edition": "Bärenreiter", "pages": 2, "musicxml": "bach_cello-suite-1-prelude_bwv1007__barenreiter.musicxml",
        "made_by": "added",  # no record beside it and no engine's stamp inside: put there by hand
        "review": "approved",  # so it counts as approved without a Review verdict
    }]
    assert bach["musicxml"] is True and swan["musicxml"] is True
    assert swan["files"][0]["kind"] == "musicxml"  # MusicXML with no PDF is listed on its own
    # uncatalogued pieces still appear, with a readable name from the id
    assert swan["title"] == "The swan" and swan["composer"] == "Saint-Saens"
    assert swan["files"][0]["variant"] == "imslp"


def test_build_writes_json(tmp_path: Path, capsys) -> None:
    make_library(tmp_path)
    assert main(["build", "--root", str(tmp_path)]) == 0
    data = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert len(data["pieces"]) == 2
    assert "2 pieces" in capsys.readouterr().out


def test_check_and_add(tmp_path: Path) -> None:
    make_library(tmp_path)
    lib = Library(tmp_path)
    rep = lib.check({"bach_cello-suite-1-prelude_bwv1007", "faure_elegie_op24"})
    assert any("Bad__Folder" in p for p in rep.problems)
    assert any("faure_elegie_op24: on the practice list" in n for n in rep.notes)
    (tmp_path / "inbox").mkdir()
    src = tmp_path / "inbox" / "download.pdf"
    src.write_bytes(b"%PDF /Type /Page")
    dest = lib.add(src, "faure_elegie_op24", "imslp")
    assert dest == tmp_path / "pieces" / "faure_elegie_op24" / "faure_elegie_op24__imslp.pdf"
    assert lib.catalog()[-1]["file"] == dest.name and lib.catalog()[-1]["pages"] == "1"


def test_musicxml_flag_quality_and_requests(tmp_path: Path) -> None:
    make_library(tmp_path)
    bach = tmp_path / "pieces" / "bach_cello-suite-1-prelude_bwv1007"
    (bach / "bach_cello-suite-1-prelude_bwv1007__barenreiter.quality.json").write_text(json.dumps({"level": "REVIEW"}))
    faure = tmp_path / "pieces" / "faure_elegie_op24"
    faure.mkdir()
    (faure / "faure_elegie_op24__imslp.pdf").write_bytes(b"%PDF")
    (tmp_path / "requests").mkdir()
    (tmp_path / "requests" / "convert__faure_elegie_op24__imslp.json").write_text("{}")
    lib = Library(tmp_path)
    pieces = {p["id"]: p for p in lib.index()["pieces"]}
    assert pieces["bach_cello-suite-1-prelude_bwv1007"]["musicxml"] is True
    assert pieces["bach_cello-suite-1-prelude_bwv1007"]["files"][0]["quality"] == "REVIEW"
    assert pieces["faure_elegie_op24"]["musicxml"] is False
    assert pieces["faure_elegie_op24"]["files"][0]["requested"] is True
    assert [p.name for p in lib.pdfs_without_musicxml()] == ["faure_elegie_op24__imslp.pdf"]


def test_convert_runs_the_converter_and_clears_requests(tmp_path: Path) -> None:
    make_library(tmp_path)
    faure = tmp_path / "pieces" / "faure_elegie_op24"
    faure.mkdir()
    (faure / "faure_elegie_op24__imslp.pdf").write_bytes(b"%PDF")
    (tmp_path / "requests").mkdir()
    (tmp_path / "requests" / "convert__faure_elegie_op24__imslp.json").write_text("{}")
    # a stand-in converter: writes <pdf stem>.musicxml next to each PDF in the folder it is given
    fake = tmp_path / "fake_convert.py"
    fake.write_text(
        "import sys, pathlib\n"
        "for p in pathlib.Path(sys.argv[1]).glob('*.pdf'):\n"
        "    p.with_suffix('.musicxml').write_text('<score-partwise/>')\n"
    )
    import sys as _sys
    assert main(["convert", "--root", str(tmp_path), "--converter", f'"{_sys.executable}" "{fake}"']) == 0
    assert (faure / "faure_elegie_op24__imslp.musicxml").is_file()
    assert not (tmp_path / "requests" / "convert__faure_elegie_op24__imslp.json").exists()
    data = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert {p["id"]: p["musicxml"] for p in data["pieces"]}["faure_elegie_op24"] is True


def test_watch_once_converts_queue_and_reports_status(tmp_path: Path) -> None:
    import sys as _sys

    make_library(tmp_path)
    for pid in ("faure_elegie_op24", "fail_piece"):
        (tmp_path / "pieces" / pid).mkdir()
        (tmp_path / "pieces" / pid / f"{pid}__imslp.pdf").write_bytes(b"%PDF")
    (tmp_path / "requests").mkdir()
    for pid in ("faure_elegie_op24", "fail_piece", "gone_piece"):
        (tmp_path / "requests" / f"convert__{pid}__imslp.json").write_text("{}")
    # converts every PDF except those in a folder named fail_piece
    fake = tmp_path / "fake_convert.py"
    fake.write_text(
        "import sys, pathlib\n"
        "d = pathlib.Path(sys.argv[1])\n"
        "if d.name != 'fail_piece':\n"
        "    for p in d.glob('*.pdf'): p.with_suffix('.musicxml').write_text('<score-partwise/>')\n"
    )
    cmd = f'"{_sys.executable}" "{fake}"'
    assert main(["watch", "--root", str(tmp_path), "--once", "--converter", cmd]) == 0
    req = tmp_path / "requests"
    assert not list(req.glob("convert__*.json"))  # nothing left to retry
    assert (req / "failed__fail_piece__imslp.json").is_file()
    assert (req / "failed__gone_piece__imslp.json").is_file()  # its PDF doesn't exist
    status = json.loads((req / "_status.json").read_text(encoding="utf-8"))
    assert status["state"] == "stopped" and status["heartbeat"]  # a one-off look ends on purpose
    assert {r["pdf"]: r["ok"] for r in status["results"]} == {
        "gone_piece__imslp.pdf": False,
        "faure_elegie_op24__imslp.pdf": True,
        "fail_piece__imslp.pdf": False,
    }
    pieces = {p["id"]: p for p in json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"]}
    assert pieces["faure_elegie_op24"]["musicxml"] is True
    assert pieces["fail_piece"]["files"][0]["convert_failed"] is True
    # queueing it again from the app makes a fresh request; a success clears the failure too
    (req / "convert__fail_piece__imslp.json").write_text("{}")
    (tmp_path / "pieces" / "fail_piece" / "fail_piece__imslp.musicxml").write_text("<score-partwise/>")
    assert main(["watch", "--root", str(tmp_path), "--once", "--converter", cmd]) == 0
    assert not (req / "failed__fail_piece__imslp.json").exists()


def test_reconvert_sets_the_old_score_aside_and_converts_again(tmp_path: Path) -> None:
    """Reconvert in the app's Review tab: a request with "reconvert" for a PDF that already has MusicXML."""
    import sys as _sys

    make_library(tmp_path)
    for pid in ("redo_piece", "fail_piece"):
        d = tmp_path / "pieces" / pid
        d.mkdir()
        (d / f"{pid}__imslp.pdf").write_bytes(b"%PDF")
        (d / f"{pid}__imslp.musicxml").write_text("<old/>")
        (d / f"{pid}__imslp.review.json").write_text(json.dumps({"status": "rejected"}))
        (d / f"{pid}__imslp.quality.json").write_text(json.dumps({"level": "UNRELIABLE"}))
    req = tmp_path / "requests"
    req.mkdir()
    for pid in ("redo_piece", "fail_piece"):
        (req / f"convert__{pid}__imslp.json").write_text(json.dumps({"pdf": f"{pid}__imslp.pdf", "reconvert": True}))
    lib = Library(tmp_path)
    pieces = {p["id"]: p for p in lib.index()["pieces"]}
    assert pieces["redo_piece"]["files"][0]["requested"] is True  # shown as waiting in the app
    assert pieces["redo_piece"]["files"][0]["review"] == "rejected"
    # like the real converter, skips a PDF that already has MusicXML, notes who made it; fails in a folder named fail_piece
    fake = tmp_path / "fake_convert.py"
    fake.write_text(
        "import sys, pathlib\n"
        "d = pathlib.Path(sys.argv[1])\n"
        "for p in d.glob('*.pdf'):\n"
        "    if d.name != 'fail_piece' and not p.with_suffix('.musicxml').exists():\n"
        "        p.with_suffix('.musicxml').write_text('<new/>')\n"
        "        p.with_name(p.stem + '.source.json').write_text('{\"by\": \"lento\", \"engine\": \"homr\"}')\n"
    )
    assert main(["watch", "--root", str(tmp_path), "--once", "--converter", f'"{_sys.executable}" "{fake}"']) == 0
    redo = tmp_path / "pieces" / "redo_piece"
    assert (redo / "redo_piece__imslp.musicxml").read_text() == "<new/>"
    assert (redo / "redo_piece__imslp.musicxml.prev").read_text() == "<old/>"
    assert not (redo / "redo_piece__imslp.review.json").exists()  # to be reviewed afresh
    assert (redo / "redo_piece__imslp.review.json.prev").is_file()
    assert not (req / "convert__redo_piece__imslp.json").exists()
    # a failed reconversion puts the earlier score back, verdict and all
    fail = tmp_path / "pieces" / "fail_piece"
    assert (fail / "fail_piece__imslp.musicxml").read_text() == "<old/>"
    assert (fail / "fail_piece__imslp.review.json").is_file()
    assert not list(fail.glob("*.prev"))
    assert (req / "failed__fail_piece__imslp.json").is_file()
    pieces = {p["id"]: p for p in json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"]}
    assert "review" not in pieces["redo_piece"]["files"][0] and "requested" not in pieces["redo_piece"]["files"][0]


def test_a_plain_request_never_replaces_existing_musicxml(tmp_path: Path) -> None:
    make_library(tmp_path)
    d = tmp_path / "pieces" / "keep_piece"
    d.mkdir()
    (d / "keep_piece__imslp.pdf").write_bytes(b"%PDF")
    (d / "keep_piece__imslp.musicxml").write_text("<old/>")
    (tmp_path / "requests").mkdir()
    (tmp_path / "requests" / "convert__keep_piece__imslp.json").write_text("{}")
    lib = Library(tmp_path)
    assert not lib.reconvert_requested("keep_piece__imslp")


def test_request_names_cannot_point_outside_pieces(tmp_path: Path) -> None:
    make_library(tmp_path)
    lib = Library(tmp_path)
    (tmp_path / "evil__x.pdf").write_bytes(b"%PDF")  # in the library root, not a piece folder
    for stem in ["..__x", "../evil__x", "..\\\\evil__x", "bach_cello-suite-1-prelude_bwv1007__../../evil", "Bad Folder__x", ""]:
        assert lib.pdf_for(stem) is None, stem
    assert lib.pdf_for("bach_cello-suite-1-prelude_bwv1007__barenreiter") is not None


def fake_musescore(tmp_path: Path, broken: str = "") -> str:
    """A stand-in for MuseScore's command line: reads the -j job file and writes each output."""
    script = tmp_path / "fake_mscore.py"
    script.write_text(
        "import json, sys\n"
        "job = json.load(open(sys.argv[sys.argv.index('-j') + 1]))\n"
        "for j in job:\n"
        f"    if {broken!r} and j['in'].endswith({broken!r}): continue\n"
        "    for out in j['out']:\n"
        "        open(out, 'wb').write(b'%PDF /Type /Page' if out.endswith('.pdf') else b'<score-partwise/>')\n"
    )
    import os
    import stat
    import sys as _sys

    if _sys.platform == "win32":
        cmd = tmp_path / "mscore.cmd"
        cmd.write_text(f'@"{_sys.executable}" "{script}" %*\n')
        return str(cmd)
    exe = tmp_path / "mscore"
    exe.write_text(f"#!/bin/sh\nexec {_sys.executable} {script} \"$@\"\n")
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    return str(exe)


def test_musescore_files_export_to_musicxml_and_pdf(tmp_path: Path, capsys) -> None:
    import os
    import time

    make_library(tmp_path)
    swan = tmp_path / "pieces" / "saint-saens_the-swan"
    (swan / "saint-saens_the-swan__mine.mscz").write_bytes(b"PK")
    (swan / "saint-saens_the-swan__broken.mscz").write_bytes(b"PK")
    lib = Library(tmp_path)
    assert [p.name for p in lib.musescore_files()] == ["saint-saens_the-swan__broken.mscz", "saint-saens_the-swan__mine.mscz"]

    exe = fake_musescore(tmp_path, broken="broken.mscz")
    assert main(["convert", "--root", str(tmp_path), "--musescore", exe]) == 1  # one failed
    assert (swan / "saint-saens_the-swan__mine.musicxml").is_file() and (swan / "saint-saens_the-swan__mine.pdf").is_file()
    out = capsys.readouterr().out
    assert "1 exported, 1 failed" in out and "failed: saint-saens_the-swan__broken.mscz" in out

    # the index marks the export as MuseScore's (exact: no quality badge), and the catalog has a row for the PDF
    data = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    swan_files = next(p for p in data["pieces"] if p["id"] == "saint-saens_the-swan")["files"]
    mine = next(f for f in swan_files if f["name"] == "saint-saens_the-swan__mine.pdf")
    assert mine["musicxml"] == "saint-saens_the-swan__mine.musicxml" and mine["from"] == "musescore" and "quality" not in mine
    assert any(r["file"] == "saint-saens_the-swan__mine.pdf" and r["source"] == "MuseScore" for r in lib.catalog())
    assert not any(".mscz" in f["name"] for f in swan_files)

    # up to date now; changing the MuseScore file exports it again
    assert [p.name for p in lib.musescore_files()] == ["saint-saens_the-swan__broken.mscz"]
    later = time.time() + 5
    os.utime(swan / "saint-saens_the-swan__mine.mscz", (later, later))
    assert "saint-saens_the-swan__mine.mscz" in [p.name for p in lib.musescore_files()]


def test_musescore_missing_is_reported(tmp_path: Path, capsys, monkeypatch) -> None:
    from lento_library import musescore, watch

    make_library(tmp_path)
    (tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__mine.mscz").write_bytes(b"PK")
    monkeypatch.setattr(musescore, "find", lambda explicit=None: None)
    assert watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True) == 0
    status = json.loads((tmp_path / "requests" / "_status.json").read_text(encoding="utf-8"))
    assert status["musescore"] is False
    assert status["results"][-1] == {"pdf": "saint-saens_the-swan__mine.mscz", "ok": False, "at": status["results"][-1]["at"]}
    assert "MuseScore isn't installed" in capsys.readouterr().out


def test_watch_rebuilds_index_when_files_change_by_hand(tmp_path: Path, monkeypatch) -> None:
    from lento_library import watch

    make_library(tmp_path)
    lib = Library(tmp_path)
    index = tmp_path / "library.json"
    pieces = lambda: [p["id"] for p in json.loads(index.read_text(encoding="utf-8"))["pieces"]]
    looks = []

    def sleep(_s: float) -> None:  # between looks: check, then change the folder by hand
        looks.append(pieces() if index.exists() else None)
        if len(looks) == 1:
            folder = tmp_path / "pieces" / "bach_suite-1_prelude"
            folder.mkdir()
            (folder / "bach_suite-1_prelude__urtext.pdf").write_bytes(b"%PDF-1.4\n")
        elif len(looks) == 2:
            index.unlink()  # nothing changed, so the next look must not write it again
        else:
            raise KeyboardInterrupt

    monkeypatch.setattr(watch.time, "sleep", sleep)
    # grading PDFs before conversion rebuilds library.json with the grades, a real change: not what this is about
    monkeypatch.setattr(watch, "check_scans", lambda lib, stop=None: {"checked": 0, "poor": 0, "left": 0})
    assert watch.run(lib, ["true"], "no", interval=0) == 0
    assert "bach_suite-1_prelude" not in looks[0]  # built on the first look
    assert "bach_suite-1_prelude" in looks[1]  # rebuilt after the hand-made change
    assert not index.exists()


def test_runs_as_a_module(tmp_path: Path) -> None:
    import subprocess
    import sys

    make_library(tmp_path)
    out = subprocess.run([sys.executable, "-m", "lento_library", "build", "--root", str(tmp_path)], capture_output=True, text=True,
                         cwd=Path(__file__).parents[2])
    assert out.returncode == 0, out.stderr
    assert (tmp_path / "library.json").exists()


def test_run_converter_reports_each_pdf_and_ticks(tmp_path: Path) -> None:
    import sys as _sys

    from lento_library.cli import run_converter

    fake = tmp_path / "fake.py"
    fake.write_text(
        "import time\n"
        "print('Found 2 PDF file(s)', flush=True)\n"
        "time.sleep(0.3)\n"
        "print('[1/2] CONVERTED: a__x.pdf -> a__x.musicxml (12.5s)', flush=True)\n"
        "print('      quality: good \\u266f', flush=True)\n"
        "print('[2/2] FAILED: b__x.pdf -> homr could not read page 1 (3.0s)', flush=True)\n"
    )
    lines, ticks = [], []
    code = run_converter([_sys.executable, str(fake)], lambda *a: lines.append(a), lambda: ticks.append(1), tick=0.1)
    assert code == 0
    assert lines == [("a__x.pdf", "converted", 12.5, "a__x.musicxml"), ("b__x.pdf", "failed", 3.0, "homr could not read page 1")]
    assert ticks  # the heartbeat kept going while it worked


def test_batch_status_shows_current_next_and_progress(tmp_path: Path) -> None:
    from lento_library import watch

    make_library(tmp_path)
    status = watch.Status(Library(tmp_path), 30)
    pdfs = [tmp_path / "pieces" / f / f"{f}__x.pdf" for f in ("a", "a", "b")]
    pdfs[1] = pdfs[1].with_name("a__y.pdf")
    batch = watch.Batch(status, pdfs)
    def read() -> dict:
        return json.loads(status.path.read_text(encoding="utf-8"))

    batch.folder(1, 2, pdfs[0].parent, pdfs[:2])
    s = read()
    assert s["state"] == "converting" and s["current_files"] == ["a__x.pdf", "a__y.pdf"] and s["queue"] == ["b__x.pdf"]
    assert s["batch"]["total"] == 3 and s["batch"]["done"] == 0 and s["started"]
    batch.line("a__x.pdf", "converted", 40.0)
    batch.line("other__z.pdf", "converted", 5.0)  # a sibling nobody asked for doesn't count
    s = read()
    assert s["current_files"] == ["a__y.pdf"] and s["batch"]["done"] == 1
    batch.line("a__y.pdf", "converted", 60.0)
    batch.folder(2, 2, pdfs[2].parent, pdfs[2:])
    assert read()["queue"] == [] and read()["current_files"] == ["b__x.pdf"]
    batch.finish({"b__x.pdf"})
    status.write("idle", [])
    s = read()
    assert "batch" not in s and "current_files" not in s
    assert [(r["pdf"], r["ok"], r.get("seconds")) for r in s["results"]] == [("a__x.pdf", True, 40.0), ("a__y.pdf", True, 60.0), ("b__x.pdf", False, None)]
    assert s["avg_s"] == 60.0  # median of the converted ones


def test_watch_skips_pdfs_removed_from_the_queue_before_their_turn(tmp_path: Path) -> None:
    import sys as _sys

    from lento_library import watch

    make_library(tmp_path)
    req = tmp_path / "requests"
    req.mkdir()
    for pid in ("a_first", "b_second"):
        (tmp_path / "pieces" / pid).mkdir()
        (tmp_path / "pieces" / pid / f"{pid}__x.pdf").write_bytes(b"%PDF")
        (req / f"convert__{pid}__x.json").write_text("{}")
    # converting the first folder removes the second one's request, as the app would while it waits
    fake = tmp_path / "fake.py"
    fake.write_text(
        "import sys, pathlib\n"
        "d = pathlib.Path(sys.argv[1])\n"
        "(d.parent.parent / 'requests' / 'convert__b_second__x.json').unlink(missing_ok=True)\n"
        "for p in d.glob('*.pdf'): p.with_suffix('.musicxml').write_text('<score-partwise/>')\n"
    )
    assert watch.run(Library(tmp_path), [_sys.executable, str(fake)], "no", interval=0, once=True) == 0
    assert (tmp_path / "pieces" / "a_first" / "a_first__x.musicxml").is_file()
    assert not (tmp_path / "pieces" / "b_second" / "b_second__x.musicxml").exists()
    assert not (req / "failed__b_second__x.json").exists()  # removed, not failed
    status = json.loads((req / "_status.json").read_text(encoding="utf-8"))
    assert [r["pdf"] for r in status["results"]] == ["a_first__x.pdf"]
    pieces = {p["id"]: p for p in json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"]}
    assert not pieces["b_second"]["files"][0].get("requested")


def test_fingerprint_changes_when_a_request_is_removed(tmp_path: Path) -> None:
    make_library(tmp_path)
    (tmp_path / "requests").mkdir()
    r = tmp_path / "requests" / "convert__x__y.json"
    r.write_text("{}")
    lib = Library(tmp_path)
    before = lib.fingerprint()
    r.unlink()
    assert lib.fingerprint() != before


def test_reviews_from_the_app_reach_the_index_and_trigger_a_rebuild(tmp_path: Path) -> None:
    make_library(tmp_path)
    folder = tmp_path / "pieces" / "a_b"
    folder.mkdir()
    (folder / "a_b__x.pdf").write_bytes(b"%PDF")
    (folder / "a_b__x.musicxml").write_text("<score-partwise/>")
    (folder / "a_b__y.pdf").write_bytes(b"%PDF")
    (folder / "a_b__y.musicxml").write_text("<score-partwise/>")
    lib = Library(tmp_path)
    before = lib.fingerprint()
    (folder / "a_b__x.review.json").write_text(json.dumps({"status": "approved", "at": "2026-11-26"}))
    (folder / "a_b__y.review.json").write_text(json.dumps({"status": "rejected", "note": "bar 12 wrong"}))
    assert lib.fingerprint() != before
    files = {f["name"]: f for p in lib.index()["pieces"] for f in p["files"]}
    assert files["a_b__x.pdf"]["review"] == "approved"
    assert files["a_b__y.pdf"]["review"] == "rejected"


def test_scores_fixed_in_the_app_replace_the_conversion_and_keep_the_original(tmp_path: Path) -> None:
    make_library(tmp_path)
    folder = tmp_path / "pieces" / "a_b"
    folder.mkdir()
    (folder / "a_b__x.pdf").write_bytes(b"%PDF")
    (folder / "a_b__x.musicxml").write_text("<converted/>")
    (folder / "a_b__x.musicxml.fixed").write_text("<fixed/>")
    (folder / "a_b__y.musicxml.fixed").write_text("<orphan/>")  # no score to replace: left alone
    lib = Library(tmp_path)
    assert lib.apply_fixes() == ["a_b/a_b__x.musicxml"]
    assert (folder / "a_b__x.musicxml").read_text() == "<fixed/>"
    assert (folder / "a_b__x.musicxml.orig").read_text() == "<converted/>"
    assert not (folder / "a_b__x.musicxml.fixed").exists()
    (folder / "a_b__x.musicxml.fixed").write_text("<fixed again/>")
    assert lib.apply_fixes() == ["a_b/a_b__x.musicxml"]
    assert (folder / "a_b__x.musicxml.orig").read_text() == "<converted/>"  # the first original is kept
    assert [f["name"] for p in lib.index()["pieces"] if p["id"] == "a_b" for f in p["files"]] == ["a_b__x.pdf"]


def test_index_counts_instruments_and_bars_and_remembers_them(tmp_path: Path, monkeypatch) -> None:
    import zipfile

    import lento_library.library as library

    make_library(tmp_path)
    bach = tmp_path / "pieces" / "bach_cello-suite-1-prelude_bwv1007" / "bach_cello-suite-1-prelude_bwv1007__barenreiter.musicxml"
    bars = '<measure number="0" implicit="yes"/>' + "".join(f'<measure number="{i}"><note/></measure>' for i in range(1, 6))
    bach.write_text('<score-partwise><part-list><score-part id="P1"/><score-part id="P2"/></part-list>'
                    f'<part id="P1">{bars}</part><part id="P2">{bars}</part></score-partwise>')
    swan = tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__imslp.mxl"
    with zipfile.ZipFile(swan, "w") as z:
        z.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>')
        z.writestr("score.xml", '<score-partwise><part-list><score-part id="P1"/></part-list><part id="P1">'
                                + '<measure number="1"/>' * 3 + "</part></score-partwise>")
    pieces = {p["id"]: p for p in Library(tmp_path).index()["pieces"]}
    first = pieces["bach_cello-suite-1-prelude_bwv1007"]["files"][0]
    assert (first["instruments"], first["bars"]) == (2, 5)  # on the PDF's entry, for the MusicXML beside it; pickup not counted
    only = pieces["saint-saens_the-swan"]["files"][0]
    assert (only["instruments"], only["bars"]) == (1, 3)
    assert (tmp_path / "requests" / "_sizes.json").is_file()

    # the next rebuild reads the counts from requests/_sizes.json, not the scores
    monkeypatch.setattr(library, "score_size", lambda p: (_ for _ in ()).throw(AssertionError(f"re-read {p.name}")))
    again = {p["id"]: p for p in Library(tmp_path).index()["pieces"]}
    assert again["saint-saens_the-swan"]["files"][0]["bars"] == 3


def test_add_from_inbox_links_waiting_collection(tmp_path: Path) -> None:
    """A collection made after splitting a PDF holds its pieces as inbox paths; filing one swaps in its piece_id."""
    import json

    make_library(tmp_path)
    lib = Library(tmp_path)
    folder = tmp_path / "inbox" / "Suites (split)"
    folder.mkdir(parents=True)
    (folder / "01 Suite 1.pdf").write_bytes(b"%PDF /Type /Page")
    (folder / "02 Suite 2.pdf").write_bytes(b"%PDF /Type /Page")
    lists = {
        "format": "lento-lists",
        "version": 1,
        "favorites": {},
        "setlists": {
            "s1": {
                "id": "s1",
                "name": "Suites",
                "pieces": ["inbox:inbox/Suites (split)/01 Suite 1.pdf", "inbox:inbox/Suites (split)/02 Suite 2.pdf"],
                "created": 5,
                "updated": 5,
            },
            "s2": {"id": "s2", "name": "Other", "pieces": ["faure_elegie_op24"], "created": 1, "updated": 1},
        },
    }
    (tmp_path / "lento-lists.json").write_text(json.dumps(lists), encoding="utf-8")
    lib.add(folder / "02 Suite 2.pdf", "bach_cello-suite-2", "score")
    got = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))["setlists"]
    assert got["s1"]["pieces"] == ["inbox:inbox/Suites (split)/01 Suite 1.pdf", "bach_cello-suite-2"]
    assert got["s1"]["updated"] > 5
    assert got["s2"] == lists["setlists"]["s2"]


def _found(lib: Library) -> dict[str, str]:
    return {f["name"]: f["discovered"] for p in lib.index()["pieces"] for f in p["files"]}


def test_discovered_backfills_from_file_time_and_then_stays(tmp_path: Path) -> None:
    import os
    import sys

    from lento_library.library import _stamp

    make_library(tmp_path)
    swan = tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__imslp.mxl"
    os.utime(swan, (1_600_000_000, 1_600_000_000))
    # Linux has no creation time, so the modified time stands in; Windows and macOS give the real one
    found = "2020-09-13T12:26:40Z" if sys.platform.startswith("linux") else _stamp(swan.stat().st_birthtime)
    lib = Library(tmp_path)
    first = _found(lib)
    assert first["saint-saens_the-swan__imslp.mxl"] == found
    assert (tmp_path / "requests" / "_discovered.json").exists()
    swan.write_bytes(b"PK changed")  # edited later: still discovered when first found
    assert _found(lib) == first
    data = lib.index()
    bach = data["pieces"][0]
    assert bach["discovered"] == min(bach["files"][0]["discovered"], bach["files"][0]["musicxml_discovered"])


def test_discovered_keeps_date_when_moved_or_briefly_gone(tmp_path: Path) -> None:
    import os

    make_library(tmp_path)
    old = tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__imslp.mxl"
    os.utime(old, (1_600_000_000, 1_600_000_000))
    lib = Library(tmp_path)
    was = _found(lib)["saint-saens_the-swan__imslp.mxl"]
    # moved to another piece under a new name (organize, or by hand): same size and modified time
    (tmp_path / "pieces" / "saint-saens_le-cygne").mkdir()
    new = tmp_path / "pieces" / "saint-saens_le-cygne" / "saint-saens_le-cygne__imslp.mxl"
    old.rename(new)
    os.utime(new, (1_600_000_000, 1_600_000_000))
    assert _found(lib)["saint-saens_le-cygne__imslp.mxl"] == was
    # gone for a while (Drive syncing), then back: keeps its date
    moved = tmp_path / "away.mxl"
    new.rename(moved)
    assert "saint-saens_le-cygne__imslp.mxl" not in _found(lib)
    moved.write_bytes(b"PK other")  # back, changed, so it can only be matched by name
    moved.rename(new)
    assert _found(lib)["saint-saens_le-cygne__imslp.mxl"] == was


def test_discovered_new_file_is_never_in_the_future_and_gone_ones_expire(tmp_path: Path) -> None:
    from lento_library.library import Discovered

    make_library(tmp_path)
    p = tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__imslp.mxl"
    store = tmp_path / "requests" / "_discovered.json"
    d = Discovered(store, now=1_000_000_000)  # a clock earlier than the file's own time
    e: dict = {}
    d.note(p, e, "discovered")
    d.resolve()
    assert e["discovered"] == "2001-09-09T01:46:40Z"
    d.save()
    p.unlink()
    d = Discovered(store, now=1_000_000_000 + 86400)
    d.resolve()
    d.save()
    assert json.loads(store.read_text())["files"]["saint-saens_the-swan/saint-saens_the-swan__imslp.mxl"]["gone"]
    d = Discovered(store, now=1_000_000_000 + 40 * 86400)
    d.resolve()
    d.save()
    assert json.loads(store.read_text())["files"] == {}


def test_a_soundslice_export_beside_its_pdf_replaces_the_reading_and_goes_back_to_review(tmp_path: Path) -> None:
    make_library(tmp_path)
    folder = tmp_path / "pieces" / "a_b"
    folder.mkdir()
    (folder / "a_b__x.pdf").write_bytes(b"%PDF")
    (folder / "a_b__x.musicxml").write_text("<converted/>")
    (folder / "a_b__x.review.json").write_text('{"verdict": "rejected"}')
    (folder / "a_b__x.quality.json").write_text('{"level": "unreliable"}')
    note = "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>"
    score = (
        "<score-partwise><part-list><score-part id='P1'><part-name>Cello</part-name></score-part></part-list>"
        f"<part id='P1'><measure number='1'><attributes><divisions>1</divisions></attributes>{note}</measure></part>"
        "</score-partwise>"
    )
    (folder / "a_b__x-soundslice.musicxml").write_text(score)
    (folder / "a_b__y-soundslice.musicxml").write_text(score)  # no PDF of that name: left alone
    lib = Library(tmp_path)
    assert lib.apply_outside_readings() == ["a_b/a_b__x.musicxml (Soundslice)"]
    assert "<part-name>Cello</part-name>" in (folder / "a_b__x.musicxml").read_text()
    assert (folder / "a_b__x.musicxml.orig").read_text() == "<converted/>"
    assert not (folder / "a_b__x-soundslice.musicxml").exists()
    assert not (folder / "a_b__x.review.json").exists()
    assert not (folder / "a_b__x.quality.json").exists()  # read cleanly: the old warnings go
    assert (folder / "a_b__y-soundslice.musicxml").exists()
    assert lib.apply_outside_readings() == []
