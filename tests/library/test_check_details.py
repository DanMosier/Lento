"""The library details check (lento_library.check_details), against a fake IMSLP and MusicBrainz: no network."""

from __future__ import annotations

import json
import urllib.parse
from pathlib import Path

from lento_library import check_details as cd
from lento_library import lookup
from lento_library.library import COLUMNS, Library
from lento_library.metadata import Row, match

BEETHOVEN = """{{#fte:imslppage
| *****WORK INFO*****

|Work Title=Cello Sonata No.3
|Alternative Title=
|Opus/Catalogue Number=Op.69
|Key={{Key|A}}
|Number of Movements/Sections=3 movements:
# Allegro, ma non tanto ({{K|A}})
# Scherzo. Allegro molto ({{K|a}})
# Adagio cantabile ({{K|E}}) - Allegro vivace ({{K|A}})
|Year/Date of Composition=1808
|Piece Style=Romantic
|Instrumentation=cello, piano
|Tags=sonatas ; vc pf

| *****COMMENTS***** =
}}"""

BACH = """| *****WORK INFO*****
|Work Title=Cello Suite No.1
|Opus/Catalogue Number=BWV 1007
|Key={{key|G}}
|Number of Movements/Sections=7 movements:
# Prélude
# Allemande
# Courante
|Year/Date of Composition=1717-23
|Piece Style=Baroque
|Instrumentation=cello
| *****COMMENTS***** ="""


class Fake:
    """IMSLP's search and page text, and MusicBrainz's work search."""

    def __init__(self, pages: dict[str, str], redirects: dict[str, str] | None = None, mb: list[dict] | None = None):
        self.pages = pages
        self.redirects = redirects or {}
        self.mb = mb or []
        self.calls: list[str] = []

    def __call__(self, url: str) -> dict:
        self.calls.append(url)
        if url.startswith(cd.MB_API):
            return {"works": self.mb}
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        if q.get("list") == "search":
            want = set(lookup.words(q["srsearch"]))
            hits = [p for p in [*self.pages, *self.redirects] if len(want - set(lookup.words(p))) <= 1]  # roughly as IMSLP does
            return {"query": {"search": [{"title": p} for p in hits]}}
        if q.get("prop") == "revisions":
            title = self.redirects.get(q["titles"], q["titles"])
            return {"query": {"pages": {"1": {"title": title, "revisions": [{"*": self.pages.get(title, "")}]}}}}
        if q.get("list") in ("allpages", "categorymembers"):
            return {"query": {}}
        raise AssertionError(f"unexpected call {q}")


def sites(fake: Fake) -> cd.Sites:
    return cd.Sites(fetch=fake, pause=0)


def make_lib(tmp_path: Path, pieces: dict[str, dict[str, str]]) -> Library:
    lib = Library(tmp_path)
    rows = []
    for pid, fields in pieces.items():
        (tmp_path / "pieces" / pid).mkdir(parents=True)
        (tmp_path / "pieces" / pid / f"{pid}__score.pdf").write_bytes(b"%PDF")
        row = {c: "" for c in COLUMNS}
        row.update(piece_id=pid, file=f"{pid}__score.pdf", variant="score", **fields)
        rows.append(row)
    lib.write_catalog(rows)
    return lib


def test_key_names_and_wiki_markup() -> None:
    assert cd.key_name("A") == "A major"
    assert cd.key_name("a") == "A minor"
    assert cd.key_name("Bb") == "B-flat major"
    assert cd.key_name("f#") == "F-sharp minor"
    info = cd.work_info(BEETHOVEN)
    assert info["Work Title"] == "Cello Sonata No.3"
    assert info["Key"] == "A major"
    assert info["movements"] == ["Allegro, ma non tanto", "Scherzo. Allegro molto", "Adagio cantabile - Allegro vivace"]
    assert cd.full_title("Cello Sonata No.3", "A major", "Op.69") == "Cello Sonata No.3 in A major, Op.69"
    assert cd.full_title("Cello Concerto in B minor, Op.104", "B minor", "Op.104") == "Cello Concerto in B minor, Op.104"
    assert cd.composer_name("Beethoven, Ludwig van") == "Ludwig van Beethoven"


