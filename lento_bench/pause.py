"""When the benchmark should wait: it pauses between pages and goes on by itself once nothing holds it.

It waits while any of these holds (each can be turned off with a run option):
- you asked it to: `lento-bench pause` (or a file `bench-pause.json` in the library's requests/ folder, which can be
  made from the phone through Google Drive), until `lento-bench resume` or the file is deleted;
- the watcher has conversions waiting (requests/convert__*.json), so your own scores always come first;
- a game is running: any program started from a game folder (Steam's steamapps\\common, Epic Games, GOG, and the
  folders listed under "game_folders" in pause.json in the benchmark folder);
- something else is using the graphics card (video work, a game in a folder not listed): nvidia-smi shows it busy
  while no engine runs;
- it is outside the hours given with --hours (for example 23-7 for overnight only).

A pause by you, from the phone, or a game starting stops the page being read at once (it is read again later), so a
game never has to share the graphics card for long. The other reasons let the page finish. Outside engines also run
at low priority. Nothing is lost either way, and an abrupt stop (Ctrl+C, closing the window, a crash or a power cut)
loses at most the page being read: `lento-bench run --name <run>` carries on from there.
"""

from __future__ import annotations

import datetime
import json
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

PAUSE_FILE = "PAUSE"  # in the benchmark folder
DRIVE_PAUSE = "bench-pause.json"  # in the library's requests/ folder
CONFIG = "pause.json"  # in the benchmark folder: {"game_folders": ["D:\\\\Games"]}
GAME_FOLDERS = ("\\steamapps\\common\\", "\\epic games\\", "\\gog galaxy\\games\\", "\\gog games\\",
                "\\xboxgames\\", "\\windowsapps\\microsoft.minecraft")
# programs in a game's folder that aren't the game: a launcher left open must not hold the benchmark for days
NOT_GAMES = ("msedgewebview2", "launcher", "crashreport", "crashpad", "unitycrashhandler", "krinstall", "krsdk", "krweb")
GAME_CHECK_EVERY_SEC = 10
GPU_BUSY_PERCENT = 30
GPU_SAMPLES = 3
CHECK_EVERY_SEC = 30
LOG_EVERY_SEC = 600


@dataclass
class PausePolicy:
    bench: Path
    library: Path | None = None
    watcher: bool = True
    gpu: bool = True
    hours: tuple[int, int] | None = None  # (start, end) local hours to run in; None: any time

    games: bool = True
    _game_checked: float = 0.0
    _game: str | None = None

    def urgent(self) -> str | None:
        """A reason to stop even the page being read: you asked, or a game started."""
        if (self.bench / PAUSE_FILE).is_file():
            return "paused by you (lento-bench resume to go on)"
        requests = _requests(self.library)
        if requests and (requests / DRIVE_PAUSE).is_file():
            return f"paused by you from the phone ({DRIVE_PAUSE} in requests/; delete it to go on)"
        if self.games:
            now = time.monotonic()
            if now - self._game_checked >= GAME_CHECK_EVERY_SEC or not self._game_checked:
                self._game_checked = now
                self._game = game_running(game_folders(self.bench))
            if self._game:
                return f"a game is running ({self._game})"
        return None

    def should_stop(self) -> bool:
        return self.urgent() is not None

    def reason(self) -> str | None:
        """Why the benchmark should wait now, or None to go on."""
        urgent = self.urgent()
        if urgent:
            return urgent
        requests = _requests(self.library)
        if self.watcher and requests and requests.is_dir() and any(requests.glob("convert__*.json")):
            return "the watcher has your conversions waiting"
        if self.hours and not in_hours(self.hours, datetime.datetime.now().hour):
            return f"outside the hours set ({self.hours[0]:02}:00-{self.hours[1]:02}:00)"
        if self.gpu:
            busy = gpu_busy()
            if busy is not None and busy >= GPU_BUSY_PERCENT:
                return f"something else is using the graphics card ({busy}%)"
        return None


def _requests(library: Path | None) -> Path | None:
    from lento_library.library import Library

    return Library(library).data / "requests" if library else None


