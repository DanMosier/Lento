"""Start fresh (lento_library/reset.py): every Review verdict and Details lock cleared after a backup, the app's
request, and putting the backup back."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

from lento_library import check_details, reset
from lento_library.library import REQUESTS, Library
from test_library import make_library


def setup(tmp_path: Path) -> Library:
    make_library(tmp_path)
    lib = Library(tmp_path)
    folder = next(f for f in lib.folders())
    (folder / f"{folder.name}__score.review.json").write_text(json.dumps({"status": "approved"}), encoding="utf-8")
    rows = lib.catalog()
    rows[0]["locked"] = "yes"
    lib.write_catalog(rows)
    data = check_details.read_checks(lib)
    data["pieces"][rows[0]["piece_id"]] = {"found": True}
    check_details.write_checks(lib, data)
    return lib


def locked(lib: Library) -> list[str]:
    return [r["piece_id"] for r in lib.catalog() if r.get("locked") == "yes"]


def test_clears_verdicts_and_locks_after_a_backup(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    pid = locked(lib)[0]
    res = reset.start_fresh(lib)
    assert res["ok"] and res["verdicts"] == 1 and res["locks"] == 1
    assert not reset.review_files(lib) and not locked(lib)
    assert pid not in check_details.read_checks(lib)["pieces"]  # looked up online again, like an unlock
    with zipfile.ZipFile(lib.root / res["backup"]) as z:
        names = z.namelist()
    assert "catalog.csv" in names and any(n.endswith(".review.json") for n in names)


def test_restore_puts_everything_back(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    res = reset.start_fresh(lib)
    print(reset.restore(lib, lib.root / res["backup"]))
    assert len(reset.review_files(lib)) == 1 and len(locked(lib)) == 1


def test_only_verdicts_keeps_the_locks(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    res = reset.start_fresh(lib, verdicts=True, locks=False)
    assert res["verdicts"] == 1 and res["locks"] == 0 and len(locked(lib)) == 1


def test_nothing_to_clear_makes_no_backup(tmp_path: Path) -> None:
    make_library(tmp_path)
    lib = Library(tmp_path)
    res = reset.start_fresh(lib)
    assert "nothing to clear" in res["message"] and "backup" not in res


def test_the_app_asks_and_the_watcher_answers(tmp_path: Path) -> None:
    lib = setup(tmp_path)
    d = lib.root / REQUESTS
    d.mkdir(exist_ok=True)
    (d / "reset__abc.json").write_text(json.dumps({"step": "start-fresh", "verdicts": True, "locks": True}), encoding="utf-8")
    out = reset.handle_requests(lib)
    assert out[0]["id"] == "abc" and out[0]["ok"] and out[0]["rebuilt"]
    assert not reset.requests(lib)
    answers = json.loads((d / reset.ANSWERS).read_text(encoding="utf-8"))
    assert answers["recent"][-1]["verdicts"] == 1
    index = json.loads((lib.root / "library.json").read_text(encoding="utf-8"))
    assert not any(p.get("locked") for p in index["pieces"])