def test_a_redirect_is_followed_for_the_full_details() -> None:
    fake = Fake({"Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)": BEETHOVEN},
                {"Cello Sonata No.3 (Beethoven, Ludwig van)": "Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)"})
    s = cd.suggest("Cello Sonata 3", "beethoven", sites(fake))
    assert s and s["sure"] and s["source"] == "IMSLP"
    assert s["page"] == "Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)"
    assert s["found"] == {"composer": "Ludwig van Beethoven", "title": "Cello Sonata No.3 in A major, Op.69", "catalog_no": "Op.69",
                          "key": "A major", "year": "1808", "genre": "Romantic", "instrumentation": "cello, piano"}


def test_a_movement_keeps_its_name() -> None:
    fake = Fake({"Cello Suite No.1 in G major, BWV 1007 (Bach, Johann Sebastian)": BACH,
                 "English Suite No.1, BWV 806 (Bach, Johann Sebastian)": ""})
    s = cd.suggest("Cello Suite 1 Prelude bwv1007", "bach-js", sites(fake))
    assert s and s["found"]["title"] == "Cello Suite No.1 in G major, BWV 1007: Prélude"


def test_musicbrainz_when_imslp_has_nothing() -> None:
    fake = Fake({}, mb=[{"id": "abc", "title": "Le Grand Tango", "relations": [{"type": "composer", "artist": {"name": "Astor Piazzolla"}}]},
                        {"id": "x", "title": "Le Grand Tango", "relations": [{"type": "composer", "artist": {"name": "Someone Else"}}]}])
    s = cd.suggest("Le grand tango", "piazzolla", sites(fake))
    assert s and s["source"] == "MusicBrainz" and s["found"] == {"title": "Le Grand Tango", "composer": "Astor Piazzolla"}
    assert s["url"] == "https://musicbrainz.org/work/abc"
    assert cd.suggest("Something unheard of", "nobody", sites(Fake({}))) is None


def test_check_saves_suggestions_and_resumes(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {
        "beethoven_cello-sonata-3": {"composer": "Beethoven", "title": "Cello Sonata 3"},
        "popper_hungarian-rhapsody": {},
        "exercises_scales": {},  # never looked up
    })
    fake = Fake({"Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)": BEETHOVEN, "Hungarian Rhapsody, Op.68 (Popper, David)": ""})
    n = cd.check(lib, sites(fake), limit=1)
    assert (n["checked"], n["left"]) == (1, 1)
    data = cd.read_checks(lib)
    assert list(data["pieces"]) == ["beethoven_cello-sonata-3"] and (data["total"], data["checked"]) == (2, 1)
    assert data["pieces"]["beethoven_cello-sonata-3"]["was"] == {"composer": "Beethoven", "title": "Cello Sonata 3"}
    n = cd.check(lib, sites(fake))  # carries on with the one left
    assert (n["checked"], n["left"]) == (1, 0)
    assert cd.read_checks(lib)["pieces"]["popper_hungarian-rhapsody"]["found"]["title"] == "Hungarian Rhapsody, Op.68"
    calls = len(fake.calls)
    assert cd.check(lib, sites(fake))["checked"] == 0  # all checked: nothing asked online
    assert len(fake.calls) == calls


def request(lib: Library, step: str, pieces: dict) -> dict:
    (lib.root / "requests").mkdir(exist_ok=True)
    (lib.root / "requests" / f"details__{step}.json").write_text(json.dumps({"id": step, "step": step, "pieces": pieces}))
    [res] = cd.handle_requests(lib)
    assert not (lib.root / "requests" / f"details__{step}.json").exists()
    return res


