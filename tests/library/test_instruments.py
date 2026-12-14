"""Reading a MusicXML score's instruments and the Library's instrumentation rules (order, "Multiple", ensemble)."""

from __future__ import annotations

import csv
from pathlib import Path

from lento_library.instruments import instrumentation, read_instruments
from lento_library.library import COLUMNS, Library, piece_instrumentation


def score(parts: str, extra: str = "", head: str = "") -> bytes:
    return (f"<score-partwise>{head}<part-list>{parts}</part-list>{extra}"
            '<part id="P1"><measure number="1"/></part></score-partwise>').encode()


def sp(pid: str, name: str, instrument: str = "") -> str:
    inst = f'<score-instrument id="{pid}-I1"><instrument-name>{instrument}</instrument-name></score-instrument>' if instrument else ""
    return f'<score-part id="{pid}"><part-name>{name}</part-name>{inst}</score-part>'


def test_reads_part_names_in_the_scores_order() -> None:
    names, ensemble = read_instruments(score(sp("P1", "Violoncello") + sp("P2", "Piano")))
    assert names == ["Violoncello", "Piano"]  # top staff first, not A-Z
    assert ensemble == ""


def test_falls_back_to_the_instrument_name_and_skips_generic_names() -> None:
    names, _ = read_instruments(score(sp("P1", "", "Cello") + sp("P2", "MusicXML Part", "Harp") + sp("P3", "Part 3")))
    assert names == ["Cello", "Harp"]


def test_homr_voice_is_not_an_instrument_but_a_real_voice_part_is() -> None:
    assert read_instruments(score(sp("P1", "Voice")), "homr 0.3")[0] == []
    assert read_instruments(score(sp("P1", "Voice") + sp("P2", "Piano")), "MuseScore 4.4")[0] == ["Voice", "Piano"]


def test_repeated_names_count_once_and_line_breaks_are_tidied() -> None:
    names, _ = read_instruments(score(sp("P1", "Violin") + sp("P2", "Violin") + sp("P3", "Viola\n  da gamba")))
    assert names == ["Violin", "Viola da gamba"]


def test_a_group_bracketing_the_whole_score_names_the_ensemble() -> None:
    parts = ('<part-group type="start" number="1"><group-name>String Quartet</group-name></part-group>'
             + sp("P1", "Violin I") + sp("P2", "Violin II") + sp("P3", "Viola") + sp("P4", "Cello")
             + '<part-group type="stop" number="1"/>')
    assert read_instruments(score(parts))[1] == "String Quartet"


def test_a_section_group_is_not_an_ensemble() -> None:
    parts = (sp("P1", "Flute") + '<part-group type="start" number="1"><group-name>Strings</group-name></part-group>'
             + sp("P2", "Violin") + sp("P3", "Cello") + '<part-group type="stop" number="1"/>')
    assert read_instruments(score(parts))[1] == ""


def test_an_ensemble_field_in_identification_is_read() -> None:
    head = ('<identification><miscellaneous><miscellaneous-field name="ensemble">Symphony orchestra'
            "</miscellaneous-field></miscellaneous></identification>")
    assert read_instruments(score(sp("P1", "Flute"), head=head))[1] == "Symphony orchestra"


def test_unreadable_files_give_nothing() -> None:
    assert read_instruments(b"not xml") == ([], "")
    assert read_instruments(b"<part-list><score-part></part-list>") == ([], "")


def test_instrumentation_rules() -> None:
    assert instrumentation(["Cello"]) == "Cello"
    assert instrumentation(["Violin", "Cello", "Piano"]) == "Violin, Cello, Piano"  # 3 is still listed
    assert instrumentation(["Piano", "Cello"], ordered=False) == "Cello, Piano"  # no order: A-Z
    assert instrumentation(["Flute", "Oboe", "Violin", "Cello"]) == "Multiple"
    assert instrumentation(["Flute", "Oboe", "Violin", "Cello"], "Chamber orchestra") == "Chamber orchestra"
    assert instrumentation(["Cello"], "Cello ensemble") == "Cello ensemble"
    assert instrumentation([]) == ""


def test_a_pieces_files_combine() -> None:
    # the piano score holds both parts, in its order
    assert piece_instrumentation([(["Cello"], ""), (["Cello", "Piano"], "")]) == "Cello, Piano"
    # separate part files give no order between them: A-Z
    assert piece_instrumentation([(["Violoncello"], ""), (["Piano"], "")]) == "Piano, Violoncello"
    assert piece_instrumentation([(["Cello"], ""), ([], "Symphony orchestra")]) == "Symphony orchestra"
    assert piece_instrumentation([]) == ""


def write_piece(root: Path, pid: str, xml: bytes) -> None:
    folder = root / "pieces" / pid
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{pid}__x.pdf").write_bytes(b"%PDF")
    (folder / f"{pid}__x.musicxml").write_bytes(xml)


def test_index_fills_instrumentation_from_musicxml_but_never_over_the_catalog(tmp_path: Path, monkeypatch) -> None:
    from lento_library import library

    (tmp_path / "pieces").mkdir()
    with (tmp_path / "catalog.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        w.writerow({c: "" for c in COLUMNS} | {"piece_id": "faure_elegie", "file": "faure_elegie__x.pdf", "variant": "x",
                                              "title": "Elegie", "composer": "Faure", "instrumentation": "Cello and orchestra"})
    write_piece(tmp_path, "faure_elegie", score(sp("P1", "Violoncello") + sp("P2", "Piano")))
    write_piece(tmp_path, "saint-saens_swan", score(sp("P1", "Violoncello") + sp("P2", "Piano")))
    write_piece(tmp_path, "beethoven_symphony-9", score("".join(sp(f"P{i}", n) for i, n in
                                                                enumerate(["Flute", "Oboe", "Clarinet", "Horn", "Violin"], 1))))
    pieces = {p["id"]: p for p in Library(tmp_path).index()["pieces"]}
    assert pieces["faure_elegie"]["instrumentation"] == "Cello and orchestra"  # typed by hand: kept
    assert "instrumentation_from_musicxml" not in pieces["faure_elegie"]
    assert pieces["saint-saens_swan"]["instrumentation"] == "Violoncello, Piano"
    assert pieces["saint-saens_swan"]["instrumentation_from_musicxml"] is True
    assert pieces["beethoven_symphony-9"]["instrumentation"] == "Multiple"
    assert "names" not in pieces["saint-saens_swan"]["files"][0]  # kept out of each file's entry

    # the next rebuild reads the names from the size cache, not the scores, and gives the same answer
    monkeypatch.setattr(library, "score_size", lambda p: (_ for _ in ()).throw(AssertionError(f"re-read {p.name}")))
    again = {p["id"]: p for p in Library(tmp_path).index()["pieces"]}
    assert again["saint-saens_swan"]["instrumentation"] == "Violoncello, Piano"
