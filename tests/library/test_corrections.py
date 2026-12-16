"""Tests for learning from Daniel's corrections (lento_library/corrections.py): records, summary and rules."""

from __future__ import annotations

import json
import os
import xml.etree.ElementTree as ET
from pathlib import Path

from lento_library import corrections
from lento_library.library import Library

PID = "bach_suite-1"


def note(step: str, octave: int, dur: int = 1) -> str:
    return f"<note><pitch><step>{step}</step><octave>{octave}</octave></pitch><duration>{dur}</duration><voice>1</voice></note>"


def xml(*bars: str, clef: str = "F4", software: str = "homr") -> str:
    attrs = (f"<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>"
             f"<clef><sign>{clef[0]}</sign><line>{clef[1:]}</line></clef></attributes>")
    body = "".join(f'<measure number="{i}">{attrs if i == 1 else ""}{b}</measure>' for i, b in enumerate(bars, 1))
    return (f'<score-partwise><identification><encoding><software>{software}</software></encoding></identification>'
            f'<part-list><score-part id="P1"><part-name>Violoncello</part-name></score-part></part-list>'
            f'<part id="P1">{body}</part></score-partwise>')


def make_lib(tmp_path: Path) -> tuple[Library, Path]:
    folder = tmp_path / "pieces" / PID
    folder.mkdir(parents=True)
    (folder / f"{PID}__cello.pdf").write_bytes(b"%PDF-1.4\n")
    return Library(tmp_path), folder


def test_app_fix_is_recorded_with_homrs_reading(tmp_path):
    lib, folder = make_lib(tmp_path)
    score = folder / f"{PID}__cello.musicxml"
    score.write_text(xml(note("C", 3) * 4, note("E", 3, 4)))
    (folder / f"{PID}__cello.source.json").write_text(json.dumps({"by": "lento", "engine": "homr"}))
    # the app saves a fix; the watcher puts it in place and keeps homr's reading as .orig
    (folder / f"{PID}__cello.musicxml.fixed").write_text(xml(note("C", 3) * 4, note("E", 2, 4)))
    lib.apply_fixes()
    assert (folder / f"{PID}__cello.musicxml.orig").is_file()

    n = corrections.update(lib, None)
    assert n["updated"] == 1
    rec = json.loads((tmp_path / "corrections" / PID / f"{PID}__cello.json").read_text())
    assert rec["how"] == "app" and rec["engine"] == "homr" and rec["pdf"].endswith(".pdf")
    assert rec["counts"] == {"octave": 1} and rec["mistakes"] == 1
    assert (tmp_path / "corrections" / PID / f"{PID}__cello.reading.musicxml").is_file()
    assert (tmp_path / "corrections" / PID / f"{PID}__cello.corrected.musicxml").is_file()
    s = json.loads((tmp_path / "corrections" / "summary.json").read_text())
    assert s["top"][0]["kind"] == "octave" and s["scores"] == 1
    assert "octave" in (tmp_path / "corrections" / "summary.md").read_text()
    # up to date: nothing done a second time
    assert corrections.update(lib, None)["updated"] == 0


def test_approved_reading_counts_as_all_right(tmp_path):
    lib, folder = make_lib(tmp_path)
    score = folder / f"{PID}__cello.musicxml"
    score.write_text(xml(note("C", 3) * 4))
    (folder / f"{PID}__cello.review.json").write_text(json.dumps({"status": "approved"}))
    corrections.update(lib, None)
    rec = json.loads((tmp_path / "corrections" / PID / f"{PID}__cello.json").read_text())
    assert rec["how"] == "approved" and rec["mistakes"] == 0 and rec["approved"]
    assert not (tmp_path / "corrections" / PID / f"{PID}__cello.reading.musicxml").exists()
    s = corrections.read_summary(lib)
    assert s["approved_as_read"] == 1 and s["training"]["scores"] == 1


def test_unreviewed_scores_are_left_alone(tmp_path):
    lib, folder = make_lib(tmp_path)
    (folder / f"{PID}__cello.musicxml").write_text(xml(note("C", 3) * 4))
    assert corrections.update(lib, None) == {"checked": 0, "updated": 0, "left": 0}


def test_fix_undone_twice_is_turned_off(tmp_path):
    lib, _ = make_lib(tmp_path)
    for k in range(3):
        pid = f"piece_n-{k}"
        folder = tmp_path / "pieces" / pid
        folder.mkdir(parents=True)
        score = folder / f"{pid}__cello.musicxml"
        # the watcher turned an alto clef into tenor; Daniel put alto back in two of the three
        score.with_name(score.name + ".orig").write_text(xml(note("C", 4) * 4, clef="C4"))
        score.write_text(xml(note("E", 4) * 4, clef="C3") if k < 2 else xml(note("C", 4) * 4, clef="C4"))
        (folder / f"{pid}__cello.quality.json").write_text(json.dumps(
            {"learned_fixes": [{"rule": "clef:cello:C3>C4", "bars": [1, 1]}]}))
        (folder / f"{pid}__cello.review.json").write_text(json.dumps({"status": "approved"}))
    corrections.update(lib, None)
    rules = {r["id"]: r for r in json.loads((tmp_path / "corrections" / "rules.json").read_text())["rules"]}
    cello = rules["clef:cello:C3>C4"]
    assert cello["used"] == 3 and cello["undone"] == 2 and not cello["on"]
    assert rules["merge_bars"]["on"]
    # turned back on by hand
    corrections.set_override(lib, "clef:cello:C3>C4", True)
    corrections.update(lib, None, force=True)
    rules = {r["id"]: r for r in json.loads((tmp_path / "corrections" / "rules.json").read_text())["rules"]}
    assert rules["clef:cello:C3>C4"]["on"]