def test_lock_writes_the_details_and_the_check_leaves_it_alone(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"beethoven_cello-sonata-3": {"composer": "Beethoven", "title": "Cello Sonata 3", "notes": "mine"}})
    fake = Fake({"Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)": BEETHOVEN})
    cd.check(lib, sites(fake))
    found = cd.read_checks(lib)["pieces"]["beethoven_cello-sonata-3"]["found"]
    res = request(lib, "lock", {"beethoven_cello-sonata-3": {**found, "year": "1807-08", "notes": "not a field it may set"}})
    assert res["ok"] and res["rebuilt"]
    [row] = lib.catalog()
    assert (row["title"], row["year"], row["locked"], row["notes"]) == ("Cello Sonata No.3 in A major, Op.69", "1807-08", "yes", "mine")
    piece = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"][0]
    assert piece["locked"] is True and piece["title"] == "Cello Sonata No.3 in A major, Op.69"
    assert "beethoven_cello-sonata-3" not in cd.read_checks(lib)["pieces"]
    assert json.loads((tmp_path / "requests" / cd.ANSWERS).read_text())["recent"][-1]["id"] == "lock"

    # Daniel edits it by hand afterwards: the check never looks again, and a sheet import doesn't overwrite it
    row["title"] = "My own title"
    lib.write_catalog([row])
    calls = len(fake.calls)
    assert cd.check(lib, sites(fake))["checked"] == 0 and len(fake.calls) == calls
    assert lib.catalog()[0]["title"] == "My own title"
    _, report, changed = match(lib, [Row("Beethoven", "My own title", {"year": "1999"})], overwrite=True)
    assert changed == 0 and report == []

    # until it is unlocked: then it is checked afresh
    assert request(lib, "unlock", {"beethoven_cello-sonata-3": {}})["ok"]
    assert lib.catalog()[0]["locked"] == ""
    assert cd.check(lib, sites(fake))["checked"] == 1


def test_keep_mine_locks_without_changing_anything(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"popper_hungarian-rhapsody": {"title": "Hungarian Rhapsody"}})
    res = request(lib, "lock", {"popper_hungarian-rhapsody": {}, "nobody_nothing": {}})
    assert res["ok"] and res["problems"] == ["nobody_nothing: not in the library"]
    [row] = lib.catalog()
    assert (row["title"], row["locked"]) == ("Hungarian Rhapsody", "yes")


def test_recheck_forgets_a_check(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"popper_hungarian-rhapsody": {}})
    cd.check(lib, sites(Fake({})))
    assert cd.read_checks(lib)["pieces"]["popper_hungarian-rhapsody"].get("found") is None
    request(lib, "recheck", {"popper_hungarian-rhapsody": {}})
    assert cd.read_checks(lib)["pieces"] == {}
    assert request(lib, "bogus", {})["ok"] is False


def test_a_piece_without_a_catalog_row_gets_one_when_locked(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {})
    (tmp_path / "pieces" / "elgar_salut-damour").mkdir(parents=True)
    (tmp_path / "pieces" / "elgar_salut-damour" / "elgar_salut-damour__cello.pdf").write_bytes(b"%PDF")
    request(lib, "lock", {"elgar_salut-damour": {"title": "Salut d'amour, Op.12"}})
    [row] = lib.catalog()
    assert (row["file"], row["variant"], row["title"], row["locked"]) == ("elgar_salut-damour__cello.pdf", "cello", "Salut d'amour, Op.12", "yes")


