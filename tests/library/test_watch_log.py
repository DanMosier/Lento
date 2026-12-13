"""The watcher's log: every line stamped with the time, and kept small enough to read on a phone."""

from __future__ import annotations

import datetime

from lento_library import watch

T = datetime.datetime(2026, 12, 2, 6, 53, 10)


def test_every_line_gets_the_time(tmp_path):
    log = watch.StampedLog(tmp_path / "_watch.log", clock=lambda: T)
    print("watching G:/Cello every 30 s", file=log, flush=True)
    log.write("2 PDF(s) queued\ndone: 2 converted, ")
    log.write("0 failed\n")
    log.write("Traceback (most recent call last):\n  File \"x.py\", line 1\n")
    log.close()
    lines = (tmp_path / "_watch.log").read_text(encoding="utf-8").splitlines()
    assert lines == [
        "2026-12-02 06:53:10  watching G:/Cello every 30 s",
        "2026-12-02 06:53:10  2 PDF(s) queued",
        "2026-12-02 06:53:10  done: 2 converted, 0 failed",
        "2026-12-02 06:53:10  Traceback (most recent call last):",
        "2026-12-02 06:53:10    File \"x.py\", line 1",
    ]


def test_appends_to_an_existing_log(tmp_path):
    f = tmp_path / "_watch.log"
    f.write_text("an old line without a time\n", encoding="utf-8")
    log = watch.StampedLog(f, clock=lambda: T)
    log.write("library folder found\n")
    log.close()
    assert f.read_text(encoding="utf-8").splitlines() == ["an old line without a time", "2026-12-02 06:53:10  library folder found"]


def test_starts_afresh_when_too_big_keeping_one_old_copy(tmp_path):
    f = tmp_path / "_watch.log"
    f.write_text("x" * 300 + "\n", encoding="utf-8")
    log = watch.StampedLog(f, max_bytes=200, clock=lambda: T)  # too big already: set aside at start
    assert (tmp_path / "_watch.old.log").read_text(encoding="utf-8").startswith("xxx")
    for i in range(20):
        log.write(f"line {i}\n")
    log.close()
    assert f.stat().st_size <= 200 + 40
    assert "line 19" in f.read_text(encoding="utf-8")
    assert (tmp_path / "_watch.old.log").read_text(encoding="utf-8").startswith("2026-12-02")


def test_open_log_stamps_print(tmp_path, monkeypatch):
    import sys

    monkeypatch.setattr(sys, "stdout", sys.stdout)
    monkeypatch.setattr(sys, "stderr", sys.stderr)
    watch.open_log(tmp_path / "requests" / "_watch.log")
    print("hello", flush=True)
    sys.stdout.close()
    text = (tmp_path / "requests" / "_watch.log").read_text(encoding="utf-8")
    assert text.endswith("  hello\n") and text[:4].isdigit()


class FakeStatus:
    def __init__(self):
        self.data = {"interval_s": 30}
        self.beats = 0

    def beat(self):
        self.beats += 1


def test_ready_notice_logs_once_when_quiet_then_hourly(tmp_path, monkeypatch):
    import sys

    log = watch.StampedLog(tmp_path / "_watch.log", clock=lambda: T)
    monkeypatch.setattr(sys, "stdout", log)
    t = [0.0]
    status = FakeStatus()
    ready = watch.Ready(status, clock=lambda: t[0])
    for _ in range(3 * 360):  # three hours of looks every 30 s and heartbeats every 10 s
        ready.idle()
        ready.tick()
        ready.tick()
        t[0] += 10.0
    print("2 PDF(s) queued", flush=True)  # work arrives: the next quiet look says ready again at once
    ready.idle()
    log.close()
    lines = [line[21:] for line in (tmp_path / "_watch.log").read_text(encoding="utf-8").splitlines()]
    assert lines[0] == "Ready, waiting for work (looking every 30 s)"
    assert lines.count("Still ready, waiting for work: all quiet for the last hour") == 2
    assert lines[-2:] == ["2 PDF(s) queued", "Ready, waiting for work (looking every 30 s)"]
    assert len(lines) == 5  # not one per heartbeat
    assert status.beats == 2 * 3 * 360  # but the heartbeat itself was renewed every time


def test_console_shows_one_live_line_cleared_before_other_output():
    import io

    out = io.StringIO()
    con = watch.LiveConsole(out)
    con.live("Ready, waiting for work, last check 19:30:04")
    con.live("Ready, waiting for work, last check 19:30:14")
    con.write("2 PDF(s) queued\n")
    text = out.getvalue()
    # each live line overwrites the one before (\r), and is blanked before the ordinary line
    assert text.split("\r")[-1] == "2 PDF(s) queued\n"
    assert "19:30:14" in text and con.lines == 1 and con.shown == 0


def test_idle_wait_beats_every_ten_seconds(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(watch.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(watch.time, "sleep", lambda s: now.__setitem__(0, now[0] + s))
    ticks = []

    class R:
        def tick(self):
            ticks.append(now[0])

    assert watch.idle_wait(30, None, R()) is False
    assert ticks == [10.0, 20.0] and now[0] == 30.0  # the look itself renews it at 30