def game_folders(bench: Path) -> list[str]:
    folders = list(GAME_FOLDERS)
    try:
        extra = json.loads((bench / CONFIG).read_text(encoding="utf-8")).get("game_folders", [])
        folders += [str(f).lower().rstrip("\\/") + "\\" for f in extra if str(f).strip()]
    except (OSError, ValueError, AttributeError):
        pass
    return folders


def game_running(folders: list[str]) -> str | None:
    """The name of a running program started from a game folder (Windows only), or None."""
    if not sys.platform.startswith("win"):
        return None
    return match_game(program_paths(), folders)


def program_paths() -> list[str]:
    """The full path of every running program (Windows). Asked of Windows directly, because Get-Process leaves the path
    out for programs running with raised rights, as many online games do."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    psapi = ctypes.WinDLL("psapi", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.QueryFullProcessImageNameW.argtypes = (wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                                  ctypes.POINTER(wintypes.DWORD))
    ids, used = (wintypes.DWORD * 8192)(), wintypes.DWORD()
    if not psapi.EnumProcesses(ids, ctypes.sizeof(ids), ctypes.byref(used)):
        return []
    out = []
    for pid in ids[:used.value // ctypes.sizeof(wintypes.DWORD)]:
        handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            continue
        name, size = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
        if kernel.QueryFullProcessImageNameW(handle, 0, name, ctypes.byref(size)):
            out.append(name.value)
        kernel.CloseHandle(handle)
    return out


def match_game(paths: list[str], folders: list[str]) -> str | None:
    for path in paths:
        low = path.strip().lower().replace("/", "\\")
        if low.rsplit("\\", 1)[-1].startswith(NOT_GAMES):
            continue
        if low and any(f in low or low.startswith(f) for f in folders):
            return Path(path.strip().replace("\\", "/")).name
    return None


def in_hours(hours: tuple[int, int], hour: int) -> bool:
    start, end = hours
    return start <= hour < end if start < end else hour >= start or hour < end


def parse_hours(text: str | None) -> tuple[int, int] | None:
    if not text:
        return None
    start, _, end = text.partition("-")
    a, b = int(start), int(end)
    if not (0 <= a <= 23 and 0 <= b <= 24) or a == b:
        raise ValueError("--hours wants two different hours, like 23-7")
    return a, b % 24


def gpu_busy() -> int | None:
    """Graphics card use in percent, the lowest of a few quick samples (a blip isn't a game); None without nvidia-smi."""
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    values = []
    for _ in range(GPU_SAMPLES):
        try:
            out = subprocess.run([exe, "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
                                 capture_output=True, text=True, timeout=10, check=False,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
            values.append(max(int(v) for v in out.split() if v.strip().isdigit()))
        except (OSError, ValueError, subprocess.SubprocessError):
            return None
        time.sleep(1)
    return min(values) if values else None


def wait_while_held(policy: PausePolicy, log: Callable[[str], None], status: Path | None = None,
                    sleep: Callable[[float], None] = time.sleep) -> float:
    """Returns at once if nothing holds the run, else when it clears. Seconds waited."""
    why = policy.reason()
    if not why:
        return 0.0
    start = time.monotonic()
    last_log: float | None = None
    last_why = None
    while why:
        now = time.monotonic()
        if last_log is None or why != last_why or now - last_log >= LOG_EVERY_SEC:
            log(f"waiting: {why}")
            last_log, last_why = now, why
        if status:
            _write_status(status, why)
        sleep(CHECK_EVERY_SEC)
        why = policy.reason()
    waited = time.monotonic() - start
    log(f"going on after {waited / 60:.0f} min")
    if status:
        _write_status(status, None)
    return waited


def _write_status(path: Path, why: str | None) -> None:
    try:
        path.write_text(json.dumps({"waiting": why, "since": datetime.datetime.now().isoformat(timespec="seconds")}),
                        encoding="utf-8")
    except OSError:
        pass


def pause(bench: Path) -> Path:
    bench.mkdir(parents=True, exist_ok=True)
    f = bench / PAUSE_FILE
    f.write_text(datetime.datetime.now().isoformat(timespec="seconds") + "\n", encoding="utf-8")
    return f


def resume(bench: Path) -> bool:
    f = bench / PAUSE_FILE
    if f.is_file():
        f.unlink()
        return True
    return False
