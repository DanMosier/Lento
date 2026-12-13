"""Flat's OMR service (https://flat.io/developers/docs/api/omr/), the paid engine: the PDF is uploaded to Flat,
read by their own model on their servers, and the MusicXML downloaded back. Each page costs one Flat credit (packs of
30 pages for $9.99 up to 3,000 for $300), so it is meant as a rescue engine for scores homr reads badly, or for the
app's "Send to Flat" button, not as the first choice for everything.

It needs a Flat personal access token with the "omr" scope (flat.io > Account > Developers). The converter takes it
from FLAT_API_TOKEN; lento-library's watcher sets that from lento-secrets.json in the library folder, which the app's
Settings writes. The job is made with output "musicxml", so nothing is added to the Flat library, and it is deleted
from Flat as soon as the MusicXML is down.

    POST /omr/jobs {output: "musicxml", autoStart: true, files: [{file: <base64>, filename}]}  -> 202 job
    GET  /omr/jobs/{id}?wait=25   until status done | error | canceled ("awaitingInput": accept what it found)
    GET  /omr/jobs/{id}/exports/musicxml
    DELETE /omr/jobs/{id}

Running out of credits never leaves a PDF waiting: GET /omr/capabilities (free) says how many credits are left, so a PDF
that needs more is stopped before it is uploaded, and a 402 (or a job that fails or never starts for want of credits)
raises FlatOutOfCredits at once, with OUT_OF_CREDITS in its message. The converter then skips Flat for the rest of its
run, and lento-library's watcher skips it until credits are bought (lento_library/flat_state.py).
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from .homr_runner import EngineAvailability, OMRConfig, check_output, name_parts, write_report
from .quality import QualityReport, check_score
from .rests import expand_multirests

API = "https://api.flat.io/v2"
TOKEN_ENV = "FLAT_API_TOKEN"
INSTALL_HINT = "Make a Flat personal access token with the omr scope (flat.io > Account > Developers) and paste it into Lento's Settings."
MAX_BYTES = 100 * 1024 * 1024  # Flat's limit per file
TIMEOUT_BASE_SEC = 300
TIMEOUT_PER_PAGE_SEC = 90
DRAFT_POLLS = 3  # looks at a job that still hasn't started (status "draft") before giving up on it
BUY_URL = "flat.io/settings/ai-credits"
# the words lento_library/flat_state.py looks for in the converter's output: keep the two the same
OUT_OF_CREDITS = "Flat is out of credits"
_CREDIT_WORDS = re.compile(r"credit|quota|insufficient|payment|billing|balance|not included in (your|the) plan", re.I)


def token(config: OMRConfig | None = None) -> str:
    return ((config.flat_token if config else "") or os.environ.get(TOKEN_ENV, "")).strip()


class FlatError(RuntimeError):
    pass


class FlatOutOfCredits(FlatError):
    """Flat can't charge for the job: no credits left, over quota, or OMR isn't in the plan. Not worth retrying."""


def out_of_credits(detail: str = "") -> FlatOutOfCredits:
    return FlatOutOfCredits(f"{OUT_OF_CREDITS}{f' ({detail})' if detail else ''}: buy a page pack at {BUY_URL}, then "
                            "press Try Flat again in Lento's Settings")


def is_credit_problem(text: str) -> bool:
    return bool(_CREDIT_WORDS.search(text or ""))


def _session():
    import requests

    return requests.Session()


def _explain(resp) -> str:
    try:
        body = resp.json()
        code = body.get("code") or body.get("error") or ""
        msg = body.get("message") or ""
    except Exception:
        code, msg = "", (resp.text or "")[:200]
    if resp.status_code == 401:
        return "Flat refused the token (check it in Settings)"
    if resp.status_code == 402:
        return str(out_of_credits(msg if msg and not msg.lower().startswith("payment required") else ""))
    if resp.status_code == 403:
        return "the Flat token lacks the omr scope"
    return f"Flat said {resp.status_code}{f' {code}' if code else ''}{f': {msg}' if msg else ''}"


def _fail(resp) -> FlatError:
    """The error for a refused request: FlatOutOfCredits for a 402 or anything that talks about credits or quota."""
    why = _explain(resp)
    if resp.status_code == 402 or (resp.status_code != 401 and is_credit_problem(why)):
        return FlatOutOfCredits(why) if why.startswith(OUT_OF_CREDITS) else out_of_credits(why)
    return FlatError(why)


def credits_left(s: Any, headers: dict) -> tuple[int, int] | None:
    """(credits left, credits per page) from GET /omr/capabilities, which costs nothing; None if Flat doesn't say."""
    try:
        r = s.get(f"{API}/omr/capabilities", headers=headers, timeout=20)
        if r.status_code != 200:
            return None
        caps = r.json()
        left = caps.get("remainingCredits")
        per = caps.get("costPerPage") or 1
        if isinstance(left, (int, float)) and isinstance(per, (int, float)):
            return int(left), max(1, int(per))
    except Exception:
        pass
    return None


def job_error(job: dict) -> str:
    """Why a job ended in error, from Flat's errorCode/errorMessage (older fields as a fallback)."""
    res = job.get("result") if isinstance(job.get("result"), dict) else {}
    err = job.get("error")
    parts = [job.get("errorMessage") or res.get("errorMessage") or (err.get("message") if isinstance(err, dict) else err)
             or res.get("error"), job.get("errorCode") or res.get("errorCode")]
    text = " ".join(str(p) for p in parts if p)
    return text or str(job.get("status") or "unknown error")


