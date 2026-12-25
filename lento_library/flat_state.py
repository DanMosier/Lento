"""Flat out of credits: the watcher's memory of it, so a queue never waits on Flat that can't pay.

When the converter says Flat is out of credits (a "flat: out of credits: ..." line, or a failure that starts with
OUT_OF_CREDITS), the watcher writes requests/_flat.json and from then on:

- leaves Flat out of the engine order (the next engine reads instead; with Flat alone the PDF fails at once, before
  anything is uploaded, as the converter asks Flat for the credit balance first),
- puts the flag in _status.json (`flat`), which the app shows in Settings > PDF conversion engines, on the Queue's
  Recent rows and in Review's Send to Flat,
- says so in the watcher log.

The flag is cleared when credits are back (Flat's free GET /omr/capabilities, asked at most every RECHECK_S seconds
while flagged), when the token in lento-secrets.json changes, when the app's Try Flat again is pressed (a
requests/flat_retry__<id>.json), or when a PDF is sent to Flat from Review, which counts as trying again.

Kept free of the converter's code (the library never imports it): OUT_OF_CREDITS must match
lento_convertpdf/flat_runner.py's, which a test checks.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import re
import time
from pathlib import Path

from lento_library import filelog
from lento_library.library import REQUESTS, Library

FILE = "_flat.json"
RETRY_PREFIX = "flat_retry__"
OUT_OF_CREDITS = "Flat is out of credits"
API = "https://api.flat.io/v2"
RECHECK_S = 600.0  # while flagged, how often to ask Flat whether credits were bought
_LINE = re.compile(r"^flat: out of credits: (.*)$", re.I)

_checked = [0.0]  # when Flat was last asked for the balance (this run)


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def path(lib: Library) -> Path:
    return lib.data / REQUESTS / FILE


def token_of(lib: Library) -> str:
    from lento_library.cli import secret_env

    return secret_env(lib).get("FLAT_API_TOKEN", "")


def token_id(tok: str) -> str:
    """A short fingerprint of the token, so a new token can be noticed without keeping the token itself here."""
    return hashlib.sha256(tok.encode("utf-8")).hexdigest()[:12] if tok else ""


def read(lib: Library) -> dict:
    try:
        data = json.loads(path(lib).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(lib: Library, data: dict) -> None:
    p = path(lib)
    try:
        p.parent.mkdir(exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        tmp.replace(p)
        filelog.wrote(p, "Flat's credit state")
    except OSError as e:  # Drive holding the file: next time
        print(f"couldn't write {p.name}: {e}", flush=True)


def is_credit_line(text: str) -> str | None:
    """The reason, if a converter output line or failure says Flat is out of credits."""
    t = (text or "").strip()
    m = _LINE.match(t)
    if m:
        return m.group(1).strip()
    i = t.find(OUT_OF_CREDITS)
    return t[i:] if i >= 0 else None


def flag(lib: Library, pdf: str, message: str) -> bool:
    """Flat said it is out of credits while reading `pdf`. Returns True if this is news (not flagged already)."""
    old = read(lib)
    if old.get("out_of_credits"):
        return False
    _write(lib, {"out_of_credits": True, "since": _now(), "pdf": pdf, "message": message[:300],
                 "token": token_id(token_of(lib))})
    _checked[0] = time.monotonic()  # just found out: no point asking again straight away
    print(f"FLAT IS OUT OF CREDITS ({pdf}): {message[:200]}. Flat is skipped for the next conversions until credits "
          "are bought (flat.io/settings/ai-credits), the token changes, or Try Flat again is pressed in Settings.", flush=True)
    return True


def clear(lib: Library, why: str) -> None:
    old = read(lib)
    if not old.get("out_of_credits"):
        return
    _write(lib, {"out_of_credits": False, "cleared": _now(), "why": why, "last": {k: old.get(k) for k in ("since", "pdf", "message")}})
    print(f"Flat: using it again ({why})", flush=True)


def credits_left(tok: str, timeout: float = 10) -> int | None:
    """Flat's credit balance (GET /omr/capabilities costs nothing), or None if it can't be had (offline, old token)."""
    if not tok:
        return None
    import urllib.request

    req = urllib.request.Request(f"{API}/omr/capabilities", headers={"Authorization": f"Bearer {tok}", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - fixed https URL
            data = json.loads(r.read().decode("utf-8"))
    except Exception:  # noqa: BLE001 - offline or refused: can't tell
        return None
    left = data.get("remainingCredits") if isinstance(data, dict) else None
    return int(left) if isinstance(left, (int, float)) else None


def active(lib: Library, ask=credits_left, force_check: bool = False) -> bool:
    """Is Flat to be skipped? Clears the flag first when the token changed, or (at most every RECHECK_S, or now with
    force_check) when Flat says credits are back. Keeps the last balance seen in the file for the app."""
    data = read(lib)
    if not data.get("out_of_credits"):
        return False
    tok = token_of(lib)
    if not tok:
        return True  # no token: Flat can't run anyway; the flag stays for the app to explain
    if data.get("token") and data.get("token") != token_id(tok):
        clear(lib, "the Flat token was changed")
        return False
    if force_check or time.monotonic() - _checked[0] >= RECHECK_S:
        _checked[0] = time.monotonic()
        left = ask(tok)
        if left is not None:
            if left > 0:
                clear(lib, f"Flat has {left} credit{'s' if left != 1 else ''} again")
                return False
            if data.get("credits") != left or not data.get("checked"):
                data.update(credits=left, checked=_now())
                _write(lib, data)
    return True


def summary(lib: Library) -> dict | None:
    """What _status.json carries for the app: the flag while it's up, else nothing."""
    data = read(lib)
    if not data.get("out_of_credits"):
        return None
    return {k: data[k] for k in ("out_of_credits", "since", "pdf", "message", "credits", "checked") if k in data}


def retry_requests(lib: Library) -> list[Path]:
    d = lib.data / REQUESTS
    return sorted(d.glob(f"{RETRY_PREFIX}*.json")) if d.is_dir() else []


def handle_retries(lib: Library) -> bool:
    """Try Flat again, pressed in the app's Settings: clears the flag. Returns whether there was one."""
    found = retry_requests(lib)
    for p in found:
        try:
            p.unlink()
        except OSError:
            pass
    if found:
        if read(lib).get("out_of_credits"):
            clear(lib, "Try Flat again was pressed in Settings")
        else:
            print("Flat: Try Flat again pressed, but Flat wasn't flagged", flush=True)
    return bool(found)


def without_flat(args: list[str]) -> list[str]:
    """The converter options with Flat taken out of --engines. With Flat the only engine it stays (the converter
    then stops at once, asking Flat's free balance first), so a PDF is never read by an engine nobody chose."""
    out = list(args)
    if "--engines" in out:
        i = out.index("--engines") + 1
        if i < len(out):
            names = [e for e in out[i].split(",") if e]
            rest = [e for e in names if e != "flat"]
            if rest and rest != names:
                out[i] = ",".join(rest)
    return out
