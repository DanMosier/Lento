"""The OMR engine benchmark (lento_bench): token reading, page joining, scan-like copies, the builder and the runner.
No real engine runs here; a stand-in engine copies the answer key, so its score must be perfect."""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import pytest

pytest.importorskip("music21")

from lento_bench import engines as eng  # noqa: E402
from lento_bench import pages, run as runner, sets  # noqa: E402
from lento_bench.score import is_cello, score  # noqa: E402
from lento_bench.sms_tokens import length, measures_of, tokens_file_to_musicxml  # noqa: E402

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic"
WALTZ = FIXTURES / "synthetic_waltz"


def test_token_lengths():
    assert length("4") == 1
    assert length("8.") == pytest.approx(0.75)
    assert length("4..") == pytest.approx(1.75)
    assert length("8:3") == pytest.approx(1 / 3)


def test_tokens_to_musicxml(tmp_path):
    line = ["clef-F4", "key-2b", "time-3/4", "note-Bb2_4", "note-D3_4", "note-F3_4", "barline",
            "note-G3_2", "rest-4", "barline", "rest-measure", "barline"]
    assert len(measures_of([line])) == 3
    tokens = tmp_path / "tokens.json"
    tokens.write_text(json.dumps({"pages": [{"lines": [{"tokens": line}, {"tokens": ["clef-F4", "key-2b", "note-Bb2_2."]}]}]}))
    xml = tokens_file_to_musicxml(tokens, tmp_path / "out.musicxml")
    from lento_bench.compare import load

    read = load(xml)
    assert read.parts == 1
    assert len(read.measures) == 4
    assert read.keys[:1] == [-2]


def test_join_pages_appends_bars(tmp_path):
    a = pages.to_musicxml(WALTZ.with_suffix(".musicxml"), tmp_path / "p1.musicxml")
    b = pages.to_musicxml(WALTZ.with_suffix(".musicxml"), tmp_path / "p2.musicxml")
    from lento_bench.compare import load

    one = len(load(a).measures)
    joined = pages.join([a, b], tmp_path / "joined.musicxml")
    assert len(load(joined).measures) == 2 * one


def test_degrade_is_repeatable(tmp_path):
    from lento_bench.degrade import degrade_pdf

    pdf = WALTZ.with_suffix(".pdf")
    one = degrade_pdf(pdf, tmp_path / "a" / "synthetic_waltz.pdf")
    time.sleep(1.1)  # the PDF must not carry the time it was made
    two = degrade_pdf(pdf, tmp_path / "b" / "synthetic_waltz.pdf")
    assert one.read_bytes() == two.read_bytes()
    other = degrade_pdf(pdf, tmp_path / "c" / "synthetic_waltz.pdf", seed="another piece")
    assert other.read_bytes() != one.read_bytes()
    assert pages.page_count(one) == pages.page_count(pdf)


def test_cello_names():
    assert is_cello("Violoncello") and is_cello("Vc.") and is_cello("Cello 2")
    assert not is_cello("Viola") and not is_cello("Violin I")


def test_perfect_reading_scores_one():
    s = score(WALTZ.with_suffix(".musicxml"), WALTZ.with_suffix(".musicxml"))
    assert s.strict_f1 == 1.0 and s.bars_ref == s.bars_out


def _fake_library(tmp_path: Path) -> Path:
    lib = tmp_path / "library"
    entries = []
    for pid, title, made_by in (("saint-saens_le-cygne", "Le Cygne", "added"), ("holst_mars", "Mars", "added"),
                                ("holst_mars-reading", "Mars", "added"), ("elgar_concerto", "Cello concerto", "homr")):
        folder = lib / "pieces" / pid
        folder.mkdir(parents=True)
        (folder / f"{pid}.pdf").write_bytes(WALTZ.with_suffix(".pdf").read_bytes())
        (folder / f"{pid}.musicxml").write_bytes(WALTZ.with_suffix(".musicxml").read_bytes())
        composer = pid.split("_")[0].replace("-", " ").title()
        entries.append({"id": pid, "title": title, "composer": composer, "files": [
            {"name": f"{pid}.pdf", "kind": "pdf", "rendered": "musescore", "musicxml": f"{pid}.musicxml", "made_by": made_by}]})
    (lib / "library.json").write_text(json.dumps({"pieces": entries}))
    return lib


