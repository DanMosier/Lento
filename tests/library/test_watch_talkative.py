"""The watcher says what it does: a line for each file it writes, moves or deletes, "updating library.json" in the
status while it rebuilds, a crash report when the last run died inside native code, and Restart PC watcher taken
up within seconds, also mid-batch."""

from __future__ import annotations

import datetime
import json
import sys
from pathlib import Path

from lento_library import drive_index, filelog, watch
from lento_library.library import Library


def make_piece(root: Path, pid: str) -> None:
    d = root / "pieces" / pid
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{pid}__score.pdf").write_bytes(b"%PDF-1.4 test")


def queue(root: Path, *pids: str) -> None:
    req = root / "requests"
    req.mkdir(parents=True, exist_ok=True)
    for pid in pids:
        (req / f"convert__{pid}__score.json").write_text("{}")


def ask_restart(root: Path) -> None:
    when = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=1)
    (root / "requests" / watch.RESTART_FILE).write_text(json.dumps({"asked": when.isoformat(), "from": "app"}))


def fake_converter(tmp_path: Path, body: str = "") -> list[str]:
    fake = tmp_path / "fake_convert.py"
    fake.write_text("import sys, pathlib\n" + body +
                    "for p in pathlib.Path(sys.argv[1]).glob('*.pdf'):\n"
                    "    p.with_suffix('.musicxml').write_text('<score-partwise/>')\n"
                    "    print(f'[1/1] CONVERTED: {p.name} -> {p.with_suffix(\".musicxml\").name} (1.0s)', flush=True)\n")
    return [sys.executable, str(fake)]


def test_a_restart_asked_mid_batch_waits_for_the_pdf_then_restarts(tmp_path, capsys):
    for pid in ("aaa_first", "bbb_second"):
        make_piece(tmp_path, pid)
    queue(tmp_path, "aaa_first", "bbb_second")
    # the restart is asked while the first PDF converts
    cmd = fake_converter(tmp_path, "import json, datetime, time\n"
                         "if pathlib.Path(sys.argv[1]).name == 'aaa_first':\n"
                         f"    pathlib.Path(r'{tmp_path / 'requests' / watch.RESTART_FILE}').write_text(json.dumps({{'asked': datetime.datetime.now(datetime.timezone.utc).isoformat()}}))\n"
                         "    time.sleep(1.5)\n")
    code = watch.run(Library(tmp_path), cmd, "no", interval=1)
    out = capsys.readouterr().out
    assert code == watch.RESTART
    assert "restart asked from the app: restarting now that aaa_first__score.pdf is done" in out
    assert "stopping the batch here to restart (the rest stay queued)" in out
    assert (tmp_path / "pieces" / "aaa_first" / "aaa_first__score.musicxml").is_file()
    assert (tmp_path / "requests" / "convert__bbb_second__score.json").is_file()  # still queued, not failed
    assert not (tmp_path / "requests" / "failed__bbb_second__score.json").exists()
    status = json.loads((tmp_path / "requests" / "_status.json").read_text())
    assert status["state"] == "restarting"


def test_an_idle_restart_is_taken_up_at_the_next_heartbeat(tmp_path):
    lib = Library(tmp_path)
    (tmp_path / "requests").mkdir()
    r = watch.Restarter(lib, started=0)
    assert not r.check()
    ask_restart(tmp_path)
    assert r.check() and r.pending
    assert not (tmp_path / "requests" / watch.RESTART_FILE).exists()


def test_the_watcher_logs_each_file_it_writes_and_why(tmp_path, capsys):
    make_piece(tmp_path, "aaa_first")
    queue(tmp_path, "aaa_first")
    watch.run(Library(tmp_path), fake_converter(tmp_path), "no", interval=1, once=True)
    filelog.stop()
    out = capsys.readouterr().out
    assert "file: removed requests/convert__aaa_first__score.json (the request is done: the MusicXML is there)" in out
    assert "updating library.json: the conversion batch is done: showing the new MusicXML" in out


def test_the_status_says_updating_while_library_json_is_rebuilt(tmp_path):
    make_piece(tmp_path, "aaa_first")
    lib = Library(tmp_path)
    status = watch.Status(lib, 30)
    seen: list[str | None] = []
    lib.index_note = lambda why: status.noting(f"updating library.json: {why}")
    real = Library.index

    def index(self):
        seen.append(json.loads((tmp_path / "requests" / "_status.json").read_text()).get("updating"))
        return real(self)

    lib.index = index.__get__(lib)
    lib.write_index("asked from the app")
    assert seen == ["updating library.json: asked from the app"]
    assert "updating" not in json.loads((tmp_path / "requests" / "_status.json").read_text())


def test_a_crash_report_from_the_last_run_goes_into_the_log(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(watch, "_crash_file", object())  # the recorder is on already: don't turn it on in pytest
    crash = drive_index.app_dir() / watch.CRASH_FILE
    crash.parent.mkdir(parents=True, exist_ok=True)
    crash.write_text("Windows fatal exception: access violation\n\nThread 0x1 (most recent call first):\n"
                     '  File "lento_library/live.py", line 52 in page\n')
    stop = __import__("threading").Event()
    stop.set()
    watch.run(Library(tmp_path), ["true"], "no", interval=1, once=True, stop=stop)
    filelog.stop()
    out = capsys.readouterr().out
    assert "The last run crashed inside native code" in out
    assert 'File "lento_library/live.py", line 52 in page' in out
    assert not crash.exists() and crash.with_name("watch-crash.old.log").is_file()
