"""The watcher uploads library.json to Drive itself once the PC is signed in (drive_index.py), checks Drive's
checksum, and falls back to the library folder when that fails. The app can ask for a rebuild at any time, also in
the middle of a conversion batch (watch.Indexer)."""

from __future__ import annotations

import datetime
import hashlib
import json
from pathlib import Path

import pytest

from lento_library import drive_index, watch
from lento_library.library import Library


def make_piece(root: Path, pid: str = "bach_suite") -> None:
    d = root / "pieces" / pid
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{pid}__score.pdf").write_bytes(b"%PDF-1.4 test")


def sign_in() -> None:
    d = drive_index.app_dir()
    d.mkdir(parents=True, exist_ok=True)
    (d / drive_index.CLIENT).write_text(json.dumps({"installed": {"client_id": "id", "client_secret": "s"}}))
    (d / drive_index.TOKEN).write_text(json.dumps({"refresh_token": "r"}))


class FakeDrive:
    """Stands in for Google: keeps the files it was sent, answers with their md5 (or a wrong one when told to)."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, bad_checksums: int = 0):
        self.files: dict[str, bytes] = {}
        self.calls: list[tuple[str, str]] = []
        self.bad = bad_checksums
        self.made = 0
        monkeypatch.setattr(drive_index, "_token", lambda: "tok")
        monkeypatch.setattr(drive_index, "_call", self.call)

    def call(self, method: str, url: str, body: bytes | None = None, ctype: str | None = None) -> dict:
        self.calls.append((method, url.split("?")[0]))
        if method == "GET":
            fid = url.split("/files/")[1].split("?")[0]
            if fid not in self.files:
                raise drive_index.DriveError("Drive answered 404: not found")
            return {"id": fid}
        if url.startswith(drive_index.FILES_URL) and method == "POST":  # a folder
            self.made += 1
            fid = f"folder{self.made}"
            self.files[fid] = b""
            return {"id": fid}
        data = body.split(b"Content-Type: application/json\r\n\r\n")[-1].rsplit(b"\r\n--", 1)[0] if body else b""
        if method == "PATCH":
            fid = url.split("/files/")[1].split("?")[0]
            if fid not in self.files:
                raise drive_index.DriveError("Drive answered 404: not found")
        else:
            self.made += 1
            fid = f"file{self.made}"
        self.files[fid] = data
        md5 = hashlib.md5(data).hexdigest()
        if self.bad:
            self.bad -= 1
            md5 = "0" * 32
        return {"id": fid, "md5Checksum": md5, "modifiedTime": "2026-12-16T05:00:00Z"}


def test_not_signed_in_writes_the_library_folder_as_before(tmp_path):
    make_piece(tmp_path)
    path, n = Library(tmp_path).write_index()
    assert path == tmp_path / "library.json" and n == 1
    assert not drive_index.local_index().exists()


def test_signed_in_uploads_checks_and_keeps_a_local_copy(tmp_path, monkeypatch, capsys):
    make_piece(tmp_path)
    sign_in()
    fake = FakeDrive(monkeypatch)
    lib = Library(tmp_path)
    path, n = lib.write_index()
    assert path == drive_index.local_index() and n == 1
    assert not (tmp_path / "library.json").exists()  # Drive for Desktop has nothing to upload
    uploaded = [v for v in fake.files.values() if v]
    assert uploaded == [path.read_bytes()]
    pointer = json.loads((tmp_path / "requests" / drive_index.POINTER).read_text())
    assert fake.files[pointer["file_id"]] == path.read_bytes()
    assert "uploaded to Drive" in capsys.readouterr().out
    assert lib.index_path() == path


def test_a_second_rebuild_updates_the_same_file_and_leaves_the_pointer_alone(tmp_path, monkeypatch):
    make_piece(tmp_path)
    sign_in()
    fake = FakeDrive(monkeypatch)
    lib = Library(tmp_path)
    lib.write_index()
    pointer = tmp_path / "requests" / drive_index.POINTER
    before = pointer.stat().st_mtime_ns
    make_piece(tmp_path, "elgar_salut")
    lib.write_index()
    assert [m for m, _ in fake.calls].count("PATCH") == 1
    assert pointer.stat().st_mtime_ns == before
    assert b"elgar_salut" in fake.files[json.loads(pointer.read_text())["file_id"]]


def test_a_checksum_mismatch_is_uploaded_again(tmp_path, monkeypatch):
    make_piece(tmp_path)
    sign_in()
    FakeDrive(monkeypatch, bad_checksums=1)
    path, _ = Library(tmp_path).write_index()
    assert path == drive_index.local_index()


def test_a_lasting_mismatch_falls_back_to_the_library_folder(tmp_path, monkeypatch, capsys):
    make_piece(tmp_path)
    sign_in()
    FakeDrive(monkeypatch, bad_checksums=5)
    lib = Library(tmp_path)
    path, _ = lib.write_index()
    assert path == tmp_path / "library.json"
    assert "doesn't match" in capsys.readouterr().out
    assert lib.index_path() == path  # the newest copy is the one in the library folder now


def test_a_file_deleted_in_drive_is_made_again(tmp_path, monkeypatch):
    make_piece(tmp_path)
    sign_in()
    fake = FakeDrive(monkeypatch)
    lib = Library(tmp_path)
    lib.write_index()
    first = json.loads((tmp_path / "requests" / drive_index.POINTER).read_text())["file_id"]
    del fake.files[first]
    lib.write_index()
    second = json.loads((tmp_path / "requests" / drive_index.POINTER).read_text())["file_id"]
    assert second != first and second in fake.files


def test_logout_goes_back_to_the_library_folder(tmp_path, monkeypatch):
    make_piece(tmp_path)
    sign_in()
    drive_index.logout()
    assert not drive_index.signed_in()
    assert Library(tmp_path).write_index()[0] == tmp_path / "library.json"


# ---- rebuilds asked from the app, and during a batch ----


def ask_rebuild(root: Path, seconds_ago: float = 3) -> None:
    req = root / "requests"
    req.mkdir(parents=True, exist_ok=True)
    when = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=seconds_ago)
    (req / watch.REBUILD_FILE).write_text(json.dumps({"asked": when.isoformat(), "from": "app"}))


def test_rebuild_asked_says_how_long_ago_and_removes_the_request(tmp_path):
    lib = Library(tmp_path)
    assert watch.rebuild_asked(lib) is None
    ask_rebuild(tmp_path, 30)
    ago = watch.rebuild_asked(lib)
    assert ago is not None and 29 <= ago < 40
    assert not (tmp_path / "requests" / watch.REBUILD_FILE).exists()


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def test_indexer_rebuilds_when_asked(tmp_path, capsys):
    make_piece(tmp_path)
    lib = Library(tmp_path)
    ix = watch.Indexer(lib, Clock())
    assert not ix.asked()
    ask_rebuild(tmp_path)
    assert ix.asked()
    assert (tmp_path / "library.json").is_file()
    assert "updating library.json: asked from the app" in capsys.readouterr().out
    assert ix.take() and not ix.take()


def test_mid_batch_waits_for_a_finished_folder_and_the_interval(tmp_path):
    make_piece(tmp_path)
    lib = Library(tmp_path)
    clock = Clock()
    ix = watch.Indexer(lib, clock)
    index = tmp_path / "library.json"
    ix.mid_batch()
    assert not index.exists()  # nothing finished yet
    ix.dirty = True
    ix.mid_batch()
    assert not index.exists()  # too soon after the last write
    clock.t += watch.BATCH_INDEX_EVERY
    ix.mid_batch()
    assert index.exists() and not ix.dirty


def test_mid_batch_timed_rebuild_only_when_files_changed(tmp_path):
    make_piece(tmp_path)
    lib = Library(tmp_path)
    clock = Clock()
    ix = watch.Indexer(lib, clock)
    ix.fp = lib.fingerprint()
    index = tmp_path / "library.json"
    clock.t += watch.TIMED_INDEX_EVERY
    ix.mid_batch()
    assert not index.exists()  # nothing changed
    make_piece(tmp_path, "elgar_salut")
    clock.t += watch.TIMED_INDEX_EVERY
    ix.mid_batch()
    assert index.exists()


def test_mid_batch_honours_a_request_at_once(tmp_path):
    make_piece(tmp_path)
    lib = Library(tmp_path)
    ix = watch.Indexer(lib, Clock())
    ask_rebuild(tmp_path)
    ix.mid_batch()
    assert (tmp_path / "library.json").exists()


def test_the_idle_heartbeat_picks_up_a_request(tmp_path):
    make_piece(tmp_path)
    lib = Library(tmp_path)
    status = watch.Status(lib, 30)
    ready = watch.Ready(status)
    ix = watch.Indexer(lib, Clock())
    ready.extra = ix.asked
    ask_rebuild(tmp_path)
    ready.tick()
    assert (tmp_path / "library.json").exists()


def test_a_batch_rebuilds_after_each_finished_folder(tmp_path, monkeypatch):
    """New MusicXML shows in the app before the whole batch is done."""
    import sys

    monkeypatch.setattr(watch, "BATCH_INDEX_EVERY", 0)
    for pid in ("aaa_first", "bbb_second"):
        make_piece(tmp_path, pid)
    req = tmp_path / "requests"
    req.mkdir()
    for pid in ("aaa_first", "bbb_second"):
        (req / f"convert__{pid}__score.json").write_text("{}")
    fake = tmp_path / "fake_convert.py"
    fake.write_text("import sys, pathlib\n"
                    "for p in pathlib.Path(sys.argv[1]).glob('*.pdf'): p.with_suffix('.musicxml').write_text('<score-partwise/>')\n")
    seen: list[list[str]] = []
    real = Library.write_index

    def spy(self, why=""):
        index = self.index()
        seen.append(sorted(f["musicxml"] for p in index["pieces"] for f in p["files"] if f.get("musicxml")))
        return real(self, why)

    monkeypatch.setattr(Library, "write_index", spy)
    watch.run(Library(tmp_path), [sys.executable, str(fake)], "no", interval=1, once=True)
    # at the second folder's start the first one's MusicXML is in the index; the batch's end has both
    assert ["aaa_first__score.musicxml"] in seen
    assert seen[-1] == ["aaa_first__score.musicxml", "bbb_second__score.musicxml"]
