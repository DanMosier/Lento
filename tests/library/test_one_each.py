"""One PDF and one MusicXML per piece (lento_library/one_each.py): filing a split book gives each piece its own folder,
and the clean-up splits pieces that hold several scores, keeps them in a work, and can be undone."""

from __future__ import annotations

import csv
import json
import time
from pathlib import Path

from lento_library import one_each
from lento_library import organize as org
from lento_library.library import COLUMNS, REQUESTS, Library

BOOK = "sevcik_changes-of-position-op"
DUO = "Debussy, Claude - Reverie No. 1"
SPLIT = "inbox/Sevcik - Changes of Position (split)"


def touch(p: Path, text: str = "x") -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")


def make(tmp_path: Path) -> Library:
    """A split book of 12 pieces under one id, a duo with two parts and a normal piece."""
    lib = Library(tmp_path)
    rows, log = [], []
    for n in range(1, 13):
        name = f"{BOOK}__score{'' if n == 1 else f'-{n}'}"
        touch(lib.pieces / BOOK / f"{name}.pdf", f"piece {n}")
        src = f"{SPLIT}/{n:02d} - Sevcik - Changes of Position - Piece {n}.pdf"
        rows.append({"piece_id": BOOK, "file": f"{name}.pdf", "title": f"Changes of Position, Piece {n}", "composer": "Sevcik", "source": src})
        log.append({"batch": SPLIT, "source": src, "dest": f"pieces/{BOOK}/{name}.pdf", "moved": "yes"})
    for part in ("cello", "piano"):
        for ext in ("pdf", "musicxml", "quality.json", "musicxml.orig"):
            touch(lib.pieces / DUO / f"{DUO} [{part}].{ext}", "{}" if ext == "quality.json" else f"<{part}/>")
        rows.append({"piece_id": DUO, "file": f"{DUO} [{part}].pdf", "variant": part, "title": "Reverie No. 1", "composer": "Debussy, Claude",
                     **({"level": "4"} if part == "cello" else {})})
    touch(lib.pieces / "bach_air" / "bach_air__score.pdf")
    touch(lib.pieces / "bach_air" / "bach_air__score.musicxml")
    lib.write_catalog([{**{c: "" for c in COLUMNS}, **r} for r in rows])
    org.write_csv(lib.root / org.LOG, org.LOG_COLUMNS, log)
    touch(lib.root / "lento-works.json", json.dumps({"format": "lento-works", "version": 1, "works": {
        "w1": {"id": "w1", "title": "Changes of Position", "movements": [f"inbox:{r['source']}" for r in log], "created": 1, "updated": 1}}}))
    touch(lib.root / "lento-lists.json", json.dumps({"setlists": {"s": {"id": "s", "name": "Recital", "pieces": [DUO], "created": 1, "updated": 1}}}))
    touch(lib.root / REQUESTS / "_scan_check.json", json.dumps({"files": {f"{DUO}/{DUO} [piano].pdf": {"grade": "good"},
                                                                         f"{DUO}/{DUO} [cello].pdf": {"grade": "ok"}}}))
    touch(lib.root / REQUESTS / f"failed__{DUO} [piano] (1).json", json.dumps({"pdf": f"pieces/{DUO}/{DUO} [piano].pdf"}))
    touch(lib.root / "lento-split.json", json.dumps({"entries": {f"{BOOK}/{BOOK}__score-2.pdf": {"piece": BOOK, "pdf": f"{BOOK}__score-2.pdf"}}}))
    return lib


def snapshot(lib: Library) -> dict[str, object]:
    out: dict[str, object] = {}
    for p in lib.root.rglob("*"):
        rel = p.relative_to(lib.root).as_posix()
        if p.is_file() and "backups" not in rel and p.name not in ("library.json", one_each.STATE, one_each.PLAN_CSV, "lento-works.json",
                                                                   "_sizes.json", "_discovered.json"):
            out[rel] = json.loads(p.read_text()) if p.suffix == ".json" else p.read_bytes()
    return out


def works(lib: Library) -> dict:
    return json.loads((lib.root / "lento-works.json").read_text(encoding="utf-8"))["works"]


