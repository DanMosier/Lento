"""Pause and Cancel for the conversion queue, asked from the app's Convert > Queue.

Pause: requests/_pause.json {"paused": true, "asked": iso}. While it says paused, the watcher starts no conversion;
one under way is stopped at once and stays queued (it starts over when you resume). The file stays until the app
says {"paused": false} (Resume), so a pause lasts across restarts of the watcher. Other background jobs carry on.

Cancel: requests/_cancel_<time>.json {"pdfs": ["name.pdf", ...], "asked": iso}, one file per press so two presses on
different devices never overwrite each other. The watcher removes those PDFs' convert requests (also ones made on
the PC itself, which the app can't remove), deletes the cancel file, and stops a conversion under way if its PDF is
one of them. The app also bins the request files it made itself, so most cancels show at once.
"""

from __future__ import annotations

import json
from pathlib import Path

from lento_library import filelog
from lento_library.library import REQUESTS, Library

PAUSE_FILE = "_pause.json"
CANCEL_GLOB = "_cancel_*.json"


def paused(lib: Library) -> dict | None:
    """{"since": when it was paused} while conversions are paused from the app, else None. An unreadable file
    (Drive still writing it) counts as no change: None only if it clearly says not paused or isn't there."""
    f = lib.data / REQUESTS / PAUSE_FILE
    if not f.is_file():
        return None
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"since": ""}  # half-written: the app only writes this file to pause or resume, so assume paused
    if not isinstance(data, dict) or not data.get("paused"):
        return None
    return {"since": str(data.get("asked") or "")}


def take_cancels(lib: Library) -> list[str]:
    """PDF names cancelled from the app since the last look. Their convert requests are removed (a failed one isn't
    queued, so it is left alone) and each cancel file is deleted once read."""
    d = lib.data / REQUESTS
    if not d.is_dir():
        return []
    names: list[str] = []
    for f in sorted(d.glob(CANCEL_GLOB)):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue  # Drive may still be writing it: read it at the next look
        pdfs = data.get("pdfs") if isinstance(data, dict) else None
        for name in pdfs if isinstance(pdfs, list) else []:
            if not isinstance(name, str) or not name or "/" in name or "\\" in name:
                continue
            names.append(name)
            req = d / f"convert__{Path(name).stem}.json"
            if req.is_file():
                try:
                    req.unlink()
                    filelog.removed(req, "cancelled from the app")
                except OSError as e:
                    print(f"couldn't remove {req.name}: {e}", flush=True)
        try:
            f.unlink()
            filelog.removed(f, "the cancel request was read")
        except OSError:
            pass
    return names
