"""The watcher's four lanes (lento_library/lanes.py, launcher.py): Daniel 2026-12-18 wanted conversions completely
separate from every other job, in swim lanes (conversions, importing, editing data, housekeeping). Each lane does
only its own work, the edit lane alone writes library.json, the piece converting now is left alone, and a
whole-library job waits until the other lanes have stopped for it."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from lento_library import cli, lanes, launcher, organize, watch
from lento_library.library import Library


def _lane_state(lane: str, **fields) -> None:
    lanes.write_json(lanes.state_path(lane), {"lane": lane, "pid": 1, "state": "idle", "heartbeat": lanes.now(), **fields})


def _piece(root: Path, pid: str) -> Path:
    d = root / "pieces" / pid
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{pid}__score.pdf").write_bytes(b"%PDF")
    return d


def _old(p: Path) -> None:
    t = time.time() - organize.SETTLE_S - 5
    os.utime(p, (t, t))


@pytest.fixture(autouse=True)
def quiet_background(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(watch, "check_scans", lambda lib, stop=None: {"checked": 0, "poor": 0, "left": 0})
    monkeypatch.setattr(watch, "lookup_newfiles", lambda lib: float("inf"))


def test_merge_shows_the_conversion_and_a_line_per_lane() -> None:
    states = {
        "convert": {"state": "converting", "current": "a.pdf", "queue": ["b.pdf"], "batch": {"total": 2, "done": 0},
                    "results": [{"pdf": "x.pdf", "ok": True, "at": "2026-12-18T01:00:00+00:00"}], "folder": "a"},
        "edit": {"state": "idle", "updating": "updating library.json: a delete"},
        "import": {"state": "organizing", "current": "filing new PDFs from inbox",
                   "results": [{"pdf": "y.mscz", "ok": True, "at": "2026-12-18T02:00:00+00:00"}]},
        "housekeeping": {"state": "idle", "job": {"name": "scan_check"}, "background": {"scan_check": 4}},
    }
    m = lanes.merge(states, {lane: True for lane in lanes.LANES})
    assert (m["state"], m["current"], m["queue"]) == ("converting", "a.pdf", ["b.pdf"])  # the app's queue as before
    assert m["job"] == {"name": "scan_check"} and m["background"] == {"scan_check": 4}
    assert m["updating"].startswith("updating library.json")
    assert [r["pdf"] for r in m["results"]] == ["x.pdf", "y.mscz"]
    assert m["lanes"]["import"]["state"] == "organizing" and m["lanes"]["convert"]["folder"] == "a"
    # without the conversion the busiest other lane is the summary, and there is no conversion queue
    m = lanes.merge({**states, "convert": {"state": "idle"}}, {lane: True for lane in lanes.LANES})
    assert m["state"] == "organizing" and m["queue"] == [] and "batch" not in m
    m = lanes.merge(states, {"convert": False, "edit": True, "import": True, "housekeeping": True})
    assert m["lanes"]["convert"]["state"] == "stopped" and m["state"] == "organizing"


def test_index_notes_are_taken_once() -> None:
    lanes.ask_index("convert", "a piece finished converting")
    lanes.ask_index("import", "a new PDF was filed")
    assert lanes.index_waiting()
    assert lanes.take_index() == ["a piece finished converting (Conversions)", "a new PDF was filed (Importing)"]
    assert lanes.take_index() == [] and not lanes.index_waiting()


def test_library_lock_is_one_process_at_a_time(tmp_path: Path) -> None:
    script = tmp_path / "hold.py"
    script.write_text("import sys, time\nfrom lento_library import lanes\n"
                      "with lanes.library_lock('import', 'filing'):\n    print('in', flush=True)\n    time.sleep(1.5)\n",
                      encoding="utf-8")
    proc = subprocess.Popen([sys.executable, str(script)], stdout=subprocess.PIPE, text=True,
                            env={**os.environ, "PYTHONPATH": str(Path(lanes.__file__).resolve().parents[1])})
    assert proc.stdout and proc.stdout.readline().strip() == "in"
    t = time.monotonic()
    with lanes.library_lock("edit", "a delete"):
        waited = time.monotonic() - t
    proc.wait(10)
    assert waited >= 0.8


def test_edit_lane_deletes_other_pieces_but_not_the_one_converting(tmp_path: Path) -> None:
    for pid in ("popper_requiem", "bach_cello-suite-no-1"):
        _piece(tmp_path, pid)
        req = tmp_path / "requests"
        req.mkdir(exist_ok=True)
        (req / f"original__{pid}.json").write_text(json.dumps({"step": "delete-piece", "piece": pid}), encoding="utf-8")
    _lane_state("convert", state="converting", folder="popper_requiem")
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="edit")
    assert not (tmp_path / "pieces" / "bach_cello-suite-no-1").exists()
    assert (tmp_path / "pieces" / "popper_requiem").is_dir()
    assert (tmp_path / "requests" / "original__popper_requiem.json").is_file()  # waits for its PDF to finish
    assert (tmp_path / "library.json").is_file()  # the edit lane writes library.json itself
    _lane_state("convert", state="idle")
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="edit")
    assert not (tmp_path / "pieces" / "popper_requiem").exists()


def test_convert_lane_only_converts_and_asks_for_library_json(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _piece(tmp_path, "popper_requiem")
    _piece(tmp_path, "faure_elegie")
    req = tmp_path / "requests"
    req.mkdir()
    (req / "convert__popper_requiem__score.json").write_text(json.dumps({"asked": "now"}), encoding="utf-8")
    (req / "original__faure_elegie.json").write_text(json.dumps({"step": "delete-piece", "piece": "faure_elegie"}), encoding="utf-8")
    (tmp_path / "inbox").mkdir()
    new = tmp_path / "inbox" / "Bach - Cello Suite No. 1.pdf"
    new.write_bytes(b"%PDF")
    _old(new)

    def batch(lib, pdfs, cmd, gpu, on_folder=None, on_line=None, on_tick=None, **kw):
        on_folder(1, 1, pdfs[0].parent, pdfs)
        on_tick()
        (pdfs[0].with_suffix(".musicxml")).write_text("<score-partwise/>", encoding="utf-8")
        (lib.root / "requests" / f"convert__{pdfs[0].stem}.json").unlink()
        return []

    monkeypatch.setattr(cli, "convert_pdfs", batch)
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="convert")
    assert new.exists()  # filing is the import lane's
    assert (req / "original__faure_elegie.json").is_file()  # deletes are the edit lane's
    assert not (tmp_path / "library.json").exists()  # only the edit lane writes it...
    assert any("conversion batch is done" in n for n in lanes.take_index())  # ...when asked
    st = lanes.read_state("convert")
    assert st["lane"] == "convert" and st["results"][-1]["pdf"] == "popper_requiem__score.pdf"
    assert not (req / "_status.json").exists()  # the launcher writes the app's status
    assert watch.LANE is None  # the one-process watcher's ways are back for whoever runs next


def test_import_lane_files_inbox_while_a_conversion_runs(tmp_path: Path) -> None:
    _lane_state("convert", state="converting", folder="popper_requiem")
    (tmp_path / "inbox").mkdir()
    new = tmp_path / "inbox" / "Bach - Cello Suite No. 1.pdf"
    new.write_bytes(b"%PDF")
    _old(new)
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="import")
    assert not new.exists()
    assert (tmp_path / "pieces" / "unknown_bach-cello-suite-no-1" / "unknown_bach-cello-suite-no-1__score.pdf").is_file()
    assert any("from inbox were filed" in n for n in lanes.take_index())


def test_housekeeping_does_not_give_way_to_queued_conversions(tmp_path: Path) -> None:
    """In one process the slow jobs stopped whenever a conversion was queued; in its own lane it carries on."""
    lib = Library(tmp_path)
    req = tmp_path / "requests"
    req.mkdir()
    (req / "convert__x__score.json").write_text("{}", encoding="utf-8")
    _piece(tmp_path, "x")
    assert watch.give_way(lib, lib.requests)
    watch.LANE = "housekeeping"
    try:
        assert not watch.give_way(lib, lib.requests)
        lanes.set_hold("edit", "Readable names")
        assert watch.give_way(lib, lib.requests)  # ...but stops for a whole-library job
    finally:
        watch.LANE = None


def test_whole_library_job_waits_until_the_other_lanes_have_stopped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from lento_library import reset

    ran: list[bool] = []
    monkeypatch.setattr(watch, "reset_requests", lambda lib: [tmp_path / "requests" / "reset__x.json"])
    monkeypatch.setattr(reset, "handle_requests", lambda lib: ran.append(True) or [])
    _lane_state("convert", state="converting", folder="popper_requiem")
    _lane_state("housekeeping")
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="edit")
    assert not ran and lanes.hold() and lanes.hold()["by"] == "edit"  # asked the others to stop first
    _lane_state("convert", held=True)
    _lane_state("housekeeping", held=True)
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="edit")
    assert ran == [True] and lanes.hold() is None  # ran alone, then let the others carry on


def test_convert_lane_waits_on_a_hold_and_stops_before_the_next_piece(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for pid in ("a_one", "b_two"):
        _piece(tmp_path, pid)
    req = tmp_path / "requests"
    req.mkdir()
    for pid in ("a_one", "b_two"):
        (req / f"convert__{pid}__score.json").write_text("{}", encoding="utf-8")
    seen: dict = {}

    def batch(lib, pdfs, cmd, gpu, on_folder=None, on_line=None, on_tick=None, stop=None, **kw):
        on_folder(1, 2, pdfs[0].parent, pdfs[:1])
        seen["first"] = stop.is_set()
        lanes.set_hold("edit", "Readable names")  # put up while the first piece converts
        on_folder(2, 2, pdfs[1].parent, pdfs[1:])
        seen["second"] = stop.is_set()
        return []

    monkeypatch.setattr(cli, "convert_pdfs", batch)
    watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True, lane="convert")
    assert seen == {"first": False, "second": True}
    assert (req / "convert__b_two__score.json").is_file()  # stays queued


class FakeLane(launcher.LaneProcess):
    """A lane process the test ends by hand."""

    def __init__(self, name: str):
        super().__init__(name, [])
        self.alive = False
        self.exit = 0
        self.starts = 0
        self.proc = None

    def start(self) -> None:
        self.alive, self.starts, self.told = True, self.starts + 1, set()
        self.started = time.monotonic()
        self.proc = self  # type: ignore[assignment]

    def poll(self):
        return None if self.alive else self.exit

    def running(self) -> bool:
        return self.proc is not None and self.alive

    def code(self):
        return None if self.proc is None else self.poll()

    def tell(self, what: str) -> None:
        self.told.add(what)
        if what == "quit" or (what == "restart" and self.name != "convert"):
            self.alive = False  # the quick lanes stop at once; the conversion finishes its PDF first

    def kill(self) -> None:
        self.alive = False

    def finished(self) -> None:
        self.proc = None


def _wait(cond, timeout: float = 5.0) -> None:
    end = time.monotonic() + timeout
    while not cond():
        assert time.monotonic() < end, "timed out"
        time.sleep(0.01)


def test_launcher_starts_a_lane_again_after_it_stops_and_restarts_after_the_pdf(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher, "LOOK_EVERY", 0.01)
    monkeypatch.setattr(launcher, "FIRST_RETRY", 0.05)
    monkeypatch.setattr(watch, "READY_EVERY", 0.05)
    (tmp_path / "requests").mkdir()
    fakes: dict[str, FakeLane] = {}

    def make(name: str) -> FakeLane:
        fakes[name] = FakeLane(name)
        return fakes[name]

    stop = threading.Event()
    code: list[int] = []
    t = threading.Thread(target=lambda: code.append(launcher.launch(Library(tmp_path), [], 1, stop=stop, make=make)), daemon=True)
    t.start()
    _wait(lambda: len(fakes) == 4 and all(f.starts == 1 for f in fakes.values()))
    fakes["import"].exit, fakes["import"].alive = 1, False  # crashed
    _wait(lambda: fakes["import"].starts == 2)  # started again; the others never stopped
    assert fakes["convert"].starts == 1 and fakes["edit"].starts == 1
    # Restart PC watcher from the app: the quick lanes go at once, the conversion after its PDF
    (tmp_path / "requests" / watch.RESTART_FILE).write_text(json.dumps({"asked": lanes.now()}), encoding="utf-8")
    _wait(lambda: "restart" in fakes["convert"].told)
    assert not code  # waits for the conversion
    _wait(lambda: fakes["edit"].starts == 2)  # the quick lanes carry on meanwhile
    fakes["convert"].alive = False  # its PDF is done
    _wait(lambda: bool(code))
    assert code == [watch.RESTART]
    status = json.loads((tmp_path / "requests" / "_status.json").read_text(encoding="utf-8"))
    assert status["state"] == "restarting" and set(status["lanes"]) == set(lanes.LANES)


def test_launcher_quit_stops_every_lane(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher, "LOOK_EVERY", 0.01)
    (tmp_path / "requests").mkdir()
    fakes: dict[str, FakeLane] = {}

    def make(name: str) -> FakeLane:
        fakes[name] = FakeLane(name)
        return fakes[name]

    stop = threading.Event()
    code: list[int] = []
    t = threading.Thread(target=lambda: code.append(launcher.launch(Library(tmp_path), [], 1, stop=stop, make=make)), daemon=True)
    t.start()
    _wait(lambda: len(fakes) == 4 and all(f.starts == 1 for f in fakes.values()))
    stop.set()
    _wait(lambda: bool(code))
    assert code == [0] and all("quit" in f.told for f in fakes.values())
    status = json.loads((tmp_path / "requests" / "_status.json").read_text(encoding="utf-8"))
    assert status["state"] == "stopped"


# --- the launcher's pipe: never a blocking read on Windows --------------------------------------------------------

def test_launcher_lines_reads_each_line_then_stops_at_the_end():
    import io

    from lento_library.launcher import launcher_lines

    assert list(launcher_lines(io.StringIO("restart\nquit\n"))) == ["restart\n", "quit\n"]
    assert list(launcher_lines(None)) == []


@pytest.mark.skipif(sys.platform != "win32", reason="the stdin lock is a Windows C runtime matter")
def test_lane_pipe_left_quiet_does_not_hold_up_a_child_process():
    """2026-12-18: a lane's blocking read of its silent stdin pipe held the C runtime's stdin lock, so importing
    numpy (OpenBLAS) and starting children waited until the launcher spoke; library.json rebuilds hung for hours."""
    import subprocess
    import textwrap

    code = textwrap.dedent("""
        import subprocess, sys, threading, time
        from lento_library.launcher import launcher_lines
        threading.Thread(target=lambda: list(launcher_lines(sys.stdin)), daemon=True).start()
        time.sleep(1)
        started = time.monotonic()
        import numpy  # noqa: F401 - OpenBLAS's DLL load is what waited on the stdin lock
        subprocess.run([sys.executable, "-c", "pass"], timeout=20)
        print(f"took {time.monotonic() - started:.1f}", flush=True)
    """)
    proc = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        code_ = proc.wait(timeout=30)  # stdin stays open and silent the whole time, as in a lane
        out = proc.stdout.read() if proc.stdout else ""
    finally:
        proc.kill()
        if proc.stdin:
            proc.stdin.close()
    assert code_ == 0, out
