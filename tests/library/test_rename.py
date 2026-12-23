"""Readable names (lento_library/rename.py): "Composer - Title" built with the splitter's helper, a dry run that
changes nothing, the rename carrying every record over, and undo putting it all back."""

from __future__ import annotations

import datetime
import json
import os
import shutil
from pathlib import Path

import pytest

from lento_convertpdf.names import composer_title
from lento_convertpdf.pdf_splitter import PdfPieceSegment
from lento_library import cli, rename
from lento_library.library import COLUMNS, MAX_PIECE_NAME, REQUESTS, Library, is_piece_name, score_stem, split_stem

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic" / "synthetic_waltz.musicxml"
BACH = "bach-js_cello-suite-no-1-in-g-major-bwv-1007"
POPPER = "popper_hungarian-rhapsody-op-68"
BACH_NEW = "Bach, Johann Sebastian - Cello Suite No. 1 in G major, BWV 1007"
POPPER_NEW = "David Popper - Hungarian Rhapsody"  # the catalog number is only added when two names clash


def row(pid: str, variant: str = "score", **kw: str) -> dict[str, str]:
    return {**{c: "" for c in COLUMNS}, "piece_id": pid, "file": f"{pid}__{variant}.pdf", "variant": variant, **kw}


def touch(p: Path, text: str = "x") -> Path:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")
    return p


def make(tmp_path: Path) -> Library:
    """Two pieces with every kind of file beside their scores, one with no title, and records naming them."""
    lib = Library(tmp_path)
    b = lib.pieces / BACH
    for name in (f"{BACH}__score.pdf", f"{BACH}__score.review.json", f"{BACH}__score.quality.json",
                 f"{BACH}__score.musicxml.orig", f"{BACH}__score-soundslice.musicxml", "notes from teacher.txt"):
        touch(b / name)
    shutil.copyfile(FIXTURE, b / f"{BACH}__score.musicxml")
    p = lib.pieces / POPPER
    for name in (f"{POPPER}__cello.pdf", f"{POPPER}__piano.pdf", f"{POPPER}__cello.crop.json"):
        touch(p / name, "{}" if name.endswith(".json") else "x")
    touch(lib.pieces / "anonymous_la-pavane" / "anonymous_la-pavane__score.pdf")
    lib.write_catalog([
        row(BACH, composer="Bach, Johann Sebastian", title="Cello Suite No. 1 in G major, BWV 1007", locked="yes"),
        row(POPPER, "cello", composer="David Popper", title="Hungarian Rhapsody", catalog_no="Op. 68"),
        row(POPPER, "piano", composer="David Popper", title="Hungarian Rhapsody"),
        row("anonymous_la-pavane", composer="Anonymous"),
    ])
    touch(lib.root / "lento-lists.json", json.dumps({"format": "lento-lists", "favorites": {BACH: {"on": True}}, "played": {BACH: 5},
                                                     "setlists": {"s1": {"id": "s1", "name": "Recital", "pieces": [POPPER, BACH], "created": 1, "updated": 1}}}, indent=1))
    touch(lib.root / "lento-works.json", json.dumps({"works": {"w1": {"title": "Suites", "movements": [BACH]}}}))
    touch(lib.root / REQUESTS / "_scan_check.json", json.dumps({"files": {f"{BACH}/{BACH}__score.pdf": {"grade": "good"}}}))
    touch(lib.root / REQUESTS / f"convert__{POPPER}__piano.json", json.dumps({"pdf": f"pieces/{POPPER}/{POPPER}__piano.pdf"}))
    touch(lib.root / REQUESTS / f"failed__{BACH}__score (1).json", json.dumps({"error": "homr crashed"}))
    touch(lib.root / "_cleaned" / BACH / f"{BACH}__score.pdf")
    touch(lib.root / "lento-secrets.json", json.dumps({"flat": BACH}))  # never read or rewritten
    lib.write_index()
    return lib


