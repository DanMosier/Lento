"""Work that isn't a conversion goes on while a long conversion batch runs, not only after it (Daniel 2026-12-17:
a 19-PDF batch plus 30 more queued kept new pieces waiting in inbox/ for hours)."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest

from lento_library import cli, organize, watch
from lento_library.library import Library


def _old(p: Path) -> None:
    t = time.time() - organize.SETTLE_S - 5  # whole: Drive has finished writing it
    import os

    os.utime(p, (t, t))


def test_inbox_is_filed_in_the_middle_of_a_conversion_batch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    piece = tmp_path / "pieces" / "popper_requiem"
    piece.mkdir(parents=True)
    (piece / "popper_requiem__score.pdf").write_bytes(b"%PDF")
    req = tmp_path / "requests"
    req.mkdir()
    (req / "convert__popper_requiem__score.json").write_text(json.dumps({"asked": "now"}), encoding="utf-8")
    (tmp_path / "inbox").mkdir()
    new = tmp_path / "inbox" / "Bach - Cello Suite No. 1.pdf"
    new.write_bytes(b"%PDF")
    _old(new)
    filed_during = []

    def slow_batch(lib, pdfs, cmd, gpu, on_folder=None, on_line=None, on_tick=None, **kw):
        for _ in range(3):  # a long homr run: the heartbeat ticks every 10 s
            on_tick()
        filed_during.append(not new.exists())
        for p in pdfs:
            (lib.root / "requests" / f"convert__{p.stem}.json").unlink(missing_ok=True)
        return []

    monkeypatch.setattr(cli, "convert_pdfs", slow_batch)
    monkeypatch.setattr(watch, "check_scans", lambda lib, stop=None: {"checked": 0, "poor": 0, "left": 0})
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True)
    assert filed_during == [True]
    assert (tmp_path / "pieces" / "unknown_bach-cello-suite-no-1" / "unknown_bach-cello-suite-no-1__score.pdf").is_file()
    assert (tmp_path / "inbox").is_dir()


def test_mid_batch_looks_at_most_every_inbox_check(tmp_path: Path) -> None:
    clock = [1000.0]
    lib = Library(tmp_path)
    indexer = watch.Indexer(lib, clock=lambda: clock[0])
    intake = watch.Intake(lib, indexer, clock=lambda: clock[0])
    (tmp_path / "inbox").mkdir()
    intake.mid_batch()  # nothing there yet
    f = tmp_path / "inbox" / "Bach - Cello Suite No. 1.pdf"
    f.write_bytes(b"%PDF")
    _old(f)
    clock[0] += 5
    intake.mid_batch()  # too soon after the last look
    assert f.exists() and not intake.moved
    clock[0] += watch.INBOX_CHECK
    intake.mid_batch()
    assert not f.exists() and intake.moved
    assert indexer.dirty  # library.json shows it at the batch's next rebuild, not at once


def test_app_requests_are_done_mid_batch_but_not_on_the_piece_converting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Daniel 2026-12-17: conversions shouldn't hold up other jobs. A delete asked from the app is done while the
    batch converts, except one for the piece converting now, which waits for the batch; the status keeps showing
    the conversion."""
    for pid in ("popper_requiem", "bach_cello-suite-no-1"):
        (tmp_path / "pieces" / pid).mkdir(parents=True)
        (tmp_path / "pieces" / pid / f"{pid}__score.pdf").write_bytes(b"%PDF")
    req = tmp_path / "requests"
    req.mkdir()
    (req / "convert__popper_requiem__score.json").write_text(json.dumps({"asked": "now"}), encoding="utf-8")
    status_file = req / "_status.json"
    seen = {}

    def slow_batch(lib, pdfs, cmd, gpu, on_folder=None, on_line=None, on_tick=None, **kw):
        for pid in ("bach_cello-suite-no-1", "popper_requiem"):
            (req / f"original__{pid}.json").write_text(json.dumps({"step": "delete-piece", "piece": pid}), encoding="utf-8")
        on_folder(1, 1, pdfs[0].parent, pdfs)  # the folder starts converting: a look at what the app asked
        seen["other gone"] = not (tmp_path / "pieces" / "bach_cello-suite-no-1").exists()
        seen["busy kept"] = (tmp_path / "pieces" / "popper_requiem").is_dir()
        seen["state"] = json.loads(status_file.read_text(encoding="utf-8"))["state"]
        (req / "convert__popper_requiem__score.json").unlink()
        return []

    monkeypatch.setattr(cli, "convert_pdfs", slow_batch)
    monkeypatch.setattr(watch, "check_scans", lambda lib, stop=None: {"checked": 0, "poor": 0, "left": 0})
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True)
    assert seen == {"other gone": True, "busy kept": True, "state": "converting"}
    assert not (tmp_path / "pieces" / "popper_requiem").exists()  # done after the batch, in the same look
    assert not list(req.glob("original__*.json"))