def test_build_imported_and_frozen(tmp_path, monkeypatch):
    lib = _fake_library(tmp_path)
    bench = tmp_path / "bench"
    monkeypatch.setattr(sets, "load_picks", lambda: {"pieces": ["Saint-Saens Cygne", "Elgar Cello concerto"],
                                                       "alternates": ["Holst Mars"]})
    items = sets.build(["fixtures", "imported", "imported-scan"], bench, lib, log=lambda _: None)
    names = sorted(i.key for i in items)
    # Elgar was read by homr (not hand-added), so the alternate Mars stands in; the "-reading" copy never counts
    assert "imported/saint-saens-le-cygne" in names and "imported/holst-mars" in names
    assert not any("reading" in n or "elgar" in n for n in names)
    assert sum(1 for n in names if n.startswith("imported-scan/")) == 2
    assert sum(1 for n in names if n.startswith("fixtures/")) == 2
    manifest = json.loads((bench / "manifest.json").read_text())
    assert manifest["version"] == sets.VERSION and all(i["sha256"] for i in manifest["items"])
    # a second build adds nothing and keeps the frozen copies
    again = sets.build(["fixtures", "imported", "imported-scan"], bench, lib, log=lambda _: None)
    assert sorted(i.key for i in again) == names


def test_quick_selection_is_stable(tmp_path):
    items = [sets.Item("photos", f"p{i}", "a", "b") for i in range(20)] + [sets.Item("fixtures", "f", "a", "b")]
    items.insert(0, sets.Item("photos", "long", "a", "b", pages=sets.QUICK_MAX_PAGES + 1))  # too long for the quick round
    quick = sets.select(items, quick=True)
    assert [i.name for i in quick if i.set == "photos"] == [f"p{i}" for i in range(sets.QUICK["photos"])]
    assert any(i.set == "fixtures" for i in quick)


FAKE_ENGINE = """
import shutil, sys
from pathlib import Path
source, out = Path(sys.argv[1]), Path(sys.argv[2])
answer = Path(sys.argv[3])
shutil.copyfile(answer, out / "page.musicxml")
"""


def test_runner_with_stand_in_engine(tmp_path, monkeypatch):
    bench = tmp_path / "bench"
    sets.build(["fixtures"], bench, log=lambda _: None)
    engines_dir = tmp_path / "engines"
    folder = engines_dir / "fake"
    venv_bin = folder / ".venv" / ("Scripts" if os.name == "nt" else "bin")
    venv_bin.mkdir(parents=True)
    exe = venv_bin / ("python.exe" if os.name == "nt" else "python")
    try:
        exe.symlink_to(sys.executable)
    except OSError:
        pytest.skip("can't link python here")
    script = folder / "fake.py"
    script.write_text(FAKE_ENGINE)
    monkeypatch.setenv("LENTO_ENGINES_DIR", str(engines_dir))
    answer = bench / "fixtures" / "synthetic-waltz" / "score.musicxml"
    fake = eng.Engine(name="fake", kind="cli", dir="fake", cmd=["{python}", str(script), "{input}", "{out}", str(answer)],
                      accepts=["pdf", "image"])
    monkeypatch.setattr(eng, "load_engines", lambda extra=None: {"fake": fake})
    run_dir = runner.run(["fake"], ["fixtures"], root=bench, run_name="t", log=lambda _: None)
    rows = runner.read_results(run_dir)
    assert len(rows) == 2 and all(r["status"] == "ok" for r in rows)
    waltz = next(r for r in rows if r["item"] == "fixtures/synthetic-waltz")
    assert waltz["strict_f1"] == 1.0
    assert "plus_lento_strict_f1" in waltz
    assert "| fake | fixtures |" in (run_dir / "summary.md").read_text(encoding="utf-8")
    # carrying on with the same run reads nothing again
    runner.run(["fake"], ["fixtures"], root=bench, run_name="t", log=lambda _: None)
    assert len(runner.read_results(run_dir)) == 2


