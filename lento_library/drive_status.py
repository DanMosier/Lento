"""Sends the watcher's status straight to Google Drive, so the app always knows whether the PC is on.

requests/_status.json changes every few seconds during a conversion. Google Drive for Desktop couldn't keep up with
that (seen 2026-12-21): the file's date kept moving but its contents stayed three hours old, so the app said the PC
was off while it was converting. Once the PC is signed in (`lento-library drive-login`, as for library.json in
drive_index.py), the launcher hands each status to a StatusUploader: a side thread that uploads the newest one, at most
every UPLOAD_EVERY seconds, to "status.json" in the Drive folder "Lento app data". requests/_live_status.json says
which Drive file that is, and the app shows whichever of the two statuses has the newer heartbeat.

The watcher never waits for an upload, and one that fails is only logged: requests/_status.json is still written.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path

from lento_library import drive_index

NAME = "status.json"
POINTER = "_live_status.json"  # in requests/: which Drive file the live status is, for the app
STATE = "drive-status-state.json"  # the Drive ids of the folder and the status file
UPLOAD_EVERY = 10.0  # seconds between uploads, at least
MAX_WAIT = 300.0  # the longest wait before trying again while uploads keep failing


class StatusUploader:
    def __init__(self, requests_dir: Path):
        self.requests_dir = requests_dir
        self.cond = threading.Condition()
        self.newest: bytes | None = None  # not uploaded yet; a newer status replaces it
        self.closing = False
        self.failing = False
        self.thread: threading.Thread | None = None

    def offer(self, data: dict) -> None:
        """Takes the status as it is now and returns at once."""
        raw = (json.dumps(data, ensure_ascii=False) + "\n").encode("utf-8")
        with self.cond:
            if self.closing:
                return
            self.newest = raw
            if self.thread is None:
                self.thread = threading.Thread(target=self._run, name="status upload", daemon=True)
                self.thread.start()
            self.cond.notify_all()

    def close(self, timeout: float = 10.0) -> None:
        """Uploads the last status ("stopped", "restarting") without waiting for its turn, for at most `timeout` s."""
        with self.cond:
            self.closing = True
            self.cond.notify_all()
        if self.thread:
            self.thread.join(timeout)

    def _run(self) -> None:
        wait = 0.0
        while True:
            with self.cond:
                self.cond.wait_for(lambda: self.closing, timeout=wait)
                self.cond.wait_for(lambda: self.closing or self.newest is not None)
                raw, self.newest = self.newest, None
            if raw is None:
                return  # closing, and everything is sent
            wait = self._send(raw, wait)

    def _send(self, raw: bytes, waited: float) -> float:
        """Uploads one status. Returns the seconds to wait before the next."""
        try:
            if not drive_index.signed_in():
                return UPLOAD_EVERY
            info = drive_index.upload(raw, NAME, STATE)
            drive_index.write_pointer(self.requests_dir, info, POINTER, NAME)
        except Exception as e:  # never the watcher's problem: requests/_status.json is still there
            if not self.failing:
                print(f"couldn't send the status straight to Drive ({e}); trying again, and Google Drive for Desktop "
                      "still gets it", flush=True)
            self.failing = True
            return min(MAX_WAIT, max(UPLOAD_EVERY, waited * 2))
        if self.failing:
            print("the status goes straight to Drive again", flush=True)
        self.failing = False
        return UPLOAD_EVERY