def check_flat(config: OMRConfig | None = None) -> EngineAvailability:
    """Ready when a token is set. Doesn't call Flat (that is checked on the first upload), so it costs nothing."""
    if not token(config):
        return EngineAvailability("flat", False, "", "Flat: no API token set", INSTALL_HINT)
    return EngineAvailability("flat", True, API, "Ready, Flat's online OMR (1 credit a page)", INSTALL_HINT)


def run_flat(
    pdf_path: Path,
    target_musicxml: Path,
    config: OMRConfig,
    page_count: int = 1,
    session: Any | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> tuple[list[str], QualityReport]:
    """Read a PDF with Flat, write target_musicxml, and return the part names and a quality estimate."""
    tok = token(config)
    if not tok:
        raise FileNotFoundError("Flat: no API token set. " + INSTALL_HINT)
    data = pdf_path.read_bytes()
    if len(data) > MAX_BYTES:
        raise RuntimeError("Flat takes files up to 100 MB")
    s = session or _session()
    headers = {"Authorization": f"Bearer {tok}"}
    body = {
        "output": "musicxml",
        "autoStart": True,
        "locales": ["en"],
        "autoRotate": True,
        # the same PDF asked for twice (a retry after a dropped connection) is one job, charged once
        "idempotencyKey": "lento-" + hashlib.sha256(data).hexdigest()[:40],
        "files": [{"file": base64.b64encode(data).decode("ascii"), "filename": "score.pdf"}],
    }
    have = credits_left(s, headers)  # before uploading: a PDF that can't be paid for stops here, for free
    if have is not None and have[0] < have[1] * max(1, page_count):
        need = have[1] * max(1, page_count)
        raise out_of_credits(f"{have[0]} left, this PDF needs {need}" if have[0] else "")
    resp = s.post(f"{API}/omr/jobs", json=body, headers=headers, timeout=120)
    if resp.status_code not in (200, 201, 202):
        raise _fail(resp)
    job = resp.json()
    job_id = job.get("id")
    if not job_id:
        raise FlatError("Flat didn't say which job it started")
    deadline = time.monotonic() + TIMEOUT_BASE_SEC + TIMEOUT_PER_PAGE_SEC * max(1, page_count)
    drafts = 0
    try:
        while job.get("status") not in ("done", "error", "canceled"):
            if time.monotonic() > deadline:
                raise FlatError("Flat didn't finish in time")
            if job.get("status") == "draft":  # autoStart didn't start it: most likely nothing to pay with
                drafts += 1
                if drafts > DRAFT_POLLS:
                    have = credits_left(s, headers)
                    if have is not None and have[0] < have[1] * max(1, page_count):
                        raise out_of_credits("the job never started")
                    raise FlatError("Flat never started the job")
            if job.get("status") == "awaitingInput":  # a review step: keep what it found
                step = (job.get("currentStep") or "details")
                s.post(f"{API}/omr/jobs/{job_id}/steps/{step}", json={"step": step}, headers=headers, timeout=60)
            pct = (job.get("progress") or {}).get("percent")
            if pct is not None and config.on_page and page_count:
                config.on_page(pdf_path, max(1, min(page_count, round(pct / 100 * page_count))), page_count)
            r = s.get(f"{API}/omr/jobs/{job_id}", params={"wait": 25}, headers=headers, timeout=60)
            if r.status_code != 200:
                raise _fail(r)
            job = r.json()
            if job.get("status") not in ("done", "error", "canceled"):
                sleep(2)
        if job.get("status") != "done":
            err = job_error(job)
            if is_credit_problem(err):
                raise out_of_credits(err)
            raise FlatError(f"Flat couldn't read it: {err}")
        r = s.get(f"{API}/omr/jobs/{job_id}/exports/musicxml", headers=headers, timeout=120)
        if r.status_code != 200 or not r.content:
            raise _fail(r)
        xml = r.content
    finally:
        try:  # the score is ours, not Flat's: erase their copy now rather than in 30 days
            s.delete(f"{API}/omr/jobs/{job_id}", headers=headers, timeout=30)
        except Exception:
            pass

    with tempfile.TemporaryDirectory(prefix="flat_work_", ignore_cleanup_errors=True) as tmp:
        produced = Path(tmp) / "score.musicxml"
        if xml[:2] == b"PK":  # compressed MusicXML after all
            from .audiveris_runner import _unpack

            (Path(tmp) / "score.mxl").write_bytes(xml)
            _unpack(Path(tmp) / "score.mxl", produced)
        else:
            produced.write_bytes(xml)
        name_parts(produced, config.instrument, also_unnamed=True, source_name=pdf_path.stem)
        expand_multirests(produced)
        parts = check_output(produced, "Flat")
        report = check_score(produced, None, config.review_below)
        report.problems.append("read by Flat's online OMR")
        target_musicxml.parent.mkdir(parents=True, exist_ok=True)
        partial = target_musicxml.with_name(target_musicxml.name + ".part")
        try:
            shutil.copyfile(produced, partial)
            os.replace(partial, target_musicxml)
        finally:
            partial.unlink(missing_ok=True)
        write_report(target_musicxml, report)
        return parts, report
