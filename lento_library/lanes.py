"""The watcher's four lanes: work on the PC split into separate processes, so one kind of work never waits on another.

Daniel (2026-12-18): conversions should be completely separate from every other job, in swim lanes. `lento-library
watch` is now a small launcher (lento_library/launcher.py) that owns the tray icon, the log and requests/_status.json,
and runs one process per lane:

  convert       the PDF -> MusicXML queue: homr and the other engines, Pause, Cancel, Prioritize, Watch live, the
                checks after each conversion, Flat credits
  import        quick: filing inbox/ and To file, MuseScore export, Soundslice readings, stray pieces, looking new
                downloads up online
  edit          quick: Library Edit/Details/lock/batch edit, deletes and moves, Readable names, Start fresh, tempo
                saves and Review fixes, rejected MusicXML to Deleted, Try Flat again; the only lane that writes
                library.json
  housekeeping  slow, lowest priority: scan grading, cleanup copies, split detection and Find PDFs to split, Batch
                import data, the online details check, score headers, PDFs from MusicXML, rechecking older scores,
                learning from corrections

The lanes share a few small files in this PC's own Lento folder (outside Google Drive, so they are fast and never
synced), all in lane_dir():

  <lane>.json       what each lane is doing (its status, as requests/_status.json used to be); the launcher merges
                    them into requests/_status.json for the app
  index/            "library.json needs rebuilding, because ..." notes from the other lanes; the edit lane rebuilds
  hold.json         a whole-library job (Readable names, Start fresh) asks the other lanes to stop after their current
                    item; each says `held` in its status once it has, and the job then runs alone
  library.lock      held while a lane changes what's in pieces/ or catalog.csv (filing, deletes, edits), so two lanes
                    never rewrite catalog.csv at the same moment

The piece converting now is in the convert lane's status (`folder`): the edit lane holds back only changes to that
piece (its delete or move) until it is done; every other piece goes ahead at once.
"""

from __future__ import annotations

import contextlib
import datetime
import json
import os
import sys
import time
from pathlib import Path

LANES = ("convert", "import", "edit", "housekeeping")
LABELS = {"convert": "Conversions", "import": "Importing", "edit": "Editing data", "housekeeping": "Housekeeping"}
HOLD_FILE = "hold.json"
LOCK_FILE = "library.lock"
INDEX_DIR = "index"
ALIVE_S = 120.0  # a lane whose heartbeat is older than this is taken as not running (each beats every 10 s)

# Windows process priority classes (subprocess.Popen creationflags); POSIX uses nice instead
NORMAL, BELOW_NORMAL, IDLE = 0x20, 0x4000, 0x40
PRIORITY = {"convert": NORMAL, "import": BELOW_NORMAL, "edit": BELOW_NORMAL, "housekeeping": IDLE}
NICE = {NORMAL: 0, BELOW_NORMAL: 5, IDLE: 15}


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def lane_dir() -> Path:
    from lento_library.drive_index import app_dir

    return app_dir() / "lanes"


def state_path(lane: str) -> Path:
    return lane_dir() / f"{lane}.json"


def write_json(path: Path, data: dict) -> None:
    """Atomic: a reader never sees half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    for attempt in range(5):  # Windows: a reader may have it open for a moment
        try:
            tmp.replace(path)
            return
        except PermissionError:
            if attempt == 4:
                raise
            time.sleep(0.05)


def read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def read_state(lane: str) -> dict:
    return read_json(state_path(lane))


def clear_states() -> None:
    """At the launcher's start: what lanes of an earlier run said no longer counts (their results are kept)."""
    for lane in LANES:
        st = read_state(lane)
        if st:
            st.update(state="stopped", held=False)
            st.pop("folder", None)
            with contextlib.suppress(OSError):
                write_json(state_path(lane), st)
    clear_hold()


