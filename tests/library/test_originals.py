"""Originals (pre-split) (lento_library/originals.py): a book PDF and its files leave the library after it is split,
with its catalog rows, nothing deleted, and put back on request."""

from __future__ import annotations

import json
from pathlib import Path

from lento_library import cli, make_pdfs, organize, originals, split_scan
from lento_library.library import REQUESTS, Library
from test_library import make_library

PID = "bach_cello-suite-1-prelude_bwv1007"
PDF = f"{PID}__barenreiter.pdf"


def setup(tmp_path: Path) -> Library:
    make_library(tmp_path)
    folder = tmp_path / "pieces" / PID
    (folder / f"{PID}__barenreiter.musicxml.review.json").write_text("{}", encoding="utf-8")
    # another PDF whose name starts the same: it and its MusicXML stay
    (folder / f"{PID}__barenreiter.cello.pdf").write_bytes(b"%PDF")
    (folder / f"{PID}__barenreiter.cello.musicxml").write_text("<score-partwise/>")
    return Library(tmp_path)


def split_list(lib: Library, *entries: tuple[str, str, str]) -> None:
    data = {"format": "lento-split", "version": 1,
            "entries": {f"{p}/{f}": {"piece": p, "pdf": f, "title": p, "state": s, "flagged": 1, "at": 2} for p, f, s in entries}}
    (lib.root / originals.SPLIT_FILE).write_text(json.dumps(data), encoding="utf-8")


