"""Import rework (PDF review, cleaned copies, Prioritize, source labels, live view): the PC side.

- where each MusicXML came from (source_of / the index's made_by and engine)
- Start fresh deleting only Lento's own conversions, after backing them up
- what PDF review, the split check and the cleaned copy put in library.json
- the order conversions go in when the app's Prioritize is pressed
- which PDFs get a cleaned copy, and the live view's state file
"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

from lento_library import clean_scans, live, reset
from lento_library.cli import next_folder, prioritized_new, without_cleanup
from lento_library.library import IMPORT_SUFFIX, REQUESTS, SOURCE_SUFFIX, Library, add_import, source_of, write_source
from test_library import make_library

PID = "bach_cello-suite-1-prelude_bwv1007"


def score(software: str = "") -> str:
    tag = f"<identification><encoding><software>{software}</software></encoding></identification>" if software else ""
    return (f'<?xml version="1.0"?><score-partwise version="4.0">{tag}<part-list><score-part id="P1"/></part-list>'
            '<part id="P1"><measure number="1"/></part></score-partwise>')


def folder(tmp_path: Path) -> Path:
    make_library(tmp_path)
    return tmp_path / "pieces" / PID


# ---- where a MusicXML came from ----


def test_source_record_says_for_certain(tmp_path: Path) -> None:
    xml = tmp_path / "a.musicxml"
    write_source(xml, "lento", "legato")
    assert json.loads((tmp_path / f"a{SOURCE_SUFFIX}").read_text())["engine"] == "legato"
    assert source_of(tmp_path / f"a{SOURCE_SUFFIX}", "homr", False, tmp_path / "none", True) == ("lento", "legato")
    write_source(xml, "flat")
    assert source_of(tmp_path / f"a{SOURCE_SUFFIX}", "", False, tmp_path / "none", True) == ("flat", "")


def test_without_a_record_the_software_tag_decides(tmp_path: Path) -> None:
    none = tmp_path / "none"
    assert source_of(none, "homr", False, none, True) == ("lento", "homr")
    assert source_of(none, "Audiveris 5.3", False, none, True) == ("lento", "audiveris")
    assert source_of(none, "Soundslice", False, none, True) == ("soundslice", "")
    assert source_of(none, "MuseScore 3.6.2", False, none, True) == ("added", "")  # a download, not converted here
    assert source_of(none, "homr", True, none, True) == ("musescore", "")  # exported from the .mscz beside it


def test_index_shows_who_made_each_score(tmp_path: Path) -> None:
    f = folder(tmp_path)
    (f / f"{PID}__barenreiter.musicxml").write_text(score("homr"))
    data = Library(tmp_path).index()
    bach = next(p for p in data["pieces"] if p["id"] == PID)
    assert bach["files"][0]["made_by"] == "lento" and bach["files"][0]["engine"] == "homr"


def test_hand_added_musicxml_is_approved_without_a_verdict(tmp_path: Path) -> None:
    f = folder(tmp_path)
    hand = f"{PID}__barenreiter"  # make_library's MusicXML beside the PDF: no record, no engine stamp
    (f / f"{PID}__solo.musicxml").write_text(score("MuseScore 3.6.2"))  # a download with no PDF beside it
    (f / f"{PID}__homr.pdf").write_bytes(b"%PDF")
    (f / f"{PID}__homr.musicxml").write_text(score("homr"))  # converted here: still waits for Review
    (f / f"{PID}__graded.pdf").write_bytes(b"%PDF")
    (f / f"{PID}__graded.musicxml").write_text(score())
    (f / f"{PID}__graded.quality.json").write_text(json.dumps({"level": "review"}))  # the converter checked it
    files = {x["name"]: x for x in next(p for p in Library(tmp_path).index()["pieces"] if p["id"] == PID)["files"]}
    assert files[f"{hand}.pdf"]["review"] == "approved"
    assert files[f"{PID}__solo.musicxml"]["made_by"] == "added" and files[f"{PID}__solo.musicxml"]["review"] == "approved"
    assert "review" not in files[f"{PID}__homr.pdf"]
    assert "review" not in files[f"{PID}__graded.pdf"]
    # a Reject saved in the app still wins
    (f / f"{hand}.review.json").write_text(json.dumps({"status": "rejected"}))
    files = {x["name"]: x for x in next(p for p in Library(tmp_path).index()["pieces"] if p["id"] == PID)["files"]}
    assert files[f"{hand}.pdf"]["review"] == "rejected"
    assert not (f / f"{PID}__solo.review.json").exists()  # nothing written beside the score


# ---- Start fresh deletes only Lento's own conversions ----


def test_start_fresh_deletes_lentos_musicxml_and_keeps_the_rest(tmp_path: Path) -> None:
    f = folder(tmp_path)
    lib = Library(tmp_path)
    made = {}
    for stem, soft in [("homr", "homr"), ("flat", ""), ("musescore", ""), ("hand", ""), ("legato", ""), ("soundslice", "Soundslice")]:
        name = f"{PID}__{stem}"
        (f / f"{name}.pdf").write_bytes(b"%PDF")
        (f / f"{name}.musicxml").write_text(score(soft))
        made[stem] = f / f"{name}.musicxml"
    write_source(made["flat"], "flat")
    write_source(made["legato"], "lento", "legato")
    (f / f"{PID}__musescore.mscz").write_bytes(b"PK")
    (f / f"{PID}__legato.quality.json").write_text("{}")
    (tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__solo.musicxml").write_text(score("homr"))  # no PDF beside it

    assert sorted(p.name for p in reset.lento_scores(lib)) == [f"{PID}__homr.musicxml", f"{PID}__legato.musicxml"]
    res = reset.start_fresh(lib, verdicts=False, locks=False, musicxml=True)
    assert res["ok"] and res["musicxml"] == 2
    assert not made["homr"].exists() and not made["legato"].exists()
    assert not (f / f"{PID}__legato.quality.json").exists() and not (f / f"{PID}__legato{SOURCE_SUFFIX}").exists()
    for kept in ("flat", "musescore", "hand", "soundslice"):
        assert made[kept].exists(), kept
    assert (f / f"{PID}__homr.pdf").exists()  # the PDF stays, to convert again
    assert (tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__solo.musicxml").exists()
    with zipfile.ZipFile(lib.root / res["backup"]) as z:
        names = z.namelist()
    assert f"pieces/{PID}/{PID}__homr.musicxml" in names and f"pieces/{PID}/{PID}__legato{SOURCE_SUFFIX}" in names
    reset.restore(lib, lib.root / res["backup"])
    assert made["homr"].exists() and made["legato"].exists()


def test_start_fresh_without_musicxml_deletes_none(tmp_path: Path) -> None:
    f = folder(tmp_path)
    (f / f"{PID}__barenreiter.musicxml").write_text(score("homr"))
    (f / f"{PID}__barenreiter{IMPORT_SUFFIX}").write_text(json.dumps({"status": "approved"}))
    res = reset.start_fresh(Library(tmp_path))
    assert res["musicxml"] == 0 and res["verdicts"] == 1
    assert (f / f"{PID}__barenreiter.musicxml").exists()
    assert not (f / f"{PID}__barenreiter{IMPORT_SUFFIX}").exists()  # PDF review approvals are cleared too


def test_app_request_asks_for_musicxml(tmp_path: Path) -> None:
    f = folder(tmp_path)
    (f / f"{PID}__barenreiter.musicxml").write_text(score("homr"))
    (tmp_path / REQUESTS).mkdir()
    (tmp_path / REQUESTS / "reset__1.json").write_text(json.dumps({"id": "1", "step": "start-fresh", "verdicts": True, "locks": True, "musicxml": True}))
    [answer] = reset.handle_requests(Library(tmp_path))
    assert answer["ok"] and answer["musicxml"] == 1
    assert not (f / f"{PID}__barenreiter.musicxml").exists()


# ---- what Import shows in library.json ----


def test_add_import_fields(tmp_path: Path) -> None:
    verdict = tmp_path / f"x{IMPORT_SUFFIX}"
    verdict.write_text(json.dumps({"status": "approved", "use": "original"}))
    e: dict = {}
    add_import(e, verdict, {"pieces": 3}, {"file": "_cleaned/x/x.pdf", "note": "straightened 2 pages"})
    assert e == {"pdf_review": "approved", "pdf_use": "original", "split_checked": True, "split_pieces": 3, "cleaned": "straightened 2 pages"}
    e = {}
    verdict.write_text(json.dumps({"status": "withdrawn"}))
    add_import(e, verdict, {"error": "unreadable"}, {"checked": "2026-12-12", "skipped": "good enough"})
    assert e == {"cleaned": ""}  # looked at, nothing to clean; not approved, split check failed


def test_index_reads_the_approval_and_checks(tmp_path: Path) -> None:
    f = folder(tmp_path)
    pdf = f"{PID}__barenreiter.pdf"
    (f / f"{PID}__barenreiter.musicxml").unlink()
    (f / f"{PID}__barenreiter{IMPORT_SUFFIX}").write_text(json.dumps({"status": "approved", "use": "cleaned"}))
    (tmp_path / REQUESTS).mkdir()
    (tmp_path / REQUESTS / "_split_scan.json").write_text(json.dumps({"files": {f"{PID}/{pdf}": {"pieces": 1}}}))
    data = Library(tmp_path).index()
    entry = next(p for p in data["pieces"] if p["id"] == PID)["files"][0]
    assert entry["pdf_review"] == "approved" and entry["pdf_use"] == "cleaned" and entry["split_checked"] is True
    assert "split_pieces" not in entry


def test_index_shows_the_crop_note_until_it_is_cleared(tmp_path: Path) -> None:
    f = folder(tmp_path)
    note = f / f"{PID}__barenreiter.crop.json"
    note.write_text(json.dumps({"status": "set", "pages": 6, "keep": [{"start": 2, "startY": 0.4, "end": 3, "endY": 1}]}))
    entry = next(p for p in Library(tmp_path).index()["pieces"] if p["id"] == PID)["files"][0]
    assert entry["crop"] == "pages 2-3 of 6 (part of page 2)"
    note.write_text(json.dumps({"status": "cleared"}))
    entry = next(p for p in Library(tmp_path).index()["pieces"] if p["id"] == PID)["files"][0]
    assert "crop" not in entry


# ---- Prioritize ----


def request(tmp_path: Path, stem: str, priority: str = "") -> None:
    d = tmp_path / REQUESTS
    d.mkdir(exist_ok=True)
    (d / f"convert__{stem}.json").write_text(json.dumps({"requested": "2026-12-12T10:00:00Z", **({"priority": priority} if priority else {})}))


def test_the_latest_prioritized_folder_goes_next(tmp_path: Path) -> None:
    make_library(tmp_path)
    lib = Library(tmp_path)
    a = tmp_path / "pieces" / PID / f"{PID}__barenreiter.pdf"
    swan = tmp_path / "pieces" / "saint-saens_the-swan"
    b = swan / "saint-saens_the-swan__score.pdf"
    b.write_bytes(b"%PDF")
    assert next_folder(lib, [a, b]) == a.parent  # nothing prioritized: in order
    request(tmp_path, a.stem, "2026-12-12T10:01:00Z")
    request(tmp_path, b.stem, "2026-12-12T10:02:00Z")
    assert next_folder(lib, [a, b]) == swan  # pressed last, goes first


def test_prioritized_requests_join_a_running_batch(tmp_path: Path) -> None:
    make_library(tmp_path)
    lib = Library(tmp_path)
    b = tmp_path / "pieces" / "saint-saens_the-swan" / "saint-saens_the-swan__score.pdf"
    b.write_bytes(b"%PDF")
    request(tmp_path, b.stem)
    assert prioritized_new(lib, set()) == []  # queued, not prioritized: waits for the next batch
    request(tmp_path, b.stem, "2026-12-12T10:02:00Z")
    assert prioritized_new(lib, set()) == [b]
    assert prioritized_new(lib, {b.name}) == []  # already in the batch


def test_without_cleanup_turns_it_off() -> None:
    assert without_cleanup(["--engine", "homr", "--cleanup", "auto", "--x"]) == ["--engine", "homr", "--x", "--cleanup", "off"]
    assert without_cleanup([]) == ["--cleanup", "off"]


def test_batch_reorder_keeps_started_ones_first(tmp_path: Path) -> None:
    from lento_library.watch import Batch, Status

    make_library(tmp_path)
    lib = Library(tmp_path)
    pdfs = [tmp_path / f"{n}.pdf" for n in "abc"]
    batch = Batch(Status(lib, 10), pdfs, lib)
    batch.reorder(["c.pdf", "b.pdf"])
    assert batch.order == ["a.pdf", "c.pdf", "b.pdf"]


# ---- cleaned copies ----


def test_only_unconverted_unapproved_check_or_poor_scans_are_cleaned(tmp_path: Path) -> None:
    f = folder(tmp_path)
    lib = Library(tmp_path)
    names = {}
    for stem in ("poor", "good", "approved", "converted"):
        p = f / f"{PID}__{stem}.pdf"
        p.write_bytes(b"%PDF")
        names[stem] = p
    (f / f"{PID}__converted.musicxml").write_text(score())
    (f / f"{PID}__approved{IMPORT_SUFFIX}").write_text(json.dumps({"status": "approved"}))
    grades = {clean_scans.key(p): {"grade": "good" if s == "good" else "poor"} for s, p in names.items()}
    data = clean_scans.read_results(lib)
    assert clean_scans.to_clean(lib, data, grades) == [names["poor"]]
    st = names["poor"].stat()
    data["files"][clean_scans.key(names["poor"])] = {"size": st.st_size, "mtime": int(st.st_mtime), "checked": "x"}
    assert clean_scans.to_clean(lib, data, grades) == []  # looked at already, unchanged since


# ---- live view ----


def test_live_state_names_the_pdf_and_its_bars(tmp_path: Path) -> None:
    make_library(tmp_path)
    lib = Library(tmp_path)
    pdf = tmp_path / "pieces" / PID / f"{PID}__barenreiter.pdf"
    live.start(lib, pdf)
    state = json.loads((tmp_path / REQUESTS / live.STATE).read_text())
    assert state["pdf"] == pdf.name and state["bars"] == ""
    live.bars_path(lib).parent.mkdir(parents=True, exist_ok=True)
    live.bars_path(lib).write_text(score())
    live.write_state(lib, {"pdf": pdf.name, "page": 2, "pages": 4})
    state = json.loads((tmp_path / REQUESTS / live.STATE).read_text())
    assert state["page"] == 2 and state["bars"] == f"{REQUESTS}/_live/bars.musicxml"
    live.start(lib, pdf)  # the next PDF: no bars from the last one
    assert not live.bars_path(lib).exists()
    live.clear(lib)
    assert json.loads((tmp_path / REQUESTS / live.STATE).read_text())["pdf"] == ""