def test_difficulty_ladder(tmp_path):
    from lento_bench.difficulty import difficulty

    def write(name: str, notes: str, staves: int = 1) -> Path:
        path = tmp_path / f"{name}.musicxml"
        path.write_text(f"""<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"><part-name>X</part-name>
</score-part></part-list><part id="P1"><measure number="1"><attributes><staves>{staves}</staves><clef><sign>F</sign>
<line>4</line></clef></attributes>{notes}</measure></part></score-partwise>""")
        return path

    def n(step: str, voice: str = "1", staff: str = "1", chord: bool = False) -> str:
        return (f"<note>{'<chord/>' if chord else ''}<pitch><step>{step}</step><octave>3</octave></pitch>"
                f"<duration>1</duration><voice>{voice}</voice><staff>{staff}</staff></note>")

    mono = difficulty(write("mono", n("C") + n("D") + n("E")))
    homo = difficulty(write("homo", n("C") + n("E", chord=True) + n("D") + n("F", chord=True)))
    poly = difficulty(write("poly", n("C") + n("D") + n("E", voice="2") + n("F", voice="2")))
    piano = difficulty(write("piano", n("C") + n("E", voice="2") + n("C", voice="5", staff="2"), staves=2))
    assert [d["level"] for d in (mono, homo, poly, piano)] == [1, 2, 3, 4]
    assert mono["score"] < homo["score"] < poly["score"] < piano["score"]


def test_cluster_intervals_count_pieces():
    from lento_bench.stats import cluster_ci, paired_gap

    # 10 photos of one piece say less than 10 pieces: the interval is wider
    one_piece = [("a", 0.9)] * 10 + [("b", 0.1)] * 10
    many = [(str(i), 0.9) for i in range(10)] + [(str(i + 10), 0.1) for i in range(10)]
    _, lo1, hi1 = cluster_ci(one_piece)
    _, lo2, hi2 = cluster_ci(many)
    assert hi1 - lo1 > hi2 - lo2
    rows = [{"engine": e, "item": f"s/{i}", "status": "ok", "strict_f1": v + (0.1 if e == "new" else 0), "group": str(i)}
            for e in ("new", "homr-lento") for i, v in enumerate([0.5, 0.6, 0.7, 0.8])]
    gap = paired_gap(rows, "new", "homr-lento")
    assert gap["gap"] == pytest.approx(0.1) and gap["low"] > 0


def test_pause_holds_until_resume(tmp_path, monkeypatch):
    from lento_bench.cli import main

    lines: list[str] = []
    runner.wait_while_paused(tmp_path, lines.append)
    assert lines == []  # not paused: straight on
    main(["--bench", str(tmp_path), "pause"])
    assert (tmp_path / runner.PAUSE).exists()
    naps = []

    def nap(_):
        naps.append(1)
        if len(naps) == 3:
            main(["--bench", str(tmp_path), "resume"])

    monkeypatch.setattr(runner.time, "sleep", nap)
    runner.wait_while_paused(tmp_path, lines.append)
    assert len(naps) == 3 and len(lines) == 2


def test_results_survive_an_abrupt_stop(tmp_path, monkeypatch):
    bench = tmp_path / "bench"
    sets.build(["fixtures"], bench, log=lambda _: None)
    monkeypatch.setattr(eng, "load_engines", lambda extra=None: {"fake": eng.Engine(name="fake", kind="cli")})
    monkeypatch.setattr(eng, "check", lambda e: eng.Availability(True, ""))
    reads = []

    def read(engine, source, target, pages=1):
        reads.append(source)
        return eng.Result("failed", 1.0)

    monkeypatch.setattr(eng, "run", read)
    go = lambda: runner.run(["fake"], ["fixtures"], root=bench, run_name="t", log=lambda _: None)  # noqa: E731
    results = go() / runner.RESULTS
    assert len(reads) == 2
    results.write_bytes(results.read_bytes().rstrip()[:-20])  # the last line cut off, as by a power cut
    go()
    assert len(reads) == 3 and len(runner.read_results(results.parent)) == 2  # only the cut-off one again
    go()
    assert len(reads) == 3