def test_move_takes_the_pdf_its_files_and_catalog_row_out_of_the_library(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    res = originals.move(lib, PID, PDF)
    assert res["ok"]
    dest = tmp_path / originals.FOLDER / PID
    assert sorted(p.name for p in dest.iterdir()) == sorted(
        [PDF, f"{PID}__barenreiter.musicxml", f"{PID}__barenreiter.musicxml.review.json"])
    left = sorted(p.name for p in (tmp_path / "pieces" / PID).iterdir())
    assert left == [f"{PID}__barenreiter.cello.musicxml", f"{PID}__barenreiter.cello.pdf", "notes.txt"]
    assert not any(r["file"] == PDF for r in lib.catalog())
    assert [r["file"] for r in originals._read_csv(tmp_path / originals.FOLDER / originals.CATALOG)] == [PDF]
    # nothing in Lento reads it any more
    assert all(f["name"] != PDF for p in lib.index()["pieces"] for f in p["files"])
    assert all(p.name != PDF for p in split_scan.library_pdfs(lib))
    assert all(originals.FOLDER not in p.parts for p in organize.scan(lib))
    assert not [p for p in lib.check().problems if PDF in p]  # no catalog row for a missing file


def test_put_back_undoes_the_move(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    before = sorted(p.name for p in (tmp_path / "pieces" / PID).iterdir())
    originals.move(lib, PID, PDF)
    res = originals.put_back(lib, PID, PDF)
    assert res["ok"]
    assert sorted(p.name for p in (tmp_path / "pieces" / PID).iterdir()) == before
    assert any(r["file"] == PDF for r in lib.catalog())
    assert not (tmp_path / originals.FOLDER / PID).exists()
    assert not originals._read_csv(tmp_path / originals.FOLDER / originals.MOVED)


def test_an_emptied_piece_folder_goes_and_a_second_copy_gets_its_own_folder(tmp_path: Path) -> None:
    lib = Library(tmp_path)
    for _ in range(2):
        d = tmp_path / "pieces" / "x_book"
        d.mkdir(parents=True)
        (d / "x_book__score.pdf").write_bytes(b"%PDF")
        assert originals.move(lib, "x_book", "x_book__score.pdf")["ok"]
        assert not d.exists()
    assert (tmp_path / originals.FOLDER / "x_book" / "x_book__score.pdf").is_file()
    assert (tmp_path / originals.FOLDER / "x_book (2)" / "x_book__score.pdf").is_file()


def test_move_refuses_paths_outside_the_library_and_is_fine_twice(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    assert not originals.move(lib, "..", "catalog.csv")["ok"]
    assert not originals.move(lib, PID, "../../catalog.csv")["ok"]
    assert (tmp_path / "catalog.csv").is_file()
    assert originals.move(lib, PID, PDF)["ok"]
    again = originals.move(lib, PID, PDF)  # the app asked twice (two devices): nothing more to do
    assert again["ok"] and "already" in again["message"]


def test_move_split_moves_only_pdfs_marked_split_and_still_there(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    split_list(lib, (PID, PDF, "done"), (PID, f"{PID}__barenreiter.cello.pdf", "flagged"), ("gone_piece", "a.pdf", "done"))
    assert originals.split_done(lib) == [(PID, PDF)]
    res = originals.move_split(lib)
    assert res["ok"] and res["moved"] == [f"{PID}/{PDF}"]
    assert originals.split_done(lib) == []


def test_watcher_requests_are_answered(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    req = tmp_path / REQUESTS
    req.mkdir()
    (req / "original__1.json").write_text(json.dumps({"step": "move", "piece": PID, "pdf": PDF}), encoding="utf-8")
    (req / "original__2.json").write_text(json.dumps({"step": "put-back", "piece": PID, "pdf": PDF}), encoding="utf-8")
    (req / "original__3.json").write_text(json.dumps({"step": "delete"}), encoding="utf-8")
    res = originals.handle_requests(lib)
    assert [(r["id"], r["ok"]) for r in res] == [("1", True), ("2", True), ("3", False)]
    assert not originals.requests(lib)
    answers = json.loads((req / originals.ANSWERS).read_text(encoding="utf-8"))
    assert [r["step"] for r in answers["recent"]] == ["move", "put-back", "delete"]
    assert (tmp_path / "pieces" / PID / PDF).is_file()


def test_cli_lists_and_moves(tmp_path: Path, capsys) -> None:
    lib = setup(tmp_path)
    split_list(lib, (PID, PDF, "done"))
    assert cli.main(["originals", "--root", str(tmp_path)]) == 0
    assert "1 PDF(s) marked split" in capsys.readouterr().out
    assert cli.main(["originals", "move-split", "--yes", "--root", str(tmp_path)]) == 0
    assert (tmp_path / originals.FOLDER / PID / PDF).is_file()
    assert json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert cli.main(["originals", "put-back", f"{PID}/{PDF}", "--root", str(tmp_path)]) == 0
    assert (tmp_path / "pieces" / PID / PDF).is_file()


def test_the_watcher_moves_the_original_and_rebuilds_library_json(tmp_path: Path, monkeypatch) -> None:
    from lento_library import watch

    lib = setup(tmp_path)
    monkeypatch.setattr(watch, "lookup_newfiles", lambda lib: float("inf"))
    monkeypatch.setattr(watch, "check_library_details", lambda lib: float("inf"))
    (tmp_path / REQUESTS).mkdir()
    (tmp_path / REQUESTS / "original__a.json").write_text(json.dumps({"step": "move", "piece": PID, "pdf": PDF}), encoding="utf-8")
    watch.run(lib, ["true"], "no", once=True)
    assert (tmp_path / originals.FOLDER / PID / PDF).is_file()
    index = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert all(f["name"] != PDF for p in index["pieces"] for f in p["files"])


def test_delete_from_pdf_review_moves_to_a_recoverable_folder_and_undelete_puts_it_back(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    (tmp_path / REQUESTS).mkdir(exist_ok=True)
    (tmp_path / REQUESTS / "original__d1.json").write_text(json.dumps({"id": "d1", "step": "delete", "piece": PID, "pdf": PDF}))
    [res] = originals.handle_requests(lib)
    assert res["ok"] and res["step"] == "delete" and res["moved"]
    bin_ = tmp_path / originals.DELETED / PID
    assert (bin_ / PDF).is_file() and (bin_ / f"{PID}__barenreiter.musicxml").is_file()  # nothing actually deleted
    assert not (tmp_path / "pieces" / PID / PDF).exists()
    assert not (tmp_path / originals.FOLDER).exists()  # not mixed up with split originals
    assert all(f["name"] != PDF for p in lib.index()["pieces"] for f in p["files"])
    assert all(originals.DELETED not in p.parts for p in organize.scan(lib))  # never offered as a new download
    (tmp_path / REQUESTS / "original__d2.json").write_text(json.dumps({"id": "d2", "step": "undelete", "piece": PID, "pdf": PDF}))
    [res] = originals.handle_requests(lib)
    assert res["ok"] and (tmp_path / "pieces" / PID / PDF).is_file()
    assert any(r["file"] == PDF for r in lib.catalog())


def test_deleting_a_musicxml_from_the_library_leaves_its_pdf(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    xml = f"{PID}__barenreiter.musicxml"
    (tmp_path / REQUESTS).mkdir(exist_ok=True)
    (tmp_path / REQUESTS / "original__x1.json").write_text(json.dumps({"id": "x1", "step": "delete", "piece": PID, "pdf": xml}))
    [res] = originals.handle_requests(lib)
    assert res["ok"], res
    bin_ = tmp_path / originals.DELETED / PID
    assert sorted(p.name for p in bin_.iterdir()) == sorted([xml, f"{xml}.review.json"])
    here = tmp_path / "pieces" / PID
    assert (here / PDF).is_file() and (here / f"{PID}__barenreiter.cello.musicxml").is_file()
    assert any(r["file"] == PDF for r in lib.catalog())  # the PDF's catalog row stays
    (tmp_path / REQUESTS / "original__x2.json").write_text(json.dumps({"id": "x2", "step": "undelete", "piece": PID, "pdf": xml}))
    [res] = originals.handle_requests(lib)
    assert res["ok"] and (here / xml).is_file() and (here / f"{xml}.review.json").is_file()


def test_deleting_a_musicxml_takes_the_pdf_made_from_it_and_undo_brings_both_back(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    here = tmp_path / "pieces" / PID
    xml, pdf = here / f"{PID}__score.mxl", here / f"{PID}__score.pdf"
    xml.write_bytes(b"music")
    pdf.write_bytes(b"%PDF-drawn")
    make_pdfs.write_record(pdf, xml, "musescore")
    make_pdfs.catalog_row(lib, pdf, "musescore")
    before = sorted(p.name for p in here.iterdir())
    res = originals.move(lib, PID, xml.name, originals.DELETED)
    assert res["ok"] and sorted(Path(m).name for m in res["moved"]) == [xml.name, pdf.name, f"{PID}__score.rendered.json"]
    assert (here / PDF).is_file()  # the piece's scan is another score
    assert not any(r["file"] == pdf.name for r in lib.catalog())
    res = originals.put_back(lib, PID, xml.name, originals.DELETED)
    assert res["ok"] and sorted(p.name for p in here.iterdir()) == before
    assert any(r["file"] == pdf.name for r in lib.catalog())
    assert all(x != xml for x, _, _ in make_pdfs.todo(lib, [PID], {}))  # still up to date: not drawn again


def test_a_made_pdf_stays_when_it_was_replaced_or_another_musicxml_still_has_its_name(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    here = tmp_path / "pieces" / PID
    xml, pdf = here / f"{PID}__score.mxl", here / f"{PID}__score.pdf"
    xml.write_bytes(b"music")
    pdf.write_bytes(b"%PDF-drawn")
    make_pdfs.write_record(pdf, xml, "musescore")
    twin = xml.with_suffix(".musicxml")
    twin.write_bytes(b"music")
    assert originals.musicxml_files(twin) == [twin]
    twin.unlink()
    pdf.write_bytes(b"%PDF-my own scan")
    assert originals.musicxml_files(xml) == [xml]


def test_deleting_a_whole_piece_moves_its_folder_and_catalog_rows_and_comes_back(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    here = tmp_path / "pieces" / PID
    names = sorted(p.name for p in here.iterdir())
    (tmp_path / REQUESTS).mkdir(exist_ok=True)
    (tmp_path / REQUESTS / "original__w1.json").write_text(json.dumps({"id": "w1", "step": "delete-piece", "piece": PID}))
    [res] = originals.handle_requests(lib)
    assert res["ok"] and res["step"] == "delete-piece", res
    assert not here.exists()
    assert sorted(p.name for p in (tmp_path / originals.DELETED / PID).iterdir()) == names
    assert not any(r["piece_id"] == PID for r in lib.catalog())
    assert all(p["id"] != PID for p in lib.index()["pieces"])
    (tmp_path / REQUESTS / "original__w2.json").write_text(json.dumps({"id": "w2", "step": "undelete-piece", "piece": PID}))
    [res] = originals.handle_requests(lib)
    assert res["ok"] and sorted(p.name for p in here.iterdir()) == names
    assert any(r["piece_id"] == PID for r in lib.catalog())


def test_practice_logs_go_with_a_deleted_piece_and_come_back_and_stay_while_a_file_does(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    here = tmp_path / "pieces" / PID
    log = here / originals.LOG_FOLDER / "Practice log 2026-12-24.md"
    log.parent.mkdir()
    log.write_text("# Practice log", encoding="utf-8")
    assert originals.move(lib, PID, originals.WHOLE, originals.DELETED)["ok"]
    assert not here.exists()  # an empty folder left behind would show as a piece with no files
    assert (tmp_path / originals.DELETED / PID / originals.LOG_FOLDER / log.name).is_file()
    assert originals.put_back(lib, PID, originals.WHOLE, originals.DELETED)["ok"]
    assert log.read_text(encoding="utf-8") == "# Practice log"
    assert not (tmp_path / originals.DELETED / PID).exists()
    before = lib.fingerprint()
    log.write_text("# Practice log, longer", encoding="utf-8")
    assert lib.fingerprint() == before  # a new log doesn't make the PC rebuild library.json
    (here / "other.pdf").write_bytes(b"%PDF")
    [pdf, *_] = [p.name for p in here.glob("*.pdf") if p.name != "other.pdf"]
    assert originals.move(lib, PID, pdf)["ok"]
    assert log.is_file()


def test_delete_piece_refuses_a_path(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    assert not originals.handle_request(lib, {"id": "z", "step": "delete-piece", "piece": "../x"})["ok"]


def test_a_batch_delete_writes_library_json_once_and_keeps_the_heartbeat(tmp_path: Path, monkeypatch) -> None:
    from lento_library import watch

    lib = setup(tmp_path)
    for i in range(3):  # three more pieces to delete in one batch
        other = tmp_path / "pieces" / f"extra_piece-{i}"
        other.mkdir()
        (other / f"extra_piece-{i}__score.pdf").write_bytes(b"%PDF")
    (tmp_path / REQUESTS).mkdir(exist_ok=True)
    for i, pid in enumerate([PID, *(f"extra_piece-{i}" for i in range(3))]):
        (tmp_path / REQUESTS / f"original__b{i}.json").write_text(json.dumps({"id": f"b{i}", "step": "delete-piece", "piece": pid}))
    writes = []
    real = Library.write_index
    monkeypatch.setattr(Library, "write_index", lambda self, why="": writes.append(1) or real(self, why))
    status = watch.Status(lib, 30)
    states = []
    real_write = watch.Status.write
    monkeypatch.setattr(watch.Status, "write", lambda self, state, *a, **k: states.append(state) or real_write(self, state, *a, **k))
    assert watch.handle_originals(lib, status)
    assert len(writes) == 1
    assert states[0] == "organizing" and states[-1] == "idle"
    assert not originals.requests(lib)
    assert not watch.handle_originals(lib, status)  # nothing asked: no index write
    assert len(writes) == 1
