"""Settings › Batch import data (lento_library.batch_details), against the fake IMSLP of test_check_details: no network."""

from __future__ import annotations

import json
from pathlib import Path

from lento_library import batch_details as bd
from lento_library import check_details as cd
from lento_library import watch
from lento_library.library import Library

from test_check_details import BEETHOVEN, Fake, make_lib, sites

FULL = {"composer": "David Popper", "title": "Hungarian Rhapsody", "year": "1894", "genre": "Romantic", "instrumentation": "cello, piano"}
PAGES = {"Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)": BEETHOVEN, "Hungarian Rhapsody, Op.68 (Popper, David)": ""}


def ask(lib: Library, step: str, **more) -> list[str]:
    (lib.root / "requests").mkdir(exist_ok=True)
    (lib.root / "requests" / f"{bd.REQ_PREFIX}{step}.json").write_text(json.dumps({"id": step, "step": step, **more}))
    done = bd.handle_requests(lib)
    assert not bd.requests(lib)  # each request is deleted once done
    return done


def progress(lib: Library) -> dict:
    return json.loads((lib.root / "requests" / bd.PROGRESS).read_text(encoding="utf-8"))


def library(tmp_path: Path) -> Library:
    return make_lib(tmp_path, {
        "beethoven_cello-sonata-3": {"composer": "Beethoven", "title": "Cello Sonata 3", "locked": "yes"},  # locked and missing: in
        "popper_hungarian-rhapsody": FULL,  # has every detail: only in "all"
        "exercises_scales": {},  # never looked up
    })


def test_missing_details_picks_pieces_lacking_any_needed_field(tmp_path: Path) -> None:
    lib = library(tmp_path)
    assert bd.pieces_for(lib, "missing") == ["beethoven_cello-sonata-3"]
    assert bd.pieces_for(lib, "all") == ["beethoven_cello-sonata-3", "popper_hungarian-rhapsody"]


def test_a_batch_only_suggests_and_resumes(tmp_path: Path) -> None:
    lib = library(tmp_path)
    catalog = (lib.root / "catalog.csv").read_bytes()
    assert ask(lib, "start", which="all") == ["start: 2 piece(s)"]
    assert bd.wanted(lib)
    p = progress(lib)
    assert (p["state"], p["total"], p["done"], p["left"]) == ("running", 2, 0, 2)

    fake = Fake(PAGES)
    n = bd.run(lib, sites(fake), budget_s=0)  # one piece always finishes
    assert (n["looked"], n["left"]) == (1, 1)
    assert progress(lib)["done"] == 1
    n = bd.run(lib, sites(fake))
    assert (n["looked"], n["left"]) == (1, 0)
    data = bd.read_state(lib)
    assert data["state"] == "done" and data["finished"]
    assert data["results"]["beethoven_cello-sonata-3"]["found"]["title"] == "Cello Sonata No.3 in A major, Op.69"
    p = progress(lib)
    assert (p["state"], p["done"], p["found"], p["left"]) == ("done", 2, 2, 0)
    assert (lib.root / "catalog.csv").read_bytes() == catalog  # nothing written: Daniel takes it in Settings
    assert not bd.wanted(lib)
    calls = len(fake.calls)
    assert bd.run(lib, sites(fake))["looked"] == 0 and len(fake.calls) == calls  # done: nothing asked online


def test_pieces_the_background_check_has_seen_are_not_asked_again(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"popper_hungarian-rhapsody": {}})
    fake = Fake(PAGES)
    cd.check(lib, sites(fake))
    calls = len(fake.calls)
    ask(lib, "start")
    n = bd.run(lib, sites(fake))
    assert (n["looked"], n["reused"], n["found"]) == (0, 1, 1)
    assert len(fake.calls) == calls
    assert bd.read_state(lib)["results"]["popper_hungarian-rhapsody"]["found"]["title"] == "Hungarian Rhapsody, Op.68"


def test_stop_resume_and_clear(tmp_path: Path) -> None:
    lib = library(tmp_path)
    ask(lib, "start", which="all")
    ask(lib, "stop")
    assert progress(lib)["state"] == "stopped" and not bd.wanted(lib)
    assert bd.run(lib, sites(Fake(PAGES)))["looked"] == 0  # stopped: nothing looked up
    ask(lib, "resume")
    assert bd.wanted(lib)
    ask(lib, "clear")
    assert progress(lib)["state"] == "none" and bd.read_state(lib)["results"] == {}


def test_offline_keeps_the_piece_for_later(tmp_path: Path) -> None:
    lib = library(tmp_path)
    ask(lib, "start")

    def down(url: str) -> dict:
        raise OSError("no connection")

    n = bd.run(lib, cd.Sites(fetch=down, pause=0))
    assert (n["failed"], n["left"]) == (1, 1)
    assert "Couldn't reach IMSLP" in progress(lib)["message"]
    assert bd.wanted(lib)  # still running: tried again on the next look


def test_nothing_to_look_up_finishes_at_once(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"popper_hungarian-rhapsody": FULL})
    ask(lib, "start")
    p = progress(lib)
    assert (p["state"], p["total"]) == ("done", 0) and p["message"]


def test_the_watcher_runs_a_batch_with_its_own_lookup(tmp_path: Path, monkeypatch) -> None:
    lib = library(tmp_path)
    ask(lib, "start")
    monkeypatch.setattr(watch, "_sites", sites(Fake(PAGES)))
    assert watch.batch_lookup(lib) is False  # the one piece is done
    assert bd.read_state(lib)["state"] == "done"
