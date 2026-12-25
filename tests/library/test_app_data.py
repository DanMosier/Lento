"""Lento's own files kept in <library>/Lento App Data (lento_library/app_data.py), asked for by Daniel 2026-12-25."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

import pytest

from lento_library import app_data, launcher, lanes, originals, watch
from lento_library.library import APP_DATA, APP_FOLDERS, COLUMNS, Library

SHEET = "Cello Master Repertoire List.gsheet"
PID = "bach_suite-1"


@pytest.fixture(autouse=True)
def fresh(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(app_data, "_failed_at", {})
    monkeypatch.setattr(app_data, "TRY_WAIT", 0.0)


def make(root: Path, asked: bool = True) -> Library:
    d = root / "pieces" / PID
    d.mkdir(parents=True)
    (d / f"{PID}__score.pdf").write_bytes(b"%PDF")
    for n in ("inbox", "Practice log", *APP_FOLDERS):
        (root / n).mkdir()
        (root / n / "x.txt").write_text(n)
    for n in (SHEET, "Top 100.gsheet", "library.json", "lento-secrets.json", "organize-plan.old.csv", "organize-log.csv"):
        (root / n).write_text(n)
    lib = Library(root)
    lib.write_catalog([{**dict.fromkeys(COLUMNS, ""), "piece_id": PID, "file": f"{PID}__score.pdf", "variant": "score", "title": "Suite"}])
    if asked:
        (root / "requests" / app_data.ASKED).write_text("{}")
    return lib


def test_everything_but_the_music_and_the_kept_sheet_moves(tmp_path: Path) -> None:
    make(tmp_path)
    lib = Library(tmp_path)
    assert "moved" in app_data.at_start(lib)[0]
    assert {p.name for p in tmp_path.iterdir()} == {"pieces", "inbox", "Practice log", SHEET, APP_DATA}
    assert {p.name for p in (tmp_path / APP_DATA).iterdir()} == {
        *APP_FOLDERS, "Top 100.gsheet", "library.json", "lento-secrets.json", "organize-plan.old.csv", "organize-log.csv", "catalog.csv"}
    assert lib.catalog()[0]["title"] == "Suite" and Library(tmp_path).catalog()
    path, n = lib.write_index()
    assert n == 1 and path == tmp_path / APP_DATA / "library.json"
    assert not app_data.wanted(lib) and app_data.at_start(lib) == []


def test_nothing_moves_until_an_updated_app_asks(tmp_path: Path) -> None:
    lib = make(tmp_path, asked=False)
    assert app_data.at_start(lib) == [] and lib.data == tmp_path


def test_paths_in_older_records_still_lead_to_the_files(tmp_path: Path) -> None:
    lib = make(tmp_path)
    assert originals.move(lib, PID, f"{PID}__score.pdf", originals.DELETED)["ok"]
    app_data.at_start(lib)
    f = lib.at("_cleaned/x.txt")
    assert f == tmp_path / APP_DATA / "_cleaned" / "x.txt" and f.is_file() and lib.rel(f) == "_cleaned/x.txt"
    assert lib.at(f"pieces\\{PID}") == tmp_path / "pieces" / PID and lib.at("inbox/x.txt").is_file()
    assert lib.at("organize-log.csv").is_file()
    assert originals.put_back(lib, PID, f"{PID}__score.pdf", originals.DELETED)["ok"]
    assert (tmp_path / "pieces" / PID / f"{PID}__score.pdf").is_file() and len(lib.catalog()) == 1


def test_a_file_in_use_puts_everything_back_and_is_tried_later(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lib = make(tmp_path)
    before = {p.name for p in tmp_path.iterdir()}
    real = os.rename

    def rename(a, b):
        if Path(a).name == "requests":
            raise PermissionError("in use")
        real(a, b)

    monkeypatch.setattr(app_data.os, "rename", rename)
    assert "everything is back" in app_data.at_start(lib)[0]
    assert {p.name for p in tmp_path.iterdir()} == before and lib.data == tmp_path and lib.catalog()
    assert not app_data.wanted(lib)  # not again at once
    monkeypatch.setattr(app_data, "RETRY", 0.0)
    monkeypatch.setattr(app_data.os, "rename", real)
    assert app_data.wanted(lib) and "moved" in app_data.at_start(lib)[0]


def test_a_sheet_that_cannot_move_does_not_stop_the_rest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lib = make(tmp_path)
    real = os.rename

    def rename(a, b):
        if Path(a).name == "Top 100.gsheet":
            raise PermissionError("in use")
        real(a, b)

    monkeypatch.setattr(app_data.os, "rename", rename)
    lines = app_data.at_start(lib)
    assert lib.data != tmp_path and "left Top 100.gsheet" in lines[1]


def test_what_an_old_app_leaves_is_carried_over_without_losing_anything(tmp_path: Path) -> None:
    lib = make(tmp_path)
    app_data.at_start(lib)
    home = tmp_path / APP_DATA
    (home / "requests" / "_pause.json").write_text("old")
    os.utime(home / "requests" / "_pause.json", (1, 1))
    (home / "lento-lists.json").write_text("everything")
    (tmp_path / "requests").mkdir()
    (tmp_path / "requests" / "_pause.json").write_text("new")
    (tmp_path / "requests" / "convert__a.json").write_text("{}")
    (tmp_path / "lento-lists.json").write_text("one device")
    (tmp_path / "My new piece.pdf").write_text("put there by hand")
    app_data.sweep(lib)
    assert (home / "requests" / "_pause.json").read_text() == "new" and (home / "requests" / "convert__a.json").is_file()
    assert (home / "lento-lists.json").read_text() == "everything"
    assert [p.read_text() for p in (home / app_data.OLDER).iterdir()] == ["one device"]
    assert {p.name for p in tmp_path.iterdir()} == {"pieces", "inbox", "Practice log", SHEET, APP_DATA, "My new piece.pdf"}


def test_waits_for_drive_to_show_the_folder_after_the_move(tmp_path: Path) -> None:
    lib = make(tmp_path / "Cello")
    app_data.at_start(lib)
    (tmp_path / "Cello" / APP_DATA).rename(tmp_path / "away")
    again = Library(tmp_path / "Cello")
    assert not again.there() and again.catalog() == [] and app_data.sweep(again) == []
    (tmp_path / "away").rename(tmp_path / "Cello" / APP_DATA)
    assert again.there() and again.catalog()


def test_launcher_restarts_its_lanes_for_the_move_and_logs_in_the_new_place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lib = make(tmp_path, asked=False)
    log = tmp_path / "requests" / "_watch.log"  # as the sign-in script has it
    monkeypatch.setattr(app_data, "EVERY", 0.0)
    monkeypatch.setattr(launcher, "LOOK_EVERY", 0.02)
    monkeypatch.setattr(watch, "READY_EVERY", 0.05)

    class Lane(launcher.LaneProcess):
        def __init__(self, name: str):
            super().__init__(name, [])
            self.on = False

        def start(self) -> None:
            assert not (tmp_path / APP_DATA).exists() or lib.data != tmp_path
            self.on, self.proc, self.told, self.started = True, object(), set(), self.clock()  # type: ignore[assignment]
            lanes.write_json(lanes.state_path(self.name), {"lane": self.name, "state": "idle", "heartbeat": lanes.now()})

        def running(self) -> bool:
            return self.on

        def code(self):
            return None if self.on else watch.RESTART

        def tell(self, what: str) -> None:
            self.told.add(what)
            self.on = False

        def kill(self) -> None:
            self.on = False

        def finished(self) -> None:
            self.proc = None

    out, err = watch.sys.stdout, watch.sys.stderr
    stop = threading.Event()
    codes: list[int] = []

    def run() -> None:
        codes.append(launcher.launch(Library(tmp_path), [], 1, stop=stop, make=Lane, log=log))

    try:
        t = threading.Thread(target=run, daemon=True)
        t.start()
        time.sleep(0.3)
        assert t.is_alive() and not (tmp_path / APP_DATA).exists()
        (tmp_path / "requests" / app_data.ASKED).write_text("{}")
        t.join(10)
        assert codes == [watch.RESTART] and not (tmp_path / APP_DATA).exists()  # the next launcher moves, before any lane
        t = threading.Thread(target=run, daemon=True)
        t.start()
        time.sleep(0.5)
        stop.set()
        t.join(10)
    finally:
        watch.sys.stdout, watch.sys.stderr = out, err
    home = tmp_path / APP_DATA
    assert codes == [watch.RESTART, 0] and not (tmp_path / "requests").exists()
    text = (home / "requests" / "_watch.log").read_text(encoding="utf-8")
    assert "the quick lanes restart now" in text and f"files and folders into {APP_DATA}" in text
    assert json.loads((home / "requests" / "_status.json").read_text())["state"] == "stopped"