def _age(iso: object) -> float:
    try:
        return time.time() - datetime.datetime.fromisoformat(str(iso)).timestamp()
    except (TypeError, ValueError):
        return float("inf")


def alive(state: dict) -> bool:
    """The lane is running: it beat recently and didn't say it stopped."""
    return bool(state) and state.get("state") not in ("stopped", None) and _age(state.get("heartbeat")) < ALIVE_S


# --- library.json: the edit lane writes it, the others ask -----------------------------------------------------------

def ask_index(lane: str, why: str) -> None:
    """Another lane changed what library.json shows: the edit lane rebuilds it (several notes, one rebuild)."""
    d = lane_dir() / INDEX_DIR
    try:
        write_json(d / f"{time.time_ns()}-{lane}.json", {"lane": lane, "why": why, "at": now()})
    except OSError as e:
        print(f"couldn't ask for library.json to be rebuilt ({why}): {e}", flush=True)
    else:
        print(f"asked the editing lane to rebuild library.json: {why}", flush=True)


def take_index() -> list[str]:
    """The notes waiting, oldest first, as "why (lane)"; they are removed."""
    d = lane_dir() / INDEX_DIR
    out: list[str] = []
    try:
        files = sorted(d.glob("*.json"))
    except OSError:
        return out
    for f in files:
        note = read_json(f)
        with contextlib.suppress(OSError):
            f.unlink()
        if note.get("why"):
            out.append(f"{note['why']} ({LABELS.get(str(note.get('lane')), note.get('lane'))})")
    return out


def index_waiting() -> bool:
    try:
        return any((lane_dir() / INDEX_DIR).glob("*.json"))
    except OSError:
        return False


# --- hold: a whole-library job runs alone ----------------------------------------------------------------------------

def hold() -> dict | None:
    h = read_json(lane_dir() / HOLD_FILE)
    return h or None


def set_hold(by: str, why: str) -> bool:
    """Asks the other lanes to stop after their current item. True if this call put the hold up."""
    if hold():
        return False
    write_json(lane_dir() / HOLD_FILE, {"by": by, "why": why, "since": now()})
    print(f"asking the other lanes to stop after what they're doing now: {why}", flush=True)
    return True


def clear_hold() -> None:
    f = lane_dir() / HOLD_FILE
    if f.is_file():
        with contextlib.suppress(OSError):
            f.unlink()


def held_for(lane: str) -> dict | None:
    """The hold this lane should obey (one put up by another lane), or None."""
    h = hold()
    return h if h and h.get("by") != lane else None


def others_held(me: str) -> list[str]:
    """The running lanes that haven't stopped yet for my hold (empty: the whole-library job can run)."""
    return [lane for lane in LANES if lane != me and alive(st := read_state(lane)) and not st.get("held")]


# --- the piece converting now ------------------------------------------------------------------------------------------

def converting_piece() -> str | None:
    """The piece folder the convert lane is converting now ("" while a batch is between pieces), or None when it isn't
    converting."""
    st = read_state("convert")
    if not alive(st) or st.get("state") != "converting":
        return None
    return str(st.get("folder") or "")


# --- library.lock: one lane at a time changes pieces/ and catalog.csv -------------------------------------------------

@contextlib.contextmanager
def library_lock(lane: str, why: str, poll: float = 0.2):
    """Waits for, then holds, the lock on what's in pieces/ and catalog.csv (a cross-process file lock, freed by the
    system if a lane dies holding it). Says in the log when it had to wait, and for whom."""
    d = lane_dir()
    d.mkdir(parents=True, exist_ok=True)
    who = d / f"{LOCK_FILE}.who"
    f = open(d / LOCK_FILE, "a+b")  # noqa: SIM115 - closed below
    started = time.monotonic()
    told = False
    try:
        while not _try_lock(f):
            if not told and time.monotonic() - started > 2:
                holder = read_json(who)
                print(f"waiting for {LABELS.get(str(holder.get('lane')), 'another lane')} to finish "
                      f"{holder.get('why') or 'its change'} before {why}", flush=True)
                told = True
            time.sleep(poll)
        if told:
            print(f"went ahead with {why} after {time.monotonic() - started:.0f} s", flush=True)
        with contextlib.suppress(OSError):
            write_json(who, {"lane": lane, "why": why, "pid": os.getpid(), "since": now()})
        try:
            yield
        finally:
            _unlock(f)
    finally:
        f.close()


