"""Rejected MusicXML go to "Deleted (recoverable)" by themselves; the PDF, corrections/ and originals never move."""

from __future__ import annotations

import datetime
import json
from pathlib import Path

from lento_library import make_pdfs, originals, rejected
from lento_library.library import Library

PID = "bach-js_cello-suite-no-1"
STEM = f"{PID}__score"
LATER = datetime.datetime(2030, 1, 1, tzinfo=datetime.timezone.utc)  # well past every rejection's grace


def verdict(folder: Path, stem: str, status: str, at: str = "2026-12-01T00:00:00Z") -> None:
    (folder / f"{stem}.review.json").write_text(json.dumps({"status": status, "at": at}), encoding="utf-8")


def make(tmp_path: Path) -> tuple[Library, Path]:
    lib = Library(tmp_path)
    folder = lib.pieces / PID
    folder.mkdir(parents=True)
    for n in (f"{STEM}.pdf", f"{STEM}.musicxml", f"{STEM}.musicxml.orig", f"{STEM}.quality.json", f"{STEM}.source.json",
              f"{STEM}.import.json", f"{STEM}.crop.json"):
        (folder / n).write_text("x", encoding="utf-8")
    verdict(folder, STEM, "rejected")
    return lib, folder


def test_dry_run_lists_and_moves_nothing(tmp_path: Path) -> None:
    lib, folder = make(tmp_path)
    before = sorted(p.name for p in folder.iterdir())
    entries = rejected.write_plan(lib, LATER)
    assert [(e["musicxml"], e["action"], e["pdf_stays"]) for e in entries] == [(f"{STEM}.musicxml", "move", f"{STEM}.pdf")]
    assert sorted(entries[0]["files"]) == sorted([f"{STEM}.musicxml", f"{STEM}.musicxml.orig", f"{STEM}.quality.json",
                                                  f"{STEM}.review.json", f"{STEM}.source.json"])
    assert sorted(p.name for p in folder.iterdir()) == before
    assert (lib.root / "requests" / rejected.PLAN_CSV).is_file()


def test_apply_moves_only_the_musicxml_and_its_records(tmp_path: Path) -> None:
    lib, folder = make(tmp_path)
    res = rejected.apply(lib, LATER)
    assert res["ok"] and len(res["moved"]) == 5
    assert sorted(p.name for p in folder.iterdir()) == sorted([f"{STEM}.pdf", f"{STEM}.import.json", f"{STEM}.crop.json"])
    bin_ = lib.root / originals.DELETED / PID
    assert (bin_ / f"{STEM}.musicxml").is_file() and (bin_ / f"{STEM}.review.json").is_file()
    assert rejected.apply(lib, LATER)["moved"] == []  # nothing left to do


def test_a_pdf_made_from_the_rejected_musicxml_goes_and_comes_back_with_it(tmp_path: Path) -> None:
    lib, folder = make(tmp_path)
    make_pdfs.write_record(folder / f"{STEM}.pdf", folder / f"{STEM}.musicxml", "musescore")
    before = sorted(p.name for p in folder.iterdir())
    [e] = rejected.plan(lib, LATER)
    assert e["pdf_stays"] == "" and f"{STEM}.pdf" in e["files"] and "goes with it" in e["note"]
    assert rejected.apply(lib, LATER)["ok"] and not folder.exists()
    assert rejected.undo(lib)["ok"] and sorted(p.name for p in folder.iterdir()) == before


def test_approved_recent_musescore_and_waiting_ones_stay(tmp_path: Path) -> None:
    lib = Library(tmp_path)
    for pid, extra, status, at in (("a_ok", None, "approved", "2026-12-01T00:00:00Z"),
                                   ("b_new", None, "rejected", "2029-12-31T23:30:00Z"),
                                   ("c_ms", ".mscz", "rejected", "2026-12-01T00:00:00Z"),
                                   ("d_wait", None, "rejected", "2026-12-01T00:00:00Z")):
        f = lib.pieces / pid
        f.mkdir(parents=True)
        (f / f"{pid}__score.pdf").write_text("x")
        (f / f"{pid}__score.musicxml").write_text("x")
        if extra:
            (f / f"{pid}__score{extra}").write_text("x")
        verdict(f, f"{pid}__score", status, at)
    (lib.root / "requests").mkdir()
    (lib.root / "requests" / "convert__d_wait__score.json").write_text("{}")
    acts = {e["piece_id"]: e["action"] for e in rejected.plan(lib, LATER)}
    assert acts == {"b_new": "wait", "c_ms": "skip", "d_wait": "wait"}
    assert rejected.apply(lib, LATER)["moved"] == []


def test_never_looks_outside_pieces(tmp_path: Path) -> None:
    lib, _ = make(tmp_path)
    for top in ("corrections", originals.FOLDER, originals.DELETED):
        f = lib.root / top / "other"
        f.mkdir(parents=True)
        (f / "other__score.musicxml").write_text("x")
        verdict(f, "other__score", "rejected")
    rejected.apply(lib, LATER)
    for top in ("corrections", originals.FOLDER):
        assert (lib.root / top / "other" / "other__score.musicxml").is_file()


def test_undo_puts_back_and_it_stays_until_rejected_again(tmp_path: Path) -> None:
    lib, folder = make(tmp_path)
    rejected.apply(lib, LATER)
    res = rejected.undo(lib)
    assert res["ok"] and (folder / f"{STEM}.musicxml").is_file() and (folder / f"{STEM}.review.json").is_file()
    assert rejected.apply(lib, LATER)["moved"] == []  # left alone after the undo
    verdict(folder, STEM, "rejected", "2026-12-10T00:00:00Z")  # rejected again
    assert len(rejected.apply(lib, LATER)["moved"]) == 5


def test_library_edit_delete_musicxml_takes_its_verdict_too(tmp_path: Path) -> None:
    lib, folder = make(tmp_path)
    res = originals.move(lib, PID, f"{STEM}.musicxml", originals.DELETED)
    assert res["ok"] and not (folder / f"{STEM}.review.json").exists() and (folder / f"{STEM}.pdf").is_file()
