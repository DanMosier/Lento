"""Tests for lining up homr's staff pictures with the corrected bars (homr_training.plan_staffs) and the model
choice. The real homr runs are on the PC (`lento-library homr-train`); these use hand-made readings."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

from lento_convertpdf import homr_runner, homr_training
from test_learned_fixes import attrs, note, score


def write(path: Path, root: ET.Element) -> Path:
    ET.ElementTree(root).write(path)
    return path


BARS = [note(s, 3, 4) for s in "CDEFGABCDEFG"]  # 12 bars, all different


def manifest(counts: list[int]) -> tuple[list[list[int]], list[dict]]:
    pages = [[1] * len(counts)]
    staffs = [{"page": 1, "row": r, "slot": 0, "file": f"r{r}.png", "bars": n} for r, n in enumerate(counts)]
    return pages, staffs


def test_clean_reading_uses_every_line(tmp_path):
    truth = write(tmp_path / "c.musicxml", score(attrs() + BARS[0], *BARS[1:]))
    reading = write(tmp_path / "r.musicxml", score(attrs() + BARS[0], *BARS[1:]))
    plan, why = homr_training.plan_staffs(*manifest([4, 4, 4]), reading, truth, tmp_path)
    assert not why
    assert [(s["bars"], s["ok"]) for s in plan["systems"]] == [(4, True), (4, True), (4, True)]
    assert plan["systems"][1]["files"] == [str(tmp_path / "r1.png")]


def test_line_where_a_bar_was_added_is_left_out_but_counted(tmp_path):
    # Daniel added a bar homr left out at the start of the second line: that line's edge is uncertain
    truth = write(tmp_path / "c.musicxml", score(attrs() + BARS[0], *BARS[1:]))
    reading_bars = [attrs() + BARS[0], *BARS[1:4], *BARS[5:]]  # bar 5 missing
    reading = write(tmp_path / "r.musicxml", score(*reading_bars))
    plan, why = homr_training.plan_staffs(*manifest([4, 3, 4]), reading, truth, tmp_path)
    assert not why
    systems = plan["systems"]
    assert sum(s["bars"] for s in systems) == 12  # every corrected bar is still handed out in order
    assert systems[0]["ok"] and not systems[1]["ok"] and systems[2]["ok"]
    assert systems[2]["bars"] == 4


def test_wrong_notes_inside_a_line_are_what_it_learns(tmp_path):
    truth = write(tmp_path / "c.musicxml", score(attrs() + BARS[0], *BARS[1:]))
    wrong = list(BARS)
    wrong[5] = note("A", 4, 4)  # homr misread one note in the middle of line 2
    reading = write(tmp_path / "r.musicxml", score(attrs() + wrong[0], *wrong[1:]))
    plan, _ = homr_training.plan_staffs(*manifest([4, 4, 4]), reading, truth, tmp_path)
    assert all(s["ok"] for s in plan["systems"])


def test_pictures_that_dont_add_up_are_refused(tmp_path):
    truth = write(tmp_path / "c.musicxml", score(attrs() + BARS[0], *BARS[1:]))
    plan, why = homr_training.plan_staffs(*manifest([4, 4, 3]), truth, truth, tmp_path)
    assert plan is None and "11 bars" in why
    pages, staffs = manifest([4, 4, 4])
    staffs[0]["grandstaff"] = True
    assert homr_training.plan_staffs(pages, staffs, truth, truth, tmp_path)[0] is None


def test_held_out_pieces_never_change():
    picks = {p: homr_training.held_out(p) for p in (f"piece_{i}" for i in range(200))}
    assert 20 < sum(picks.values()) < 60
    assert picks == {p: homr_training.held_out(p) for p in picks}


def test_promoted_model_is_passed_to_homr_and_can_be_undone(tmp_path, monkeypatch):
    monkeypatch.setenv("LENTO_MODELS", str(tmp_path))
    run = tmp_path / "homr-lento" / "runs" / "r1"
    (run / "model").mkdir(parents=True)
    (run / "model" / "model.json").write_text(json.dumps({"encoder": "e.onnx", "decoder": "d.onnx"}))
    (run / "evaluation.json").write_text(json.dumps({"better": False, "why": "not clearly better"}))
    try:
        homr_training.promote(run)
        raise AssertionError("a model that isn't better must not be promoted")
    except RuntimeError as e:
        assert "not clearly better" in str(e)
    (run / "evaluation.json").write_text(json.dumps({"better": True, "why": "fewer mistakes"}))
    homr_training.promote(run)
    assert homr_training.promoted_model() == run / "model"
    monkeypatch.setenv("LENTO_HOMR_MODEL", str(run / "model"))
    assert homr_runner.model_env(homr_runner.OMRConfig()) == {"LENTO_HOMR_MODEL": str((run / "model").resolve())}
    assert homr_runner.model_env(homr_runner.OMRConfig(homr_model="stock")) == {"LENTO_HOMR_MODEL": ""}
    homr_training.unpromote()
    assert homr_training.promoted_model() is None
