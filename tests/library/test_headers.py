"""Score headers from the library (lento_library/headers.py): each MusicXML gets the piece's catalog title, composer
and year, printed at a moderate size; only the header changes; the old one can be put back."""

from __future__ import annotations

import os
import shutil
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import pytest

from lento_library import cli, headers, make_pdfs
from lento_library.library import COLUMNS, Library

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "synthetic" / "synthetic_waltz.musicxml"
BACH = {"title": "Suite No. 1 in G major, BWV 1007: Prelude", "composer": "Johann Sebastian Bach", "year": "c. 1720"}


def head(data: bytes) -> ET.Element:
    _, header, _ = headers.split_header(data)
    return ET.fromstring(b"<h>" + header + b"</h>")


def credits(data: bytes) -> list[tuple[str, str, str]]:
    return [(c.findtext("credit-type") or "", headers._text(c), c.find("credit-words").get("font-size") or "")
            for c in head(data).findall("credit")]


def library(root: Path, rows: list[dict[str, str]], suffix: str = ".musicxml") -> Library:
    lib = Library(root)
    for r in rows:
        folder = root / "pieces" / r["piece_id"]
        folder.mkdir(parents=True, exist_ok=True)
        xml = folder / f"{r['piece_id']}__score{suffix}"
        if suffix == ".mxl":
            with zipfile.ZipFile(xml, "w") as zf:
                zf.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>')
                zf.writestr("score.xml", FIXTURE.read_bytes())
        else:
            shutil.copyfile(FIXTURE, xml)
    lib.write_catalog([{**{c: "" for c in COLUMNS}, "file": f"{r['piece_id']}__score.pdf", **r} for r in rows])
    return lib


def test_title_composer_and_year_go_in_the_header_and_nothing_else_changes():
    data = FIXTURE.read_bytes()
    new = headers.rewrite(data, BACH)
    h = head(new)
    assert h.findtext("work/work-title") == BACH["title"]
    assert h.find("movement-title") is None  # would show as a second title in the app
    assert h.findtext("identification/creator[@type='composer']") == "Johann Sebastian Bach"
    assert h.findtext("identification/miscellaneous/miscellaneous-field[@name='year']") == "c. 1720"
    assert [e.tag for e in h.find("identification")] == ["creator", "encoding", "miscellaneous"]  # MusicXML's order
    assert credits(new) == [("title", BACH["title"], headers.TITLE_PT),
                            ("composer", "Johann Sebastian Bach (c. 1720)", headers.COMPOSER_PT)]
    # the prolog and every bar are byte for byte the same
    assert new.split(b"<score-partwise")[0] == data.split(b"<score-partwise")[0]
    assert new[new.index(b"<part-list"):] == data[data.index(b"<part-list"):]
    ET.fromstring(new)  # still well-formed
    assert headers.rewrite(new, BACH) is None  # already in step: left alone


def test_credits_are_placed_on_the_page_at_a_moderate_size():
    new = headers.rewrite(FIXTURE.read_bytes(), BACH)
    title, composer = (c.find("credit-words") for c in head(new).findall("credit"))
    # no page-layout in the file: A4 at its scaling (40 tenths per 7 mm) is 1200 x 1697 tenths
    assert (title.get("justify"), float(title.get("default-x")), float(title.get("default-y"))) == ("center", 600, 1697 - headers.MARGIN)
    assert composer.get("justify") == "right" and float(composer.get("default-x")) == 1200 - headers.MARGIN
    assert float(composer.get("default-y")) < float(title.get("default-y"))
    assert 16 <= int(headers.TITLE_PT) <= 22 and 9 <= int(headers.COMPOSER_PT) <= 12


