from __future__ import annotations

import csv
import json
from pathlib import Path

from lento_library import strays
from lento_library.library import Library

LOG_HEAD = ["batch", "source", "dest", "moved"]


def _log(root: Path, rows: list[tuple[str, str, str]]) -> None:
    with (root / "organize-log.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(LOG_HEAD)
        for batch, src, dest in rows:
            w.writerow([batch, src, dest, "yes"])


def _file(root: Path, rel: str, text: str = "<score-partwise/>") -> Path:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)
    return p


def library(root: Path) -> Library:
    """A real piece with its learning copies, two strays filed from them, one stray of a stray, one stray filed
    into a real piece beside its real PDF, and one unsuffixed stray."""
    real = "bach_prelude"
    _file(root, f"pieces/{real}/{real}__score.pdf", "%PDF")
    _file(root, f"pieces/{real}/{real}__score.musicxml")
    _file(root, f"corrections/{real}/{real}__score.reading.musicxml")
    _file(root, f"corrections/{real}/{real}__score.corrected.musicxml")
    _file(root, f"corrections/{real}/{real}__score.json", "{}")
    s1, s2, s3 = "bach_prelude-score-reading", "bach_prelude-score-corrected", "bach_prelude-score-reading-score-reading"
    _file(root, f"pieces/{s1}/{s1}__score.musicxml")
    _file(root, f"pieces/{s1}/{s1}__score.pdf", "%PDF")  # made from it on the PC
    _file(root, f"pieces/{s1}/{s1}__score.rendered.json", "{}")
    _file(root, f"pieces/{s2}/{s2}__score.musicxml")
    _file(root, f"pieces/{s2}/{s2}__score.musicxml.review.json", "{}")
    _file(root, f"pieces/{s3}/{s3}__score.musicxml")
    _file(root, f"corrections/{s1}/{s1}__score.reading.musicxml")  # the learn job's copies of a stray
    _file(root, f"corrections/{s1}/{s1}__score.json", "{}")
    mixed = "boccherini_sonata"
    _file(root, f"pieces/{mixed}/{mixed}__score.pdf", "%PDF")  # real
    _file(root, f"pieces/{mixed}/{mixed}__score.musicxml")  # stray, paired with the real PDF
    _file(root, f"pieces/{mixed}/{mixed}__score.quality.json", "{}")  # its report
    _file(root, f"corrections/{mixed}/{mixed}__score.json", "{}")  # record of the stray
    plain = "smetana_overture-score"
    _file(root, f"pieces/{plain}/{plain}__score.musicxml")
    _log(root, [
        ("Bach", "Bach/Prelude.pdf", f"pieces/{real}/{real}__score.pdf"),
        ("corrections", f"corrections/{real}/{real}__score.reading.musicxml", f"pieces/{s1}/{s1}__score.musicxml"),
        ("corrections", f"corrections/{real}/{real}__score.corrected.musicxml", f"pieces/{s2}/{s2}__score.musicxml"),
        ("corrections", f"corrections/{s1}/{s1}__score.reading.musicxml", f"pieces/{s3}/{s3}__score.musicxml"),
        ("corrections", "corrections/boccherini_g1/boccherini_g1__cello.corrected.musicxml", f"pieces/{mixed}/{mixed}__score.musicxml"),
        ("corrections", "corrections/smetana_overture/smetana_overture__score.corrected.musicxml", f"pieces/{plain}/{plain}__score.musicxml"),
    ])
    from lento_library.library import COLUMNS

    (root / "catalog.csv").write_text(",".join(COLUMNS) + "\n")
    return Library(root)