def test_clef_mistake_seen_three_times_becomes_a_fix():
    change = {"kind": "clef", "bar": 1, "was": "G2", "now": "C4", "family": "bassoon", "shift": -1}
    recs = [{"engine": "homr", "changes": [change], "clefs": {"bassoon": ["C4", "F4"]}} for _ in range(3)]
    rules = {r["id"]: r for r in corrections.learn_rules(recs)}
    assert rules["clef:bassoon:G2>C4"]["on"] and not rules["clef:bassoon:G2>C4"]["built_in"]
    # but not when a corrected bassoon part really uses that clef
    recs.append({"engine": "homr", "changes": [], "clefs": {"bassoon": ["G2"]}})
    assert "clef:bassoon:G2>C4" not in {r["id"] for r in corrections.learn_rules(recs)}


def test_musescore_edit_keeps_the_reading_and_the_scan(tmp_path, monkeypatch):
    lib, folder = make_lib(tmp_path)
    score = folder / f"{PID}__cello.musicxml"
    score.write_text(xml(note("C", 3) * 4))
    (folder / f"{PID}__cello.quality.json").write_text("{}")
    mscz = folder / f"{PID}__cello.mscz"
    mscz.write_bytes(b"PK")
    later = score.stat().st_mtime + 10
    os.utime(mscz, (later, later))
    assert lib.musescore_exports(mscz) == (".musicxml",)  # the PDF beside it is the scan: never overwritten
    assert lib.musescore_files() == [mscz]

    from lento_library import cli, musescore

    calls = []

    def fake_export(exe, sources, timeout=600, exts=musescore.EXPORTS):
        calls.append(exts)
        for s in sources:
            s.with_suffix(".musicxml").write_text(xml(note("D", 3) * 4))
        return {s: True for s in sources}

    monkeypatch.setattr(musescore, "find", lambda explicit=None: "mscore")
    monkeypatch.setattr(musescore, "export", fake_export)
    cli.export_musescore(lib)
    assert calls == [(".musicxml",)]
    assert (folder / f"{PID}__cello.pdf").read_bytes() == b"%PDF-1.4\n"
    assert ET.parse(score.with_name(score.name + ".orig")).getroot().find(".//step").text == "C"
    corrections.update(lib, None)
    rec = json.loads((tmp_path / "corrections" / PID / f"{PID}__cello.json").read_text())
    assert rec["how"] == "musescore" and rec["counts"] == {"pitch": 4}


def test_reconverting_moves_the_old_original_aside(tmp_path):
    lib, folder = make_lib(tmp_path)
    score = folder / f"{PID}__cello.musicxml"
    score.write_text("new")
    score.with_name(score.name + ".orig").write_text("old reading")
    moved = lib.set_aside(folder / f"{PID}__cello.pdf")
    assert not score.with_name(score.name + ".orig").exists()
    lib.put_back(moved)
    assert score.with_name(score.name + ".orig").read_text() == "old reading"


def test_zipped_mxl_score_is_compared(tmp_path):
    """A corrected .mxl (zipped MusicXML) is read like a plain score, not reported as unreadable."""
    import zipfile

    lib, folder = make_lib(tmp_path)
    score = folder / f"{PID}__score.mxl"
    with zipfile.ZipFile(score, "w") as z:
        z.writestr("META-INF/container.xml",
                   '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>')
        z.writestr("score.xml", xml(note("C", 3) * 4))
    (folder / f"{PID}__score.review.json").write_text(json.dumps({"status": "approved"}))
    out = corrections.update(lib, None)
    assert out["updated"] == 1
    rec = json.loads((tmp_path / "corrections" / PID / f"{PID}__score.json").read_text())
    assert rec["mistakes"] == 0 and rec["staves"] == 1 and rec["clefs"]
    kept = tmp_path / "corrections" / PID / f"{PID}__score.corrected.musicxml"
    assert ET.parse(kept).getroot().tag == "score-partwise"


def test_approved_in_the_apps_review_teaches_homr(tmp_path):
    """The app saves the verdict as <stem>.review.json (verdict.ts); an older <name>.review.json still counts."""
    lib, folder = make_lib(tmp_path)
    for stem, review in (("__cello", f"{PID}__cello.review.json"), ("__piano", f"{PID}__piano.musicxml.review.json")):
        (folder / f"{PID}{stem}.musicxml").write_text(xml(note("C", 3) * 4))
        (folder / f"{PID}{stem}.source.json").write_text(json.dumps({"by": "lento", "engine": "homr"}))
        (folder / review).write_text(json.dumps({"status": "approved", "at": "2026-12-01T00:00:00Z"}))
    assert corrections.update(lib, None)["updated"] == 2
    for stem in ("__cello", "__piano"):
        rec = json.loads((tmp_path / "corrections" / PID / f"{PID}{stem}.json").read_text())
        assert rec["how"] == "approved" and rec["approved"] and rec["engine"] == "homr"
        assert (tmp_path / "corrections" / PID / f"{PID}{stem}.corrected.musicxml").is_file()
