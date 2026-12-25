"""`lento-library watch`: the launcher of the watcher's four lanes (lento_library/lanes.py).

It runs each lane as its own process (`lento-library lane NAME`), so a conversion batch of hours never holds up
filing, edits or the background jobs, and a crash in one lane doesn't take the others down. The launcher itself
stays small, and owns what there is one of:

- the log: each lane's output comes to it through a pipe and goes into requests/_watch.log as one file, every line
  marked with its lane ("[Conversions] ...", "[Editing data] ..."), so nothing is written to the log twice at once;
- requests/_status.json for the app, merged from the lanes' own status files (lanes.merge), with `lanes` giving
  each lane's own line for Settings > Your PC, and sent straight to Drive as well (drive_status.py);
- the tray icon, fed the same merged status;
- restarts: a lane that stops without being asked is started again (sooner the first time, then backing off if it
  keeps stopping); Restart PC watcher in the app restarts the quick lanes at once and the conversions once the PDF
  converting now is done (press it again to stop that PDF too);
- updates (--auto-update): new commits on GitHub are pulled at once; the quick lanes restart on the new code
  straight away, the conversions after the PDF converting now, and then the launcher itself.

Quit in the tray stops every lane (a conversion under way stops too, and stays queued).
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Callable

from lento_library import app_data, drive_status, lanes
from lento_library.library import APP_DATA, Library

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
STATUS_FILE_EVERY = 30.0  # seconds between writes of requests/_status.json: Drive for Desktop falls behind on a file that changes every few seconds
LOOK_EVERY = 1.0  # seconds between the launcher's looks at its lanes
QUIT_WAIT = 30.0  # seconds a lane gets to stop by itself after Quit before it is ended
FIRST_RETRY = 5.0  # seconds before a lane that stopped unexpectedly is started again
MAX_RETRY = 300.0  # the longest wait, for a lane that keeps stopping
STEADY_S = 120.0  # a lane that ran this long before stopping starts again after FIRST_RETRY, not longer


class LaneProcess:
    """One lane's process: started, read line by line into the log, told to restart or quit through its stdin."""

    def __init__(self, name: str, argv: list[str], popen: Callable[..., subprocess.Popen] = subprocess.Popen,
                 clock: Callable[[], float] = time.monotonic):
        self.name, self.argv, self.popen, self.clock = name, argv, popen, clock
        self.label = lanes.LABELS[name]
        self.proc: subprocess.Popen | None = None
        self.started = 0.0
        self.retry = FIRST_RETRY / 2  # doubled at each quick stop: 5 s, 10 s, 20 s ... MAX_RETRY
        self.next_start = 0.0  # when to start it again after an unexpected stop
        self.told: set[str] = set()  # what it was told since it started ("restart", "quit")
        self.reader: threading.Thread | None = None

    def start(self) -> None:
        env = {**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8"}
        flags = NO_WINDOW | (lanes.PRIORITY[self.name] if sys.platform == "win32" else 0)
        self.proc = self.popen(self.argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               text=True, encoding="utf-8", errors="replace", bufsize=1, env=env, creationflags=flags)
        self.started = self.clock()
        self.told = set()
        self.reader = threading.Thread(target=self._read, name=f"lane-{self.name}", daemon=True)
        self.reader.start()

    def _read(self) -> None:
        proc = self.proc
        if proc is None or proc.stdout is None:
            return
        try:
            for line in proc.stdout:
                line = line.rstrip("\r\n")
                if line:
                    print(f"[{self.label}] {line}", flush=True)
        except (OSError, ValueError):  # closed under us at the end
            pass

    def running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def code(self) -> int | None:
        return None if self.proc is None else self.proc.poll()

    def tell(self, what: str) -> None:
        """"restart" (after what it is doing now) or "quit" (now). Said once."""
        if what in self.told or not self.running() or self.proc is None or self.proc.stdin is None:
            return
        self.told.add(what)
        try:
            self.proc.stdin.write(what + "\n")
            self.proc.stdin.flush()
        except (OSError, ValueError):
            pass

    def kill(self) -> None:
        if self.running() and self.proc is not None:
            try:
                self.proc.kill()
            except OSError:
                pass

    def finished(self) -> None:
        """It stopped: wait for its last lines and close its pipes."""
        if self.reader is not None:
            self.reader.join(timeout=5)
        if self.proc is not None:
            for f in (self.proc.stdin, self.proc.stdout):
                try:
                    if f:
                        f.close()
                except OSError:
                    pass
        self.proc = None


def lane_argv(lib: Library, name: str, child_args: list[str]) -> list[str]:
    """The command that starts a lane: this same Python (pythonw at sign-in, so no window), same options."""
    return [sys.executable, "-m", "lento_library", "lane", name, "--root", str(lib.root), *child_args]


def launch(lib: Library, child_args: list[str], interval: float = 30, stop: threading.Event | None = None,
           on_status: Callable[[dict], None] | None = None, log: Path | None = None, auto_update: bool = False,
           make: Callable[[str], LaneProcess] | None = None, clock: Callable[[], float] = time.monotonic) -> int:
    """Runs the four lanes until Quit (`stop`) or Ctrl+C. Returns watch.RESTART after an update or a restart asked
    from the app (the caller starts the launcher again), else 0. `make` builds a lane's process (tests)."""
    from lento_library import watch

    try:
        if not watch.wait_for_library(lib, stop, on_status):
            return 0
    except KeyboardInterrupt:
        return 0
    moved = app_data.at_start(lib)  # before the log and requests/ are in use, and while no lane runs
    if log:
        watch.open_log(app_data.log_file(lib, log))
    elif sys.stdout is not None and sys.stdout.isatty() and not isinstance(sys.stdout, watch.LiveConsole):
        sys.stdout = watch.LiveConsole(sys.stdout)
    for line in moved:
        print(line, flush=True)
    started = time.time()
    caught = watch.record_crashes()
    uploader = drive_status.StatusUploader(lib.data / watch.REQUESTS)

    def saved(data: dict) -> None:
        uploader.offer(data)
        if on_status:
            on_status(data)

    status = watch.Status(lib, interval, saved)
    status.file_every = STATUS_FILE_EVERY
    note = watch.last_run_note(status.previous)
    if note:
        print(note, flush=True)
    if caught:
        print("The last run crashed inside native code. Python's crash recorder caught where (send this to Claude):", flush=True)
        for line in watch.crash_lines(caught):
            print(f"    {line}", flush=True)
    lanes.clear_states()
    base = {k: status.data[k] for k in ("format", "version", "pc", "interval_s", "beat_s") if k in status.data}
    base["mode"] = "lanes"
    procs = {name: (make(name) if make else LaneProcess(name, lane_argv(lib, name, child_args))) for name in lanes.LANES}
    print(f"starting the watcher in four lanes ({', '.join(lanes.LABELS.values())}), launcher process {os.getpid()}", flush=True)
    for p in procs.values():
        p.start()
    ready = watch.Ready(status)
    shown: dict = {}  # the merged status last saved, without its heartbeat
    last_save = 0.0
    last_ready = clock()
    next_update = clock() + min(watch.UPDATE_EVERY, 60)
    next_restart_look = 0.0
    next_tidy = clock() + app_data.EVERY
    restarting: str | None = None  # why everything is restarting ("an update", "asked from the app"), once it is
    quitting = False
    quit_at = 0.0

    def publish(force: bool = False) -> None:
        nonlocal shown, last_save
        states = {name: lanes.read_state(name) for name in lanes.LANES}
        running = {name: procs[name].running() and lanes.alive(states[name]) for name in lanes.LANES}
        merged = lanes.merge(states, running)
        if restarting:
            merged["restarting"] = restarting
        if merged == shown and not force and clock() - last_save < watch.READY_EVERY:
            return
        status.count_waiting()
        with status.lock:
            waiting = status.data.get("waiting")
            status.data.clear()
            status.data.update(base)
            if waiting:
                status.data["waiting"] = waiting
            status.data.update(merged)
            status.data["heartbeat"] = watch.now()
            status.save()
        shown, last_save = merged, clock()

    def all_stopped() -> bool:
        return not any(p.running() for p in procs.values())

    try:
        while True:
            t = clock()
            if stop is not None and stop.is_set() and not quitting:
                quitting, quit_at = True, t
                print("quitting: stopping every lane", flush=True)
                for p in procs.values():
                    p.tell("quit")
            if quitting:
                if all_stopped() or t - quit_at > QUIT_WAIT:
                    for p in procs.values():
                        if p.running():
                            print(f"the {p.label} lane didn't stop by itself: ending it", flush=True)
                        p.kill()
                    break
            elif t >= next_restart_look:
                next_restart_look = t + watch.READY_EVERY
                if watch.restart_asked(lib, started):
                    if restarting:  # asked again while waiting for the conversion: stop it now
                        print("restart asked again from the app: stopping the conversion now too (it stays queued)", flush=True)
                        for p in procs.values():
                            p.tell("quit")
                    else:
                        restarting = "asked from the app"
                        print("restart asked from the app: the quick lanes restart now, the conversions once the PDF "
                              "converting now is done (press Restart again to stop it too)", flush=True)
                        for p in procs.values():
                            p.tell("restart")
                elif not restarting and t >= next_tidy:
                    next_tidy = t + app_data.EVERY
                    if app_data.wanted(lib):
                        restarting = f"moving Lento's own files into {APP_DATA}"
                        print(f"{restarting}: the quick lanes restart now, the conversions once the PDF converting now "
                              "is done, and then the files move while nothing else runs", flush=True)
                        for p in procs.values():
                            p.tell("restart")
                    else:
                        for line in app_data.sweep(lib):
                            print(line, flush=True)
                elif auto_update and not restarting and t >= next_update:
                    from lento_library import update

                    next_update = t + watch.UPDATE_EVERY
                    if update.behind():
                        subject = update.pull()
                        if subject:
                            restarting = f"an update ({subject})"
                            print("updated: the quick lanes restart on the new code now, the conversions once the PDF "
                                  "converting now is done, then the launcher", flush=True)
                            for p in procs.values():
                                p.tell("restart")
            for name, p in procs.items():
                code = p.code()
                if p.proc is None or code is None:
                    # while a restart waits for the conversion's PDF, the quick lanes keep running
                    may = not restarting or (name != "convert" and procs["convert"].running())
                    if p.proc is None and not quitting and may and t >= p.next_start:
                        print(f"starting the {p.label} lane again", flush=True)
                        p.start()
                    continue
                ran = t - p.started
                asked = "restart" in p.told or "quit" in p.told
                p.finished()
                if name == "edit":
                    h = lanes.hold()
                    if h and h.get("by") == "edit":
                        lanes.clear_hold()  # its whole-library job won't finish now: the others carry on
                if quitting:
                    continue
                if restarting:
                    print(f"the {p.label} lane stopped for the restart", flush=True)
                    if name != "convert" and procs["convert"].running():
                        print(f"starting the {p.label} lane again while the conversion finishes its PDF", flush=True)
                        p.start()
                    continue
                if asked or code == watch.RESTART:
                    p.start()
                    continue
                p.retry = FIRST_RETRY if ran >= STEADY_S else min(MAX_RETRY, p.retry * 2)
                p.next_start = t + p.retry
                print(f"Warning: the {p.label} lane stopped unexpectedly (exit code {code}) after {ran:.0f} s; "
                      f"starting it again in {p.retry:.0f} s. The other lanes carry on.", flush=True)
            if restarting and not procs["convert"].running():
                for p in procs.values():
                    p.tell("quit")
                if all_stopped():
                    print(f"restarting the launcher: {restarting}", flush=True)
                    publish(force=True)
                    status.write("restarting", [], restarting)
                    uploader.close()
                    if on_status:
                        on_status({"state": "restarting", "update": restarting})
                    return watch.RESTART
            publish()
            if clock() - last_ready >= watch.READY_EVERY:
                last_ready = clock()
                if status.data.get("state") == "idle" and not status.data.get("job") and not restarting:
                    ready.idle()  # logs "Ready" once after other lines, then hourly
            if stop is not None:
                if stop.wait(LOOK_EVERY) and not quitting:
                    continue
            else:
                time.sleep(LOOK_EVERY)
    except KeyboardInterrupt:
        for p in procs.values():
            p.tell("quit")
        deadline = clock() + QUIT_WAIT
        while not all_stopped() and clock() < deadline:
            time.sleep(0.2)
        for p in procs.values():
            p.kill()
    for p in procs.values():
        if p.proc is not None:
            p.finished()
    status.write("stopped", [])
    uploader.close()
    print("stopped", flush=True)
    if isinstance(sys.stdout, watch.LiveConsole):
        sys.stdout = sys.stdout.out
    return 0


def run_with_tray(lib: Library, child_args: list[str], interval: float = 30, log: Path | None = None,
                  auto_update: bool = False) -> int:
    """The launcher with a tray icon (Windows), or without one when pystray isn't there."""
    from lento_library import tray

    if not tray.available():
        print("no tray icon (pystray isn't installed): watching without one", flush=True)
        return launch(lib, child_args, interval, log=log, auto_update=auto_update)
    stop = threading.Event()
    icon = tray.Tray(lib.root, log or tray.log_path(lib), stop.set)
    code = [0]

    def work() -> None:
        code[0] = launch(lib, child_args, interval, stop=stop, on_status=icon.update, log=log, auto_update=auto_update)

    icon.run(work)
    return code[0]


PEEK_EVERY = 0.5  # seconds between looks at the launcher's pipe on Windows


def launcher_lines(stream, stop: threading.Event | None = None, peek_every: float = PEEK_EVERY):
    """The lines the launcher writes to this lane's stdin, until it closes the pipe.

    On Windows this never sits in a blocking read: such a read holds the C runtime's lock on stdin for as long as it
    waits, and loading some DLLs (numpy's OpenBLAS, imported mid-rebuild) or starting a child process that inherits
    stdin needs that lock too. They then hung until the launcher next said something, which held library.json
    rebuilds for hours (2026-12-18). So the pipe is peeked every `peek_every` seconds and read only when bytes wait."""
    if stream is None:
        return
    if sys.platform != "win32":
        yield from stream
        return
    import _winapi
    import msvcrt

    try:
        fd = stream.fileno()
        handle = msvcrt.get_osfhandle(fd)
        _winapi.PeekNamedPipe(handle, 0)
    except OSError:  # not a pipe (run by hand in a console): the plain read is all there is
        yield from stream
        return
    buf = b""
    while stop is None or not stop.is_set():
        try:
            waiting = _winapi.PeekNamedPipe(handle, 0)[0]
        except OSError:  # broken pipe: the launcher is gone
            break
        if not waiting:
            time.sleep(peek_every)
            continue
        chunk = os.read(fd, waiting)
        if not chunk:
            break
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            yield line.decode("utf-8", "replace")
    if buf:
        yield buf.decode("utf-8", "replace")


def lane_main(lib: Library, name: str, cmd: list[str], gpu: str, interval: float = 30, musescore: str | None = None) -> int:
    """One lane's process (`lento-library lane NAME`, started by the launcher). The launcher talks to it through
    stdin: "restart" (after what it is doing now) and "quit" (now); stdin closing means the launcher is gone, and the
    lane stops too rather than run on unwatched."""
    from lento_library import watch

    if name not in lanes.LANES:
        print(f"no lane called {name}: use one of {', '.join(lanes.LANES)}", flush=True)
        return 2
    if sys.platform != "win32":  # on Windows the launcher sets the priority class
        try:
            os.nice(lanes.NICE[lanes.PRIORITY[name]])
        except (OSError, AttributeError):
            pass
    stop, restart = threading.Event(), threading.Event()

    def heard(what: str) -> None:
        if what == "restart":
            restart.set()
        elif what == "quit":
            stop.set()

    def listen() -> None:
        try:
            for line in launcher_lines(sys.stdin, stop):
                heard(line.strip())
        except (OSError, ValueError):
            pass
        stop.set()  # the launcher closed the pipe (or quit): stop

    threading.Thread(target=listen, name="launcher", daemon=True).start()
    return watch.run(lib, cmd, gpu, interval, musescore=musescore, stop=stop, lane=name, restart=restart)
