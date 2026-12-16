"""When the last run was stopped from outside (Windows restart, sign-out, ended in Task Manager), the next run says
so in the log, with when it was last heard from and what it was doing."""

from __future__ import annotations

import json
import threading

from lento_library import watch
from lento_library.library import Library


def test_a_normal_stop_says_nothing():
    assert watch.last_run_note({}) is None
    assert watch.last_run_note({"state": "stopped", "heartbeat": "2026-12-16T01:49:28+00:00"}) is None
    assert watch.last_run_note({"state": "restarting", "heartbeat": "2026-12-16T01:49:28+00:00"}) is None


def test_stopped_while_converting_names_the_file_page_and_engine():
    note = watch.last_run_note({
        "state": "converting", "heartbeat": "2026-12-16T01:49:28+00:00",
        "current_files": ["klengel_concertino__piano.pdf"],
        "page": {"pdf": "klengel_concertino__piano.pdf", "page": 18, "pages": 25},
        "engine": {"pdf": "klengel_concertino__piano.pdf", "engine": "homr"},
    })
    assert note is not None
    assert note.startswith("Warning: the last run ended unexpectedly")
    assert "converting klengel_concertino__piano.pdf (page 18/25) with homr" in note


def test_stopped_while_waiting():
    note = watch.last_run_note({"state": "idle", "heartbeat": "2026-12-16T01:49:28+00:00"})
    assert note is not None and "while waiting for work" in note


def test_a_bad_heartbeat_still_gives_a_note():
    note = watch.last_run_note({"state": "idle", "heartbeat": "not a time"})
    assert note is not None and "an unknown time" in note


def _start(tmp_path, previous: dict | None, capsys) -> str:
    req = tmp_path / "requests"
    req.mkdir(parents=True, exist_ok=True)
    if previous is not None:
        (req / watch.STATUS).write_text(json.dumps(previous), encoding="utf-8")
    stop = threading.Event()
    stop.set()  # look once and stop
    watch.run(Library(tmp_path), ["true"], "auto", interval=1, once=True, stop=stop)
    return capsys.readouterr().out


def test_the_watcher_logs_it_on_start_and_a_clean_stop_clears_it(tmp_path, capsys):
    out = _start(tmp_path, {"state": "converting", "heartbeat": "2026-12-16T01:49:28+00:00",
                            "current_files": ["a__score.pdf"]}, capsys)
    assert "the last run ended unexpectedly" in out
    assert "converting a__score.pdf" in out
    status = json.loads((tmp_path / "requests" / watch.STATUS).read_text(encoding="utf-8"))
    assert status["state"] == "stopped"
    assert "ended unexpectedly" not in _start(tmp_path, None, capsys)


def test_stopped_right_after_a_batch_says_so():
    note = watch.last_run_note({"state": "converting", "heartbeat": "2026-12-16T06:16:09+00:00", "current": None,
                                "current_files": [], "batch": {"total": 11, "done": 11},
                                "results": [{"pdf": "romberg-b_concertino-op-51__score.pdf", "ok": True}]})
    assert note is not None
    assert "just finished (11 of 11 PDFs done, the last romberg-b_concertino-op-51__score.pdf)" in note
