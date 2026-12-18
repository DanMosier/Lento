"""The online lookup (lento_library.lookup), against a fake IMSLP: no network."""

from __future__ import annotations

import json
import urllib.parse
from pathlib import Path

from lento_library import lookup
from lento_library import organize as org
from lento_library.library import Library

FIELDS = ["batch", "source", "piece_id", "variant", "action", "composer", "title", "note"]


class FakeImslp:
    """Answers the API calls lookup makes: title search by words, category listings, members."""

    def __init__(self, pages: list[str], categories: dict[str, list[str]] | None = None):
        self.pages = pages
        self.categories = categories or {}
        self.calls: list[dict[str, str]] = []

    def __call__(self, url: str) -> dict:
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        self.calls.append(q)
        if q.get("list") == "search":
            want = set(lookup.words(q["srsearch"]))
            hits = [p for p in self.pages if want <= set(lookup.words(p))]
            return {"query": {"search": [{"title": p} for p in hits[: int(q["srlimit"])]]}}
        if q.get("list") == "allpages":
            names = [c for c in self.categories if c.startswith(q["apprefix"])]
            return {"query": {"allpages": [{"title": "Category:" + c} for c in names]}}
        if q.get("prop") == "categoryinfo":
            titles = q["titles"].split("|")
            return {"query": {"pages": {str(i): {"title": t, "categoryinfo": {"pages": len(self.categories.get(t[9:], []))}}
                                        for i, t in enumerate(titles)}}}
        if q.get("list") == "categorymembers":
            return {"query": {"categorymembers": [{"title": p} for p in self.categories.get(q["cmtitle"][9:], [])]}}
        raise AssertionError(f"unexpected call {q}")


def site(fake: FakeImslp) -> lookup.Imslp:
    return lookup.Imslp(fetch=fake, pause=0)


def make_plan(tmp_path: Path, rows: list[dict[str, str]]) -> Library:
    for r in rows:
        r.setdefault("batch", "inbox/New downloads (to file)")
        r.setdefault("variant", "score")
        r.setdefault("action", "move")
        for f in FIELDS:
            r.setdefault(f, "")
    org.write_csv(tmp_path / org.PLAN, FIELDS, rows)
    return Library(tmp_path)


def test_score_prefers_the_right_piece() -> None:
    mine = lookup.words("Cello Sonata No 1")
    assert lookup.score(mine, "brahms", "Cello Sonata No.1, Op.38 (Brahms, Johannes)") >= lookup.SURE
    assert lookup.score(mine, "brahms", "Piano Sonata No.1, Op.1 (Brahms, Johannes)") < lookup.MAYBE  # not the piano one
    assert lookup.score(mine, "brahms", "Cello Sonata No.2, Op.99 (Brahms, Johannes)") < lookup.MAYBE  # nor No.2
    assert lookup.score(mine, "beethoven", "Cello Sonata No.1, Op.5 No.1 (Beethoven, Ludwig van)") >= lookup.SURE
    assert lookup.score(mine, "brahms", "Cello Sonata No.1, Op.5 No.1 (Beethoven, Ludwig van)") < lookup.MAYBE  # composer
    concerto = lookup.words("Cello Concerto in B minor")
    assert lookup.score(concerto, "dvorak", "Cello Concerto in A major, B.10 (Dvořák, Antonín)") < lookup.MAYBE  # key
    assert lookup.score(concerto, "dvorak", "Cello Concerto in B minor, Op.104 (Dvořák, Antonín)") >= lookup.SURE
    assert lookup.score(["kol", "nidrei"], "", "List of works by Bruch (Bruch, Max)") == 0


