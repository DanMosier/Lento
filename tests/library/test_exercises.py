"""The generated practice days: every key makes valid MusicXML, and `lento-library exercise` files them."""

import json
import xml.etree.ElementTree as ET

import pytest

from lento_library import cli, exercises
from lento_library.library import Library


@pytest.mark.parametrize("key", exercises.KEYS)
def test_every_key_makes_a_full_day(key):
    title, xml = exercises.galamian_day(key)
    root = ET.fromstring(xml.split("\n", 2)[2])  # past the XML declaration and DOCTYPE
    measures = root.findall("./part/measure")
    assert title.startswith("Galamian-Style Day in ")
    assert len(measures) > 90
    # every bar is exactly 4/4: notes (not chord tones) add up to 4 quarters of 48 divisions
    for m in measures:
        total = sum(int(n.findtext("duration")) for n in m.findall("note") if n.find("chord") is None)
        assert total == 4 * 48, f"{key}: bar {m.get('number')} has {total}"
    assert len(root.findall(".//fingering")) > 150
    assert root.find(".//words").text.startswith("Part 1")


def test_same_output_every_time():
    assert exercises.galamian_day("g") == exercises.galamian_day("g")


def test_command_files_pieces_once(tmp_path, monkeypatch):
    monkeypatch.setattr("lento_library.musescore.find", lambda explicit=None: None)  # no MuseScore here
    assert cli.main(["exercise", "--key", "g", "e-flat", "--root", str(tmp_path)]) == 0
    lib = Library(tmp_path)
    ids = [r["piece_id"] for r in lib.catalog()]
    assert ids == ["exercises_galamian-day-g-major", "exercises_galamian-day-e-flat-major"]
    assert (tmp_path / "pieces/exercises_galamian-day-g-major/exercises_galamian-day-g-major__score.musicxml").is_file()
    index = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert {p["id"] for p in index["pieces"]} >= set(ids)
    # running again keeps what is there and adds no second catalog row
    assert cli.main(["exercise", "--key", "g", "--root", str(tmp_path)]) == 0
    assert cli.main(["exercise", "--key", "g", "--overwrite", "--root", str(tmp_path)]) == 0
    assert [r["piece_id"] for r in Library(tmp_path).catalog()] == ids


def test_unknown_key_is_refused(tmp_path):
    assert cli.main(["exercise", "--key", "h", "--root", str(tmp_path)]) == 2


def test_check_accepts_a_day_without_pdf(tmp_path, monkeypatch):
    monkeypatch.setattr("lento_library.musescore.find", lambda explicit=None: None)
    cli.main(["exercise", "--key", "c", "--root", str(tmp_path)])
    rep = Library(tmp_path).check()
    assert rep.problems == []
    assert any("no PDF yet" in n for n in rep.notes)