def test_plan_lists_strays_and_moves_nothing(tmp_path: Path) -> None:
    lib = library(tmp_path)
    before = sorted(p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*") if p.is_file())
    data = strays.write_plan(lib)
    kinds = {(e["kind"], e["piece"]): e for e in data["plan"]}
    assert ("piece", "bach_prelude-score-reading") in kinds
    assert ("piece", "bach_prelude-score-corrected") in kinds
    assert ("piece", "bach_prelude-score-reading-score-reading") in kinds
    assert ("piece", "smetana_overture-score") in kinds
    assert ("piece", "bach_prelude") not in kinds and ("records", "bach_prelude") not in kinds  # the real ones stay
    mixed = kinds[("files", "boccherini_sonata")]
    assert mixed["files"] == ["boccherini_sonata__score.musicxml", "boccherini_sonata__score.quality.json"]  # not the real PDF
    assert kinds[("records", "bach_prelude-score-reading")]["files"] == [
        "bach_prelude-score-reading__score.json", "bach_prelude-score-reading__score.reading.musicxml"]
    assert kinds[("records", "boccherini_sonata")]["files"] == ["boccherini_sonata__score.json"]
    assert kinds[("piece", "smetana_overture-score")]["unsuffixed"]
    assert mixed["unsuffixed"]
    assert not kinds[("piece", "bach_prelude-score-reading")]["unsuffixed"]
    assert data["counts"]["unsuffixed"] == 2
    rows = list(csv.DictReader((tmp_path / "requests" / strays.PLAN_CSV).open(encoding="utf-8-sig")))
    assert rows[0]["check"] == "no reading/corrected in the name"  # flagged ones first
    after = sorted(p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*") if p.is_file()
                   if not p.relative_to(tmp_path).as_posix().startswith("requests/"))
    assert after == before


def test_apply_moves_only_the_planned_strays_and_undo_puts_them_back(tmp_path: Path) -> None:
    lib = library(tmp_path)
    assert not strays.apply(lib)["ok"]  # no plan yet: nothing moves
    strays.write_plan(lib)
    _file(tmp_path, "pieces/late-score-reading/late-score-reading__score.musicxml")  # filed after the plan
    with (tmp_path / "organize-log.csv").open("a", newline="", encoding="utf-8-sig") as f:
        csv.writer(f).writerow(["corrections", "corrections/x/x__score.reading.musicxml",
                                "pieces/late-score-reading/late-score-reading__score.musicxml", "yes"])
    res = strays.apply(lib)
    assert res["ok"], res["message"]
    deleted = tmp_path / "Deleted (recoverable)"
    for pid in ("bach_prelude-score-reading", "bach_prelude-score-corrected", "bach_prelude-score-reading-score-reading",
                "smetana_overture-score"):
        assert not (tmp_path / "pieces" / pid).exists()
        assert (deleted / pid).is_dir()
    assert (tmp_path / "pieces/late-score-reading").is_dir()  # not in the plan that was looked at
    assert (tmp_path / "pieces/boccherini_sonata/boccherini_sonata__score.pdf").is_file()
    assert not (tmp_path / "pieces/boccherini_sonata/boccherini_sonata__score.musicxml").exists()
    assert not (tmp_path / "pieces/boccherini_sonata/boccherini_sonata__score.quality.json").exists()
    assert (tmp_path / "pieces/bach_prelude/bach_prelude__score.musicxml").is_file()
    assert sorted(p.name for p in (tmp_path / "corrections/bach_prelude").iterdir()) == [
        "bach_prelude__score.corrected.musicxml", "bach_prelude__score.json", "bach_prelude__score.reading.musicxml"]
    assert not (tmp_path / "corrections/bach_prelude-score-reading").exists()
    assert (deleted / "corrections/bach_prelude-score-reading/bach_prelude-score-reading__score.json").is_file()
    log = list(csv.DictReader((tmp_path / "organize-log.csv").open(encoding="utf-8-sig")))
    assert sum(r["moved"] == strays.REMOVED for r in log) == 5
    assert json.loads((tmp_path / "requests" / strays.RESULTS).read_text())["applied"]["pieces"] == 4

    back = strays.undo(lib)
    assert back["ok"], back["message"]
    assert (tmp_path / "pieces/bach_prelude-score-reading/bach_prelude-score-reading__score.pdf").is_file()
    assert (tmp_path / "pieces/boccherini_sonata/boccherini_sonata__score.musicxml").is_file()
    assert (tmp_path / "pieces/boccherini_sonata/boccherini_sonata__score.quality.json").is_file()
    assert (tmp_path / "corrections/bach_prelude-score-reading/bach_prelude-score-reading__score.json").is_file()
    log = list(csv.DictReader((tmp_path / "organize-log.csv").open(encoding="utf-8-sig")))
    assert not [r for r in log if r["moved"] == strays.REMOVED]


def test_requests_and_first_plan(tmp_path: Path) -> None:
    lib = library(tmp_path)
    assert strays.ensure_plan(lib) is not None
    assert strays.ensure_plan(lib) is None  # only once
    (tmp_path / "requests" / "strays__a1.json").write_text('{"step": "apply"}')
    res = strays.handle_requests(lib)
    assert res[0]["ok"] and res[0]["step"] == "apply"
    assert not (tmp_path / "requests" / "strays__a1.json").exists()
    assert json.loads((tmp_path / "requests" / strays.RESULTS).read_text())["recent"][-1]["id"] == "a1"