def test_a_sure_match_renames_the_pdf_and_its_musicxml(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [
        {"source": "inbox/New downloads (to file)/popper hungarian rhapsody.pdf", "piece_id": "popper_hungarian-rhapsody",
         "composer": "Popper", "title": "hungarian rhapsody", "note": "no composer found"},
        {"source": "inbox/New downloads (to file)/popper hungarian rhapsody.mxl", "piece_id": "popper_hungarian-rhapsody",
         "composer": "Popper", "title": "hungarian rhapsody"},
    ])
    fake = FakeImslp(["Hungarian Rhapsody, Op.68 (Popper, David)", "Hungarian Dances (Brahms, Johannes)"])
    n = lookup.lookup_plan(lib, site(fake))
    assert (n["looked"], n["renamed"], n["left"]) == (1, 1, 0)
    rows = org.read_csv(tmp_path / org.PLAN)
    for r in rows:
        assert (r["piece_id"], r["composer"], r["title"]) == ("popper_hungarian-rhapsody-op-68", "David Popper", "Hungarian Rhapsody, Op.68")
        assert r["note"] == "IMSLP: Hungarian Rhapsody, Op.68 (Popper, David)"
    assert {r["variant"] for r in rows} == {"score"}  # a .pdf and a .mxl may share a variant

    calls = len(fake.calls)
    assert lookup.lookup_plan(lib, site(fake))["looked"] == 0  # looked up once only
    assert len(fake.calls) == calls


def test_a_likely_match_only_goes_in_the_note(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [{"source": "inbox/New downloads (to file)/swan.pdf", "piece_id": "unknown_swan-cello-piano",
                                "title": "Swan cello piano"}])
    fake = FakeImslp(["The Silver Swan (Gibbons, Orlando)"])
    n = lookup.lookup_plan(lib, site(fake))
    assert (n["renamed"], n["maybe"]) == (0, 1)
    [r] = org.read_csv(tmp_path / org.PLAN)
    assert r["piece_id"] == "unknown_swan-cello-piano"  # unchanged: Gibbons isn't a composer the library knows
    assert r["note"] == "IMSLP maybe: The Silver Swan (Gibbons, Orlando)"


def test_an_unknown_composer_is_filled_in_for_a_known_one(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [{"source": "inbox/New downloads (to file)/Danse macabre.pdf", "piece_id": "unknown_danse-macabre",
                                "title": "Danse macabre"}])
    fake = FakeImslp(["Danse Macabre (Bates, C.M.)", "Danse macabre, Op.40 (Saint-Saëns, Camille)"])
    assert lookup.lookup_plan(lib, site(fake))["renamed"] == 1
    [r] = org.read_csv(tmp_path / org.PLAN)
    assert (r["piece_id"], r["composer"]) == ("saint-saens_danse-macabre-op-40", "Camille Saint-Saëns")


def test_an_accented_title_is_found_in_the_composers_own_list(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [{"source": "inbox/New downloads (to file)/faure sicilienne.pdf", "piece_id": "faure_sicilienne",
                                "composer": "Faure", "title": "sicilienne"}])
    fake = FakeImslp([], {"Faure, Jean-Baptiste": ["Crucifix (Faure, Jean-Baptiste)"], "Faure, Gabriel": [],
                          "Fauré, Gabriel": ["Sicilienne, Op.78 (Fauré, Gabriel)", "Élégie, Op.24 (Fauré, Gabriel)"]})
    assert lookup.lookup_plan(lib, site(fake))["renamed"] == 1
    [r] = org.read_csv(tmp_path / org.PLAN)
    assert (r["piece_id"], r["title"]) == ("faure_sicilienne-op-78", "Sicilienne, Op.78")


def test_two_downloads_of_one_piece_get_numbered_variants(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [
        {"source": "inbox/New downloads (to file)/Kol Nidrei.pdf", "piece_id": "bruch_kol-nidrei", "title": "Kol Nidrei"},
        {"source": "inbox/New downloads (to file)/bruch-kol-nidrei-op47.pdf", "piece_id": "bruch_kol-nidrei-op47", "title": "Kol Nidrei op47"},
    ])
    fake = FakeImslp(["Kol Nidrei, Op.47 (Bruch, Max)"])
    assert lookup.lookup_plan(lib, site(fake))["renamed"] == 2
    rows = org.read_csv(tmp_path / org.PLAN)
    assert [(r["piece_id"], r["variant"]) for r in rows] == [("bruch_kol-nidrei-op-47", "score"), ("bruch_kol-nidrei-op-47", "score-2")]