def snapshot(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def same(a: bytes, b: bytes, name: str) -> bool:
    if a == b:
        return True
    if name.endswith(".json"):  # the app's files also record the renames, for devices with older copies
        x, y = json.loads(a), json.loads(b)
        for d in (x, y):
            if isinstance(d, dict):
                d.pop("renamed", None)
        return x == y
    return name.endswith(".csv") and a.decode("utf-8-sig").splitlines() == b.decode("utf-8-sig").splitlines()


# ---- names ----

def test_the_name_is_the_splitters_composer_title():
    assert rename.readable_name("David Popper", "Hungarian Rhapsody", "Op. 68") == f"{POPPER_NEW}, Op. 68"
    assert rename.readable_name("Bach", "Bach: Air") == "Bach Air"  # the title already names him; ":" is not allowed
    assert rename.readable_name("Fauré, Gabriel", 'Élégie / "Op. 24"?') == "Fauré, Gabriel - Élégie Op. 24"
    seg = PdfPieceSegment(index=1, title="Élégie, Op. 24", composer="Fauré", start_page=1, end_page=2)
    assert seg.proposed_filename == composer_title("Fauré", "Élégie, Op. 24") + ".pdf" == "Fauré - Élégie, Op. 24.pdf"


def test_long_names_are_cut_at_a_word_for_windows_paths():
    name = rename.readable_name("Tchaikovsky, Pyotr Ilyich", "Variations on a Rococo Theme for cello and orchestra, "
                                "Op. 33, arranged for cello and piano by Wilhelm Fitzenhagen, first edition")
    assert len(name) <= MAX_PIECE_NAME and not name.endswith((" ", ",", "-"))
    assert name.startswith("Tchaikovsky, Pyotr Ilyich - Variations on a Rococo Theme") and is_piece_name(name)


def test_file_names_keep_the_variant_and_can_be_read_back():
    assert score_stem(POPPER_NEW, "cello") == f"{POPPER_NEW} [cello]"
    assert score_stem(POPPER_NEW, "score") == POPPER_NEW
    assert score_stem(POPPER, "cello") == f"{POPPER}__cello"
    for stem in (f"{POPPER_NEW} [cello]", POPPER_NEW, f"{POPPER}__cello", f"{BACH}__score"):
        piece, variant = split_stem(stem)
        assert score_stem(piece, variant) == stem
    assert split_stem("Some Composer - Sonata [arr. Piatti]") == ("Some Composer - Sonata [arr. Piatti]", "score")
    assert not is_piece_name(f"{POPPER_NEW} [cello]") and not is_piece_name("_cleaned") and not is_piece_name("a:b")


# ---- the dry run ----

def test_dry_run_plans_every_folder_and_file_and_changes_nothing(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    make(tmp_path)
    before = snapshot(tmp_path)
    assert cli.main(["rename", "--root", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert f"rename  {BACH}  ->  {BACH_NEW}  (6 files)" in out
    assert f"rename  {POPPER}  ->  {POPPER_NEW}  (3 files)" in out
    assert "skip    anonymous_la-pavane: no title in catalog.csv" in out
    after = snapshot(tmp_path)
    plan_csv = after.pop(rename.PLAN).decode("utf-8-sig")
    assert after == before  # only the plan was written
    lines = plan_csv.splitlines()
    assert lines[0] == ",".join(rename.PLAN_COLUMNS)
    assert lines[1].startswith("skip,anonymous_la-pavane,")
    assert f"file,{BACH},\"{BACH_NEW}\",{BACH}__score.review.json,\"{BACH_NEW}.review.json\"," in plan_csv
    assert f"file,{BACH},\"{BACH_NEW}\",{BACH}__score-soundslice.musicxml,\"{BACH_NEW}-soundslice.musicxml\"," in plan_csv
    assert f"file,{POPPER},{POPPER_NEW},{POPPER}__piano.pdf,{POPPER_NEW} [piano].pdf," in plan_csv
    assert "kept" in plan_csv and "notes from teacher.txt" in plan_csv


def test_same_names_get_the_catalog_number_or_are_listed(tmp_path: Path):
    lib = Library(tmp_path)
    ids = ["bach_minuet-1", "bach_minuet-2", "bach_minuet-3", "bach_minuet-4"]
    for pid in ids:
        touch(lib.pieces / pid / f"{pid}__score.pdf")
    lib.write_catalog([row("bach_minuet-1", composer="Bach", title="Minuet", catalog_no="BWV Anh. 114"),
                       row("bach_minuet-2", composer="Bach", title="Minuet", catalog_no="BWV Anh. 115"),
                       row("bach_minuet-3", composer="Bach", title="Minuet"),
                       row("bach_minuet-4", composer="bach", title="minuet")])
    got = {r.old: (r.status, r.new, r.reason) for r in rename.plan(lib)}
    assert got["bach_minuet-1"][:2] == ("rename", "Bach - Minuet, BWV Anh. 114")
    assert got["bach_minuet-2"][:2] == ("rename", "Bach - Minuet, BWV Anh. 115")
    assert got["bach_minuet-3"][0] == got["bach_minuet-4"][0] == "skip"  # Drive and Windows don't tell case apart
    assert "bach_minuet-4" in got["bach_minuet-3"][2]


# ---- applying and undoing ----

def test_apply_renames_and_carries_every_record_over(tmp_path: Path):
    lib = make(tmp_path)
    res = rename.apply(lib, say=lambda s: None)
    assert res["ok"] and res["renamed"] == 2
    b, p = lib.pieces / BACH_NEW, lib.pieces / POPPER_NEW
    assert sorted(x.name for x in b.iterdir()) == sorted([
        f"{BACH_NEW}.pdf", f"{BACH_NEW}.musicxml", f"{BACH_NEW}.review.json", f"{BACH_NEW}.quality.json",
        f"{BACH_NEW}.musicxml.orig", f"{BACH_NEW}-soundslice.musicxml", "notes from teacher.txt"])
    assert sorted(x.name for x in p.iterdir()) == [f"{POPPER_NEW} [cello].crop.json", f"{POPPER_NEW} [cello].pdf",
                                                   f"{POPPER_NEW} [piano].pdf"]
    assert (lib.pieces / "anonymous_la-pavane").is_dir()  # skipped: left as it was
    cat = {(r["piece_id"], r["file"], r["variant"], r["locked"]) for r in lib.catalog()}
    assert (BACH_NEW, f"{BACH_NEW}.pdf", "score", "yes") in cat
    assert (POPPER_NEW, f"{POPPER_NEW} [piano].pdf", "piano", "") in cat
    lists = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))
    assert list(lists["favorites"]) == [BACH_NEW] and lists["setlists"]["s1"]["pieces"] == [POPPER_NEW, BACH_NEW]
    assert lists["played"] == {BACH_NEW: 5}
    assert json.loads((tmp_path / "lento-works.json").read_text(encoding="utf-8"))["works"]["w1"]["movements"] == [BACH_NEW]
    assert list(json.loads((tmp_path / REQUESTS / "_scan_check.json").read_text(encoding="utf-8"))["files"]) == [f"{BACH_NEW}/{BACH_NEW}.pdf"]
    req = tmp_path / REQUESTS / f"convert__{POPPER_NEW} [piano].json"
    assert json.loads(req.read_text(encoding="utf-8")) == {"pdf": f"pieces/{POPPER_NEW}/{POPPER_NEW} [piano].pdf"}
    assert (tmp_path / REQUESTS / f"failed__{BACH_NEW} (1).json").is_file()
    assert lib.pdf_for(f"{POPPER_NEW} [piano]") == p / f"{POPPER_NEW} [piano].pdf"  # still queued for conversion
    assert (tmp_path / "_cleaned" / BACH_NEW / f"{BACH_NEW}.pdf").is_file()
    assert json.loads((tmp_path / "lento-secrets.json").read_text(encoding="utf-8")) == {"flat": BACH}
    index = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    pieces = {x["id"]: x for x in index["pieces"]}
    assert set(pieces) == {BACH_NEW, POPPER_NEW, "anonymous_la-pavane"}
    bach = pieces[BACH_NEW]
    assert bach["title"] == "Cello Suite No. 1 in G major, BWV 1007" and bach["files"][0]["musicxml"] == f"{BACH_NEW}.musicxml"
    assert {f["variant"] for f in pieces[POPPER_NEW]["files"]} == {"cello", "piano"}
    assert not lib.check().problems or all("tags" in x or "not found" not in x for x in lib.check().problems)
    log = rename.read_log(lib)
    assert len(log["batches"]) == 1 and (tmp_path / log["batches"][0]["backup"]).is_file()
    assert rename.apply(lib, say=lambda s: None)["message"] == "nothing to rename"  # a second run finds it all done


def test_undo_puts_names_and_records_back_and_keeps_later_changes(tmp_path: Path):
    lib = make(tmp_path)
    before = snapshot(tmp_path)
    rename.apply(lib, say=lambda s: None)
    lists = tmp_path / "lento-lists.json"  # a setlist made in the app after the rename, under the new name
    data = json.loads(lists.read_text(encoding="utf-8"))
    data["setlists"]["s2"] = {"id": "s2", "name": "New", "pieces": [BACH_NEW], "created": 2, "updated": 2}
    lists.write_text(json.dumps(data, indent=1), encoding="utf-8")
    res = rename.undo(lib, say=lambda s: None)
    assert res["ok"], res["message"]
    after = snapshot(tmp_path)
    for name in (rename.LOG, rename.PLAN, "library.json", "lento-lists.json", f"{REQUESTS}/{rename.HEALED}"):
        after.pop(name, None), before.pop(name, None)
    for name in [n for n in after if n.startswith(f"{REQUESTS}/backups/")]:
        after.pop(name)
    assert sorted(after) == sorted(before)
    for name in before:  # rewritten records may differ in layout only
        assert same(after[name], before[name], name), name
    sets = json.loads(lists.read_text(encoding="utf-8"))["setlists"]
    assert [s["pieces"] for s in sets.values()] == [[POPPER, BACH], [BACH]]
    assert rename.undo(lib, say=lambda s: None)["message"] == "no rename to undo"


def test_apply_from_the_command_line_waits_for_the_watcher(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    lib = make(tmp_path)
    beat = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    touch(tmp_path / REQUESTS / "_status.json", json.dumps({"state": "idle", "heartbeat": beat}))
    assert cli.main(["rename", "--apply", "--root", str(tmp_path)]) == 2
    assert "watcher is running" in capsys.readouterr().err and (lib.pieces / BACH).is_dir()
    assert cli.main(["rename", "--apply", "--force", "--root", str(tmp_path)]) == 0
    assert (lib.pieces / BACH_NEW).is_dir()
    assert cli.main(["rename", "--undo", "--force", "--root", str(tmp_path)]) == 0
    assert (lib.pieces / BACH).is_dir()


def test_the_app_asks_and_the_watcher_answers(tmp_path: Path):
    lib = make(tmp_path)
    touch(tmp_path / REQUESTS / "rename__a1.json", json.dumps({"id": "a1", "step": "plan"}))
    (res,) = rename.handle_requests(lib, say=lambda s: None)
    assert res["ok"] and res["rename"] == 2 and res["skip"] == 1 and (tmp_path / rename.PLAN).is_file()
    assert not (lib.pieces / BACH_NEW).exists()
    touch(tmp_path / REQUESTS / "rename__a2.json", json.dumps({"id": "a2", "step": "apply"}))
    (res,) = rename.handle_requests(lib, say=lambda s: None)
    assert res["ok"] and (lib.pieces / BACH_NEW).is_dir()
    answers = json.loads((tmp_path / REQUESTS / rename.ANSWERS).read_text(encoding="utf-8"))["recent"]
    assert [a["id"] for a in answers] == ["a1", "a2"] and not rename.requests(lib)


def test_a_device_copy_with_old_ids_is_healed_and_the_renames_recorded_for_the_app(tmp_path: Path):
    lib = make(tmp_path)
    old_lists = (tmp_path / "lento-lists.json").read_text(encoding="utf-8")
    touch(tmp_path / "lento-split.json", json.dumps({"entries": {f"{BACH}/{BACH}__score.pdf": {
        "piece": BACH, "pdf": f"{BACH}__score.pdf", "title": "Suite", "state": "flagged", "flagged": 1, "at": 1}}}))
    rename.apply(lib, say=lambda s: None)
    lists = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))
    (batch,) = lists["renamed"]
    assert batch["pieces"] == {BACH: BACH_NEW, POPPER: POPPER_NEW} and "files" not in batch
    split = json.loads((tmp_path / "lento-split.json").read_text(encoding="utf-8"))
    assert list(split["entries"]) == [f"{BACH_NEW}/{BACH_NEW}.pdf"] and split["renamed"][0]["files"][f"{BACH}__score.pdf"] == f"{BACH_NEW}.pdf"
    # an older app on the phone writes its old copy back (old ids, no "renamed")
    (tmp_path / "lento-lists.json").write_text(old_lists, encoding="utf-8")
    os.utime(tmp_path / "lento-lists.json", None)
    assert rename.heal(lib) == ["lento-lists.json"]
    lists = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))
    assert list(lists["favorites"]) == [BACH_NEW] and lists["setlists"]["s1"]["pieces"] == [POPPER_NEW, BACH_NEW]
    assert lists["renamed"][0]["pieces"][BACH] == BACH_NEW
    assert rename.heal(lib) == []  # nothing changed since: not read again
    rename.undo(lib, say=lambda s: None)
    lists = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))
    assert list(lists["favorites"]) == [BACH] and [b["pieces"].get(BACH_NEW) for b in lists["renamed"]] == [None, BACH]