def test_old_title_credits_go_but_other_credits_stay():
    data = FIXTURE.read_bytes().replace(b"<part-list>", b"""<credit page="1"><credit-words font-size="48" justify="center">Synthetic Waltz</credit-words></credit>
  <credit page="1"><credit-type>title</credit-type><credit-words font-size="36">CELLO SUITE</credit-words></credit>
  <credit page="1"><credit-type>rights</credit-type><credit-words>Public domain</credit-words></credit>
  <credit page="1"><credit-words>Edited by A. Cellist</credit-words></credit>
  <part-list>""", 1)
    got = credits(headers.rewrite(data, BACH))
    assert [c[1] for c in got] == [BACH["title"], "Johann Sebastian Bach (c. 1720)", "Public domain", "Edited by A. Cellist"]


def test_only_what_the_catalog_has_is_used():
    data = FIXTURE.read_bytes()
    new = headers.rewrite(data, {"composer": "Bach"})
    h = head(new)
    assert h.findtext("work/work-title") == "Synthetic Waltz"  # no title in the catalog: the file's own is kept
    assert h.find("movement-title") is not None
    assert h.findtext("identification/creator[@type='composer']") == "Bach"
    assert h.find("identification/miscellaneous") is None
    assert credits(new) == [("title", "Synthetic Waltz", "20"), ("composer", "Bach", "11")]
    assert headers.rewrite(new, {"composer": "Bach"}) is None


def test_a_changed_font_size_is_put_right():
    new = headers.rewrite(FIXTURE.read_bytes(), BACH)
    big = new.replace(b'font-size="20"', b'font-size="40"')
    assert credits(headers.rewrite(big, BACH))[0][2] == "20"


def test_watcher_job_syncs_once_and_quickly_skips_unchanged_files(tmp_path):
    lib = library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}, {"piece_id": "elgar_concerto"}])
    n = headers.run(lib, say=lambda s: None)
    assert (n["checked"], n["changed"], n["failed"], n["left"]) == (1, 1, 0, 0)  # elgar has no details to use
    xml = tmp_path / "pieces" / "bach_suite-1" / "bach_suite-1__score.musicxml"
    assert head(xml.read_bytes()).findtext("work/work-title") == BACH["title"]
    assert not xml.with_name(xml.name + ".orig").exists()  # not a correction: homr's learning must not see one
    assert headers.todo(lib) == []  # nothing changed since: not even read again
    rows = lib.catalog()
    rows[0]["title"] = "Cello Suite No. 1: Prelude"  # edited in the app
    lib.write_catalog(rows)
    assert [x.name for x, _ in headers.todo(lib)] == [xml.name]
    assert headers.run(lib, say=lambda s: None)["changed"] == 1
    assert head(xml.read_bytes()).findtext("work/work-title") == "Cello Suite No. 1: Prelude"


def test_undo_puts_back_the_original_header(tmp_path):
    lib = library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}])
    xml = tmp_path / "pieces" / "bach_suite-1" / "bach_suite-1__score.musicxml"
    headers.run(lib, say=lambda s: None)
    rows = lib.catalog()
    rows[0]["year"] = "1720"
    lib.write_catalog(rows)
    headers.run(lib, say=lambda s: None)  # a second change keeps the first "before"
    assert headers.undo(lib, say=lambda s: None) == 1
    assert xml.read_bytes() == FIXTURE.read_bytes()


def test_dry_run_changes_nothing(tmp_path):
    lib = library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}])
    n = headers.run(lib, dry_run=True, say=lambda s: None)
    assert n["changed"] == 1
    assert (tmp_path / "pieces" / "bach_suite-1" / "bach_suite-1__score.musicxml").read_bytes() == FIXTURE.read_bytes()
    assert not (tmp_path / "requests" / headers.STATE_FILE).exists()


def test_compressed_mxl(tmp_path):
    lib = library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}], suffix=".mxl")
    assert headers.run(lib, say=lambda s: None)["changed"] == 1
    mxl = tmp_path / "pieces" / "bach_suite-1" / "bach_suite-1__score.mxl"
    with zipfile.ZipFile(mxl) as zf:
        assert "META-INF/container.xml" in zf.namelist()
        assert head(zf.read("score.xml")).findtext("work/work-title") == BACH["title"]


