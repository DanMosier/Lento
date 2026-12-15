"""The app can ask the watcher to restart (Settings > Your PC > Restart PC watcher), and it reports in at once."""

from __future__ import annotations

import datetime
import json
import time
from pathlib import Path

import pytest

from lento_library import watch
from lento_library.library import Library


def ask(root: Path, when: datetime.datetime | str) -> Path:
    f = root / "requests" / watch.RESTART_FILE
    f.parent.mkdir(parents=True, exist_ok=True)
    asked = when if isinstance(when, str) else when.isoformat()
    f.write_text(json.dumps({"asked": asked, "from": "app"}), encoding="utf-8")
    return f


def test_no_request_no_restart(tmp_path):
    assert not watch.restart_asked(Library(tmp_path), time.time())


def test_a_new_request_restarts_and_is_removed(tmp_path):
    started = time.time()
    f = ask(tmp_path, datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=1))
    assert watch.restart_asked(Library(tmp_path), started)
    assert not f.exists()


def test_a_request_from_before_the_watcher_started_is_dropped(tmp_path):
    """An old copy Google Drive brings back mustn't restart the new watcher, or it would restart forever."""
    f = ask(tmp_path, datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5))
    assert not watch.restart_asked(Library(tmp_path), time.time())
    assert not f.exists()


def test_the_apps_z_times_are_read(tmp_path):
    ask(tmp_path, (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=2)).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
    assert watch.restart_asked(Library(tmp_path), time.time())


def test_an_unreadable_request_counts_as_asked_now(tmp_path):
    f = tmp_path / "requests" / watch.RESTART_FILE
    f.parent.mkdir(parents=True)
    f.write_text("{not json", encoding="utf-8")
    assert watch.restart_asked(Library(tmp_path), time.time())
    assert not f.exists()


def test_watch_reports_in_at_once_then_restarts_when_asked(tmp_path, monkeypatch: pytest.MonkeyPatch):
    lib = Library(tmp_path)
    status_file = tmp_path / "requests" / "_status.json"
    seen = []

    def sleep(_s: float) -> None:  # between looks: the app asks for a restart
        seen.append(json.loads(status_file.read_text(encoding="utf-8"))["state"])
        ask(tmp_path, datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=1))

    monkeypatch.setattr(watch.time, "sleep", sleep)
    monkeypatch.setattr(watch, "check_scans", lambda lib, stop=None: {"checked": 0, "poor": 0, "left": 0})
    states = []
    assert watch.run(lib, ["true"], "no", interval=0, on_status=lambda d: states.append(d.get("state"))) == watch.RESTART
    assert states[0] == "idle"  # reported in before the first look
    assert seen and seen[0] == "idle"
    assert json.loads(status_file.read_text(encoding="utf-8"))["state"] == "restarting"
    assert not (tmp_path / "requests" / watch.RESTART_FILE).exists()


def test_watch_once_ignores_a_restart_request(tmp_path):
    ask(tmp_path, datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=1))
    assert watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True) == 0


def test_background_backlogs_rebuild_library_json_at_most_every_few_minutes() -> None:
    from lento_library import watch

    assert watch.index_now(False, 0)  # a job finished (or a change by hand): at once
    assert not watch.index_now(True, 30)  # still working through a backlog: wait
    assert watch.index_now(True, watch.INDEX_EVERY)  # but not longer than INDEX_EVERY