def test_the_log_written_on_windows_is_read_the_same(tmp_path: Path):
    lib = make(tmp_path)
    rename.apply(lib, say=lambda s: None)
    log = rename.read_log(lib)
    for m in log["batches"][0]["moves"]:
        m[:] = [x.replace("/", "\\") for x in m]
    rename.save_log(lib, log)
    assert rename.renames(lib)[0]["pieces"][BACH] == BACH_NEW
    assert rename.undo(lib, say=lambda s: None)["ok"] and (lib.pieces / BACH).is_dir()


def test_misnamed_ids_get_their_title_from_the_file_they_were_filed_from(tmp_path: Path):
    """Pieces an older planner filed under another piece's title (BAD_no1-op21-ludwig-van-beethoven) have no title in
    the catalog. The plan reads one from organize-log.csv's source name, Apply writes it, and the piece is renamed."""
    bad = "symphony-no-2-in-e-minor-op-27-3rd-movement-sergei-rachmaninoff"
    pid = f"{bad}_no1-op21-ludwig-van-beethoven"
    lib = Library(tmp_path)
    touch(lib.pieces / pid / f"{pid}__score.mxl")
    touch(lib.pieces / "never-filed-by-organize_x" / "never-filed-by-organize_x__score.pdf")
    lib.write_catalog([row(pid, composer="Beethoven, Ludwig van"), row("never-filed-by-organize_x", composer="Someone")])
    touch(lib.root / "organize-log.csv", "batch,source,dest,moved\n"
          f"inbox,inbox\\symphony-no1-op21-ludwig-van-beethoven.mxl,pieces\\{pid}\\{pid}__score.mxl,yes\n")
    rows = {r.old: r for r in rename.plan(lib)}
    new = "Beethoven, Ludwig van - symphony-no1-op21-ludwig-van-beethoven"  # the file name as it was: nothing guessed
    assert rows[pid].new == new
    assert rows[pid].fill == {"title": "symphony-no1-op21-ludwig-van-beethoven"} and "misnamed" in rows[pid].reason
    assert rows["never-filed-by-organize_x"].status == "skip"
    assert not lib.catalog()[0]["title"]  # the plan writes nothing
    rename.apply(lib, say=lambda s: None)
    assert (lib.pieces / new / f"{new}.mxl").is_file()
    cat = {r["piece_id"]: r for r in lib.catalog()}
    assert cat[new]["title"] == "symphony-no1-op21-ludwig-van-beethoven"


def test_a_piece_with_a_title_and_no_composer_is_named_by_its_title(tmp_path: Path):
    lib = Library(tmp_path)
    touch(lib.pieces / "unknown_halo-theme" / "unknown_halo-theme__score.pdf")
    lib.write_catalog([row("unknown_halo-theme", title="Halo Theme")])
    assert {r.old: r.new for r in rename.plan(lib)}["unknown_halo-theme"] == "Halo Theme"
