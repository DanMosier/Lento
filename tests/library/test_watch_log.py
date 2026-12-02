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
