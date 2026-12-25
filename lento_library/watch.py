"""The background watcher: converts PDFs queued from the app whenever this PC is on.

Since 2026-12-18 `lento-library watch` runs this in four lanes, each its own process (lento_library/lanes.py and
launcher.py): run(lane=...) does one lane's share. run() without a lane still does everything in one process
(`watch --single`, `watch --once`, the tests), as described below.

It looks at requests/ in the library folder (kept in sync with Google Drive by Drive for Desktop) every few
seconds. When requests appear it runs the converter on them, then rebuilds library.json, so the phone sees the
new MusicXML after its next refresh. It also rebuilds library.json whenever score files are added, moved or renamed
by hand (and once when it starts), so the index never needs a manual `lento-library build`. It writes requests/_status.json on every look, which the app reads to show
whether the PC is online and what it is doing. While there is nothing to do it says so every READY_EVERY seconds
("Ready, waiting for work"): in the heartbeat the app and the tray icon show, and on a single line that updates in
place in a console. The log gets one such line when the watcher goes quiet and one an hour after that, not thousands.
"""

from __future__ import annotations

import contextlib
import datetime
import json
import os
import platform
import sys
import threading
import time
from pathlib import Path
from typing import Callable

from lento_library import filelog
from lento_library import organize
from lento_library import queue_control
from lento_library.library import REQUESTS, Library