def test_unreadable_file_is_noted_and_not_tried_again_until_it_changes(tmp_path):
    lib = library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}])
    xml = tmp_path / "pieces" / "bach_suite-1" / "bach_suite-1__score.musicxml"
    xml.write_text("not music")
    assert headers.run(lib, say=lambda s: None)["failed"] == 1
    assert headers.todo(lib) == []
    shutil.copyfile(FIXTURE, xml)
    os.utime(xml, (1, 1))
    assert headers.run(lib, say=lambda s: None)["changed"] == 1


def test_cli(tmp_path, capsys):
    library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}])
    assert cli.main(["headers", "--dry-run", "--root", str(tmp_path)]) == 0
    assert "1 would change" in capsys.readouterr().out
    assert cli.main(["headers", "--root", str(tmp_path)]) == 0
    assert (tmp_path / "library.json").is_file()
    assert cli.main(["headers", "--undo", "--root", str(tmp_path)]) == 0
    assert (tmp_path / "pieces" / "bach_suite-1" / "bach_suite-1__score.musicxml").read_bytes() == FIXTURE.read_bytes()


def test_verovio_copy_puts_the_composer_on_its_own_line():
    new = headers.rewrite(FIXTURE.read_bytes(), BACH)
    drawn, ours = headers.for_verovio(new)
    assert ours
    composer = next(c for c in head(drawn).findall("credit") if c.findtext("credit-type") == "composer")
    assert composer.find("credit-words").get("valign") == "bottom"
    assert headers.for_verovio(FIXTURE.read_bytes()) == (FIXTURE.read_bytes(), False)


def test_verovio_title_is_drawn_bigger():
    pytest.importorskip("verovio")
    import re

    xml = headers.rewrite(FIXTURE.read_bytes(), BACH)
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "s.musicxml"
        p.write_bytes(xml)
        svg = make_pdfs.verovio_pages(p)[0]
    pg = svg[svg.index("pgHead"):]
    sizes = [float(s) for s in re.findall(r'<tspan font-size="([\d.]+)px">[^<\s]', pg)[:2]]
    ys = [float(y) for y in re.findall(r'class="rend" x="\d+" y="([\d.]+)"', pg)[:2]]
    assert sizes[0] == pytest.approx(sizes[1] * make_pdfs.TITLE_SCALE, abs=1)
    assert ys[1] > ys[0]  # composer below the title


def test_watcher_job_gives_way_to_conversions(tmp_path):
    from lento_library import watch

    lib = library(tmp_path, [{"piece_id": "bach_suite-1", **BACH}])
    (tmp_path / "requests").mkdir(exist_ok=True)
    (tmp_path / "requests" / "convert__bach_suite-1__score.json").write_text("{}")
    assert watch.sync_headers(lib)["changed"] == 0  # a conversion was asked for: that first
    (tmp_path / "requests" / "convert__bach_suite-1__score.json").unlink()
    assert watch.sync_headers(lib)["changed"] == 1


def test_an_untyped_title_printed_big_at_the_top_is_replaced():
    """Seen in a MuseScore 2 file of Daniel's: work-title "Title", and the printed title an untyped credit."""
    data = FIXTURE.read_bytes().replace(b"<part-list>", b"""<credit page="1"><credit-words default-x="600" default-y="1620" justify="center" font-size="24">Evangelion Opening</credit-words></credit>
  <credit page="1"><credit-words default-x="600" default-y="1560" justify="center" font-size="12">for cello and piano</credit-words></credit>
  <credit page="1"><credit-words default-x="600" default-y="100" justify="center" font-size="24">Fine</credit-words></credit>
  <part-list>""", 1)
    got = [c[1] for c in credits(headers.rewrite(data, BACH))]
    assert got == [BACH["title"], "Johann Sebastian Bach (c. 1720)", "for cello and piano", "Fine"]
