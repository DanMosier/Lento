"""One log line for each file the watcher writes, moves or deletes, and why, so the log tells the whole story
(Daniel asked for the watcher to be as talkative as possible). Only the watcher turns it on (watch.run); one-off
commands stay as they were. Left out on purpose: requests/_status.json and the Watch live page picture, which change
every few seconds and already have their own lines."""

from __future__ import annotations

from pathlib import Path

on = False  # set by the watcher
root: Path | None = None  # the library folder: paths are shown from here


def _name(path: Path | str) -> str:
    p = Path(path)
    if root is not None:
        try:
            return p.resolve().relative_to(root.resolve()).as_posix()
        except (ValueError, OSError):
            pass
    return str(p)


def _say(line: str) -> None:
    if on:
        print(f"file: {line}", flush=True)


def wrote(path: Path | str, why: str) -> None:
    _say(f"wrote {_name(path)} ({why})")


def moved(src: Path | str, dest: Path | str, why: str) -> None:
    _say(f"moved {_name(src)} -> {_name(dest)} ({why})")


def removed(path: Path | str, why: str) -> None:
    _say(f"removed {_name(path)} ({why})")


def start(lib_root: Path) -> None:
    global on, root
    on, root = True, Path(lib_root)


def stop() -> None:
    global on, root
    on, root = False, None