STATUS = "_status.json"
WAITING_EVERY = 30.0  # seconds between counts of the request files waiting in requests/ (a folder listing)
WAITING_NAMES = 5  # PDFs named in the status's waiting list; the rest are only counted
PROGRESS_SAVE_EVERY = 5.0  # seconds between status saves while a long step counts its items
KEEP_RESULTS = 20


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def last_run_note(previous: dict) -> str | None:
    """A log line when the last run didn't stop on its own: its status file still says it was working or waiting,
    which happens when Windows restarts or shuts down, the user signs out, or the process is ended from outside.
    Says when it was last heard from (the PC's local time) and what it was doing. None after a normal stop."""
    state = previous.get("state")
    if not state or state in ("stopped", "restarting"):
        return None
    when = "an unknown time"
    try:
        beat = datetime.datetime.fromisoformat(str(previous.get("heartbeat")))
        when = beat.astimezone().strftime("%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        pass
    doing = {"idle": "waiting for work", "exporting": "exporting MuseScore files"}.get(state, str(state))
    if state == "converting":
        files = previous.get("current_files") or ([previous["current"]] if previous.get("current") else [])
        doing = "converting " + (", ".join(map(str, files)) or "a PDF")
        batch = previous.get("batch") if isinstance(previous.get("batch"), dict) else {}
        results = previous.get("results") if isinstance(previous.get("results"), list) else []
        if not files and batch.get("total") and batch.get("done") == batch.get("total"):
            last = results[-1].get("pdf") if results and isinstance(results[-1], dict) else None
            doing = (f"wrapping up a batch it had just finished ({batch['done']} of {batch['total']} PDFs done"
                     + (f", the last {last}" if last else "") + "), before rebuilding library.json")
        page = previous.get("page")
        if isinstance(page, dict) and page.get("page"):
            doing += f" (page {page.get('page')}/{page.get('pages') or '?'})"
        engine = previous.get("engine")
        if isinstance(engine, dict) and engine.get("engine"):
            doing += f" with {engine['engine']}"
    # "Warning" turns the line red in the app's log box
    return (f"Warning: the last run ended unexpectedly. It was last heard from at {when}, while {doing}. "
            "No error was logged, so it was most likely stopped from outside: a Windows restart or shutdown, "
            "signing out, or the program being ended.")


class Status:
    """requests/_status.json: what the PC is doing, for the app to show.

    Besides the state and heartbeat it carries the batch being converted, in order: `queue` (still to come),
    `current_files` with `started` (converting now), `batch` (how many of how many are done) and `avg_s` (recent
    seconds per PDF, for the app's time estimate). The heartbeat is renewed every few seconds during a conversion.

    For Settings > Your PC's "What your PC is doing" box it also carries `since` (when the state or job last changed),
    `progress_at` (the last real step forward: unlike the heartbeat, which a side thread keeps renewing, it stops when
    the work stops, so the app can say a job looks stuck), `progress` (done of total in a long organizing step),
    `job` (the background job running now), `background` (what each background job has left) and `waiting` (request
    files in requests/ by kind, counted at most every WAITING_EVERY seconds).
    """

    def __init__(self, lib: Library, interval: float, on_save: Callable[[dict], None] | None = None,
                 lane: str | None = None):
        self.lane = lane  # a lane of the watcher (lanes.py): its own status on this PC, merged by the launcher
        if lane:
            from lento_library import lanes

            self.path = lanes.state_path(lane)
        else:
            self.path = lib.data / REQUESTS / STATUS
        self.lib = lib
        self.on_save = on_save  # the tray icon, fed the same data as the file
        self.file_every = 0.0  # the launcher: at least this long between writes of the file, for Drive for Desktop
        self._file_at: float | None = None  # when the file was last written (monotonic)
        self.lock = threading.RLock()  # keepalive() beats from another thread
        self.data: dict = {"format": "lento-watch", "version": 2, "pc": platform.node(), "interval_s": interval,
                           "beat_s": READY_EVERY, "results": []}
        self.previous: dict = {}  # the last run's status as it left it, for last_run_note()
        self._waiting_at = -WAITING_EVERY  # when requests/ was last counted (monotonic)
        self._progress_saved = 0.0  # when progress() last saved the file (monotonic)
        if lane:
            self.data.update(lane=lane, pid=os.getpid(), held=False)
        try:  # keep earlier results across restarts
            old = json.loads(self.path.read_text(encoding="utf-8"))
            self.previous = old if isinstance(old, dict) else {}
            self.data["results"] = list(old.get("results", []))[-KEEP_RESULTS:]
        except (OSError, ValueError, AttributeError):
            if lane == "convert":  # the first run in lanes: the conversions' results so far come along
                try:
                    old = json.loads((lib.data / REQUESTS / STATUS).read_text(encoding="utf-8"))
                    self.data["results"] = [r for r in old.get("results", []) if isinstance(r, dict) and r.get("pdf", "").endswith(".pdf")][-KEEP_RESULTS:]
                except (OSError, ValueError, AttributeError):
                    pass

    def set_paused(self, info: dict | None, waiting: int = 0) -> None:
        """Conversions paused from the app: `paused` {since, waiting} in the status (saved with the next write)."""
        with self.lock:
            if info:
                self.data["paused"] = {**info, "waiting": waiting}
            else:
                self.data.pop("paused", None)

    def write(self, state: str, queue: list[str], current: str | None = None, **extra) -> None:
        if state in ("idle", "stopped"):
            for k in ("current_files", "started", "batch", "page", "engine", "checked", "progress", "folder"):
                self.data.pop(k, None)
        if self.lane in (None, "convert"):
            self.flat()
        if self.lane is None:  # in lanes the launcher counts them, once for all four
            self.count_waiting()
        with self.lock:
            t = now()
            if state != self.data.get("state") or current != self.data.get("current") or "since" not in self.data:
                self.data["since"] = t
                self.data.pop("progress", None)  # a new step: its own count, if any, comes with progress()
            self.data.update(state=state, queue=queue, current=current, heartbeat=t, progress_at=t, avg_s=self.average(), **extra)
            self.save()

    def progress(self, done: int, total: int) -> None:
        """One more item done in a long step (a batch of deletes): `progress` and `progress_at` in the status, saved
        at most every PROGRESS_SAVE_EVERY seconds (and on the last one) so Drive isn't sent a new file per item."""
        with self.lock:
            self.data["progress"] = {"done": done, "total": total}
            self.data["progress_at"] = self.data["heartbeat"] = now()
            t = time.monotonic()
            if done >= total or t - self._progress_saved >= PROGRESS_SAVE_EVERY:
                self._progress_saved = t
                self.save()

    @contextlib.contextmanager
    def doing(self, job: str):
        """A background job's turn (making PDFs, grading scans...): `job` in the status while it runs, so the app shows
        it instead of "Ready". Each turn is short (a budget of seconds), so no heartbeat thread is needed."""
        with self.lock:
            self.data["job"] = {"name": job, "started": now()}
            self.data["progress_at"] = self.data["heartbeat"] = now()
            self.save()
        try:
            yield
        finally:
            with self.lock:
                self.data.pop("job", None)  # saved with the next write, at the end of this look

    def left(self, job: str, n: int) -> None:
        """What a background job has left after its turn (0 = done), for the app's Background line."""
        with self.lock:
            self.data.setdefault("background", {})[job] = int(n)

    def count_waiting(self) -> None:
        """Request files waiting in requests/, by kind ("convert__x.json" is a convert), with the first few PDFs
        asked for: `waiting` in the status. Counted at most every WAITING_EVERY seconds (a folder listing)."""
        t = time.monotonic()
        if t - self._waiting_at < WAITING_EVERY:
            return
        self._waiting_at = t
        counts: dict[str, int] = {}
        convert: list[str] = []
        try:
            for p in (self.lib.data / REQUESTS).iterdir():
                n = p.name
                if not n.endswith(".json") or "__" not in n:
                    continue
                kind = n.split("__", 1)[0]
                if kind == "failed":  # a failed conversion set aside: not waiting for anything
                    continue
                counts[kind] = counts.get(kind, 0) + 1
                if kind == "convert":
                    convert.append(n[len("convert__"):-len(".json")])
        except OSError:
            return
        with self.lock:
            self.data["waiting"] = {"counts": counts, "convert": sorted(convert)[:WAITING_NAMES], "at": now()}

    def flat(self) -> None:
        """Flat out of credits (requests/_flat.json): carried in the status while it is up, for the app to flag."""
        from lento_library import flat_state

        try:
            info = flat_state.summary(self.lib)
        except Exception:  # noqa: BLE001 - never stop a status write
            info = None
        with self.lock:
            if info:
                self.data["flat"] = info
            else:
                self.data.pop("flat", None)

    def beat(self) -> None:
        """Renews the heartbeat without changing anything else (during a long conversion)."""
        with self.lock:
            self.data["heartbeat"] = now()
            self.save()

    @contextlib.contextmanager
    def keepalive(self, state: str, current: str, every: float = 30.0):
        """While a long step runs (filing hundreds of downloads, re-planning, looking them up), says so and renews the
        heartbeat from another thread, so the app doesn't take the PC for off. Back to idle after."""
        self.write(state, [], current)
        done = threading.Event()

        def beat() -> None:
            while not done.wait(every):
                self.beat()

        t = threading.Thread(target=beat, name="heartbeat", daemon=True)
        t.start()
        try:
            yield
        finally:
            done.set()
            t.join(timeout=5)
            self.write("idle", [])

    @contextlib.contextmanager
    def working(self, state: str, current: str, mid_batch: bool = False):
        """keepalive() for a step, or in the middle of a conversion batch noting(), so the status keeps showing the
        conversion (and its queue) instead of going to idle after the step."""
        with (self.noting(current) if mid_batch else self.keepalive(state, current)):
            yield

    @contextlib.contextmanager
    def noting(self, note: str, every: float | None = None):
        """While a step that doesn't change the state runs (rebuilding library.json, also mid-batch), says what it is
        in "updating" and keeps the heartbeat going, so the app shows it instead of an old state."""
        with self.lock:
            self.data["updating"] = note
            self.data["heartbeat"] = self.data["progress_at"] = now()
            self.save()
        done = threading.Event()

        def beat() -> None:
            while not done.wait(every or READY_EVERY):
                self.beat()

        t = threading.Thread(target=beat, name="heartbeat", daemon=True)
        t.start()
        try:
            yield
        finally:
            done.set()
            t.join(timeout=5)
            with self.lock:
                self.data.pop("updating", None)
                self.save()

    def held(self, hold: dict | None) -> None:
        """A lane stopped (or carries on) for another lane's whole-library job: `held` in its status."""
        with self.lock:
            if bool(hold) != bool(self.data.get("held")):
                self.data["held"] = bool(hold)
                print(f"waiting while {hold.get('why')} runs alone" if hold else "carrying on", flush=True)
                self.save()

    def save(self) -> None:
        self._save_file()
        if self.on_save:
            try:
                self.on_save(self.data)
            except Exception as e:  # the icon must never stop a conversion
                print(f"tray icon: {e}", flush=True)

    def _save_file(self) -> None:
        t = time.monotonic()
        if (self.file_every and self._file_at is not None and t - self._file_at < self.file_every
                and self.data.get("state") not in ("stopped", "restarting")):
            return
        self._file_at = t
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(f"{self.path.stem}.{os.getpid()}.tmp") if self.lane else self.path.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            tmp.replace(self.path)
        except OSError as e:  # Drive for Desktop can hold the file for a moment; the next write catches up
            print(f"couldn't write {self.path.name}: {e}", flush=True)

    def result(self, pdf: str, ok: bool, seconds: float | None = None, error: str | None = None,
               cancelled: bool = False) -> None:
        r: dict = {"pdf": pdf, "ok": ok, "at": now()}
        if cancelled:
            r["cancelled"] = True  # stopped from the app's Queue: shown as cancelled, not failed
        if seconds is not None:
            r["seconds"] = round(seconds, 1)
        if error and not ok:
            r["error"] = error[:300]
        self.data["results"] = [*self.data["results"], r][-KEEP_RESULTS:]

    def average(self) -> float | None:
        """Median seconds per converted PDF over the recent results, or None before any."""
        times = sorted(r["seconds"] for r in self.data["results"] if r.get("ok") and r.get("seconds"))
        return times[len(times) // 2] if times else None


class Batch:
    """Keeps _status.json up to date while a batch of PDFs converts: which one is converting, what's next."""

    def __init__(self, status: Status, pdfs: list[Path], lib: Library | None = None):
        self.status = status
        self.lib = lib  # given: the page being read goes to requests/_live/ for the app's Watch live
        self.paths = {p.name: p for p in pdfs}
        self.order = [p.name for p in pdfs]  # conversion order: folder by folder, as convert_pdfs goes
        self.done: dict[str, tuple[bool, float | None]] = {}
        self.current: list[str] = []
        self.started, self.started_at = now(), time.monotonic()
        self.batch = {"total": len(pdfs), "done": 0, "started": now()}

    def write(self) -> None:
        busy = [n for n in self.current if n not in self.done]
        queue = [n for n in self.order if n not in self.done and n not in busy]
        self.batch["done"] = len(self.done)
        self.status.write("converting", queue, ", ".join(busy) or None, current_files=busy, started=self.started, batch=self.batch)

    def folder(self, i: int, n: int, folder: Path, here: list[Path]) -> None:
        self.current = [p.name for p in here]
        self.status.data["folder"] = folder.name  # the piece converting now: other lanes leave it alone (lanes.py)
        self.paths.update({p.name: p for p in here})
        if self.lib and here:
            from lento_library import live

            live.start(self.lib, here[0])
        self.status.data.pop("page", None)
        self.status.data.pop("engine", None)
        self.started, self.started_at = now(), time.monotonic()
        self.write()

    def engine(self, name: str, engine: str) -> None:
        """An engine started reading a PDF in the batch: `engine` in the status, for the app's Flat label."""
        if name in self.current and name not in self.done:
            self.status.data["engine"] = {"pdf": name, "engine": engine}
            self.write()

    def line(self, name: str, state: str, seconds: float, detail: str = "") -> None:
        """The converter reported one PDF; requested ones are marked done (its siblings are ignored) and added to
        the results right away, with the reason if it failed, so the app's Recent list and the tray's notification
        don't wait for the batch."""
        if name in self.current and name not in self.done:
            self.done[name] = (state == "converted", seconds)
            self.status.data.pop("page", None)
            self.status.data.pop("engine", None)
            self.status.result(name, state == "converted", seconds, detail)
            self.started, self.started_at = now(), time.monotonic()  # the next PDF in the folder starts now
            nxt = next((n for n in self.current if n not in self.done), None)
            if self.lib and nxt in self.paths:
                from lento_library import live

                live.start(self.lib, self.paths[nxt])
            self.write()

    def reorder(self, names: list[str]) -> None:
        """The order convert_pdfs will go in from now (Prioritize in the app moves a PDF up, or adds one queued
        after the batch began): the queue in _status.json shows it at once."""
        upcoming = set(names)
        self.order = [n for n in self.order if n not in upcoming] + list(names)  # started or done ones stay first
        self.batch["total"] = len(self.order)
        self.write()

    def removed(self, names: list[str]) -> None:
        """Taken off the queue in the app before their turn: they leave the batch without a result."""
        self.order = [n for n in self.order if n not in names]
        self.batch["total"] = len(self.order)
        self.write()

    def page(self, name: str, page: int, pages: int) -> None:
        """homr started a page of a PDF in the batch: `page` in the status says how far that PDF has got."""
        if name in self.current and name not in self.done:
            self.status.data["page"] = {"pdf": name, "page": page, "pages": pages}
            self.write()
            if self.lib and name in self.paths:
                from lento_library import live

                live.page(self.lib, self.paths[name], page, pages)

    def tick(self) -> None:
        self.status.beat()

    def finish(self, failed: set[str]) -> None:
        """Adds a result for each PDF the converter didn't report, and corrects one it called converted that has
        no MusicXML after all."""
        for name in self.order:
            ok = name not in failed
            if name not in self.done:
                self.status.result(name, ok, error=None if ok else "the converter didn't report it; see the log")
            elif self.done[name][0] != ok:
                for r in reversed(self.status.data["results"]):
                    if r["pdf"] == name:
                        r["ok"] = ok
                        if not ok:
                            r["error"] = "no MusicXML was written"
                        break


RESTART = 3  # run()'s return code when it updated itself (or the app asked) and should be started again
RESTART_FILE = "_restart.json"  # written by the app's Settings > Your PC > Restart PC watcher


def restart_asked(lib: Library, since: float) -> bool:
    """The app asked this watcher to restart (requests/_restart.json). The request is removed either way; one asked
    before this watcher started (an old copy Google Drive brought back) doesn't count, so it can't restart in a loop."""
    f = lib.data / REQUESTS / RESTART_FILE
    if not f.is_file():
        return False
    try:
        asked = json.loads(f.read_text(encoding="utf-8")).get("asked", "")
        when = datetime.datetime.fromisoformat(str(asked).replace("Z", "+00:00")).timestamp()
    except (OSError, ValueError, TypeError, AttributeError):
        when = time.time()  # unreadable: Drive may still be writing it; take it as asked now
    try:
        f.unlink()
        filelog.removed(f, "the restart request was read")
    except OSError:
        pass
    return when >= since - 5


class Restarter:
    """Restart PC watcher, asked from the app. Looked for every few seconds, also while a PDF converts: idle, the
    watcher restarts at its next look; in the middle of a batch it lets the PDF converting now finish, then stops
    the batch there (the rest stay queued) and restarts."""

    def __init__(self, lib: Library, started: float, asked: Callable[[], bool] | None = None):
        self.lib, self.started = lib, started
        self.asked = asked  # a lane: the launcher tells it (an update, or a restart asked from the app)
        self.pending = False

    def check(self, when: str = "at the next look") -> bool:
        if not self.pending and (self.asked() if self.asked else restart_asked(self.lib, self.started)):
            self.pending = True
            print(f"restart asked {'by the launcher' if self.asked else 'from the app'}: restarting {when}", flush=True)
        return self.pending


class Halt:
    """What convert_pdfs watches to end a batch early: Quit in the tray (`stop`), or a restart asked from the app,
    which takes effect as soon as the PDF converting now is done."""

    def __init__(self, stop: threading.Event | None):
        self.stop = stop
        self.restart = False
        self.pause = False  # Pause in the app's Queue: stop now, everything stays queued
        self.cancel: list[str] = []  # Cancel in the app's Queue: the PDFs converting now that were cancelled
        self.hold = False  # a whole-library job in another lane (lanes.py): stop before the next piece, all stay queued

    def is_set(self) -> bool:
        return self.restart or self.pause or self.hold or bool(self.cancel) or (self.stop is not None and self.stop.is_set())
REBUILD_FILE = "_rebuild.json"  # written by the app's Rebuild library now (Library and Settings > Your PC)
BATCH_INDEX_EVERY = 300.0  # during a conversion batch, rebuild library.json at most this often as pieces finish
TIMED_INDEX_EVERY = 1800.0  # and at least this often if anything else changed meanwhile


def rebuild_asked(lib: Library, clock: Callable[[], float] = time.time) -> float | None:
    """The app asked for library.json to be rebuilt now (requests/_rebuild.json): seconds since it asked (0 if it
    can't say), or None if it didn't. The request is removed."""
    f = lib.data / REQUESTS / REBUILD_FILE
    if not f.is_file():
        return None
    try:
        asked = json.loads(f.read_text(encoding="utf-8")).get("asked", "")
        ago = max(0.0, clock() - datetime.datetime.fromisoformat(str(asked).replace("Z", "+00:00")).timestamp())
    except (OSError, ValueError, TypeError, AttributeError):
        ago = 0.0  # unreadable: Drive may still be writing it; rebuild anyway
    try:
        f.unlink()
        filelog.removed(f, "the rebuild request was read")
    except OSError:
        pass
    return ago


def apply_app_fixes(lib: Library, when: str) -> list[str]:
    """Puts scores changed in the app (<score>.fixed: Save as default tempo, Review fixes) in place, and logs each.
    Safe to call in the middle of a conversion batch: it never raises."""
    try:
        fixes = lib.apply_fixes()
    except Exception as e:  # noqa: BLE001 - never let it stop a conversion
        print(f"couldn't apply fixes from the app{' ' + when if when else ''}: {e}", flush=True)
        return []
    if fixes:
        print(f"applied fixes from the app{' ' + when if when else ''}: {', '.join(fixes)}", flush=True)
    return fixes


class Indexer:
    """When library.json is rebuilt outside the watcher's ordinary looks: at once when the app asks (checked every
    few seconds, also in the middle of a conversion batch), and during a batch after each finished piece folder (at
    most every BATCH_INDEX_EVERY) or every TIMED_INDEX_EVERY if files changed, so new MusicXML shows in the app
    before the whole batch is done."""

    def __init__(self, lib: Library, clock: Callable[[], float] = time.monotonic):
        self.lib, self.clock = lib, clock
        self.last = clock()  # when library.json was last written
        self.dirty = False  # a piece folder finished converting since then
        self.fp: tuple | None = None  # the library's fingerprint at the last timed look
        self.wrote = False  # written here since the main loop last asked (take())

    def write(self, why: str) -> None:
        self.lib.write_index(why)
        self.last, self.dirty, self.wrote = self.clock(), False, True

    def take(self) -> bool:
        """True once after a write here, so the main loop counts library.json as up to date."""
        wrote, self.wrote = self.wrote, False
        return wrote

    def asked(self) -> bool:
        ago = rebuild_asked(self.lib)
        if ago is None:
            return False
        self.write(f"asked from the app {ago:.0f} s ago (Rebuild now)")
        return True

    def mid_batch(self) -> None:
        """Every heartbeat and at each new folder while a batch converts."""
        if self.asked():
            return
        since = self.clock() - self.last
        if self.dirty and since >= BATCH_INDEX_EVERY:
            self.write("a piece finished converting, mid-batch: showing it before the batch is done")
        elif since >= TIMED_INDEX_EVERY:
            fp = self.lib.fingerprint()
            if self.fp is not None and fp != self.fp:
                self.write(f"files changed during the batch ({TIMED_INDEX_EVERY / 60:.0f}-minute check)")
            else:
                self.last = self.clock()  # nothing changed: look again in TIMED_INDEX_EVERY
            self.fp = fp


class Intake:
    """Files new PDFs and MusicXML from inbox/ into pieces/ by themselves (organize.auto_file), every INBOX_CHECK
    seconds: in the watcher's ordinary looks and also in the middle of a conversion batch, so a long batch (hours,
    with more conversions queued behind it) doesn't keep new downloads waiting in inbox/ until it is done."""

    def __init__(self, lib: Library, indexer: Indexer, clock: Callable[[], float] = time.monotonic):
        self.lib, self.indexer, self.clock = lib, indexer, clock
        self.next = 0.0  # when to look in inbox/ again during a batch
        self.moved = False  # filed something since the main loop last asked (it then checks the new PDFs soon)

    def file(self, status: Status | None = None, keep: bool = False) -> bool:
        """One look in inbox/. Returns True if library.json was written (only outside a batch: `keep`)."""
        lib = self.lib
        try:
            # new downloads and split pieces are filed by themselves: no one checks their names first. The
            # scan grade, split check and cleaned copy follow in the background jobs.
            if organize.outside_inbox(lib):  # a plan from before Import read only inbox/
                organize.plan(lib)
            if not (lib.root / organize.INBOX).is_dir():
                return False
            if keep and status is not None:
                with status.keepalive("organizing", "filing new PDFs from inbox"):
                    res = organize.auto_file(lib)
            else:  # mid-batch: the status keeps showing the conversion
                res = organize.auto_file(lib)
        except OSError as e:
            print(f"couldn't look in inbox: {e}", flush=True)
            return False
        for line in res["notes"]:
            print(f"inbox: {line}", flush=True)
        for dest in res["moved"]:
            print(f"inbox: filed {dest}", flush=True)
        for line in res["problems"]:
            print(f"inbox: not filed: {line}", flush=True)
        if not res["moved"]:
            return False
        self.moved = True
        if keep:
            lib.write_index(f"{len(res['moved'])} new file(s) from inbox were filed")
            return True
        self.indexer.dirty = True  # shown at the batch's next library.json rebuild (BATCH_INDEX_EVERY)
        return False

    def mid_batch(self) -> None:
        """Every heartbeat while a batch converts: a look in inbox/ at most every INBOX_CHECK seconds."""
        if self.clock() < self.next:
            return
        self.next = self.clock() + INBOX_CHECK
        self.file()


UPDATE_EVERY = 300.0  # seconds between looks for updates on GitHub (--auto-update), while idle
ASK_EVERY = 15.0  # seconds between looks at what the app asked (deletes, Details, To file...) during a conversion batch
INBOX_CHECK = 30.0  # seconds between looks in inbox/ for new PDFs to file in the library by themselves
WAIT_CHECK = 10.0  # seconds between looks for a library folder that isn't there yet


def wait_for_library(lib: Library, stop: threading.Event | None = None, on_status: Callable[[dict], None] | None = None) -> bool:
    """Waits until the library folder is there. Google Drive for Desktop mounts G: a while after sign-in (or only
    once it is opened) and unmounts it when it quits, so the watcher may start before its folder exists.
    Returns False if `stop` was set while waiting."""
    if lib.there():
        return True
    print(f"waiting for the library folder {lib.root} (is Google Drive running?)", flush=True)
    if on_status:
        on_status({"state": "waiting", "root": str(lib.root)})
    while not lib.there():
        if stop is not None:
            if stop.wait(WAIT_CHECK):
                return False
        else:
            time.sleep(WAIT_CHECK)
    print("library folder found", flush=True)
    return True


READY_EVERY = 10.0  # seconds between "ready, waiting for work" heartbeats while there is nothing to do
READY_LOG_EVERY = 3600.0  # while quiet, how often the log gets a "still ready" line (the heartbeat itself isn't logged)
READY = "Ready, waiting for work"


class LiveConsole:
    """Stands in for stdout when the watcher runs in a console window: ordinary output passes through, and live()
    shows one line that is rewritten in place ("Ready, waiting for work, last check 19:30:04"), cleared again before
    the next ordinary line so the two never mix."""

    def __init__(self, out):
        self.out = out
        self.shown = 0  # length of the live line on screen, 0 when none
        self.lines = 0  # ordinary lines written, so Ready can tell whether anything happened since its last line
        self.lock = threading.Lock()
        self.encoding = getattr(out, "encoding", "utf-8")

    def _clear(self) -> None:
        if self.shown:
            self.out.write("\r" + " " * self.shown + "\r")
            self.shown = 0

    def live(self, text: str) -> None:
        with self.lock:
            self._clear()
            self.out.write(text)
            self.out.flush()
            self.shown = len(text)

    def write(self, text: str) -> int:
        if not text:
            return 0
        with self.lock:
            self._clear()
            self.lines += text.count("\n")
            return self.out.write(text)

    def flush(self) -> None:
        self.out.flush()

    def isatty(self) -> bool:
        return True

    def fileno(self) -> int:
        return self.out.fileno()


class Ready:
    """The "ready, waiting for work" notice. tick() is called every READY_EVERY seconds while the watcher is idle:
    it renews the heartbeat in _status.json (so the app and the tray show "ready, last check 4 s ago"), refreshes the
    live line in a console, and writes to the log only when the watcher has just gone quiet, then once an hour."""

    def __init__(self, status: "Status", clock: Callable[[], float] = time.monotonic,
                 wall: Callable[[], datetime.datetime] = datetime.datetime.now):
        self.status, self.clock, self.wall = status, clock, wall
        self.logged_at: float | None = None  # when the last ready line went into the log
        self.lines_then = -1  # the output's line count just after that line
        self.ticks = 0  # heartbeats since that line
        self.extra: Callable[[], object] | None = None  # also run every tick (a rebuild asked from the app)

    def _lines(self) -> int | None:
        return getattr(sys.stdout, "lines", None)

    def idle(self) -> None:
        """After a look that found nothing to do: log "Ready" if something else was written since the last one."""
        lines = self._lines()
        t = self.clock()
        # without a line count (output going somewhere else) only the first look counts as going quiet
        if self.logged_at is None or (lines is not None and lines != self.lines_then):
            print(f"{READY} (looking every {self.status.data.get('interval_s', 30):g} s)", flush=True)
            self.logged_at, self.ticks = t, 0
            self.lines_then = self._lines() if lines is not None else -1
        elif self.logged_at is not None and t - self.logged_at >= READY_LOG_EVERY:
            hours = (t - self.logged_at) / 3600
            print(f"Still ready, waiting for work: all quiet for the last {'hour' if round(hours) <= 1 else f'{round(hours)} hours'}", flush=True)
            self.logged_at, self.ticks = t, 0
            self.lines_then = self._lines() if lines is not None else -1
        self.show()

    def tick(self) -> None:
        """Every READY_EVERY seconds while waiting: renew the heartbeat and the live line."""
        self.ticks += 1
        self.status.beat()
        if self.extra:
            try:
                self.extra()
            except Exception as e:  # noqa: BLE001 - never let it stop the watcher
                print(f"couldn't rebuild library.json: {e}", flush=True)
        self.show()

    def show(self) -> None:
        live = getattr(sys.stdout, "live", None)
        if live:
            live(f"{READY}, last check {self.wall().strftime('%H:%M:%S')}")


def idle_wait(wait: float, stop: threading.Event | None, ready: Ready | None) -> bool:
    """Waits `wait` seconds between looks, saying "ready" every READY_EVERY seconds. True if `stop` was set."""
    end = time.monotonic() + wait
    while True:
        step = min(max(0.0, end - time.monotonic()), READY_EVERY)
        if stop:
            if stop.wait(step):
                return True
        else:
            time.sleep(step)
        if time.monotonic() >= end - 0.05:
            return False
        if ready:
            ready.tick()


LOG_MAX_BYTES = 1_000_000  # past this the log starts afresh; the one before is kept as _watch.old.log


class StampedLog:
    """The watcher's log file. Every line starts with the PC's local date and time ("2026-12-02 06:53:10  "), so
    you can see when each thing happened. Once the file passes LOG_MAX_BYTES it is renamed to <name>.old.log (one
    old copy is kept) and a new one begun, so it stays small enough for the app to show on a phone."""

    def __init__(self, path: Path, max_bytes: int = LOG_MAX_BYTES, clock: Callable[[], datetime.datetime] = datetime.datetime.now):
        self.path, self.max_bytes, self.clock = path, max_bytes, clock
        self.lock = threading.Lock()
        self.at_line_start = True
        self.lines = 0  # lines written, so the ready notice can tell whether anything happened since its last line
        self.encoding = "utf-8"
        self.file = self._open()

    def _open(self):
        if self.path.exists() and self.path.stat().st_size > self.max_bytes:
            self._rotate()
        return open(self.path, "a", encoding="utf-8", errors="replace", buffering=1)

    def _rotate(self) -> None:
        try:
            os.replace(self.path, self.path.with_name(self.path.stem + ".old" + self.path.suffix))
        except OSError:
            pass  # Drive or an editor has it open: try again next time

    def stamp(self) -> str:
        return self.clock().strftime("%Y-%m-%d %H:%M:%S") + "  "

    def write(self, text: str) -> int:
        if not text:
            return 0
        with self.lock:
            out = []
            for part in text.splitlines(keepends=True):
                if self.at_line_start:
                    out.append(self.stamp())
                out.append(part)
                self.at_line_start = part.endswith(("\n", "\r"))
            self.file.write("".join(out))
            self.lines += text.count("\n")
            if self.at_line_start and self.file.tell() > self.max_bytes:
                self.file.close()
                self._rotate()
                self.file = open(self.path, "a", encoding="utf-8", errors="replace", buffering=1)
        return len(text)

    def flush(self) -> None:
        with self.lock:
            self.file.flush()

    def isatty(self) -> bool:
        return False

    def fileno(self) -> int:
        return self.file.fileno()

    def close(self) -> None:
        with self.lock:
            self.file.close()


CRASH_FILE = "watch-crash.log"  # in this PC's own Lento folder (drive_index.app_dir), outside Google Drive
_crash_file = None  # kept open for faulthandler while the watcher runs


def record_crashes(name: str = CRASH_FILE) -> str:
    """Turns on Python's crash recorder (faulthandler) for this run: if the process dies inside native code (a PDF
    or image library, the tray icon, onnx), where no Python error can be logged, it writes which code every thread
    was in to watch-crash.log on this PC. Returns what the last run's recorder caught ("" if it didn't crash)."""
    global _crash_file
    import faulthandler

    from lento_library.drive_index import app_dir

    path = app_dir() / name
    caught = ""
    try:
        caught = path.read_text(encoding="utf-8", errors="replace").strip() if path.is_file() else ""
        if caught:
            os.replace(path, path.with_name(path.stem + ".old" + path.suffix))
        path.parent.mkdir(parents=True, exist_ok=True)
        if _crash_file is None:
            _crash_file = open(path, "w", encoding="utf-8")  # noqa: SIM115 - stays open for the whole run
            faulthandler.enable(_crash_file, all_threads=True)
    except OSError as e:
        print(f"couldn't turn on the crash recorder ({e}): a crash inside native code won't be explained", flush=True)
    return caught


def crash_lines(caught: str, keep: int = 40) -> list[str]:
    """The useful part of a faulthandler report, for the log: the error line and the frames, at most `keep` lines."""
    lines = [ln.rstrip() for ln in caught.splitlines() if ln.strip()]
    return lines[:keep] + ([f"... and {len(lines) - keep} more lines in {CRASH_FILE}.old"] if len(lines) > keep else [])


def open_log(path: Path) -> None:
    """Sends this process's output to the log (appending), each line stamped with the time. Done here rather than
    by the shell, so the watcher can start before Google Drive has mounted the library folder the log lives in."""
    path.parent.mkdir(parents=True, exist_ok=True)
    sys.stdout = sys.stderr = StampedLog(path)


def recheck(lib: Library, status: Status, stop: threading.Event | None = None) -> bool:
    """When the converter has new checks, put the scores converted earlier through them once, while nothing is
    queued (see Library.recheck_scores). Gives way to a new request or Quit and carries on next time. Returns
    whether any score or report changed."""
    seen = [time.monotonic()]

    def interrupted() -> bool:
        if stop and stop.is_set():
            return True
        if time.monotonic() - seen[0] < 5:
            return False
        seen[0] = time.monotonic()
        status.beat()
        return give_way(lib, lib.requests)

    def on_file(i: int, n: int, path: Path) -> None:
        if i == 1 or i % 10 == 0:
            status.write("checking", [], path.stem, checked=[i, n])

    found = lib.recheck_scores(on_file=on_file, stop=interrupted)
    for name, notes in found.items():
        print(f"checked {name}: {'; '.join(notes)}", flush=True)
    if found:
        print(f"checked earlier conversions: {len(found)} with findings", flush=True)
    return bool(found)


LANE: str | None = None  # the lane this process runs (lanes.py), or None for the one-process watcher


def give_way(lib: Library, *waiting: Callable[[], object]) -> bool:
    """Whether a slow step should stop and give way. In the one-process watcher: when anything is waiting (the
    `waiting` checks: queued conversions, requests from the app). In a lane, other lanes' work runs beside it, so only
    this lane's own requests count, and a hold for a whole-library job (lanes.py)."""
    if LANE is None:
        return any(f() for f in waiting)
    from lento_library import lanes

    if lanes.held_for(LANE):
        return True
    if LANE == "housekeeping":
        from lento_library import batch_details, split_scan

        return bool(split_scan.requests(lib) or batch_details.requests(lib))
    if LANE == "import":
        return bool(organize.organize_requests(lib) or strays_requests(lib))
    return False


LOOKUP_BUDGET = 20.0  # seconds of online lookups per look, so requests from the app are never kept waiting long
LOOKUP_RETRY = 600.0  # after a failed lookup (offline), seconds before trying again


def lookup_newfiles(lib: Library) -> float:
    """Looks a few planned downloads up on IMSLP (organize lookup, a bit at a time). Returns when to look again."""
    from lento_library import lookup

    try:
        n = lookup.lookup_plan(lib, budget_s=LOOKUP_BUDGET, stop=lambda: give_way(lib, lib.requests, lambda: organize.organize_requests(lib)))
    except Exception as e:  # never let it stop the watcher
        print(f"lookup: {e}", flush=True)
        return time.monotonic() + LOOKUP_RETRY
    if n["looked"]:
        print(f"looked up {n['looked']} new download(s) on IMSLP: {n['renamed']} renamed, {n['maybe']} likely"
              + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    if n["failed"]:
        return time.monotonic() + LOOKUP_RETRY
    return 0.0 if n["left"] else time.monotonic() + LOOKUP_RETRY


DETAILS_BUDGET = 20.0  # seconds of the library details check per look (see check_details)
_sites = None  # kept between looks, so a composer's IMSLP list is fetched once per run


def check_library_details(lib: Library) -> float:
    """Checks a few library pieces' details on IMSLP (check_details, a bit at a time, resuming where it stopped).
    Returns when to look again."""
    global _sites
    from lento_library import check_details

    try:
        _sites = _sites or check_details.Sites()
        n = check_details.check(lib, _sites, budget_s=DETAILS_BUDGET,
                                stop=lambda: give_way(lib, lib.requests, lambda: organize.organize_requests(lib), lambda: check_details.requests(lib)))
    except Exception as e:  # never let it stop the watcher
        print(f"check-details: {e}", flush=True)
        return time.monotonic() + LOOKUP_RETRY
    if n["checked"]:
        print(f"checked the details of {n['checked']} piece(s) on IMSLP: {n['found']} found"
              + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    if n["failed"]:
        return time.monotonic() + LOOKUP_RETRY
    return 0.0 if n["left"] else time.monotonic() + LOOKUP_RETRY


def batch_lookup(lib: Library, stop: threading.Event | None = None) -> bool:
    """Looks up a few more pieces of Settings' Batch import data (batch_details, results only, the catalog is never
    written), giving way at once to anything asked for in the app. Returns whether pieces are left."""
    global _sites
    from lento_library import batch_details, check_details, split_scan

    last = [0.0, False]

    def asked() -> bool:  # looked at every 2 s at most: Drive's folders are slow to list
        if stop and stop.is_set():
            return True
        if time.monotonic() - last[0] >= 2:
            last[:] = [time.monotonic(), give_way(lib, lambda: lib.requests() or organize.organize_requests(lib) or check_details.requests(lib)
                                                   or split_scan.requests(lib) or originals_requests(lib) or rename_requests(lib) or strays_requests(lib)
                                                   or batch_details.requests(lib))]
        return bool(last[1])

    try:
        _sites = _sites or check_details.Sites()  # the background check's, so IMSLP's pause between calls holds for both
        n = batch_details.run(lib, _sites, budget_s=batch_details.BUDGET, stop=asked)
    except Exception as e:  # never let it stop the watcher
        print(f"batch details: {e}", flush=True)
        return False
    if n["looked"] or n["reused"]:
        print(f"batch details: looked up {n['looked']} piece(s) online ({n['reused']} already checked), {n['found']} found"
              + (f", {n['left']} to go" if n["left"] else ", all done"), flush=True)
    return n["left"] > 0 and not n["failed"]


SPLIT_SCAN_BUDGET = 20.0  # seconds of reading library PDFs for splitting per look (see split_scan)


def scan_for_splits(lib: Library, stop: threading.Event | None = None) -> bool:
    """Reads a few library PDFs for Convert PDF's "Find PDFs to split" (split_scan, resuming where it stopped), giving
    way at once to anything asked for in the app. Returns whether PDFs are left to read."""
    from lento_library import check_details, split_scan

    last = [0.0, False]

    def asked() -> bool:  # looked at every 2 s at most: Drive's folders are slow to list
        if stop and stop.is_set():
            return True
        if time.monotonic() - last[0] >= 2:
            last[:] = [time.monotonic(), give_way(lib, lambda: lib.requests() or organize.organize_requests(lib) or check_details.requests(lib)
                                                   or split_scan.requests(lib) or originals_requests(lib) or rename_requests(lib) or strays_requests(lib))]
        return bool(last[1])

    try:
        n = split_scan.scan(lib, budget_s=SPLIT_SCAN_BUDGET, stop=asked)
    except Exception as e:  # never let it stop the watcher
        print(f"split scan: {e}", flush=True)
        return False
    if n["checked"]:
        print(f"split scan: read {n['checked']} PDF(s), {n['found']} worth splitting"
              + (f", {n['left']} to go" if n["left"] else ", all checked"), flush=True)
    return n["left"] > 0


SCAN_CHECK_BUDGET = 20.0  # seconds of checking PDFs before conversion per look (see scan_check)
BACKGROUND_RELOOK = 600.0  # once everything is read, seconds before looking for new or changed PDFs again
INDEX_EVERY = 300.0  # while PDFs are being checked, rebuild library.json at most this often (it is large to sync)


def check_scans(lib: Library, stop: threading.Event | None = None) -> dict:
    """Grades a few library PDFs before conversion (scan_check: scan quality, instruments, likely to convert well),
    newest first, giving way at once to anything asked for in the app. Returns scan_check.scan's counts."""
    from lento_library import check_details, scan_check, split_scan

    last = [0.0, False]

    def asked() -> bool:
        if stop and stop.is_set():
            return True
        if time.monotonic() - last[0] >= 2:
            last[:] = [time.monotonic(), give_way(lib, lambda: lib.requests() or organize.organize_requests(lib) or check_details.requests(lib)
                                                   or split_scan.requests(lib) or reset_requests(lib)
                                                   or originals_requests(lib) or rename_requests(lib) or strays_requests(lib))]
        return bool(last[1])

    try:
        n = scan_check.scan(lib, budget_s=SCAN_CHECK_BUDGET, stop=asked)
    except Exception as e:  # never let it stop the watcher
        print(f"scan check: {e}", flush=True)
        return {"checked": 0, "poor": 0, "left": 0, "failed": True}
    if n["checked"]:
        print(f"scan check: graded {n['checked']} PDF(s) before conversion, {n['poor']} poor"
              + (f", {n['left']} to go" if n["left"] else ", all graded"), flush=True)
    return n


def clean_imports(lib: Library, stop: threading.Event | None = None) -> dict:
    """Makes cleaned copies of poor scans waiting in the app's Import, for PDF review (lento_library/clean_scans.py)."""
    from lento_library import clean_scans

    try:
        n = clean_scans.clean(lib, budget_s=SCAN_CHECK_BUDGET, stop=lambda: bool(stop and stop.is_set()) or give_way(lib, lib.requests))
    except Exception as e:  # e.g. Pillow missing: never let it stop the watcher
        print(f"cleaning scans: {e}", flush=True)
        return {"checked": 0, "made": 0, "left": 0, "failed": True}
    if n["checked"]:
        print(f"cleaning scans: looked at {n['checked']} PDF(s) waiting in Import, made {n['made']} cleaned cop"
              + ("y" if n["made"] == 1 else "ies") + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    return n


def auto_split_scan(lib: Library, stop: threading.Event | None = None) -> bool:
    """Reads new PDFs for "Find PDFs to split" without being asked, so suggestions are waiting in the app. Leaves it
    alone when it was stopped in the app. Returns whether PDFs are left to read."""
    from lento_library import split_scan

    if split_scan.read_results(lib).get("state") == "stopped":
        return False
    return scan_for_splits(lib, stop)


_told_no_maker = [""]


def make_pdfs(lib: Library, musescore: str | None = None, stop: threading.Event | None = None) -> dict:
    """Makes PDFs for a few MusicXML scores that have none (lento_library/make_pdfs.py), giving way to anything
    asked for in the app. Returns make_pdfs.run's counts."""
    from lento_library import make_pdfs as mp

    try:
        n = mp.run(lib, budget_s=mp.BUDGET, musescore=musescore,
                   stop=lambda: bool(stop and stop.is_set()) or give_way(lib, lib.requests))
    except Exception as e:  # never let it stop the watcher
        print(f"making PDFs: {e}", flush=True)
        return {"made": 0, "refreshed": 0, "failed": 0, "left": 0, "adopted": 0, "error": True}
    if n["why"]:
        said = f"making PDFs: {n['left']} MusicXML score(s) have no PDF, but {n['why']}"
        if said != _told_no_maker[0]:  # once, not every few minutes
            print(said, flush=True)
            _told_no_maker[0] = said
    elif n["made"] or n["refreshed"] or n["failed"]:
        print(f"making PDFs: {n['made']} made, {n['refreshed']} made again, {n['failed']} failed"
              + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    return n


def sync_headers(lib: Library, stop: threading.Event | None = None) -> dict:
    """Sets a few scores' title, composer and year to their catalog details (lento_library/headers.py), giving way
    to anything asked for in the app. Returns headers.run's counts."""
    from lento_library import headers

    try:
        n = headers.run(lib, budget_s=headers.BUDGET, stop=lambda: bool(stop and stop.is_set()) or give_way(lib, lib.requests))
    except Exception as e:  # noqa: BLE001 - never let it stop the watcher
        print(f"score headers: {e}", flush=True)
        return {"checked": 0, "changed": 0, "failed": 0, "left": 0, "error": True}
    if n["changed"] or n["failed"]:
        print(f"score headers: {n['changed']} set from the catalog" + (f", {n['failed']} couldn't be read" if n["failed"] else "")
              + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    return n


def learn_from_corrections(lib: Library, status: "Status", stop: threading.Event | None = None) -> dict:
    """Compare scores corrected or approved since last time with homr's readings (lento_library/corrections.py), for
    at most corrections.BUDGET seconds, and keep the summary in the status for Settings > Your PC."""
    from lento_library import corrections

    try:
        n = corrections.update(lib, corrections.BUDGET, stop=lambda: bool(stop and stop.is_set()) or give_way(lib))
    except Exception as e:  # noqa: BLE001 - never let it stop the watcher
        print(f"corrections: {e}", flush=True)
        return {"checked": 0, "updated": 0, "left": 0}
    if n["updated"]:
        print(f"learned from {n['updated']} corrected or approved score(s)" + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    summary = n.get("summary") or corrections.read_summary(lib)
    if summary:
        status.data["homr_learning"] = corrections.status_line(summary)
    return n


def index_now(job_has_more: bool, since_last_write: float) -> bool:
    """Whether to rebuild library.json now for changes the watcher saw this look. A background job working through a
    backlog (grading, cleaning, headers, PDFs) changes files every look, and rebuilding the large index each time kept
    Drive busy uploading it; so while that job has more to do it is written at most every INDEX_EVERY seconds, and
    once more when the job is done."""
    return not job_has_more or since_last_write >= INDEX_EVERY


def handle_originals(lib: Library, status: Status, busy: str | None = None) -> bool:
    """Moves to Originals (pre-split) and piece deletes asked from the app. A batch delete can be hundreds of
    requests, so the heartbeat keeps going while they run, and library.json is written once at the end, not once
    per piece (each write rebuilds the whole index and Drive uploads it again, which held the watcher for hours and
    swamped Drive). True when library.json was written.

    `busy` (in the middle of a conversion batch: the piece folder converting now, or "") keeps the requests that
    would move it, and moves of split originals, for after the batch; the status keeps showing the conversion."""
    from lento_library import originals

    if not originals.requests(lib):
        return False
    mid = busy is not None

    def later(req: dict) -> bool:
        return mid and (req.get("step") == "move-split" or bool(busy) and str(req.get("piece") or "") == busy)

    with status.working("organizing", "moving and deleting pieces", mid):
        results = originals.handle_requests(lib, on_each=None if mid else status.progress, skip=later)
        moved = 0
        for res in results:
            print(f"originals {res.get('step')}: {res.get('message')}", flush=True)
            moved += bool(res.get("moved"))
        if moved:
            lib.write_index("pieces were moved or deleted, as asked from the app")
            print(f"originals: {moved} of {len(results)} done, library.json written once", flush=True)
    return bool(moved)


def originals_requests(lib: Library) -> list[Path]:
    from lento_library import originals

    return originals.requests(lib)


def rejected_every() -> float:
    from lento_library import rejected

    return float(rejected.SWEEP_EVERY)


def strays_requests(lib: Library) -> list[Path]:
    from lento_library import strays

    return strays.requests(lib)


def rename_requests(lib: Library) -> list[Path]:
    """Asks that move piece folders or files about: Readable names, and one PDF per piece."""
    from lento_library import one_each, rename

    return rename.requests(lib) + one_each.requests(lib)


def reset_requests(lib: Library) -> list[Path]:
    from lento_library import reset

    return reset.requests(lib)


def details_requests(lib: Library) -> bool:
    """Locks, unlocks and checks-again asked for in the app's Library > Details. Returns whether library.json was
    rebuilt."""
    from lento_library import check_details

    rebuilt = False
    for res in check_details.handle_requests(lib):
        print(f"details {res.get('step')}: {res.get('message')}", flush=True)
        rebuilt = rebuilt or bool(res.get("rebuilt"))
    return rebuilt


def engines_installed(cmd: list[str], env: dict[str, str] | None = None) -> dict[str, bool] | None:
    """Asks the converter which OMR engines this PC has (a quick look for their programs), for the app's Settings to
    show beside the engine order. None if it can't say (an older converter without --list-engines)."""
    import subprocess

    try:
        # no timeout: waiting with one polls with time.sleep, which tests of the watcher replace (it runs in a
        # daemon thread, so a converter that never answers holds up nothing)
        res = subprocess.run([*cmd, "--list-engines"], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                             env={**os.environ, **env} if env else None,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        line = next((ln for ln in reversed(res.stdout.splitlines()) if ln.startswith("{")), "")
        found = json.loads(line).get("engines") if line else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    if not isinstance(found, dict):
        return None
    return {str(k): bool(v) for k, v in found.items()}


def report_engines(status: "Status", cmd: list[str], lib: Library | None = None) -> threading.Thread:
    """Puts engines_installed into requests/_status.json from a background thread (starting the converter takes a
    few seconds, which shouldn't hold up the first look for requests). It goes out with the next status write."""
    def work() -> None:
        from lento_library.cli import secret_env

        found = engines_installed(cmd, secret_env(lib) if lib else None)
        if found is not None:
            with status.lock:
                status.data["engines"] = found

    t = threading.Thread(target=work, daemon=True)
    t.start()
    return t


LANE_INDEX_GAP = 60.0  # edit lane: seconds between rebuilds for the other lanes' notes (each rebuild takes ~20 s)


def run(lib: Library, cmd: list[str], gpu: str, interval: float = 30, once: bool = False, musescore: str | None = None,
        stop: threading.Event | None = None, on_status: Callable[[dict], None] | None = None, log: Path | None = None,
        auto_update: bool = False, lane: str | None = None, restart: threading.Event | None = None) -> int:
    """Watches until Ctrl+C or until `stop` is set (the tray's Quit, which also ends a conversion under way; its
    requests stay queued for next time). on_status gets every status update. It first waits for the library
    folder if it isn't there (Google Drive not running yet), then sends its output to `log` if given. With
    auto_update it pulls merged changes from GitHub while idle and returns RESTART after updating.

    With `lane` it does only that lane's share of the work (lento_library/lanes.py), as one of the launcher's
    processes: its status goes to this PC's lane file for the launcher to merge, library.json is left to the edit
    lane, and `restart` (set by the launcher, for an update or a restart asked from the app) takes the place of the
    app's restart request. Without it, it does everything in one process, as before (`watch --once`, tests)."""
    global LANE
    from lento_library import lanes
    from lento_library.cli import convert_pdfs, export_musescore

    def mine(*names: str) -> bool:
        """This process does that work: it is in its lane, or it is the one-process watcher."""
        return lane is None or lane in names

    try:
        if not wait_for_library(lib, stop, on_status):
            return 0
    except KeyboardInterrupt:
        return 0
    if log:
        from lento_library import app_data

        open_log(app_data.log_file(lib, log))
    elif lane is None and sys.stdout is not None and sys.stdout.isatty() and not isinstance(sys.stdout, LiveConsole):
        sys.stdout = LiveConsole(sys.stdout)  # a console window: the ready line updates in place
    was_lane, LANE = LANE, lane
    started = time.time()  # restart requests from before this don't count
    caught = record_crashes(f"watch-crash.{lane}.log" if lane else CRASH_FILE)
    status = Status(lib, interval, on_status, lane=lane)

    def index_note(why: str):
        if lane == "edit":  # what the other lanes asked for until now is in this rebuild
            lanes.take_index()
        return status.noting(f"updating library.json: {why}")

    lib.index_note = index_note
    if lane and lane != "edit":
        lib.index_to = lambda why: lanes.ask_index(lane, why)
    note = last_run_note(status.previous) if lane is None else None  # in lanes the launcher says it
    if note:
        print(note, flush=True)
    if caught:
        print("The last run crashed inside native code. Python's crash recorder caught where (send this to Claude):", flush=True)
        for line in crash_lines(caught):
            print(f"    {line}", flush=True)
    status.write("idle", [])  # report in at once, before the first look (which can take a while)
    ready = Ready(status)
    indexer = Indexer(lib)
    intake = Intake(lib, indexer)
    restarter = Restarter(lib, started, restart.is_set if restart is not None else None)

    def lane_index() -> bool:
        """The edit lane rebuilds library.json for the other lanes' notes, at most every LANE_INDEX_GAP seconds."""
        if lane != "edit" or not lanes.index_waiting() or time.monotonic() - indexer.last < LANE_INDEX_GAP:
            return False
        whys = list(dict.fromkeys(lanes.take_index()))
        if not whys:
            return False
        indexer.write("; ".join(whys[:3]) + (f" and {len(whys) - 3} more" if len(whys) > 3 else ""))
        return True

    def every_tick() -> None:
        restarter.check()
        if mine("edit"):
            indexer.asked()
            lane_index()

    ready.extra = every_tick
    if not once and mine("convert"):
        report_engines(status, cmd, lib)
    beating = threading.Event()
    if lane:  # a lane's heartbeat says the process is alive, whatever it is busy with (the launcher reads it)
        def beat_always() -> None:
            while not beating.wait(READY_EVERY):
                status.beat()

        threading.Thread(target=beat_always, name="lane-heartbeat", daemon=True).start()
    next_update = time.monotonic() + min(UPDATE_EVERY, 60)
    tried: dict[Path, float] = {}  # MuseScore file -> its modified time when last exported or tried
    built: tuple | None = None  # the library's fingerprint when library.json was last written
    told_organize = False  # requests/_organize.json written once this run
    next_lookup = 0.0  # when to look new downloads up online again
    next_rejected = 0.0  # when to move rejected MusicXML to Deleted (recoverable) again (lento_library/rejected.py)
    next_details = 0.0  # when to check library pieces' details online again
    next_inbox = 0.0  # when to look in inbox/ for files not in the To file plan yet
    rechecked = False  # scores converted earlier have been put through the converter's latest checks
    next_scan_check = 0.0  # when to grade PDFs before conversion again
    next_split_auto = 0.0  # when to read new PDFs for splitting again
    next_clean = 0.0  # when to make cleaned copies of poor scans waiting in Import again
    next_pdfs = 0.0  # when to look for MusicXML without a PDF again
    next_headers = 0.0  # when to set scores' titles and composers from the catalog again (headers.py)
    next_learn = 0.0  # when to compare corrected scores with homr's readings again (corrections.py)
    was_paused = False  # conversions were paused from the app at the last look (queue_control.py)
    told_waiting: list[str] = []  # edit lane: the lanes it last said it waits on for a whole-library job
    turn = 0  # which background job's turn it is, when several are due
    index_owed = False  # a background job changed what library.json shows, and it hasn't been written since
    last_index = time.monotonic() - INDEX_EVERY  # so the first change is written at once

    def locked(why: str):
        """In lanes, changes to pieces/ and catalog.csv are made one lane at a time (lanes.library_lock)."""
        return lanes.library_lock(lane, why) if lane else contextlib.nullcontext()

    def asks(busy: str | None = None) -> bool:
        """Does what was asked from the app that is quick: filing new downloads (To file), Library > Details,
        Find PDFs to split and Batch import data start/stop, Start fresh, Try Flat again, Readable names, moves and
        deletes of pieces, stray pieces. Called in each look and, every ASK_EVERY seconds, in the middle of a
        conversion batch (`busy` = the piece folder converting now), so a batch of hours doesn't hold them up.
        Mid-batch, anything that would move the piece converting now waits for the batch: its deletes, a move of
        split originals, Readable names rename/undo and Start fresh. True when library.json was written.
        In lanes each does its own share: import the filing and stray pieces, housekeeping the scan and batch
        lookup start/stop, edit the rest (`busy` then comes from the convert lane)."""
        nonlocal next_lookup
        mid = busy is not None
        wrote = False
        if mine("import"):
            org_waiting = organize.organize_requests(lib)
            if org_waiting:
                with locked("filing new downloads"), status.working("organizing", "filing new downloads", mid):
                    org_done = organize.handle_requests(lib)
            else:
                org_done = []
            for res in org_done:  # filing new downloads, asked for in the app's Library
                print(f"organize {res.get('step')} {res.get('batch') or ''}: {res.get('message')}"
                      + (f" ({len(res.get('problems') or [])} problem(s))" if res.get("problems") else ""), flush=True)
                if res.get("moved"):
                    wrote = True  # apply and undo rebuild library.json
                if res.get("step") == "plan":
                    next_lookup = 0.0  # new files to look up
        if mine("edit") and details_requests(lib):  # Library > Details in the app: lock, unlock, check again
            wrote = True
        if mine("housekeeping"):
            try:
                from lento_library import split_scan

                for step in split_scan.handle_requests(lib):  # Find PDFs to split: start, stop (the scan waits for the batch)
                    print(f"split scan: {step}", flush=True)
            except Exception as e:  # e.g. numpy not installed yet: never let it stop the watcher
                print(f"split scan: {e}", flush=True)
            try:
                from lento_library import batch_details

                for step in batch_details.handle_requests(lib):  # Settings > Batch import data: start, stop, clear
                    print(f"batch details: {step}", flush=True)
            except Exception as e:  # never let it stop the watcher
                print(f"batch details: {e}", flush=True)
        if mine("edit"):
            if not mid:
                try:
                    from lento_library import reset

                    for res in reset.handle_requests(lib):  # Settings > Start fresh: back up, then clear approvals and locks
                        print(f"start fresh: {res.get('message')}", flush=True)
                        wrote = wrote or bool(res.get("rebuilt"))
                except Exception as e:  # never let it stop the watcher
                    print(f"start fresh: {e}", flush=True)
            try:
                from lento_library import flat_state

                flat_state.handle_retries(lib)  # Settings > Try Flat again
            except Exception as e:  # never let it stop the watcher
                print(f"flat: {e}", flush=True)
            try:
                from lento_library import one_each, rename

                if not mid:  # renaming piece folders under a running conversion would pull its folder away
                    for res in rename.handle_requests(lib):  # Settings > Readable names: plan, rename, undo
                        print(f"rename {res.get('step')}: {res.get('message')}", flush=True)
                        wrote = wrote or res.get("step") in ("apply", "undo")
                    for res in one_each.handle_requests(lib):  # one PDF and one MusicXML per piece: plan, apply, undo
                        print(f"one-each {res.get('step')}: {res.get('message')}", flush=True)
                        wrote = wrote or res.get("step") in ("apply", "undo")
                n = one_each.link_filed(lib)  # a work saved while its split PDFs were being filed
                if n:
                    print(f"works and setlists: {n} waiting PDF(s) now point at their filed pieces", flush=True)
                # a device's saved copy of setlists, works or the split list can bring old ids back: rename them again
                for name in rename.heal(lib):
                    print(f"rename: put the new names back into {name}", flush=True)
            except Exception as e:  # never let it stop the watcher
                print(f"rename: {e}", flush=True)
            try:
                wrote = handle_originals(lib, status, busy) or wrote
            except Exception as e:  # never let it stop the watcher
                print(f"originals: {e}", flush=True)
        if mine("import"):
            try:
                from lento_library import strays

                if strays.ensure_plan(lib):  # the first run with this code: the list to look at, nothing moved
                    print("strays: wrote requests/stray-pieces-plan.csv (nothing moved)", flush=True)
                with locked("filing stray pieces"):
                    for res in strays.handle_requests(lib):  # stray pieces filed from corrections/: plan, apply, undo
                        print(f"strays {res.get('step')}: {res.get('message')}", flush=True)
                        if res.get("moved"):
                            lib.write_index("stray pieces were filed")
                            wrote = True
            except Exception as e:  # never let it stop the watcher
                print(f"strays: {e}", flush=True)
        return wrote

    def edit_asks() -> bool:
        """The edit lane's asks(): the piece converting now waits, the rest goes ahead. A whole-library job
        (Readable names, Start fresh) puts up a hold, and runs once every other lane has stopped for it."""
        piece = lanes.converting_piece()
        whole = bool(rename_requests(lib) or reset_requests(lib))
        waiting: list[str] = []
        if whole:
            lanes.set_hold("edit", "Readable names or Start fresh")
            waiting = lanes.others_held("edit")
            if waiting and waiting != told_waiting:
                print(f"Readable names or Start fresh waits for {', '.join(lanes.LABELS[w] for w in waiting)} to stop "
                      "after what they're doing now", flush=True)
            told_waiting[:] = waiting
            if not waiting:
                piece = None  # every other lane has stopped: nothing is converting
        else:
            h = lanes.hold()
            if h and h.get("by") == "edit":
                lanes.clear_hold()
        with locked("changes asked from the app"):
            done = asks(piece if piece is not None else ("" if whole and waiting else None))
        if whole and not waiting:
            lanes.clear_hold()
            told_waiting.clear()
            print("the other lanes carry on", flush=True)
        return done

    from lento_library import filelog

    filelog.start(lib.root)
    print(f"watching {lib.data / REQUESTS} every {interval:g} s (Ctrl+C to stop), process {os.getpid()}"
          + (f": the {lanes.LABELS[lane]} lane" if lane else ""), flush=True)
    try:
        while True:
            if not lib.there():  # Google Drive quit: wait for it to come back
                if not wait_for_library(lib, stop, on_status):
                    break
            if not once and restarter.check():
                print("restarting now, as asked" + (" by the launcher" if lane else " from the app"), flush=True)
                if on_status:
                    on_status({"state": "restarting", "update": "asked from the app"})
                status.write("restarting", [], "asked from the app")
                return RESTART
            wrote = False  # library.json written during this look
            if not once and mine("edit"):
                try:
                    indexer.asked()
                    lane_index()
                except Exception as e:  # noqa: BLE001 - never let it stop the watcher
                    print(f"couldn't rebuild library.json: {e}", flush=True)
            if lane in ("convert", "import", "housekeeping"):  # a whole-library job in the edit lane: wait for it
                hold = lanes.held_for(lane)
                status.held(hold)
                if hold:
                    if once:
                        status.write("stopped", [])
                        return 0
                    if idle_wait(2.0, stop, None):
                        break
                    continue
            bg_left = False  # the background job run this look (grading, cleaning, headers, PDFs) has more to do
            pdfs: list[Path] = []
            if mine("convert"):
                for name in queue_control.take_cancels(lib):
                    print(f"cancelled from the app: {name}", flush=True)
                stems = lib.requests()
                pdfs = [p for p in (lib.pdf_for(s) for s in stems) if p]
                paused = queue_control.paused(lib)
                status.set_paused(paused, len(pdfs))
                if bool(paused) != was_paused:
                    was_paused = bool(paused)
                    print(f"conversions paused from the app: {len(pdfs)} PDF(s) wait until you press Resume" if paused
                          else "conversions resumed from the app", flush=True)
                if paused:
                    pdfs = []  # they stay queued; background jobs carry on
                for stem in stems:  # a request for a PDF that isn't there can never succeed
                    if not lib.pdf_for(stem):
                        lib.fail_request(stem)
                        status.result(f"{stem}.pdf", False)
            # MuseScore files are exported as soon as they appear (or change); a failed one is tried again only
            # after it changes, so a broken file doesn't run MuseScore every few seconds
            pending = [p for p in lib.musescore_files() if tried.get(p) != p.stat().st_mtime] if mine("import") else []
            exported_now = False
            if pending:
                status.write("exporting", [p.name for p in pending], ", ".join(p.name for p in pending))
                exported, failed_ms, found = export_musescore(lib, musescore, None)
                status.data["musescore"] = found
                for p in pending:
                    tried[p] = p.stat().st_mtime
                for name in exported:
                    status.result(name, True)
                for name in failed_ms:
                    status.result(name, False)
                if exported:
                    lib.write_index("MuseScore files were exported")
                    wrote = True
                    exported_now = True
            if pdfs:
                pdfs.sort(key=lambda p: (str(p.parent), p.name))  # the order convert_pdfs works in
                print(f"{len(pdfs)} PDF(s) queued", flush=True)
                batch = Batch(status, pdfs, lib)
                indexer.fp = built

                halt = Halt(stop)
                busy: list[str] = []  # the piece folder converting now
                next_ask = [0.0]  # when to look at what the app asked again, mid-batch

                def on_line(name: str, state: str, seconds: float, detail: str = "", batch: Batch = batch, halt: Halt = halt) -> None:
                    batch.line(name, state, seconds, detail)
                    if not once:
                        restarter.check(f"now that {name} is done")
                    if restarter.pending and not halt.restart:
                        halt.restart = True
                        print(f"{name} is done: stopping the batch here to restart (the rest stay queued)", flush=True)

                def on_folder(i: int, n: int, folder: Path, here: list[Path], batch: Batch = batch, busy: list[str] = busy,
                              halt: Halt = halt) -> None:
                    indexer.dirty = indexer.dirty or i > 1  # the folder before is done and its requests cleared
                    if lane and i > 1 and busy:
                        lib.write_index(f"{busy[0]} finished converting")  # to the edit lane: shown before the batch is done
                    held = lanes.held_for(lane) if lane else None
                    if held and not halt.hold:
                        halt.hold = True
                        print(f"stopping before {folder.name} while {held.get('why')} runs alone (the rest stay queued)", flush=True)
                    busy[:] = [folder.name]
                    batch.folder(i, n, folder, here)
                    mid_batch()

                def on_tick(batch: Batch = batch, halt: Halt = halt) -> None:
                    batch.tick()
                    busy = [n for n in batch.current if n not in batch.done]
                    if not once:
                        restarter.check(f"once {busy[0]} (converting now) is done" if busy else "after this step")
                    control(busy, halt)
                    mid_batch()

                def control(busy: list[str], halt: Halt) -> None:
                    """Pause or Cancel pressed in the app's Queue: stop the converter now (looked at every tick)."""
                    try:
                        for name in queue_control.take_cancels(lib):
                            print(f"cancelled from the app: {name}", flush=True)
                        gone = [n for n in busy if not lib.is_requested(Path(n).stem)]
                        if gone and not halt.cancel:
                            halt.cancel = gone
                            print(f"{', '.join(gone)} cancelled from the app: stopping it now", flush=True)
                        if not halt.pause and queue_control.paused(lib):
                            halt.pause = True
                            print(f"paused from the app: stopping {', '.join(busy) or 'the batch'} now (it stays queued and starts over when you resume)", flush=True)
                    except OSError as e:  # Drive busy for a moment: look again at the next tick
                        print(f"couldn't check for pause or cancel: {e}", flush=True)

                def mid_batch(busy: list[str] = busy, next_ask: list[float] = next_ask) -> None:
                    if lane:  # the other lanes do the rest beside the conversion, in their own processes
                        return
                    if time.monotonic() >= next_ask[0]:
                        next_ask[0] = time.monotonic() + ASK_EVERY
                        try:
                            if asks(busy[0] if busy else ""):  # asked from the app: not after the whole batch
                                indexer.last, indexer.dirty = time.monotonic(), False
                        except Exception as e:  # noqa: BLE001 - never let it stop a conversion
                            print(f"couldn't do what the app asked mid-batch: {e}", flush=True)
                        if apply_app_fixes(lib, "mid-batch"):  # a tempo saved in Practice: not left waiting for hours
                            indexer.dirty = True
                    try:
                        intake.mid_batch()  # new PDFs in inbox/ are filed while the batch converts, not after it
                    except Exception as e:  # noqa: BLE001 - never let it stop a conversion
                        print(f"couldn't look in inbox: {e}", flush=True)
                    try:
                        indexer.mid_batch()
                    except Exception as e:  # noqa: BLE001 - never let it stop a conversion
                        print(f"couldn't rebuild library.json: {e}", flush=True)

                failed = set(convert_pdfs(lib, pdfs, cmd, gpu, on_folder, on_line, on_tick, requested_only=True, on_removed=batch.removed, stop=halt,
                                         on_page=batch.page, on_order=batch.reorder, on_engine=batch.engine))
                if stop and stop.is_set():
                    break
                if (halt.pause or halt.cancel or halt.hold) and not halt.restart:
                    finished = {n for n in batch.order if n in batch.done}
                    batch.order = [n for n in batch.order if n in finished]  # the rest wait in the queue, not failed
                    batch.finish(failed & finished)
                    for name in halt.cancel:
                        if name not in finished:
                            status.result(name, False, error="Cancelled from the app", cancelled=True)
                    from lento_library import live

                    live.clear(lib)
                    lib.write_index("the batch was stopped" + (" from the app" if not halt.hold else "") + ": showing what finished")
                    wrote = True
                    why = "paused from the app" if halt.pause else "cancelled from the app" if halt.cancel else "held for a whole-library job"
                    print(f"batch stopped ({why}): {len(finished)} finished, the rest stay queued", flush=True)
                    status.write("idle", [])
                    continue
                if halt.restart:
                    finished = {n for n in batch.order if n in batch.done}
                    batch.order = [n for n in batch.order if n in finished]  # the rest wait in the queue, not failed
                    batch.finish(failed & finished)
                    from lento_library import live

                    live.clear(lib)
                    lib.write_index("the batch stopped early for a restart: showing what finished")
                    print("restarting now, as asked" + (" by the launcher" if lane else " from the app"), flush=True)
                    if on_status:
                        on_status({"state": "restarting", "update": "asked from the app"})
                    status.write("restarting", [], "asked from the app")
                    return RESTART
                batch.finish(failed)
                from lento_library import live

                live.clear(lib)
                lib.write_index("the conversion batch is done: showing the new MusicXML")
                wrote = True
                print(f"done: {len(pdfs) - len(failed)} converted, {len(failed)} failed", flush=True)
            if mine("housekeeping") and not pdfs and not rechecked:
                rechecked = True  # looked at once per run; requests/_checks.json keeps it to once per version
                if recheck(lib, status, stop):
                    lib.write_index("earlier scores were rechecked")
                    wrote = True
            if lane == "edit":
                wrote = edit_asks() or wrote
            elif lane != "convert":
                wrote = asks() or wrote  # what was asked from the app: also checked in the middle of a conversion batch
            if mine("import") and time.monotonic() >= next_inbox:  # also right after a conversion batch
                next_inbox = time.monotonic() + INBOX_CHECK
                with locked("filing new PDFs from inbox"):
                    if intake.file(status, keep=True):
                        wrote = True
            if intake.moved:  # filed here or in the middle of a conversion batch: check the new PDFs soon
                intake.moved = False
                next_scan_check = next_split_auto = next_clean = 0.0
            if mine("import") and not told_organize:
                told_organize = True  # the app's Undo list, before any request has been made
                try:
                    if (lib.data / organize.PLAN).is_file() or (lib.data / organize.LOG).is_file():
                        organize.write_result(lib, None)
                except OSError as e:
                    print(f"couldn't write {organize.ORG_RESULT}: {e}", flush=True)
            if lane == "import" and time.monotonic() >= next_lookup and (lib.data / organize.PLAN).is_file():
                with status.doing("lookup"):  # new downloads looked up online: a short budget, then the rest
                    next_lookup = lookup_newfiles(lib)
            scan_left = False
            scanning = batching = False
            if mine("housekeeping"):
                try:
                    from lento_library import split_scan

                    scanning = not pdfs and split_scan.wanted(lib)
                except Exception as e:  # e.g. numpy not installed yet: never let it stop the watcher
                    print(f"split scan: {e}", flush=True)
                    scanning = False
                try:
                    from lento_library import batch_details

                    batching = not pdfs and batch_details.wanted(lib)
                except Exception as e:  # never let it stop the watcher
                    print(f"batch details: {e}", flush=True)
            if mine("convert"):
                try:
                    from lento_library import flat_state

                    # while Flat is flagged out of credits, a free look every 10 minutes at whether credits were bought
                    # (or the token changed), so the flag clears by itself
                    if not pdfs:
                        flat_state.active(lib)
                except Exception as e:  # never let it stop the watcher
                    print(f"flat: {e}", flush=True)
            if mine("edit") and time.monotonic() >= next_rejected:
                next_rejected = time.monotonic() + rejected_every()
                try:
                    from lento_library import rejected

                    with locked("moving rejected MusicXML to Deleted"):
                        res = rejected.apply(lib)  # MusicXML rejected in Review: to Deleted (recoverable), a scanned PDF stays
                    if res["moved"] or res["problems"]:
                        print(f"rejected: {res['message']}", flush=True)
                    if res["moved"]:
                        lib.write_index("rejected MusicXML was moved to Deleted (recoverable)")  # once per sweep
                        wrote = True
                except Exception as e:  # never let it stop the watcher
                    print(f"rejected: {e}", flush=True)
            if not mine("housekeeping"):
                pass
            elif scanning:  # asked for in the app, so before the background jobs
                with status.doing("split_scan"):
                    scan_left = scan_for_splits(lib, stop)
            elif batching:  # asked for in the app too
                with status.doing("batch_details"):
                    scan_left = batch_lookup(lib, stop)
            elif not pdfs:
                # the background jobs take turns, so a long first run of one (checking every piece's details takes
                # hours) never holds up the others
                t = time.monotonic()
                due = [name for name, when, ok in (
                    # new downloads first (in lanes the import lane looks them up)
                    ("lookup", next_lookup, lane is None and (lib.data / organize.PLAN).is_file()),
                    ("details", next_details, True),
                    ("scan_check", next_scan_check, True),
                    ("split_auto", next_split_auto, True),
                    ("clean", next_clean, True),
                    ("headers", next_headers, True),  # before the PDFs, so they are drawn with the new header
                    ("pdfs", next_pdfs, True),
                    ("learn", next_learn, True),
                ) if ok and t >= when]
                if due:
                    job = due[turn % len(due)]
                    turn += 1
                    with status.doing(job):
                        if job == "lookup":
                            next_lookup = lookup_newfiles(lib)  # at most LOOKUP_BUDGET seconds: no keepalive needed
                        elif job == "details":
                            next_details = check_library_details(lib)
                        elif job == "scan_check":
                            n = check_scans(lib, stop)
                            status.left(job, n["left"])
                            index_owed = index_owed or n["checked"] > 0  # the new grades show in the app
                            scan_left = n["left"] > 0
                            bg_left = scan_left
                            next_scan_check = time.monotonic() + (LOOKUP_RETRY if n.get("failed") else 0 if scan_left else BACKGROUND_RELOOK)
                        elif job == "split_auto":
                            scan_left = auto_split_scan(lib, stop)
                            next_split_auto = 0.0 if scan_left else time.monotonic() + BACKGROUND_RELOOK
                        elif job == "clean":
                            n = clean_imports(lib, stop)
                            status.left(job, n["left"])
                            scan_left = n["left"] > 0
                            next_clean = time.monotonic() + (LOOKUP_RETRY if n.get("failed") else 0 if scan_left else BACKGROUND_RELOOK)
                            index_owed = index_owed or n["checked"] > 0  # PDF review shows the cleaned copies
                            bg_left = scan_left
                        elif job == "headers":
                            n = sync_headers(lib, stop)
                            status.left(job, n["left"])
                            scan_left = scan_left or n["left"] > 0
                            next_headers = time.monotonic() + (LOOKUP_RETRY if n.get("error") else 0 if n["left"] else BACKGROUND_RELOOK)
                            if n["changed"]:
                                next_pdfs = 0.0  # PDFs drawn from these scores are drawn again
                                index_owed = True
                            bg_left = n["left"] > 0
                        elif job == "pdfs":
                            n = make_pdfs(lib, musescore, stop)
                            status.left(job, 0 if n.get("why") else n["left"])  # why: can't make them on this PC
                            scan_left = scan_left or (n["left"] > 0 and not n.get("why"))
                            next_pdfs = time.monotonic() + (LOOKUP_RETRY if n.get("error") or n.get("why") else
                                                            0 if n["left"] else BACKGROUND_RELOOK)
                            if n["made"] or n["refreshed"] or n["adopted"]:
                                index_owed = True  # the new PDFs show in the app
                            bg_left = n["left"] > 0 and not n.get("why")
                        elif job == "learn":
                            n = learn_from_corrections(lib, status, stop)
                            status.left(job, n["left"])
                            scan_left = scan_left or n["left"] > 0
                            next_learn = time.monotonic() + (0 if n["left"] else BACKGROUND_RELOOK)
            fixes = outside = []
            if mine("edit"):
                with locked("applying fixes from the app"):
                    # Review fixes and Save as default tempo: in lanes, never held up by a conversion
                    fixes = apply_app_fixes(lib, "while converting" if lane and lanes.converting_piece() is not None else "")
            if mine("import"):
                with locked("putting outside readings in place"):
                    outside = lib.apply_outside_readings()  # MusicXML exported from Soundslice and saved beside its PDF
                if outside:
                    print(f"put outside readings in place: {', '.join(outside)}", flush=True)
                    if lane:  # in one process the fingerprint check below notices them
                        lib.write_index("outside readings were put in place")
            if fixes or outside or exported_now:
                next_learn = 0.0  # a new correction to learn from
            if mine("edit", "housekeeping"):
                # rebuilt above after a conversion or export, so this only fires for changes made by hand
                fp = lib.fingerprint()
                if fp != built and built is not None:  # files added, moved or renamed: grade and read the new ones soon
                    next_scan_check = next_split_auto = next_clean = next_pdfs = next_headers = 0.0
                    if lane:
                        next_learn = 0.0  # a correction made in another lane, maybe
                wrote = indexer.take() or wrote  # asked from the app, or during the batch
                changed = fp != built and lane != "housekeeping"  # the edit lane notices changes made by hand
                if wrote:
                    index_owed, last_index = False, time.monotonic()
                    indexer.last = time.monotonic()
                elif changed or index_owed:
                    if not index_now(bg_left, time.monotonic() - last_index):
                        index_owed = True
                    else:
                        _, n = lib.write_index("files in the library changed" if not index_owed else "a background job changed what the app shows")
                        if lane != "housekeeping":
                            print(f"library changed: library.json rebuilt ({n} pieces)", flush=True)
                        index_owed, last_index = False, time.monotonic()
                built = fp
            status.write("idle", [])
            if once:
                status.write("stopped", [])  # a one-off look ends on purpose: not an unexpected stop next time
                return 0
            if not scan_left and lane is None:  # in lanes the launcher says "Ready" for all four
                ready.idle()
            if auto_update and lane is None and time.monotonic() >= next_update:
                from lento_library import update

                next_update = time.monotonic() + UPDATE_EVERY
                subject = update.check()
                if subject:
                    status.write("restarting", [], subject)  # so the next run knows this stop was on purpose
                    if on_status:
                        on_status({"state": "restarting", "update": subject})
                    return RESTART
            wait = 1.0 if scan_left else interval  # PDFs left to read: carry on soon
            if idle_wait(wait, stop, None if scan_left else ready):
                break
    except KeyboardInterrupt:
        pass
    finally:
        beating.set()
        LANE = was_lane
        lib.index_to = None
    status.write("stopped", [])
    print("stopped", flush=True)
    if isinstance(sys.stdout, LiveConsole):
        sys.stdout = sys.stdout.out
    return 0


def run_with_tray(lib: Library, cmd: list[str], gpu: str, interval: float = 30, musescore: str | None = None,
                  log: Path | None = None, auto_update: bool = False) -> int:
    """Runs the watcher with a tray icon (Windows), or without one when pystray isn't there."""
    from lento_library import tray

    if not tray.available():
        print("no tray icon (pystray isn't installed): watching without one", flush=True)
        return run(lib, cmd, gpu, interval, musescore=musescore, log=log, auto_update=auto_update)
    stop = threading.Event()
    icon = tray.Tray(lib.root, log or tray.log_path(lib), stop.set)
    code = [0]

    def work() -> None:
        code[0] = run(lib, cmd, gpu, interval, musescore=musescore, stop=stop, on_status=icon.update, log=log, auto_update=auto_update)

    icon.run(work)
    return code[0]


def startup_file() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise OSError("--install works on Windows only. On other systems, start 'lento-library watch' from your login items.")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "Lento library watcher.vbs"


def install(root: Path, interval: float = 30, tray: bool = True, auto_update: bool = True) -> str:
    """Starts the watcher hidden at every Windows sign-in (with its tray icon unless tray=False), logging to
    <library>/requests/_watch.log."""
    exe = Path(sys.executable)
    pyw = exe.with_name("pythonw.exe") if exe.with_name("pythonw.exe").exists() else exe
    log = Library(root.resolve()).data / REQUESTS / "_watch.log"
    flag = (" --tray" if tray else "") + (" --auto-update" if auto_update else "")
    # Python opens the log itself once the library folder is there: at sign-in Google Drive may not have mounted
    # G: yet, and a shell redirect into a missing folder would stop the watcher before it starts
    cmd = f'"{pyw}" -m lento_library watch --root "{root.resolve()}" --interval {interval:g}{flag} --log "{log}"'
    vbs = 'CreateObject("WScript.Shell").Run "' + cmd.replace('"', '""') + '", 0, False\n'
    f = startup_file()
    f.write_text(vbs, encoding="utf-8")
    icon = ", with its tray icon," if tray else ""
    if auto_update:
        icon += " updating itself from GitHub,"
    return f"installed: the watcher starts at sign-in{icon} ({f}). Log: {log}. Start it now by signing out and in, or by running that file."


def uninstall() -> str:
    f = startup_file()
    if f.exists():
        f.unlink()
        return f"removed {f}. A watcher already running stops at the next sign-out."
    return "the watcher wasn't installed"
