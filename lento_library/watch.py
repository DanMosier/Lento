"""The background watcher: converts PDFs queued from the app whenever this PC is on.

It looks at requests/ in the library folder (kept in sync with Google Drive by Drive for Desktop) every few
seconds. When requests appear it runs the converter on them, then rebuilds library.json, so the phone sees the
new MusicXML after its next refresh. It also rebuilds library.json whenever score files are added, moved or renamed
by hand (and once when it starts), so the index never needs a manual `lento-library build`. It writes requests/_status.json on every look, which the app reads to show
whether the PC is online and what it is doing.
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

from lento_library import organize
from lento_library.library import REQUESTS, Library

STATUS = "_status.json"
KEEP_RESULTS = 20


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


class Status:
    """requests/_status.json: what the PC is doing, for the app to show.

    Besides the state and heartbeat it carries the batch being converted, in order: `queue` (still to come),
    `current_files` with `started` (converting now), `batch` (how many of how many are done) and `avg_s` (recent
    seconds per PDF, for the app's time estimate). The heartbeat is renewed every few seconds during a conversion.
    """

    def __init__(self, lib: Library, interval: float, on_save: Callable[[dict], None] | None = None):
        self.path = lib.root / REQUESTS / STATUS
        self.lib = lib
        self.on_save = on_save  # the tray icon, fed the same data as the file
        self.lock = threading.RLock()  # keepalive() beats from another thread
        self.data: dict = {"format": "lento-watch", "version": 2, "pc": platform.node(), "interval_s": interval, "results": []}
        try:  # keep earlier results across restarts
            old = json.loads(self.path.read_text(encoding="utf-8"))
            self.data["results"] = list(old.get("results", []))[-KEEP_RESULTS:]
        except (OSError, ValueError):
            pass

    def write(self, state: str, queue: list[str], current: str | None = None, **extra) -> None:
        if state in ("idle", "stopped"):
            for k in ("current_files", "started", "batch", "page", "engine", "checked"):
                self.data.pop(k, None)
        self.flat()
        with self.lock:
            self.data.update(state=state, queue=queue, current=current, heartbeat=now(), avg_s=self.average(), **extra)
            self.save()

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

    def save(self) -> None:
        self.path.parent.mkdir(exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            tmp.replace(self.path)
        except OSError as e:  # Drive for Desktop can hold the file for a moment; the next write catches up
            print(f"couldn't write {self.path.name}: {e}", flush=True)
        if self.on_save:
            try:
                self.on_save(self.data)
            except Exception as e:  # the icon must never stop a conversion
                print(f"tray icon: {e}", flush=True)

    def result(self, pdf: str, ok: bool, seconds: float | None = None, error: str | None = None) -> None:
        r: dict = {"pdf": pdf, "ok": ok, "at": now()}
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


RESTART = 3  # run()'s return code when it updated itself and should be started again
UPDATE_EVERY = 300.0  # seconds between looks for updates on GitHub (--auto-update), while idle
INBOX_CHECK = 30.0  # seconds between looks in inbox/ for pieces the app's splitter saved, to put in the To file plan
WAIT_CHECK = 10.0  # seconds between looks for a library folder that isn't there yet


def wait_for_library(lib: Library, stop: threading.Event | None = None, on_status: Callable[[dict], None] | None = None) -> bool:
    """Waits until the library folder is there. Google Drive for Desktop mounts G: a while after sign-in (or only
    once it is opened) and unmounts it when it quits, so the watcher may start before its folder exists.
    Returns False if `stop` was set while waiting."""
    if lib.root.is_dir():
        return True
    print(f"waiting for the library folder {lib.root} (is Google Drive running?)", flush=True)
    if on_status:
        on_status({"state": "waiting", "root": str(lib.root)})
    while not lib.root.is_dir():
        if stop is not None:
            if stop.wait(WAIT_CHECK):
                return False
        else:
            time.sleep(WAIT_CHECK)
    print("library folder found", flush=True)
    return True


LOG_MAX_BYTES = 1_000_000  # past this the log starts afresh; the one before is kept as _watch.old.log


class StampedLog:
    """The watcher's log file. Every line starts with the PC's local date and time ("2026-12-02 06:53:10  "), so
    you can see when each thing happened. Once the file passes LOG_MAX_BYTES it is renamed to <name>.old.log (one
    old copy is kept) and a new one begun, so it stays small enough for the app to show on a phone."""

    def __init__(self, path: Path, max_bytes: int = LOG_MAX_BYTES, clock: Callable[[], datetime.datetime] = datetime.datetime.now):
        self.path, self.max_bytes, self.clock = path, max_bytes, clock
        self.lock = threading.Lock()
        self.at_line_start = True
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
        return bool(lib.requests())

    def on_file(i: int, n: int, path: Path) -> None:
        if i == 1 or i % 10 == 0:
            status.write("checking", [], path.stem, checked=[i, n])

    found = lib.recheck_scores(on_file=on_file, stop=interrupted)
    for name, notes in found.items():
        print(f"checked {name}: {'; '.join(notes)}", flush=True)
    if found:
        print(f"checked earlier conversions: {len(found)} with findings", flush=True)
    return bool(found)


LOOKUP_BUDGET = 20.0  # seconds of online lookups per look, so requests from the app are never kept waiting long
LOOKUP_RETRY = 600.0  # after a failed lookup (offline), seconds before trying again


def lookup_newfiles(lib: Library) -> float:
    """Looks a few planned downloads up on IMSLP (organize lookup, a bit at a time). Returns when to look again."""
    from lento_library import lookup

    try:
        n = lookup.lookup_plan(lib, budget_s=LOOKUP_BUDGET, stop=lambda: bool(lib.requests() or organize.organize_requests(lib)))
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
                                stop=lambda: bool(lib.requests() or organize.organize_requests(lib) or check_details.requests(lib)))
    except Exception as e:  # never let it stop the watcher
        print(f"check-details: {e}", flush=True)
        return time.monotonic() + LOOKUP_RETRY
    if n["checked"]:
        print(f"checked the details of {n['checked']} piece(s) on IMSLP: {n['found']} found"
              + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    if n["failed"]:
        return time.monotonic() + LOOKUP_RETRY
    return 0.0 if n["left"] else time.monotonic() + LOOKUP_RETRY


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
            last[:] = [time.monotonic(), bool(lib.requests() or organize.organize_requests(lib) or check_details.requests(lib)
                                               or split_scan.requests(lib) or originals_requests(lib))]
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
            last[:] = [time.monotonic(), bool(lib.requests() or organize.organize_requests(lib) or check_details.requests(lib)
                                               or split_scan.requests(lib) or reset_requests(lib)
                                               or originals_requests(lib))]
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
        n = clean_scans.clean(lib, budget_s=SCAN_CHECK_BUDGET, stop=lambda: bool(stop and stop.is_set()) or bool(lib.requests()))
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
                   stop=lambda: bool(stop and stop.is_set()) or bool(lib.requests()))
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


def learn_from_corrections(lib: Library, status: "Status", stop: threading.Event | None = None) -> dict:
    """Compare scores corrected or approved since last time with homr's readings (lento_library/corrections.py), for
    at most corrections.BUDGET seconds, and keep the summary in the status for Settings > Your PC."""
    from lento_library import corrections

    try:
        n = corrections.update(lib, corrections.BUDGET, stop=lambda: bool(stop and stop.is_set()))
    except Exception as e:  # noqa: BLE001 - never let it stop the watcher
        print(f"corrections: {e}", flush=True)
        return {"checked": 0, "updated": 0, "left": 0}
    if n["updated"]:
        print(f"learned from {n['updated']} corrected or approved score(s)" + (f", {n['left']} to go" if n["left"] else ""), flush=True)
    summary = n.get("summary") or corrections.read_summary(lib)
    if summary:
        status.data["homr_learning"] = corrections.status_line(summary)
    return n


def originals_requests(lib: Library) -> list[Path]:
    from lento_library import originals

    return originals.requests(lib)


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
        res = subprocess.run([*cmd, "--list-engines"], capture_output=True, text=True,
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


def run(lib: Library, cmd: list[str], gpu: str, interval: float = 30, once: bool = False, musescore: str | None = None,
        stop: threading.Event | None = None, on_status: Callable[[dict], None] | None = None, log: Path | None = None,
        auto_update: bool = False) -> int:
    """Watches until Ctrl+C or until `stop` is set (the tray's Quit, which also ends a conversion under way; its
    requests stay queued for next time). on_status gets every status update. It first waits for the library
    folder if it isn't there (Google Drive not running yet), then sends its output to `log` if given. With
    auto_update it pulls merged changes from GitHub while idle and returns RESTART after updating."""
    from lento_library.cli import convert_pdfs, export_musescore

    try:
        if not wait_for_library(lib, stop, on_status):
            return 0
    except KeyboardInterrupt:
        return 0
    if log:
        open_log(log)
    status = Status(lib, interval, on_status)
    if not once:
        report_engines(status, cmd, lib)
    next_update = time.monotonic() + min(UPDATE_EVERY, 60)
    tried: dict[Path, float] = {}  # MuseScore file -> its modified time when last exported or tried
    built: tuple | None = None  # the library's fingerprint when library.json was last written
    told_organize = False  # requests/_organize.json written once this run
    next_lookup = 0.0  # when to look new downloads up online again
    next_details = 0.0  # when to check library pieces' details online again
    next_inbox = 0.0  # when to look in inbox/ for files not in the To file plan yet
    rechecked = False  # scores converted earlier have been put through the converter's latest checks
    next_scan_check = 0.0  # when to grade PDFs before conversion again
    next_split_auto = 0.0  # when to read new PDFs for splitting again
    next_clean = 0.0  # when to make cleaned copies of poor scans waiting in Import again
    next_pdfs = 0.0  # when to look for MusicXML without a PDF again
    next_learn = 0.0  # when to compare corrected scores with homr's readings again (corrections.py)
    turn = 0  # which background job's turn it is, when several are due
    scans_since_index = 0  # PDFs graded since library.json was last written
    last_index = time.monotonic()
    print(f"watching {lib.root / REQUESTS} every {interval:g} s (Ctrl+C to stop)", flush=True)
    try:
        while True:
            if not lib.root.is_dir():  # Google Drive quit: wait for it to come back
                if not wait_for_library(lib, stop, on_status):
                    break
            wrote = False  # library.json written during this look
            stems = lib.requests()
            pdfs = [p for p in (lib.pdf_for(s) for s in stems) if p]
            for stem in stems:  # a request for a PDF that isn't there can never succeed
                if not lib.pdf_for(stem):
                    lib.fail_request(stem)
                    status.result(f"{stem}.pdf", False)
            # MuseScore files are exported as soon as they appear (or change); a failed one is tried again only
            # after it changes, so a broken file doesn't run MuseScore every few seconds
            pending = [p for p in lib.musescore_files() if tried.get(p) != p.stat().st_mtime]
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
                    lib.write_index()
                    wrote = True
                    exported_now = True
            if pdfs:
                pdfs.sort(key=lambda p: (str(p.parent), p.name))  # the order convert_pdfs works in
                print(f"{len(pdfs)} PDF(s) queued", flush=True)
                batch = Batch(status, pdfs, lib)
                failed = set(convert_pdfs(lib, pdfs, cmd, gpu, batch.folder, batch.line, batch.tick, requested_only=True, on_removed=batch.removed, stop=stop,
                                         on_page=batch.page, on_order=batch.reorder, on_engine=batch.engine))
                if stop and stop.is_set():
                    break
                batch.finish(failed)
                from lento_library import live

                live.clear(lib)
                lib.write_index()
                wrote = True
                print(f"done: {len(pdfs) - len(failed)} converted, {len(failed)} failed", flush=True)
            if not pdfs and not rechecked:
                rechecked = True  # looked at once per run; requests/_checks.json keeps it to once per version
                if recheck(lib, status, stop):
                    lib.write_index()
                    wrote = True
            org_waiting = organize.organize_requests(lib)
            if org_waiting:
                with status.keepalive("organizing", "filing new downloads"):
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
            if not pdfs and not org_waiting and time.monotonic() >= next_inbox:
                next_inbox = time.monotonic() + INBOX_CHECK
                try:
                    if organize.unplanned_inbox(lib):  # a split saved from the app: show it in Library > To file
                        with status.keepalive("organizing", "adding new pieces to the To file list"):
                            _, n = organize.plan(lib)
                        print(f"new files in inbox: added to the To file plan ({n} files in it)", flush=True)
                        next_lookup = 0.0
                except OSError as e:
                    print(f"couldn't look in inbox: {e}", flush=True)
            if not told_organize:
                told_organize = True  # the app's Undo list, before any request has been made
                try:
                    if (lib.root / organize.PLAN).is_file() or (lib.root / organize.LOG).is_file():
                        organize.write_result(lib, None)
                except OSError as e:
                    print(f"couldn't write {organize.ORG_RESULT}: {e}", flush=True)
            if details_requests(lib):  # Library > Details in the app: lock, unlock, check again
                wrote = True
            scan_left = False
            try:
                from lento_library import split_scan

                for step in split_scan.handle_requests(lib):  # Convert PDF > To split > Find PDFs to split
                    print(f"split scan: {step}", flush=True)
                scanning = not pdfs and split_scan.wanted(lib)
            except Exception as e:  # e.g. numpy not installed yet: never let it stop the watcher
                print(f"split scan: {e}", flush=True)
                scanning = False
            try:
                from lento_library import reset

                for res in reset.handle_requests(lib):  # Settings > Start fresh: back up, then clear approvals and locks
                    print(f"start fresh: {res.get('message')}", flush=True)
                    wrote = wrote or bool(res.get("rebuilt"))
            except Exception as e:  # never let it stop the watcher
                print(f"start fresh: {e}", flush=True)
            try:
                from lento_library import flat_state

                # Settings > Try Flat again; and while Flat is flagged out of credits, a free look every 10 minutes
                # at whether credits were bought (or the token changed), so the flag clears by itself
                flat_state.handle_retries(lib)
                if not pdfs:
                    flat_state.active(lib)
            except Exception as e:  # never let it stop the watcher
                print(f"flat: {e}", flush=True)
            try:
                from lento_library import originals

                for res in originals.handle_requests(lib):  # after a split: the book PDF goes to Originals (pre-split)
                    print(f"originals {res.get('step')}: {res.get('message')}", flush=True)
                    if res.get("moved"):
                        lib.write_index()
                        wrote = True
            except Exception as e:  # never let it stop the watcher
                print(f"originals: {e}", flush=True)
            if scanning:  # asked for in the app, so before the background jobs
                scan_left = scan_for_splits(lib, stop)
            elif not pdfs:
                # the background jobs take turns, so a long first run of one (checking every piece's details takes
                # hours) never holds up the others
                t = time.monotonic()
                due = [name for name, when, ok in (
                    ("lookup", next_lookup, (lib.root / organize.PLAN).is_file()),  # new downloads first
                    ("details", next_details, True),
                    ("scan_check", next_scan_check, True),
                    ("split_auto", next_split_auto, True),
                    ("clean", next_clean, True),
                    ("pdfs", next_pdfs, True),
                    ("learn", next_learn, True),
                ) if ok and t >= when]
                if due:
                    job = due[turn % len(due)]
                    turn += 1
                    if job == "lookup":
                        next_lookup = lookup_newfiles(lib)  # at most LOOKUP_BUDGET seconds: no keepalive needed
                    elif job == "details":
                        next_details = check_library_details(lib)
                    elif job == "scan_check":
                        n = check_scans(lib, stop)
                        scans_since_index += n["checked"]
                        scan_left = n["left"] > 0
                        next_scan_check = time.monotonic() + (LOOKUP_RETRY if n.get("failed") else 0 if scan_left else BACKGROUND_RELOOK)
                        if scans_since_index and (not scan_left or time.monotonic() - last_index >= INDEX_EVERY):
                            lib.write_index()  # the new grades show in the app
                            wrote = True
                            scans_since_index = 0
                            last_index = time.monotonic()
                    elif job == "split_auto":
                        scan_left = auto_split_scan(lib, stop)
                        next_split_auto = 0.0 if scan_left else time.monotonic() + BACKGROUND_RELOOK
                    elif job == "clean":
                        n = clean_imports(lib, stop)
                        scan_left = n["left"] > 0
                        next_clean = time.monotonic() + (LOOKUP_RETRY if n.get("failed") else 0 if scan_left else BACKGROUND_RELOOK)
                        if n["checked"]:
                            lib.write_index()  # PDF review shows the cleaned copies
                            wrote = True
                    elif job == "pdfs":
                        n = make_pdfs(lib, musescore, stop)
                        scan_left = scan_left or (n["left"] > 0 and not n.get("why"))
                        next_pdfs = time.monotonic() + (LOOKUP_RETRY if n.get("error") or n.get("why") else
                                                        0 if n["left"] else BACKGROUND_RELOOK)
                        if n["made"] or n["refreshed"] or n["adopted"]:
                            lib.write_index()  # the new PDFs show in the app
                            wrote = True
                    elif job == "learn":
                        n = learn_from_corrections(lib, status, stop)
                        scan_left = scan_left or n["left"] > 0
                        next_learn = time.monotonic() + (0 if n["left"] else BACKGROUND_RELOOK)
            fixes = lib.apply_fixes()  # scores corrected in the app's Review window
            if fixes:
                print(f"applied fixes from the app: {', '.join(fixes)}", flush=True)
            outside = lib.apply_outside_readings()  # MusicXML exported from Soundslice and saved beside its PDF
            if outside:
                print(f"put outside readings in place: {', '.join(outside)}", flush=True)
            if fixes or outside or exported_now:
                next_learn = 0.0  # a new correction to learn from
            # rebuilt above after a conversion or export, so this only fires for changes made by hand
            fp = lib.fingerprint()
            if fp != built and built is not None:  # files added, moved or renamed: grade and read the new ones soon
                next_scan_check = next_split_auto = next_clean = next_pdfs = 0.0
            if fp != built and not wrote:
                _, n = lib.write_index()
                print(f"library changed: library.json rebuilt ({n} pieces)", flush=True)
            built = fp
            status.write("idle", [])
            if once:
                return 0
            if auto_update and time.monotonic() >= next_update:
                from lento_library import update

                next_update = time.monotonic() + UPDATE_EVERY
                subject = update.check()
                if subject:
                    if on_status:
                        on_status({"state": "restarting", "update": subject})
                    return RESTART
            wait = 1.0 if scan_left else interval  # PDFs left to read: carry on soon
            if stop:
                if stop.wait(wait):
                    break
            else:
                time.sleep(wait)
    except KeyboardInterrupt:
        pass
    status.write("stopped", [])
    print("stopped", flush=True)
    return 0


def run_with_tray(lib: Library, cmd: list[str], gpu: str, interval: float = 30, musescore: str | None = None,
                  log: Path | None = None, auto_update: bool = False) -> int:
    """Runs the watcher with a tray icon (Windows), or without one when pystray isn't there."""
    from lento_library import tray

    if not tray.available():
        print("no tray icon (pystray isn't installed): watching without one", flush=True)
        return run(lib, cmd, gpu, interval, musescore=musescore, log=log, auto_update=auto_update)
    stop = threading.Event()
    icon = tray.Tray(lib.root, log or tray.log_path(lib.root), stop.set)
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
    log = root.resolve() / REQUESTS / "_watch.log"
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