def test_lookup_looks_up_one_piece_now_even_when_locked_and_changes_nothing(tmp_path: Path, monkeypatch) -> None:
    lib = make_lib(tmp_path, {"beethoven_cello-sonata-3": {"composer": "Beethoven", "title": "Cello Sonata 3", "locked": "yes"}})
    monkeypatch.setattr(cd, "_lookup_sites", sites(Fake({"Cello Sonata No.3, Op.69 (Beethoven, Ludwig van)": BEETHOVEN})))
    res = request(lib, "lookup", {"beethoven_cello-sonata-3": {}})
    assert res["ok"], res
    found = res["results"]["beethoven_cello-sonata-3"]["found"]
    assert found["title"] == "Cello Sonata No.3 in A major, Op.69"
    [row] = lib.catalog()
    assert (row["title"], row["locked"]) == ("Cello Sonata 3", "yes")  # nothing written until saved
    assert "beethoven_cello-sonata-3" not in cd.read_checks(lib)["pieces"]  # locked: PDF review doesn't list it


def test_lookup_offline_says_so(tmp_path: Path, monkeypatch) -> None:
    lib = make_lib(tmp_path, {"popper_hungarian-rhapsody": {}})

    def down(url: str) -> dict:
        raise OSError("no connection")

    monkeypatch.setattr(cd, "_lookup_sites", cd.Sites(fetch=down, pause=0))
    res = request(lib, "lookup", {"popper_hungarian-rhapsody": {}})
    assert not res["ok"] and "couldn't look it up" in res["problems"][0]


def test_save_writes_the_level_too(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"popper_hungarian-rhapsody": {"title": "Hungarian Rhapsody"}})
    assert request(lib, "lock", {"popper_hungarian-rhapsody": {"level": "Advanced", "genre": "Romantic"}})["ok"]
    [row] = lib.catalog()
    assert (row["level"], row["genre"], row["locked"]) == ("Advanced", "Romantic", "yes")


def test_a_youtube_recording_is_saved_kept_and_taken_off(tmp_path: Path) -> None:
    lib = make_lib(tmp_path, {"elgar_salut-damour": {"title": "Salut d'amour", "level": "4"}})
    assert request(lib, "lock", {"elgar_salut-damour": {"youtube": "https://youtu.be/dQw4w9WgXcQ?t=90"}})["ok"]
    [row] = lib.catalog()
    assert (row["youtube"], row["level"], row["locked"]) == ("https://youtu.be/dQw4w9WgXcQ?t=90", "4", "yes")
    piece = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"][0]
    assert piece["youtube"] == "https://youtu.be/dQw4w9WgXcQ?t=90"

    # other saves leave it alone; something that isn't a plain YouTube link is never written
    request(lib, "lock", {"elgar_salut-damour": {"year": "1888"}})
    request(lib, "lock", {"elgar_salut-damour": {"youtube": "javascript:alert(1)"}})
    assert lib.catalog()[0]["youtube"] == "https://youtu.be/dQw4w9WgXcQ?t=90"

    # an empty link takes it off (the one field a blank clears)
    request(lib, "lock", {"elgar_salut-damour": {"youtube": "", "title": ""}})
    [row] = lib.catalog()
    assert (row["youtube"], row["title"]) == ("", "Salut d'amour")
    assert "youtube" not in json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"][0]


def test_several_detail_edits_write_library_json_once(tmp_path: Path, monkeypatch) -> None:
    lib = make_lib(tmp_path, {"beethoven_cello-sonata-3": {"title": "Cello Sonata 3"}, "popper_hungarian-rhapsody": {"title": "Hungarian Rhapsody"}})
    (lib.root / "requests").mkdir(exist_ok=True)
    for i, pid in enumerate(["beethoven_cello-sonata-3", "popper_hungarian-rhapsody"]):
        (lib.root / "requests" / f"details__e{i}.json").write_text(json.dumps({"id": f"e{i}", "step": "lock", "pieces": {pid: {}}}))
    writes = []
    real = Library.write_index
    monkeypatch.setattr(Library, "write_index", lambda self, why="": writes.append(1) or real(self, why))
    results = cd.handle_requests(lib)
    assert len(results) == 2 and all(r["ok"] and r["rebuilt"] for r in results)
    assert len(writes) == 1
    assert all(p["locked"] for p in json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"])
