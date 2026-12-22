"""The watcher sends its status straight to Drive (drive_status.py): on 2026-12-21 the app said the PC was off for hours
while it converted, because Drive for Desktop never got to upload requests/_status.json."""

from __future__ import annotations

import json
import time
from pathlib import Path

from lento_library import drive_index, drive_status, watch
from lento_library.library import Library

from test_drive_index import FakeDrive, sign_in


def live(fake: FakeDrive, req: Path) -> dict:
    return json.loads(fake.files[json.loads((req / drive_status.POINTER).read_text())["file_id"]])


def test_uploads_the_newest_status_and_the_last_one_on_close(tmp_path, monkeypatch):
    sign_in()
    fake = FakeDrive(monkeypatch)
    up = drive_status.StatusUploader(tmp_path)
    up.offer({"n": 0})
    until = time.monotonic() + 5
    while not (tmp_path / drive_status.POINTER).exists() and time.monotonic() < until:
        time.sleep(0.01)
    assert live(fake, tmp_path) == {"n": 0}
    for n in range(1, 50):
        up.offer({"n": n})  # within UPLOAD_EVERY: only the last is sent
    up.close()
    assert live(fake, tmp_path) == {"n": 49}
    assert sum(m == "PATCH" for m, _ in fake.calls) == 1


def test_shares_the_library_folder_but_not_its_file(tmp_path, monkeypatch):
    sign_in()
    fake = FakeDrive(monkeypatch)
    index = drive_index.upload(b"{}")
    up = drive_status.StatusUploader(tmp_path)
    up.offer({"n": 1})
    up.close()
    assert live(fake, tmp_path) == {"n": 1} and fake.files[index["id"]] == b"{}"
    assert [f for f in fake.files if f.startswith("folder")] == ["folder1"]


def test_not_signed_in_or_failing_never_raises(tmp_path, monkeypatch, capsys):
    up = drive_status.StatusUploader(tmp_path)
    up.offer({"n": 1})
    up.close()
    assert not (tmp_path / drive_status.POINTER).exists()

    def broken(*a, **k):
        raise drive_index.DriveError("no network")

    sign_in()
    monkeypatch.setattr(drive_index, "upload", broken)
    up = drive_status.StatusUploader(tmp_path)
    assert up._send(b"{}", 0) == drive_status.UPLOAD_EVERY and up._send(b"{}", 200) == drive_status.MAX_WAIT
    assert capsys.readouterr().out.count("no network") == 1  # logged once, not at every try


def test_status_file_is_written_less_often_but_stopping_at_once(tmp_path):
    seen: list[str] = []
    st = watch.Status(Library(tmp_path), 30, lambda d: seen.append(d["state"]))
    st.file_every = 60
    st.write("idle", [])
    st.write("converting", [])
    on_disk = lambda: json.loads(st.path.read_text(encoding="utf-8"))["state"]
    assert on_disk() == "idle" and seen == ["idle", "converting"]  # the tray and the upload get every one
    st.write("stopped", [])
    assert on_disk() == "stopped"
