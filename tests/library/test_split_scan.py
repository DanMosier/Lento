"""Finding library PDFs worth splitting (lento_library/split_scan.py): reading a PDF, marking each one checked, the
app's start/stop requests, and the watcher doing it a little at a time."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path

import numpy as np
from PIL import Image

from lento_library import split_scan, watch
from lento_library.library import REQUESTS, Library
from test_split_detect import flat, page


def write_pdf(path: Path, pages: list[np.ndarray]) -> Path:
    """A PDF of page pictures (a scan, so no text in it)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    ims = [Image.fromarray(p).convert("RGB") for p in pages]
    ims[0].save(path, "PDF", resolution=96, save_all=True, append_images=ims[1:])
    return path


def book_pages() -> list[np.ndarray]:
    """Two pieces: the second starts at the top of page 3, indented under a title, after a final barline."""
    return [
        page(flat([180, 290, 400, 510, 620, 730, 840], {0: {"indent": True, "title": True}})),
        page(flat([60, 170, 280, 390, 500, 610, 720, 830], {7: {"final": True}})),
        page(flat([180, 290, 400, 510, 620, 730, 840], {0: {"indent": True, "title": True}})),
        page(flat([60, 170, 280, 390, 500, 610, 720, 830])),
    ]


def one_piece() -> list[np.ndarray]:
    return [page(flat([180, 290, 400, 510], {0: {"indent": True, "title": True}})), page(flat([60, 170, 280, 390]))]


def make_lib(tmp_path: Path) -> Library:
    root = tmp_path / "lib"
    write_pdf(root / "pieces" / "dotzauer-f_12-studies-op-54" / "dotzauer-f_12-studies-op-54__score.pdf", book_pages())
    write_pdf(root / "pieces" / "bach-js_air" / "bach-js_air__cello.pdf", one_piece())
    return Library(root)


def results(lib: Library) -> dict:
    return json.loads((lib.root / REQUESTS / split_scan.RESULTS).read_text(encoding="utf-8"))


def ask(lib: Library, step: str, n: int = 1) -> None:
    d = lib.root / REQUESTS
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{split_scan.REQ_PREFIX}{n}.json").write_text(json.dumps({"step": step}), encoding="utf-8")


def test_reads_a_pdf_and_finds_where_the_second_piece_starts(tmp_path: Path) -> None:
    res = split_scan.scan_pdf(write_pdf(tmp_path / "a.pdf", book_pages()))
    assert res is not None
    assert res["pages"] == 4 and res["pieces"] == 2
    assert [c["page"] for c in res["cuts"]] == [3]
    assert "first line indented" in res["cuts"][0]["why"]
    assert split_scan.suggested(res)
    single = split_scan.scan_pdf(write_pdf(tmp_path / "b.pdf", one_piece()))
    assert single is not None and single["pieces"] == 1 and single["kind"] == "one" and not split_scan.suggested(single)


def test_a_broken_pdf_is_checked_with_its_error(tmp_path: Path) -> None:
    bad = tmp_path / "bad.pdf"
    bad.write_bytes(b"not a pdf")
    res = split_scan.scan_pdf(bad)
    assert res is not None and "error" in res and not split_scan.suggested(res)


def test_kinds() -> None:
    assert split_scan.kind(1, [1], 0) == "one"
    assert split_scan.kind(5, [1, 1, 1, 1, 1], 0, "dotzauer-f_12-studies-op-54") == "set"
    assert split_scan.kind(2, [1, 1], 2, "anything") == "set"  # bookmarks
    assert split_scan.kind(2, [3, 1], 0, "neruda_mazurka-no-6") == "parts"
    assert split_scan.kind(3, [1, 1, 1], 0, "breval_cello-sonata-op-40-no-1") == "pieces"
    assert split_scan.kind(3, [1, 1, 1], 0, "bach-js_cello-suite-no-1") == "set"
    assert split_scan.kind(3, [1, 1, 1], 0, "x_sonatas-op-5") == "set"


