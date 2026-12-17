"""What the watcher puts in _status.json for Settings > Your PC's "What your PC is doing" box: when the job started,
the last real step forward (apart from the heartbeat), done-of-total in a long step, the background job running now
and what each has left, and the request files waiting in requests/."""

from __future__ import annotations

import json
from pathlib import Path

from lento_library import originals, watch
from lento_library.library import REQUESTS, Library


def status_file(root: Path) -> dict:
    return json.loads((root / REQUESTS / watch.STATUS).read_text(encoding="utf-8"))


def test_waiting_requests_are_counted_by_kind_and_failed_ones_left_out(tmp_path: Path) -> None:
    req = tmp_path / REQUESTS
    req.mkdir()
    for name in ("convert__b__score.json", "convert__a__score.json", "original__1.json", "original__2.json",
                 "details__x.json", "failed__old.json", "_flat.json", "notes.txt"):
        (req / name).write_text("{}")
    s = watch.Status(Library(tmp_path), 30)
    s.write("idle", [])
    w = status_file(tmp_path)["waiting"]
    assert w["counts"] == {"convert": 2, "original": 2, "details": 1}
    assert w["convert"] == ["a__score", "b__score"]


def test_waiting_is_counted_at_most_every_30_seconds(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / REQUESTS).mkdir()
    clock = [1000.0]
    monkeypatch.setattr(watch.time, "monotonic", lambda: clock[0])
    s = watch.Status(Library(tmp_path), 30)
    s.write("idle", [])
    (tmp_path / REQUESTS / "convert__new.json").write_text("{}")
    s.write("idle", [])
    assert status_file(tmp_path)["waiting"]["counts"] == {}
    clock[0] += watch.WAITING_EVERY
    s.write("idle", [])
    assert status_file(tmp_path)["waiting"]["counts"] == {"convert": 1}


def test_heartbeat_alone_is_not_progress(tmp_path: Path) -> None:
    s = watch.Status(Library(tmp_path), 30)
    s.write("organizing", [], "moving and deleting pieces")
    first = status_file(tmp_path)
    assert first["progress_at"] == first["heartbeat"] and first["since"] == first["heartbeat"]
    s.data["heartbeat"] = s.data["progress_at"] = s.data["since"] = "2026-01-01T00:00:00+00:00"
    s.beat()  # what the keepalive thread does while the main loop is stuck
    after = status_file(tmp_path)
    assert after["heartbeat"] != "2026-01-01T00:00:00+00:00"
    assert after["progress_at"] == "2026-01-01T00:00:00+00:00"  # so the app can tell it looks stuck


def test_since_changes_with_the_job_not_with_every_write(tmp_path: Path) -> None:
    s = watch.Status(Library(tmp_path), 30)
    s.write("converting", ["b.pdf"], "a.pdf")
    s.data["since"] = "2026-01-01T00:00:00+00:00"
    s.write("converting", ["b.pdf"], "a.pdf", page={"pdf": "a.pdf", "page": 2, "pages": 5})
    assert status_file(tmp_path)["since"] == "2026-01-01T00:00:00+00:00"
    s.write("converting", [], "b.pdf")
    assert status_file(tmp_path)["since"] != "2026-01-01T00:00:00+00:00"


def test_progress_is_saved_now_and_then_and_cleared_when_idle(tmp_path: Path, monkeypatch) -> None:
    clock = [1000.0]
    monkeypatch.setattr(watch.time, "monotonic", lambda: clock[0])
    s = watch.Status(Library(tmp_path), 30)
    s.write("organizing", [], "moving and deleting pieces")
    s.progress(0, 3)
    assert status_file(tmp_path)["progress"] == {"done": 0, "total": 3}
    s.progress(1, 3)  # within PROGRESS_SAVE_EVERY: kept for the next save
    assert status_file(tmp_path)["progress"] == {"done": 0, "total": 3}
    s.progress(3, 3)  # the last one is always saved
    assert status_file(tmp_path)["progress"] == {"done": 3, "total": 3}
    s.write("idle", [])
    assert "progress" not in status_file(tmp_path)


def test_background_job_shows_while_it_runs_with_what_is_left(tmp_path: Path) -> None:
    s = watch.Status(Library(tmp_path), 30)
    with s.doing("pdfs"):
        assert status_file(tmp_path)["job"]["name"] == "pdfs"
        s.left("pdfs", 340)
    s.write("idle", [])
    data = status_file(tmp_path)
    assert "job" not in data and data["background"] == {"pdfs": 340}


def test_batch_delete_reports_done_of_total(tmp_path: Path) -> None:
    req = tmp_path / REQUESTS
    req.mkdir()
    for i in range(3):  # requests that fail at once (no such piece): still counted
        (req / f"original__{i}.json").write_text(json.dumps({"step": "delete", "piece": f"none-{i}", "pdf": "x.pdf"}))
    seen: list[tuple[int, int]] = []
    originals.handle_requests(Library(tmp_path), on_each=lambda d, t: seen.append((d, t)))
    assert seen == [(0, 3), (1, 3), (2, 3), (3, 3)]
