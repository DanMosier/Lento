"""Pause and Cancel in the app's Convert > Queue: the watcher stops a conversion under way, keeps what's paused queued,
and removes cancelled requests (also ones made on the PC itself)."""

from __future__ import annotations

import datetime
import json
import sys
import threading
from pathlib import Path

from lento_library import queue_control, watch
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


def pause(root: Path, on: bool = True) -> None:
    (root / "requests").mkdir(parents=True, exist_ok=True)
    when = datetime.datetime.now(datetime.timezone.utc).isoformat()
    (root / "requests" / queue_control.PAUSE_FILE).write_text(json.dumps({"paused": on, "asked": when}))


def slow_converter(tmp_path: Path, during: str = "") -> list[str]:
    """Converts each folder's PDFs; for aaa_first it runs `during` and then takes 30 s (unless it is stopped)."""
    fake = tmp_path / "fake_convert.py"
    fake.write_text("import sys, pathlib, time, json\n"
                    "if pathlib.Path(sys.argv[1]).name == 'aaa_first':\n"
                    f"    {during or 'pass'}\n"
                    "    time.sleep(30)\n"
                    "for p in pathlib.Path(sys.argv[1]).glob('*.pdf'):\n"
                    "    p.with_suffix('.musicxml').write_text('<score-partwise/>')\n"
                    "    print(f'[1/1] CONVERTED: {p.name} -> {p.with_suffix(\".musicxml\").name} (1.0s)', flush=True)\n")
    return [sys.executable, str(fake)]


def run_until(tmp_path: Path, cmd: list[str], done, seconds: float = 25) -> threading.Event:
    """Runs the watcher in a thread (ticks every second) until done() holds, then stops it."""
    stop = threading.Event()
    t = threading.Thread(target=watch.run, args=(Library(tmp_path), cmd, "no"), kwargs={"interval": 1, "stop": stop}, daemon=True)
    t.start()
    deadline = datetime.datetime.now() + datetime.timedelta(seconds=seconds)
    while datetime.datetime.now() < deadline and not done():
        threading.Event().wait(0.2)
    stop.set()
    t.join(timeout=20)
    return stop


def status_paused(f: Path) -> bool:
    try:
        return "paused" in json.loads(f.read_text())
    except (OSError, ValueError):
        return False


def test_no_pause_file_is_not_paused(tmp_path):
    assert queue_control.paused(Library(tmp_path)) is None
    pause(tmp_path, on=False)
    assert queue_control.paused(Library(tmp_path)) is None
    pause(tmp_path)
    assert queue_control.paused(Library(tmp_path))["since"]


def test_a_cancel_removes_requests_also_ones_made_on_the_pc(tmp_path):
    queue(tmp_path, "aaa_first", "bbb_second")
    f = tmp_path / "requests" / "_cancel_20261217T080000Z.json"
    f.write_text(json.dumps({"pdfs": ["aaa_first__score.pdf", "../evil.pdf"], "asked": "now"}))
    assert queue_control.take_cancels(Library(tmp_path)) == ["aaa_first__score.pdf"]
    assert not (tmp_path / "requests" / "convert__aaa_first__score.json").exists()
    assert (tmp_path / "requests" / "convert__bbb_second__score.json").is_file()
    assert not f.exists()


def test_paused_requests_wait_and_the_status_says_so(tmp_path, capsys):
    make_piece(tmp_path, "aaa_first")
    queue(tmp_path, "aaa_first")
    pause(tmp_path)
    watch.run(Library(tmp_path), slow_converter(tmp_path), "no", interval=1, once=True)
    out = capsys.readouterr().out
    assert "conversions paused from the app: 1 PDF(s) wait until you press Resume" in out
    assert not (tmp_path / "pieces" / "aaa_first" / "aaa_first__score.musicxml").exists()
    assert (tmp_path / "requests" / "convert__aaa_first__score.json").is_file()
    status = json.loads((tmp_path / "requests" / "_status.json").read_text())
    assert status["paused"]["waiting"] == 1


def test_pause_mid_conversion_stops_it_and_keeps_it_queued(tmp_path, capsys):
    make_piece(tmp_path, "aaa_first")
    queue(tmp_path, "aaa_first")
    pause_file = tmp_path / "requests" / queue_control.PAUSE_FILE
    cmd = slow_converter(tmp_path, f"pathlib.Path(r'{pause_file}').write_text(json.dumps({{'paused': True, 'asked': 'x'}}))")
    status = tmp_path / "requests" / "_status.json"
    run_until(tmp_path, cmd, lambda: status_paused(status))
    out = capsys.readouterr().out
    assert "paused from the app: stopping aaa_first__score.pdf now" in out
    assert (tmp_path / "requests" / "convert__aaa_first__score.json").is_file()  # still queued, not failed
    assert not (tmp_path / "requests" / "failed__aaa_first__score.json").exists()
    assert not (tmp_path / "pieces" / "aaa_first" / "aaa_first__score.musicxml").exists()


def test_cancel_mid_conversion_stops_it_and_the_next_one_goes_on(tmp_path, capsys):
    for pid in ("aaa_first", "bbb_second"):
        make_piece(tmp_path, pid)
    queue(tmp_path, "aaa_first", "bbb_second")
    cancel = tmp_path / "requests" / "_cancel_1.json"
    cmd = slow_converter(tmp_path, f"pathlib.Path(r'{cancel}').write_text(json.dumps({{'pdfs': ['aaa_first__score.pdf']}}))")
    second = tmp_path / "pieces" / "bbb_second" / "bbb_second__score.musicxml"
    run_until(tmp_path, cmd, second.is_file)
    out = capsys.readouterr().out
    assert "aaa_first__score.pdf cancelled from the app: stopping it now" in out
    assert second.is_file()
    assert not (tmp_path / "pieces" / "aaa_first" / "aaa_first__score.musicxml").exists()
    assert not (tmp_path / "requests" / "convert__aaa_first__score.json").exists()
    assert not (tmp_path / "requests" / "failed__aaa_first__score.json").exists()
    results = json.loads((tmp_path / "requests" / "_status.json").read_text())["results"]
    assert any(r["pdf"] == "aaa_first__score.pdf" and r.get("cancelled") for r in results)