def _try_lock(f) -> bool:
    if sys.platform == "win32":
        import msvcrt

        try:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            return True
        except OSError:
            return False
    import fcntl

    try:
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def _unlock(f) -> None:
    if sys.platform == "win32":
        import msvcrt

        with contextlib.suppress(OSError):
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
        return
    import fcntl

    with contextlib.suppress(OSError):
        fcntl.flock(f.fileno(), fcntl.LOCK_UN)


# --- the app's view: one requests/_status.json from the four lanes ----------------------------------------------------

CONVERT_KEYS = ("queue", "current_files", "started", "batch", "page", "engine", "avg_s", "paused", "flat", "engines")
LANE_KEYS = ("state", "current", "since", "progress_at", "progress", "job", "updating", "held", "checked",
             "current_files", "batch", "page", "folder")
STATE_ORDER = ("convert", "edit", "import", "housekeeping")  # whose state the app's one-line summary shows first


def merge(states: dict[str, dict], running: dict[str, bool], keep_results: int = 20) -> dict:
    """The fields of requests/_status.json made from the lanes' own statuses: the conversion's (queue, batch, page...)
    as before, the busiest lane's state for the one-line summary, and `lanes` with each lane's own line."""
    out: dict = {}
    conv = states.get("convert") or {}
    for k in CONVERT_KEYS:
        if k in conv:
            out[k] = conv[k]
    busy = next((ln for ln in STATE_ORDER if running.get(ln) and (states.get(ln) or {}).get("state") not in (None, "idle", "stopped")), None)
    top = states.get(busy) if busy else None
    if top:
        for k in ("state", "current", "since", "progress_at", "progress", "checked"):
            if k in top:
                out[k] = top[k]
        if busy != "convert":  # the conversion's queue only counts while it converts
            out["queue"] = []
            for k in ("current_files", "started", "batch", "page", "engine"):
                out.pop(k, None)
    else:
        out["state"] = "idle"
        out["current"] = None
        times = [st.get("progress_at") for st in states.values() if st.get("progress_at")]
        if times:
            out["progress_at"] = max(times)
        out["queue"] = []
        for k in ("current_files", "started", "batch", "page", "engine"):
            out.pop(k, None)
    hk = states.get("housekeeping") or {}
    if hk.get("job") and running.get("housekeeping"):
        out["job"] = hk["job"]
    if "background" in hk:
        out["background"] = hk["background"]
    if "homr_learning" in hk:
        out["homr_learning"] = hk["homr_learning"]
    ed = states.get("edit") or {}
    if ed.get("updating") and running.get("edit"):
        out["updating"] = ed["updating"]
    imp = states.get("import") or {}
    if "musescore" in imp:
        out["musescore"] = imp["musescore"]
    results = [r for st in states.values() for r in (st.get("results") or []) if isinstance(r, dict)]
    results.sort(key=lambda r: str(r.get("at") or ""))
    out["results"] = results[-keep_results:]
    out["lanes"] = {}
    for lane in LANES:
        st = states.get(lane) or {}
        line = {k: st[k] for k in LANE_KEYS if k in st}
        line["running"] = bool(running.get(lane))
        if not running.get(lane):
            line["state"] = "stopped" if st.get("state") != "starting" else "starting"
        line["heartbeat"] = st.get("heartbeat")
        if lane == "housekeeping" and "background" in st:
            line["background"] = st["background"]
        out["lanes"][lane] = line
    return out