def test_plan_moves_nothing_and_lists_every_score(tmp_path: Path) -> None:
    lib = make(tmp_path)
    before = snapshot(lib)
    assert "2 piece(s) hold more than one score, 12 score(s)" in one_each.write_plan(lib)["message"]
    assert snapshot(lib) == before
    with (lib.root / REQUESTS / one_each.PLAN_CSV).open(newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 14 and [r["what happens"] for r in rows].count("stays") == 2
    assert {(r["work"], r["work is"]) for r in rows} == {("Changes of Position", "there already"), ("Reverie No. 1", "new")}


def test_apply_gives_each_score_its_own_piece_in_a_work(tmp_path: Path) -> None:
    lib = make(tmp_path)
    one_each.write_plan(lib)
    res = one_each.apply(lib)
    assert res["ok"], res
    pieces = {p["id"]: p for p in lib.index()["pieces"]}
    assert len(pieces) == 15 and all(len(p["files"]) == 1 for p in pieces.values())
    # the waiting work holds the book's pieces, in the book's order; the first keeps the old id
    book = [BOOK] + [f"{BOOK}-piece-{n}" for n in range(2, 13)]
    assert works(lib)["w1"]["movements"] == book and works(lib)["w1"]["updated"] > 1
    assert (lib.pieces / book[11] / f"{book[11]}__score.pdf").read_text() == "piece 12"
    assert pieces[book[11]]["title"] == "Changes of Position, Piece 12"
    # the duo: a new work of its own, and never one that waits for other files
    piano = f"{DUO}, piano part"
    (duo,) = [w for k, w in works(lib).items() if k != "w1"]
    assert (duo["title"], duo["movements"]) == ("Reverie No. 1", [DUO, piano])
    assert [pieces[p]["title"] for p in (DUO, piano)] == ["Reverie No. 1, cello part", "Reverie No. 1, piano part"]
    assert pieces[piano]["level"] == "4"  # the piece showed it for both parts
    assert sorted(p.name for p in (lib.pieces / piano).iterdir()) == [f"{piano}.{e}" for e in ("musicxml", "musicxml.orig", "pdf", "quality.json")]
    # records follow the scores that moved, and only those
    assert json.loads((lib.root / REQUESTS / "_scan_check.json").read_text())["files"] == {
        f"{piano}/{piano}.pdf": {"grade": "good"}, f"{DUO}/{DUO} [cello].pdf": {"grade": "ok"}}
    failed = lib.root / REQUESTS / f"failed__{piano} (1).json"
    assert json.loads(failed.read_text())["pdf"] == f"pieces/{piano}/{piano}.pdf"
    two = book[1]
    assert json.loads((lib.root / "lento-split.json").read_text())["entries"] == {f"{two}/{two}__score.pdf": {"piece": two, "pdf": f"{two}__score.pdf"}}
    assert json.loads((lib.root / "lento-lists.json").read_text())["setlists"]["s"]["pieces"] == [DUO]
    assert not one_each.plan(lib)  # nothing left to do


def test_undo_puts_everything_back(tmp_path: Path) -> None:
    lib = make(tmp_path)
    before = snapshot(lib)
    waiting = works(lib)["w1"]["movements"]
    one_each.write_plan(lib)
    one_each.apply(lib)
    touch(lib.pieces / f"{BOOK}-piece-2" / f"{BOOK}-piece-2__score.musicxml", "<new/>")  # converted since
    assert one_each.undo(lib)["ok"]
    after = snapshot(lib)
    assert after.pop(f"pieces/{BOOK}/{BOOK}__score-2.musicxml") == b"<new/>"
    rows = [sorted(s.pop("catalog.csv").splitlines()) for s in (before, after)]
    assert rows[0] == rows[1] and after == before
    live = [w for w in works(lib).values() if not w.get("deleted")]
    assert [w["movements"] for w in live] == [waiting]
    assert one_each.undo(lib)["message"] == "nothing to undo"


def test_apply_leaves_a_piece_that_changed_since_the_plan(tmp_path: Path) -> None:
    lib = make(tmp_path)
    assert not one_each.apply(lib)["ok"]  # no plan yet
    one_each.write_plan(lib)
    touch(lib.pieces / BOOK / f"{BOOK}__score-13.pdf")
    res = one_each.apply(lib)
    assert not res["ok"] and "changed since the plan" in res["message"]
    assert (lib.pieces / f"{DUO}, piano part").is_dir() and not (lib.pieces / f"{BOOK}-piece-2").exists()


def test_asked_for_by_a_request(tmp_path: Path) -> None:
    lib = make(tmp_path)
    touch(lib.root / REQUESTS / "one-each__1.json", json.dumps({"step": "plan"}))
    touch(lib.root / REQUESTS / "one-each__2.json", json.dumps({"step": "apply"}))
    assert [r["ok"] for r in one_each.handle_requests(lib)] == [True, True]
    assert not one_each.requests(lib) and not one_each.plan(lib)


def test_a_split_book_with_a_long_title_is_filed_as_pieces_of_its_own(tmp_path: Path) -> None:
    """Daniel, 2026-12-24: the 59 pieces of Sevcik's Op. 8 were filed as one piece, its long title cut before the number."""
    name = "Sevcik, Otakar - Changes of Position and Preparatory Scale Studies for the Cello, Op.8"
    for n in range(1, 13):
        touch(tmp_path / "inbox" / f"{name} (split)" / f"{n:02d} - {name} - Piece {n}.pdf", str(n))
    lib = Library(tmp_path)
    res = org.auto_file(lib, now=time.time() + 3600)
    assert len(res["moved"]) == 12 and not res["problems"]
    assert len(lib.folders()) == 12 and not one_each.plan(lib)
    assert any(f.name.endswith("-piece-12") for f in lib.folders())


def test_a_pdf_and_its_musicxml_stay_one_piece(tmp_path: Path) -> None:
    for folder in ("a", "b"):
        for ext in ("pdf", "musicxml"):
            touch(tmp_path / "inbox" / folder / f"Elegy.{ext}", "<score-partwise/>")
    lib = Library(tmp_path)
    org.auto_file(lib, now=time.time() + 3600)
    assert sorted(p.relative_to(lib.pieces).as_posix() for p in lib.pieces.rglob("*.*")) == [
        f"{pid}/{pid}__score.{ext}" for pid in ("unknown_elegy-2", "unknown_elegy") for ext in ("musicxml", "pdf")]


def test_a_work_saved_after_its_files_were_filed_is_linked(tmp_path: Path) -> None:
    lib = make(tmp_path)
    assert one_each.link_filed(lib) == 0  # the book is still one piece: left for the clean-up
    src = f"{SPLIT}/x - Air.pdf"
    org.write_csv(lib.root / org.LOG, org.LOG_COLUMNS, [{"batch": SPLIT, "source": src, "dest": "pieces/bach_air/bach_air__score.pdf", "moved": "yes"}])
    touch(lib.root / "lento-works.json", json.dumps({"works": {"w": {"id": "w", "title": "Airs", "movements": [f"inbox:{src}"], "created": 1, "updated": 1}}}))
    assert one_each.link_filed(lib) == 1 and works(lib)["w"]["movements"] == ["bach_air"]
    assert one_each.link_filed(lib) == 0