def test_marks_each_pdf_checked_and_reads_only_new_or_changed_ones(tmp_path: Path) -> None:
    lib = make_lib(tmp_path)
    n = split_scan.scan(lib)
    assert n == {"checked": 2, "found": 1, "left": 0}
    data = results(lib)
    assert data["state"] == "done" and data["total"] == 2 and data["checked"] == 2 and data["suggested"] == 1
    entry = data["files"]["dotzauer-f_12-studies-op-54/dotzauer-f_12-studies-op-54__score.pdf"]
    assert entry["pieces"] == 2 and entry["kind"] == "set" and entry["cuts"][0]["page"] == 3
    assert split_scan.scan(lib)["checked"] == 0  # all checked: nothing read again

    # a changed PDF is read again; a removed one leaves the results
    air = lib.pieces / "bach-js_air" / "bach-js_air__cello.pdf"
    write_pdf(air, book_pages())
    os.utime(air, (1, 1))
    (lib.pieces / "dotzauer-f_12-studies-op-54" / "dotzauer-f_12-studies-op-54__score.pdf").unlink()
    assert split_scan.scan(lib) == {"checked": 1, "found": 1, "left": 0}
    data = results(lib)
    assert list(data["files"]) == ["bach-js_air/bach-js_air__cello.pdf"] and data["total"] == 1


def test_budget_and_stop_leave_the_rest_for_later(tmp_path: Path) -> None:
    lib = make_lib(tmp_path)
    assert split_scan.scan(lib, budget_s=0) == {"checked": 1, "found": 0, "left": 1}  # one PDF (bach-js_air) always finishes
    assert results(lib)["checked"] == 1
    assert split_scan.scan(lib, stop=lambda: True)["checked"] == 0
    assert split_scan.scan(lib)["left"] == 0


def test_requests_from_the_app(tmp_path: Path) -> None:
    lib = make_lib(tmp_path)
    assert not split_scan.wanted(lib)
    ask(lib, "start")
    assert split_scan.handle_requests(lib) == ["start"]
    assert split_scan.wanted(lib) and not split_scan.requests(lib)
    split_scan.scan(lib)
    assert not split_scan.wanted(lib)  # done
    ask(lib, "again")
    split_scan.handle_requests(lib)
    assert results(lib)["files"] == {} and split_scan.wanted(lib)
    ask(lib, "stop")
    split_scan.handle_requests(lib)
    assert results(lib)["state"] == "stopped" and not split_scan.wanted(lib)


def test_the_watcher_scans_when_asked_and_gives_way_to_requests(tmp_path: Path, monkeypatch) -> None:
    lib = make_lib(tmp_path)
    monkeypatch.setattr(watch, "lookup_newfiles", lambda lib: float("inf"))
    watch.run(lib, ["true"], "no", once=True)
    assert not (lib.root / REQUESTS / split_scan.RESULTS).exists()  # not asked: nothing read
    ask(lib, "start")
    watch.run(lib, ["true"], "no", once=True)
    data = results(lib)
    assert data["checked"] == 2 and data["state"] == "done"

    # a conversion asked for meanwhile stops the scan between PDFs
    ask(lib, "again")
    split_scan.handle_requests(lib)
    (lib.root / REQUESTS / "convert__x.json").write_text("{}", encoding="utf-8")
    assert watch.scan_for_splits(lib) is True  # PDFs left
    assert results(lib)["checked"] == 0
    stop = threading.Event()
    stop.set()
    assert watch.scan_for_splits(lib, stop) is True


def test_cli(tmp_path: Path, capsys) -> None:
    from lento_library import cli

    lib = make_lib(tmp_path)
    assert cli.main(["split-scan", "--root", str(lib.root), "--limit", "1"]) == 0
    assert "1 not read yet" in capsys.readouterr().out
    assert cli.main(["split-scan", "--root", str(lib.root)]) == 0
    out = capsys.readouterr().out
    assert "dotzauer-f_12-studies-op-54__score.pdf: 2 pieces (set)" in out