def test_edits_from_the_app_are_never_looked_over(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [{"source": "inbox/New downloads (to file)/Kol Nidrei.pdf", "piece_id": "bruch_kol-nidrei", "title": "Kol Nidrei"}])
    org.edit_plan(lib, {"inbox/New downloads (to file)/Kol Nidrei.pdf": {"piece_id": "bruch_kol-nidrei-mine"}})
    fake = FakeImslp(["Kol Nidrei, Op.47 (Bruch, Max)"])
    assert lookup.lookup_plan(lib, site(fake))["looked"] == 0
    assert org.read_csv(tmp_path / org.PLAN)[0]["piece_id"] == "bruch_kol-nidrei-mine"


def test_offline_leaves_the_rest_for_later(tmp_path: Path) -> None:
    lib = make_plan(tmp_path, [{"source": "inbox/New downloads (to file)/Kol Nidrei.pdf", "piece_id": "bruch_kol-nidrei", "title": "Kol Nidrei"}])

    def offline(url: str) -> dict:
        raise OSError("no connection")

    n = lookup.lookup_plan(lib, lookup.Imslp(fetch=offline, pause=0))
    assert (n["failed"], n["left"], n["looked"]) == (1, 1, 0)
    assert not (tmp_path / lookup.CACHE).exists()
    n = lookup.lookup_plan(lib, site(FakeImslp(["Kol Nidrei, Op.47 (Bruch, Max)"])))
    assert n["renamed"] == 1


def test_a_fresh_plan_looks_everything_up_again(tmp_path: Path) -> None:
    (tmp_path / "inbox" / "New downloads (to file)").mkdir(parents=True)
    (tmp_path / "inbox" / "New downloads (to file)" / "Kol Nidrei.pdf").write_bytes(b"%PDF")
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    lookup.lookup_plan(lib, site(FakeImslp(["Kol Nidrei, Op.47 (Bruch, Max)"])))
    assert json.loads((tmp_path / lookup.CACHE).read_text(encoding="utf-8"))["sources"]
    org.plan(lib, fresh=True, guess=True)
    assert not (tmp_path / lookup.CACHE).exists()


def test_files_named_as_they_are_are_not_renamed_from_imslp(tmp_path: Path) -> None:
    """Daniel 2026-12-18: no guessing. The automatic plan titles a file by its own name; IMSLP doesn't rename it."""
    (tmp_path / "inbox" / "New downloads (to file)").mkdir(parents=True)
    (tmp_path / "inbox" / "New downloads (to file)" / "Kol Nidrei.pdf").write_bytes(b"%PDF")
    lib = Library(tmp_path)
    org.plan(lib)
    assert lookup.lookup_plan(lib, site(FakeImslp(["Kol Nidrei, Op.47 (Bruch, Max)"])))["looked"] == 0
    [row] = org.read_csv(tmp_path / org.PLAN)
    assert (row["piece_id"], row["title"], row["composer"]) == ("unknown_kol-nidrei", "Kol Nidrei", "")


def test_the_watcher_looks_new_downloads_up_by_itself(tmp_path: Path, monkeypatch) -> None:
    from lento_library import watch

    lib = make_plan(tmp_path, [{"source": "inbox/New downloads (to file)/Kol Nidrei.pdf", "piece_id": "bruch_kol-nidrei", "title": "Kol Nidrei"}])
    monkeypatch.setattr(lookup.Imslp, "_get", staticmethod(FakeImslp(["Kol Nidrei, Op.47 (Bruch, Max)"])))
    monkeypatch.setattr(lookup, "PAUSE_S", 0)
    assert watch.run(lib, ["true"], "no", interval=0, once=True) == 0
    assert org.read_csv(tmp_path / org.PLAN)[0]["piece_id"] == "bruch_kol-nidrei-op-47"
