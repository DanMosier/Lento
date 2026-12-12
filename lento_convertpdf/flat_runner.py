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
"""

from __future__ import annotations

import base64
import hashlib
import os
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


def token(config: OMRConfig | None = None) -> str:
    return ((config.flat_token if config else "") or os.environ.get(TOKEN_ENV, "")).strip()


class FlatError(RuntimeError):
    pass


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
        return "out of Flat credits (buy a page pack at flat.io)"
    if resp.status_code == 403:
        return "the Flat token lacks the omr scope"
    return f"Flat said {resp.status_code}{f' {code}' if code else ''}{f': {msg}' if msg else ''}"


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
    resp = s.post(f"{API}/omr/jobs", json=body, headers=headers, timeout=120)
    if resp.status_code not in (200, 201, 202):
        raise FlatError(_explain(resp))
    job = resp.json()
    job_id = job.get("id")
    if not job_id:
        raise FlatError("Flat didn't say which job it started")
    deadline = time.monotonic() + TIMEOUT_BASE_SEC + TIMEOUT_PER_PAGE_SEC * max(1, page_count)
    try:
        while job.get("status") not in ("done", "error", "canceled"):
            if time.monotonic() > deadline:
                raise FlatError("Flat didn't finish in time")
            if job.get("status") == "awaitingInput":  # a review step: keep what it found
                step = (job.get("currentStep") or "details")
                s.post(f"{API}/omr/jobs/{job_id}/steps/{step}", json={"step": step}, headers=headers, timeout=60)
            pct = (job.get("progress") or {}).get("percent")
            if pct is not None and config.on_page and page_count:
                config.on_page(pdf_path, max(1, min(page_count, round(pct / 100 * page_count))), page_count)
            r = s.get(f"{API}/omr/jobs/{job_id}", params={"wait": 25}, headers=headers, timeout=60)
            if r.status_code != 200:
                raise FlatError(_explain(r))
            job = r.json()
            if job.get("status") not in ("done", "error", "canceled"):
                sleep(2)
        if job.get("status") != "done":
            err = (job.get("result") or {}).get("error") or job.get("error") or job.get("status")
            raise FlatError(f"Flat couldn't read it: {err}")
        r = s.get(f"{API}/omr/jobs/{job_id}/exports/musicxml", headers=headers, timeout=120)
        if r.status_code != 200 or not r.content:
            raise FlatError(_explain(r))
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
