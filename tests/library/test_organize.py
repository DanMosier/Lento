from __future__ import annotations

import json
from pathlib import Path

from lento_library import organize as org
from lento_library.cli import main
from lento_library.library import Library


def messy(root: Path) -> None:
    (root / "inbox" / "Villa-Lobos, Heitor").mkdir(parents=True)
    (root / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).pdf").write_bytes(b"%PDF /Type /Page")
    (root / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).musicxml").write_text("<score-partwise/>")
    (root / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).quality.json").write_text('{"level": "OK"}')
    (root / "inbox" / "Siklós, Albert").mkdir(parents=True)
    (root / "inbox" / "Siklós, Albert" / "Etude.pdf").write_bytes(b"%PDF")
    (root / "inbox" / "Excerpts" / "Brahms").mkdir(parents=True)
    (root / "inbox" / "Excerpts" / "Brahms" / "36 - Brahms Symphony 3 mvt 1-4.musicxml").write_text("<score-partwise/>")
    (root / "inbox" / "notes.txt").write_text("not a score")


def test_plan_names_files_and_moves_nothing(tmp_path: Path) -> None:
    messy(tmp_path)
    path, n = org.plan(Library(tmp_path), guess=True)
    rows = {r["source"]: r for r in org.read_csv(path)}
    assert n == 4
    aria = rows["inbox/Villa-Lobos, Heitor/Aria (Bachianas 5).pdf"]
    assert (aria["piece_id"], aria["variant"], aria["batch"]) == ("villa-lobos_aria-bachianas-5", "score", "inbox/Villa-Lobos, Heitor")
    assert rows["inbox/Siklós, Albert/Etude.pdf"]["piece_id"] == "siklos_etude"
    brahms = rows["inbox/Excerpts/Brahms/36 - Brahms Symphony 3 mvt 1-4.musicxml"]
    assert (brahms["piece_id"], brahms["variant"]) == ("brahms_symphony-3-mvt-1-excerpt-4", "score")
    assert (tmp_path / "inbox" / "Siklós, Albert" / "Etude.pdf").exists()


def test_plan_keeps_edits_when_run_again(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    path, _ = org.plan(lib, guess=True)
    rows = org.read_csv(path)
    for r in rows:
        if r["source"].endswith("Etude.pdf"):
            r["piece_id"], r["action"] = "siklos_etude-1", "skip"
    org.write_csv(path, org.PLAN_COLUMNS, rows)
    org.plan(lib, guess=True)
    etude = next(r for r in org.read_csv(path) if r["source"].endswith("Etude.pdf"))
    assert (etude["piece_id"], etude["action"]) == ("siklos_etude-1", "skip")


def test_apply_one_batch_then_undo(tmp_path: Path, capsys) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    assert main(["organize", "plan", "--guess", "--root", str(tmp_path)]) == 0
    assert main(["organize", "apply", "inbox/Villa-Lobos, Heitor", "--root", str(tmp_path)]) == 0
    d = tmp_path / "pieces" / "villa-lobos_aria-bachianas-5"
    assert sorted(p.name for p in d.iterdir()) == [
        "villa-lobos_aria-bachianas-5__score.musicxml",
        "villa-lobos_aria-bachianas-5__score.pdf",
        "villa-lobos_aria-bachianas-5__score.quality.json",
    ]
    assert (tmp_path / "inbox" / "Siklós, Albert" / "Etude.pdf").exists()  # other batches stay put
    cat = lib.catalog()
    assert [(r["piece_id"], r["composer"], r["title"]) for r in cat] == [("villa-lobos_aria-bachianas-5", "Villa-Lobos, Heitor", "Aria (Bachianas 5)")]
    index = json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))
    assert [p["id"] for p in index["pieces"]] == ["villa-lobos_aria-bachianas-5"]
    assert org.batches(lib)["inbox/Villa-Lobos, Heitor"] == (0, 2)
    assert main(["organize", "apply", "inbox/Villa-Lobos, Heitor", "--root", str(tmp_path)]) == 0  # again: nothing to do

    assert main(["organize", "undo", "inbox/Villa-Lobos, Heitor", "--root", str(tmp_path)]) == 0
    assert (tmp_path / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).pdf").exists()
    assert (tmp_path / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).quality.json").exists()
    assert not d.exists()
    assert lib.catalog() == []


def test_apply_checks_everything_before_moving(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    path, _ = org.plan(lib, guess=True)
    rows = org.read_csv(path)
    for r in rows:
        if r["source"].endswith(".musicxml") and r["batch"] == "inbox/Villa-Lobos, Heitor":
            r["piece_id"] = "Bad Id"
    org.write_csv(path, org.PLAN_COLUMNS, rows)
    moved, problems = org.apply(lib, "inbox/Villa-Lobos, Heitor")
    assert moved == [] and len(problems) == 1
    assert (tmp_path / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).pdf").exists()


def test_files_already_in_pieces_are_not_planned(tmp_path: Path) -> None:
    (tmp_path / "pieces" / "bach_x").mkdir(parents=True)
    (tmp_path / "pieces" / "bach_x" / "bach_x__score.pdf").write_bytes(b"%PDF")
    assert org.plan(Library(tmp_path), guess=True)[1] == 0


def test_names_from_real_file_names() -> None:
    def name(path: str) -> tuple[str, str, str, str]:
        parts = tuple(path.split("/"))
        n = org.parse(parts, parts[-1].rsplit(".", 1)[0])
        return n.surname, n.first, org.title_slug(n.title), n.variant

    assert name("K„mpf, Karl/Kämpf, Karl - Legende., Op. 31 C.pdf") == ("kampf", "k", "legende-op-31", "cello")
    assert name("Chopin, Frédéric/Chopin, Frédéric - Cello Sonata, Op.65P.pdf") == ("chopin", "f", "cello-sonata-op-65", "piano")
    assert name("Albinoni, Tomaso/Albinoni, Tomaso - Sonata Op 6 No 3 Piano.pdf")[2:] == ("sonata-op-6-no-3", "piano")
    assert name("Bach, J.S/Bach, J.S - 6 Suites for Solo Cello.pdf")[1:] == ("js", "6-suites-for-solo-cello", "score")
    assert name("Bach, CPE/Bach, CPE - Concerto.pdf")[1] == "cpe"
    assert name("Brahms, Johannes/Brahms, Johannes - 21 Hungarian Dances (Piano), WoO 1no 1-5.pdf")[2] == "21-hungarian-dances-piano-woo-1no-1-5"
    assert name("Compilations/X/Split Files/02 - Bartok Concerto for Orchestra-5.pdf") == ("bartok", "", "concerto-for-orchestra-excerpt-5", "score")
    assert len(name("A, B/A, B - " + "very long title " * 10 + ".pdf")[2]) <= org.MAX_TITLE


def test_composer_families_get_initials(tmp_path: Path) -> None:
    for folder, file in [("Bach, Johann Sebastian", "Bach, Johann Sebastian - Suite.pdf"), ("Bach, CPE", "Bach, CPE - Concerto.pdf"),
                         ("Bach, J.S", "Bach, J.S - Suite.pdf"), ("Popper, David", "Popper, David - Etude.pdf")]:
        (tmp_path / "inbox" / folder).mkdir(parents=True, exist_ok=True)
        (tmp_path / "inbox" / folder / file).write_bytes(b"%PDF")
    path, _ = org.plan(Library(tmp_path), guess=True)
    rows = {r["source"].split("/")[1]: (r["piece_id"], r["variant"]) for r in org.read_csv(path)}
    assert {rows["Bach, Johann Sebastian"], rows["Bach, J.S"]} == {("bach-js_suite", "score"), ("bach-js_suite-2", "score")}
    assert rows["Bach, CPE"][0] == "bach-cpe_concerto"
    assert rows["Popper, David"][0] == "popper_etude"


def test_names_with_hyphens_particles_and_full_scores() -> None:
    def name(path: str) -> tuple[str, str, str, str]:
        parts = tuple(path.split("/"))
        n = org.parse(parts, parts[-1].rsplit(".", 1)[0])
        return n.surname, n.first, org.title_slug(n.title), n.variant

    assert name("Duport, Jean-Louis/Duport, Jean-Louis - Nocturne en Duo No. 1 cello.pdf") == ("duport", "jl", "nocturne-en-duo-no-1", "cello")
    assert name("Lasso, di/di Lasso - I know a Young Maiden.pdf")[2] == "i-know-a-young-maiden"
    assert name("Ariosti, Attilio/Ariosti, Attilio - Sonata No.3 (in E minor) P & C.pdf")[2:] == ("sonata-no-3-in-e-minor", "score")


def test_apply_all(tmp_path: Path) -> None:
    messy(tmp_path)
    assert main(["organize", "plan", "--root", str(tmp_path)]) == 0
    assert main(["organize", "apply", "all", "--root", str(tmp_path)]) == 0
    lib = Library(tmp_path)
    assert all(todo == 0 for todo, _ in org.batches(lib).values())
    assert len(json.loads((tmp_path / "library.json").read_text(encoding="utf-8"))["pieces"]) == 3
    assert not (tmp_path / "inbox" / "Siklós, Albert").exists()  # emptied folders are removed


def test_names_of_downloads_without_last_first() -> None:
    def name(stem: str) -> tuple[str, str, str]:
        n = org.parse(("New downloads (to file)", stem + ".pdf"), stem)
        return n.surname, org.title_slug(n.title), n.variant

    assert name("Can Can Cello") == ("unknown", "can-can", "cello")  # not composer "Can"
    assert name("Rhapsody in Blue-Violoncello") == ("gershwin", "rhapsody-in-blue", "cello")  # a famous work
    assert name("Alto Clef Major Scales")[:2] == ("exercises", "alto-clef-major-scales")  # scale sheets have no composer
    assert name("Scales, Major - 2 Octave")[0] == "exercises"
    assert name("Ani), New - lhe")[0] == "unknown"  # text read from a scan is not a composer
    assert name("Symphony_No._5_Op._64_Movt_1_Pyotr_Ilyich_Tchaikovsky")[:2] == ("tchaikovsky", "symphony-no-5-op-64-movt-1")
    assert name("holst-the-planets-op-32")[:2] == ("holst", "the-planets-op-32")  # "op-32" is not excerpt 32
    assert name("Purcell Suite in G - Purcell")[:2] == ("purcell", "suite-in-g")
    assert name("Squire.(Triste.), W. H - At Twilight")[:2] == ("squire", "at-twilight")
    assert name("IMSLP01299-BWV1008")[0] == "bach"
    assert name("Fiddl'osophy Viola") == ("unknown", "fiddlosophy", "viola")
    assert name("345745446-More-Time-Pieces-2-piano") == ("unknown", "more-time-pieces-2", "piano")
    assert name("chopin-nocturne-no20-for-violin-solo-original")[2] == "violin"


def test_plan_flags_copies_and_scans_without_names(tmp_path: Path) -> None:
    (tmp_path / "pieces" / "goltermann-g_concerto-no-4").mkdir(parents=True)
    new = tmp_path / "inbox" / "New downloads"
    new.mkdir(parents=True)
    for f in ("Mr Crowley.pdf", "Mr Crowley (1).pdf", "img601.pdf", "Goltermann Etude Op 1.pdf", "Can Can Cello.pdf"):
        (new / f).write_bytes(b"%PDF")
    path, _ = org.plan(Library(tmp_path), guess=True)
    rows = {r["source"].split("/")[-1]: r for r in org.read_csv(path)}
    assert rows["Mr Crowley (1).pdf"]["action"] == "check" and rows["Mr Crowley.pdf"]["action"] == "move"
    assert rows["img601.pdf"]["action"] == "check"
    assert rows["Goltermann Etude Op 1.pdf"]["piece_id"] == "goltermann-g_etude-op-1"  # the library's own prefix
    assert rows["Goltermann Etude Op 1.pdf"]["action"] == "move"  # same composer, another piece: filed
    assert rows["Can Can Cello.pdf"]["note"].startswith("no composer")
    moved, problems = org.apply(Library(tmp_path), "inbox/New downloads", rebuild=False)
    assert not problems and len(moved) == 3  # the rows to check stay where they are
    assert (new / "img601.pdf").exists()


def test_similar_names_are_filed_as_usual(tmp_path: Path) -> None:
    """A name only like a piece already filed is no clash (Daniel, 2026-12-16): it is planned to move and files."""
    (tmp_path / "pieces" / "lalo_cello-concerto-in-d-minor").mkdir(parents=True)
    (tmp_path / "pieces" / "lalo_cello-concerto-in-d-minor" / "lalo_cello-concerto-in-d-minor__score.pdf").write_bytes(b"%PDF")
    (tmp_path / "pieces" / "faure_elegie-op-24").mkdir(parents=True)
    new = tmp_path / "inbox" / "New downloads"
    new.mkdir(parents=True)
    for f in ("Lalo-Concerto-in-D-minor.pdf", "Faure - Elegie.pdf"):
        (new / f).write_bytes(b"%PDF")
    path, _ = org.plan(Library(tmp_path), guess=True)
    rows = {r["source"].split("/")[-1]: r for r in org.read_csv(path)}
    for f in ("Lalo-Concerto-in-D-minor.pdf", "Faure - Elegie.pdf"):
        assert rows[f]["action"] == "move", rows[f]
        assert "already" not in rows[f]["note"]
    moved, problems = org.apply(Library(tmp_path), "inbox/New downloads", rebuild=False)
    assert not problems and sorted(moved) == ["pieces/faure_elegie/faure_elegie__score.pdf",
                                              "pieces/lalo_concerto-in-d-minor/lalo_concerto-in-d-minor__score.pdf"]


def test_only_an_exact_file_name_clash_is_flagged(tmp_path: Path) -> None:
    folder = tmp_path / "pieces" / "faure_elegie"
    folder.mkdir(parents=True)
    (folder / "faure_elegie__score.pdf").write_bytes(b"%PDF")
    new = tmp_path / "inbox" / "New downloads"
    new.mkdir(parents=True)
    (new / "Faure - Elegie.pdf").write_bytes(b"%PDF")  # would be faure_elegie__score.pdf: taken
    (new / "Faure - Elegie.musicxml").write_text("<score-partwise/>")  # same piece, a new file type: fine
    (new / "Faure - Elegie cello.pdf").write_bytes(b"%PDF")  # the piece has a PDF: a piece of its own
    path, _ = org.plan(Library(tmp_path), guess=True)
    rows = {r["source"].split("/")[-1]: r for r in org.read_csv(path)}
    clash = rows["Faure - Elegie.pdf"]
    assert clash["action"] == "check"
    assert "pieces/faure_elegie/faure_elegie__score.pdf already exists" in clash["note"]
    assert rows["Faure - Elegie.musicxml"]["action"] == "move"
    others = [r for f, r in rows.items() if f != "Faure - Elegie.pdf"]
    assert all(r["action"] == "move" for r in others), others
    moved, problems = org.apply(Library(tmp_path), "inbox/New downloads", rebuild=False)
    assert not problems and len(moved) == 2
    assert (new / "Faure - Elegie.pdf").exists()  # the clash stays where it is
    assert "pieces/faure_elegie-cello-part/faure_elegie-cello-part__cello.pdf" in moved
    work = next(iter(json.loads((tmp_path / "lento-works.json").read_text(encoding="utf-8"))["works"].values()))
    assert work["movements"] == ["faure_elegie", "faure_elegie-cello-part"]  # and the two are kept together
    # a piece holds one PDF: another name in the same folder isn't enough, a piece_id of its own is
    for pid, var in (("faure_elegie", "score-2"), ("faure_elegie-2", "score")):
        rows = org.read_csv(path)
        for r in rows:
            if r["source"].endswith("Faure - Elegie.pdf"):
                r["piece_id"], r["variant"], r["action"] = pid, var, "move"
        org.write_csv(path, org.PLAN_COLUMNS, rows)
        moved, problems = org.apply(Library(tmp_path), "inbox/New downloads", rebuild=False)
        if var == "score-2":
            assert not moved and "has a pdf already" in problems[0]
    assert not problems and moved == ["pieces/faure_elegie-2/faure_elegie-2__score.pdf"]


def test_composer_from_inside_the_file(tmp_path: Path) -> None:
    import io
    import zipfile

    new = tmp_path / "inbox" / "New downloads"
    new.mkdir(parents=True)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("META-INF/container.xml", "<container><rootfiles><rootfile full-path='s.xml'/></rootfiles></container>")
        zf.writestr("s.xml", "<score-partwise><identification><creator type='composer'>Dmitri Shostakovich</creator>"
                    "</identification></score-partwise>")
    (new / "Symphony_No._5_1st_Movement.mxl").write_bytes(buf.getvalue())
    (new / "Halo_Theme_for_Cello.musicxml").write_text(
        "<score-partwise><credit><credit-words>Halo Theme</credit-words></credit>"
        "<identification><creator type='composer'>Martin O'Donnell</creator></identification></score-partwise>")
    (new / "Can Can Cello.pdf").write_bytes(b"not really a pdf")
    path, _ = org.plan(Library(tmp_path), guess=True)
    rows = {r["source"].split("/")[-1]: r for r in org.read_csv(path)}
    assert rows["Symphony_No._5_1st_Movement.mxl"]["piece_id"] == "shostakovich_symphony-no-5-1st-movement"
    assert "inside the file" in rows["Symphony_No._5_1st_Movement.mxl"]["note"]
    assert rows["Halo_Theme_for_Cello.musicxml"]["piece_id"].startswith("odonnell_")
    assert rows["Can Can Cello.pdf"]["piece_id"] == "unknown_can-can"  # unreadable: no harm done


def test_composer_part_of_a_credit() -> None:
    assert org._composer_part("Chopin arr. Austin Harning") == "Chopin"
    assert org._composer_part("Ludwig van Beethoven (1770-1827)") == "Ludwig van Beethoven"
    assert org._composer_part("W.H. Squire, arr. Daniel E.") == "W.H. Squire"
    assert org._composer_part("Composer / arranger") == ""
    assert org._composer_part("Transcribed by Anavin Stearn") == ""
    assert org._surname_of("Ludwig van Beethoven (1770-1827)") == "beethoven"


def test_variants_of_duos_and_orchestra_versions() -> None:
    def variant(stem: str) -> str:
        return org.parse(("New", stem + ".mxl"), stem).variant

    assert variant("marche-funebre-funeral-march-by-frederic-chopin-for-orchestra-woodwinds-strings-choir-piano") == "score"
    assert variant("nocturne-in-c-op-posthume-f-chopin-violin-cello") == "score"
    assert variant("Can Can Cello") == "cello"


def _ask(root: Path, name: str, req: dict) -> None:
    (root / "requests").mkdir(exist_ok=True)
    (root / "requests" / f"organize__{name}.json").write_text(json.dumps(req), encoding="utf-8")


def test_app_requests_edit_then_apply_then_undo(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    src = "inbox/Siklós, Albert/Etude.pdf"
    _ask(tmp_path, "1", {"id": "a1", "step": "save", "edits": {src: {"piece_id": "siklos-a_etude-1", "variant": "cello"}}})
    [res] = org.handle_requests(lib)
    assert res["ok"] and res["changed"] == 1 and res["id"] == "a1"
    rows = {r["source"]: r for r in org.read_csv(tmp_path / org.PLAN)}
    assert (rows[src]["piece_id"], rows[src]["variant"]) == ("siklos-a_etude-1", "cello")
    assert not list((tmp_path / "requests").glob("organize__*"))  # done requests go

    _ask(tmp_path, "2", {"id": "a2", "step": "apply", "batch": "inbox/Siklós, Albert"})
    [res] = org.handle_requests(lib)
    assert res["ok"] and res["moved"] == 1
    assert (tmp_path / "pieces" / "siklos-a_etude-1" / "siklos-a_etude-1__cello.pdf").is_file()
    assert src not in {r["source"] for r in org.read_csv(tmp_path / org.PLAN)}  # filed rows leave the plan
    result = json.loads((tmp_path / "requests" / org.ORG_RESULT).read_text(encoding="utf-8"))
    assert result["last"]["id"] == "a2" and {"batch": "inbox/Siklós, Albert", "files": 1} in result["filed"]

    _ask(tmp_path, "3", {"id": "a3", "step": "undo", "batch": "inbox/Siklós, Albert"})
    [res] = org.handle_requests(lib)
    assert res["moved"] == 1 and (tmp_path / src).is_file()
    assert src in {r["source"] for r in org.read_csv(tmp_path / org.PLAN)}


def test_app_edits_that_cant_be_right_are_refused(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    before = (tmp_path / org.PLAN).read_text(encoding="utf-8-sig")
    _ask(tmp_path, "1", {"id": "b", "edits": {"inbox/Siklós, Albert/Etude.pdf": {"piece_id": "Not An Id"}, "gone.pdf": {"action": "skip"},
                                               "inbox/Villa-Lobos, Heitor/Aria (Bachianas 5).pdf": {"action": "maybe"}}})
    [res] = org.handle_requests(lib)
    assert not res["ok"] and res["changed"] == 0 and len(res["problems"]) == 3
    assert (tmp_path / org.PLAN).read_text(encoding="utf-8-sig") == before


def test_apply_from_the_app_with_a_clash_moves_nothing(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    _ask(tmp_path, "1", {"id": "c", "step": "apply", "batch": "inbox/Villa-Lobos, Heitor",
                         "edits": {"inbox/Villa-Lobos, Heitor/Aria (Bachianas 5).musicxml": {"variant": "x"}}})
    (tmp_path / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).musicxml").unlink()
    [res] = org.handle_requests(lib)
    assert not res["ok"] and "nothing was moved" in res["message"]
    assert (tmp_path / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).pdf").is_file()


def test_app_can_start_the_plan_over(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    org.edit_plan(lib, {"inbox/Siklós, Albert/Etude.pdf": {"piece_id": "siklos_other"}})
    _ask(tmp_path, "1", {"id": "f", "step": "plan", "fresh": True})
    [res] = org.handle_requests(lib)
    assert res["ok"] and "new plan" in res["message"]
    rows = {r["source"]: r for r in org.read_csv(tmp_path / org.PLAN)}
    assert rows["inbox/Siklós, Albert/Etude.pdf"]["piece_id"] == "unknown_etude"  # the app's plan guesses nothing


def _mxl(path: Path, work: str = "", movement: str = "", composer: str = "") -> None:
    import zipfile

    xml = "<score-partwise>"
    if work:
        xml += f"<work><work-title>{work}</work-title></work>"
    if movement:
        xml += f"<movement-title>{movement}</movement-title>"
    if composer:
        xml += f'<identification><creator type="composer">{composer}</creator></identification>'
    xml += "</score-partwise>"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("score.xml", xml)


def test_titles_are_tidy_words() -> None:
    assert org.tidy_title("Cello-Scales-and-Arpeggios") == "Cello Scales and Arpeggios"
    assert org.tidy_title("Op. 22 serenade - tempo di valse") == "Op. 22 serenade, tempo di valse"
    assert org.tidy_title("- mahler-symphony-no-4-1st-movement", "mahler") == "Symphony No 4 1st Movement"
    assert org.tidy_title("30 ESCALAS PARA CELLO") == "30 Escalas para Cello"
    assert org.tidy_title("the planets ii venus") == "The Planets II Venus"
    assert org.tidy_title("Concerto mvt 1-4") == "Concerto mvt 1-4"  # a range stays
    assert org.tidy_composer("Antonin_Dvorak") == "Antonin Dvorak"
    assert org.tidy_composer("Saint-Saëns, Camille") == "Saint-Saëns, Camille"


def test_plan_writes_clean_names_from_messy_downloads(tmp_path: Path) -> None:
    d = tmp_path / "inbox" / "New downloads"
    d.mkdir(parents=True)
    for name in ["--mahler-symphony-no-4-1st-movement.mxl", "J_S_Bach__Cello_Suite_No_1_Menuet_1795992603620.pdf",
                 "Antonin_Dvorak_-_Symphony_No._7.pdf"]:
        (d / name).write_bytes(b"")
    rows = {Path(r["source"]).name: r for r in org.read_csv(org.plan(Library(tmp_path), guess=True)[0])}
    m = rows["--mahler-symphony-no-4-1st-movement.mxl"]
    assert (m["piece_id"], m["composer"], m["title"]) == ("mahler_symphony-no-4-1st-movement", "Mahler", "Symphony No 4 1st Movement")
    b = rows["J_S_Bach__Cello_Suite_No_1_Menuet_1795992603620.pdf"]
    assert "1795992603620" not in b["piece_id"] and "_" not in b["title"]
    assert rows["Antonin_Dvorak_-_Symphony_No._7.pdf"]["title"] == "Symphony No. 7"
    for r in rows.values():
        assert r["piece_id"].count("_") == 1 and "_" not in r["title"] + r["composer"]


def test_title_from_inside_the_musicxml_names_it_and_its_pdf(tmp_path: Path) -> None:
    d = tmp_path / "inbox" / "New downloads"
    d.mkdir(parents=True)
    _mxl(d / "8347261_score.mxl", work="Salut d'Amour", movement="Untitled score", composer="Edward Elgar")
    (d / "8347261_score.pdf").write_bytes(b"%PDF")
    _mxl(d / "Symphony_No._5_4th_Movement.mxl", work="Symphony No. 5")
    _mxl(d / "Placeholder.mxl", work="Untitled score")
    rows = {Path(r["source"]).name: r for r in org.read_csv(org.plan(Library(tmp_path), guess=True)[0])}
    assert rows["8347261_score.mxl"]["piece_id"] == "elgar_salut-damour"
    assert rows["8347261_score.pdf"]["piece_id"] == "elgar_salut-damour"  # the PDF beside it goes with it
    assert "title from inside" in rows["8347261_score.mxl"]["note"]
    sym = rows["Symphony_No._5_4th_Movement.mxl"]  # the file name says more: it stays
    assert sym["piece_id"].endswith("symphony-no-5-4th-movement")
    assert rows["Placeholder.mxl"]["title"] == "Placeholder"


def test_app_can_file_only_the_ticked_files_of_a_batch(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    pdf, xml = "inbox/Villa-Lobos, Heitor/Aria (Bachianas 5).pdf", "inbox/Villa-Lobos, Heitor/Aria (Bachianas 5).musicxml"
    # the MusicXML has a problem, but it isn't ticked, so it doesn't hold the PDF back
    org.edit_plan(lib, {xml: {"variant": "score"}})
    (tmp_path / "inbox" / "Villa-Lobos, Heitor" / "Aria (Bachianas 5).musicxml").rename(tmp_path / "elsewhere.musicxml")
    _ask(tmp_path, "1", {"id": "t", "step": "apply", "batch": "inbox/Villa-Lobos, Heitor", "sources": [pdf]})
    [res] = org.handle_requests(lib)
    assert res["ok"] and res["moved"] == 1
    assert (tmp_path / "pieces" / "villa-lobos_aria-bachianas-5" / "villa-lobos_aria-bachianas-5__score.pdf").is_file()
    left = {r["source"] for r in org.read_csv(tmp_path / org.PLAN)}
    assert pdf not in left

    _ask(tmp_path, "2", {"id": "t2", "step": "apply", "batch": "inbox/Villa-Lobos, Heitor", "sources": ["gone.pdf"]})
    [res] = org.handle_requests(lib)
    assert not res["ok"] and "among those ticked" in res["message"]


def test_answers_are_kept_by_id_for_a_while(tmp_path: Path) -> None:
    messy(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    for i in range(3):
        _ask(tmp_path, str(i), {"id": f"r{i}", "step": "save", "edits": {}})
        org.handle_requests(lib)
    result = json.loads((tmp_path / "requests" / org.ORG_RESULT).read_text(encoding="utf-8"))
    assert result["last"]["id"] == "r2"
    assert [r["id"] for r in result["recent"]] == ["r0", "r1", "r2"]  # an app waiting for r0 still finds it
    for i in range(3, 3 + org.RECENT_ANSWERS):
        _ask(tmp_path, str(i), {"id": f"r{i}", "step": "save", "edits": {}})
        org.handle_requests(lib)
    result = json.loads((tmp_path / "requests" / org.ORG_RESULT).read_text(encoding="utf-8"))
    assert len(result["recent"]) == org.RECENT_ANSWERS and result["recent"][0]["id"] == "r3"


def test_the_heartbeat_goes_on_during_a_long_filing(tmp_path: Path) -> None:
    import time as _time

    from lento_library import watch

    status = watch.Status(Library(tmp_path), 30)
    with status.keepalive("organizing", "filing new downloads", every=0.05):
        first = json.loads(status.path.read_text(encoding="utf-8"))
        assert first["state"] == "organizing" and first["current"] == "filing new downloads"
        _time.sleep(1.2)
        later = json.loads(status.path.read_text(encoding="utf-8"))
        assert later["heartbeat"] > first["heartbeat"]  # renewed while the step runs
    assert json.loads(status.path.read_text(encoding="utf-8"))["state"] == "idle"


def _split(root: Path) -> Path:
    """What the app's splitter saves: inbox/<PDF name> (split)/NN - Composer - Title.pdf, plus a collection."""
    folder = root / "inbox" / "Bach Suites (split)"
    folder.mkdir(parents=True)
    for name in ("01 - Bach - Cello Suite No. 1.pdf", "02 - Bach - Cello Suite No. 2.pdf"):
        (folder / name).write_bytes(b"%PDF")
    lists = {"setlists": {"s1": {"name": "Bach Suites", "updated": 1, "pieces": [
        "inbox:inbox/Bach Suites (split)/01 - Bach - Cello Suite No. 1.pdf",
        "inbox:inbox/Bach Suites (split)/02 - Bach - Cello Suite No. 2.pdf"]}}}
    (root / "lento-lists.json").write_text(json.dumps(lists), encoding="utf-8")
    return folder


def test_split_pieces_in_inbox_are_planned_as_their_own_batch(tmp_path: Path) -> None:
    """Pieces saved by the splitter show in To file, one batch per split PDF (they used to be left out)."""
    _split(tmp_path)
    lib = Library(tmp_path)
    assert org.unplanned_inbox(lib)
    path, n = org.plan(lib, guess=True)
    rows = {r["source"]: r for r in org.read_csv(path)}
    assert n == 2
    one = rows["inbox/Bach Suites (split)/01 - Bach - Cello Suite No. 1.pdf"]
    assert (one["batch"], one["piece_id"], one["action"]) == ("inbox/Bach Suites (split)", "bach_cello-suite-no-1", "move")
    assert not org.unplanned_inbox(lib)


def test_filing_split_pieces_updates_their_collection_and_undo_puts_it_back(tmp_path: Path) -> None:
    _split(tmp_path)
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    moved, bad = org.apply(lib, "inbox/Bach Suites (split)")
    assert not bad and len(moved) == 2
    lists = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))
    assert lists["setlists"]["s1"]["pieces"] == ["bach_cello-suite-no-1", "bach_cello-suite-no-2"]
    assert not org.unplanned_inbox(lib)  # filed: not planned again
    org.undo(lib, "inbox/Bach Suites (split)")
    lists = json.loads((tmp_path / "lento-lists.json").read_text(encoding="utf-8"))
    assert lists["setlists"]["s1"]["pieces"][0] == "inbox:inbox/Bach Suites (split)/01 - Bach - Cello Suite No. 1.pdf"
    assert (tmp_path / "inbox" / "Bach Suites (split)" / "01 - Bach - Cello Suite No. 1.pdf").is_file()


def test_watcher_puts_new_split_pieces_in_the_plan_unasked(tmp_path: Path, monkeypatch) -> None:
    from lento_library import watch

    _split(tmp_path)
    (tmp_path / "pieces").mkdir(parents=True)
    monkeypatch.setattr(watch, "lookup_newfiles", lambda lib: 1e12)  # no online lookups in tests
    assert watch.run(Library(tmp_path), ["true"], "no", interval=0, once=True) == 0
    rows = org.read_csv(tmp_path / org.PLAN)
    assert {r["batch"] for r in rows} == {"inbox/Bach Suites (split)"}


def test_plan_dates_each_file_for_newest_added(tmp_path: Path) -> None:
    import os

    messy(tmp_path)
    os.utime(tmp_path / "inbox" / "Siklós, Albert" / "Etude.pdf", (1_700_000_000, 1_700_000_000))
    lib = Library(tmp_path)
    path, _ = org.plan(lib, guess=True)
    rows = {r["source"]: r for r in org.read_csv(path)}
    assert rows["inbox/Siklós, Albert/Etude.pdf"]["added"] == "2023-11-14T22:13:20Z"
    assert all(r["added"] for r in rows.values())
    # a plan written before the column gets dated on the next run, keeping its edits
    old = [{k: v for k, v in r.items() if k != "added"} | {"action": "skip"} for r in rows.values()]
    org.write_csv(path, [c for c in org.PLAN_COLUMNS if c != "added"], old)
    org.plan(lib, guess=True)
    again = {r["source"]: r for r in org.read_csv(path)}
    assert again["inbox/Siklós, Albert/Etude.pdf"]["added"] == "2023-11-14T22:13:20Z"
    assert again["inbox/Siklós, Albert/Etude.pdf"]["action"] == "skip"


def test_filing_split_pieces_updates_their_work_and_undo_puts_it_back(tmp_path: Path) -> None:
    """A split saved as "movements of one work" (lento-works.json) gets the filed pieces' ids, in order."""
    _split(tmp_path)
    (tmp_path / "lento-lists.json").unlink()
    works = {"format": "lento-works", "version": 1, "works": {"w1": {"id": "w1", "title": "Bach Suites", "created": 1, "updated": 1, "movements": [
        "inbox:inbox/Bach Suites (split)/01 - Bach - Cello Suite No. 1.pdf",
        "inbox:inbox/Bach Suites (split)/02 - Bach - Cello Suite No. 2.pdf"]}}}
    (tmp_path / "lento-works.json").write_text(json.dumps(works), encoding="utf-8")
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    org.apply(lib, "inbox/Bach Suites (split)")
    work = json.loads((tmp_path / "lento-works.json").read_text(encoding="utf-8"))["works"]["w1"]
    assert work["movements"] == ["bach_cello-suite-no-1", "bach_cello-suite-no-2"]
    assert work["updated"] > 1  # newer, so the app's merge keeps the PC's copy
    org.undo(lib, "inbox/Bach Suites (split)")
    work = json.loads((tmp_path / "lento-works.json").read_text(encoding="utf-8"))["works"]["w1"]
    assert work["movements"][0].startswith("inbox:inbox/Bach Suites (split)/01")


def test_plan_skips_the_corrections_folder(tmp_path: Path) -> None:
    """corrections/ holds homr's readings and the corrected copies kept for learning (lento_library/corrections.py):
    they are not new pieces, and the plan once listed them as "... score.reading" and "... score.corrected"."""
    messy(tmp_path)
    kept = tmp_path / "corrections" / "bach_suite1_prelude"
    kept.mkdir(parents=True)
    (kept / "bach_suite1_prelude__score.reading.musicxml").write_text("<score-partwise/>")
    (kept / "bach_suite1_prelude__score.corrected.musicxml").write_text("<score-partwise/>")
    (kept / "bach_suite1_prelude__score.json").write_text("{}")
    lib = Library(tmp_path)
    assert not [p for p in org.scan(lib) if "corrections" in p.parts]
    path, n = org.plan(lib, guess=True)
    assert n == 4
    assert not [r for r in org.read_csv(path) if r["source"].startswith("corrections/")]


def test_old_plan_rows_for_corrections_drop_off(tmp_path: Path) -> None:
    """A plan written before the fix keeps its corrections/ rows only until the next plan run."""
    messy(tmp_path)
    kept = tmp_path / "corrections" / "bach_suite1_prelude"
    kept.mkdir(parents=True)
    (kept / "bach_suite1_prelude__score.reading.musicxml").write_text("<score-partwise/>")
    lib = Library(tmp_path)
    stale = {"batch": "corrections", "source": "corrections/bach_suite1_prelude/bach_suite1_prelude__score.reading.musicxml",
             "piece_id": "bach_suite1-prelude-score-reading", "variant": "score", "action": "move", "composer": "Bach",
             "title": "Suite1 Prelude Score.reading", "note": "", "added": ""}
    org.write_csv(tmp_path / org.PLAN, org.PLAN_COLUMNS, [stale])
    path, _ = org.plan(lib, guess=True)
    assert not [r for r in org.read_csv(path) if r["source"].startswith("corrections/")]


def test_inbox_is_filed_by_itself_once_the_files_have_settled(tmp_path: Path) -> None:
    """Import has no review step: new PDFs in inbox/ go into pieces/ on their own, with the plan's names."""
    import time as _time

    _split(tmp_path)
    (tmp_path / "Siklós, Albert").mkdir()
    (tmp_path / "Siklós, Albert" / "Etude.pdf").write_bytes(b"%PDF")  # outside inbox/: never filed by itself
    lib = Library(tmp_path)
    t = _time.time()
    res = org.auto_file(lib, now=t)  # just arrived: Drive may still be writing them
    assert res["moved"] == []
    res = org.auto_file(lib, now=t + org.SETTLE_S + 1)
    assert sorted(res["moved"]) == ["pieces/bach_cello-suite-no-1/bach_cello-suite-no-1__score.pdf",
                                    "pieces/bach_cello-suite-no-2/bach_cello-suite-no-2__score.pdf"]
    assert (tmp_path / "Siklós, Albert" / "Etude.pdf").is_file()
    assert not (tmp_path / "inbox" / "Bach Suites (split)").exists()  # emptied folders go
    assert (tmp_path / "inbox").is_dir()  # but inbox/ itself stays, for the next downloads
    assert {r["file"] for r in lib.catalog()} >= {"bach_cello-suite-no-1__score.pdf"}
    assert org.auto_file(lib, now=t + 999)["moved"] == []  # nothing left


def test_inbox_stays_when_emptied_and_a_file_dropped_in_again_is_filed(tmp_path: Path) -> None:
    """Daniel 2026-12-17: inbox/ vanished once it was emptied, and files put back at a path filed before (the same
    download, or a downloads folder made again with the same name) were never filed: organize-log.csv said done."""
    import time as _time

    folder = tmp_path / "inbox" / "New downloads (to file)"
    folder.mkdir(parents=True)
    (folder / "Bach - Cello Suite No. 1.pdf").write_bytes(b"%PDF")
    lib = Library(tmp_path)
    later = _time.time() + 3600
    assert org.auto_file(lib, now=later)["moved"] == ["pieces/unknown_bach-cello-suite-no-1/unknown_bach-cello-suite-no-1__score.pdf"]
    assert (tmp_path / "inbox").is_dir() and not folder.exists()
    folder.mkdir()
    (folder / "Bach - Cello Suite No. 1.pdf").write_bytes(b"%PDF again")
    (folder / "Popper - Requiem.mxl").write_bytes(b"PK")
    assert org.unplanned_inbox(lib)
    res = org.auto_file(lib, now=later)
    assert sorted(res["moved"]) == ["pieces/unknown_bach-cello-suite-no-1-2/unknown_bach-cello-suite-no-1-2__score.pdf",
                                    "pieces/unknown_popper-requiem/unknown_popper-requiem__score.mxl"]
    assert (tmp_path / "pieces" / "unknown_bach-cello-suite-no-1" / "unknown_bach-cello-suite-no-1__score.pdf").read_bytes() == b"%PDF"
    assert not org.unplanned_inbox(lib) and org.auto_file(lib, now=later)["moved"] == []


def test_inbox_name_clash_is_filed_as_a_piece_of_its_own(tmp_path: Path) -> None:
    import time as _time

    (tmp_path / "pieces" / "unknown_bach-cello-suite-no-1").mkdir(parents=True)
    (tmp_path / "pieces" / "unknown_bach-cello-suite-no-1" / "unknown_bach-cello-suite-no-1__score.pdf").write_bytes(b"%PDF")
    (tmp_path / "inbox").mkdir()
    (tmp_path / "inbox" / "Bach - Cello Suite No. 1.pdf").write_bytes(b"%PDF new")
    (tmp_path / "inbox" / "Bach - Cello Suite No. 1 (1).pdf").write_bytes(b"%PDF again")
    lib = Library(tmp_path)
    res = org.auto_file(lib, now=_time.time() + 3600)
    assert sorted(res["moved"]) == ["pieces/unknown_bach-cello-suite-no-1-2/unknown_bach-cello-suite-no-1-2__score.pdf",
                                    "pieces/unknown_bach-cello-suite-no-1-3/unknown_bach-cello-suite-no-1-3__score.pdf"]
    assert res["notes"] and not res["problems"]
    assert (tmp_path / "pieces" / "unknown_bach-cello-suite-no-1" / "unknown_bach-cello-suite-no-1__score.pdf").read_bytes() == b"%PDF"


def test_plan_reads_only_inbox(tmp_path: Path) -> None:
    """The library reads only inbox/ and pieces/: other folders in it (Lento Example Pieces, Originals (pre-split),
    anything Daniel keeps there) and loose files at its top never show in Import new PDFs."""
    messy(tmp_path)
    (tmp_path / "Lento Example Pieces").mkdir()
    (tmp_path / "Lento Example Pieces" / "beethoven-symphony-no-9-op-125.pdf").write_bytes(b"%PDF")
    (tmp_path / "Originals (pre-split)" / "suzuki_x").mkdir(parents=True)
    (tmp_path / "Originals (pre-split)" / "suzuki_x" / "suzuki_x__score.pdf").write_bytes(b"%PDF")
    (tmp_path / "Loose Sonata.pdf").write_bytes(b"%PDF")
    lib = Library(tmp_path)
    assert all(p.relative_to(tmp_path).parts[0] == "inbox" for p in org.scan(lib))
    path, n = org.plan(lib, guess=True)
    assert n == 4 and all(r["source"].startswith("inbox/") for r in org.read_csv(path))


def test_old_plan_rows_outside_inbox_drop_off(tmp_path: Path) -> None:
    """A plan made before Import read only inbox/ lists other folders; the watcher sees that and plans again."""
    messy(tmp_path)
    (tmp_path / "Lento Example Pieces").mkdir()
    (tmp_path / "Lento Example Pieces" / "beethoven-symphony-no-9-op-125.pdf").write_bytes(b"%PDF")
    lib = Library(tmp_path)
    org.plan(lib, guess=True)
    assert not org.outside_inbox(lib)
    stale = {"batch": "Lento Example Pieces", "source": "Lento Example Pieces/beethoven-symphony-no-9-op-125.pdf",
             "piece_id": "beethoven_symphony-no-9-op-125", "variant": "score", "action": "check", "composer": "Beethoven",
             "title": "Symphony No 9 Op 125", "note": "", "added": ""}
    org.write_csv(tmp_path / org.PLAN, org.PLAN_COLUMNS, [*org.read_csv(tmp_path / org.PLAN), stale])
    assert org.outside_inbox(lib)
    org.plan(lib, guess=True)
    assert not org.outside_inbox(lib)
    assert (tmp_path / "Lento Example Pieces" / "beethoven-symphony-no-9-op-125.pdf").is_file()  # nothing moved


BAD = "symphony-no-2-in-e-minor-op-27-3rd-movement-sergei-rachmaninoff"


def test_a_title_at_the_front_of_an_id_is_not_learned_as_a_composer(tmp_path: Path) -> None:
    """An id that begins with a title (an older planner made BAD_symphony-no-2-...) used to teach the planner that
    "symphony" is a composer, so every new "Symphony ..." file was filed under that id. Only real composers count."""
    lib = Library(tmp_path)
    (lib.pieces / f"{BAD}_{BAD[:-13]}").mkdir(parents=True)
    (lib.pieces / f"{BAD}_no1-op21-ludwig-van-beethoven").mkdir()
    (lib.pieces / "bach-js_cello-suite-no-1").mkdir()
    (lib.pieces / "Popper, David - Hungarian Rhapsody").mkdir()  # a readable folder: no prefix at all
    lib.write_catalog([{"piece_id": f"{BAD}_{BAD[:-13]}", "file": "x.pdf", "variant": "score", "composer": "Rachmaninoff, Sergei"}])
    prefixes, _ = org._library_prefixes(lib)
    assert "symphony" not in prefixes and BAD not in prefixes.values()
    assert prefixes["bach"] == "bach-js"
    (tmp_path / "inbox").mkdir()
    for name in ("symphony-no5-op64-pyotr-ilyich-tchaikovsky.mxl", "symphony-no7-op92-ludwig-van-beethoven.mxl",
                 "trauermarsch-from-mahlers-5th-symphony.mxl", "minute-waltz-frederic-chopin.mxl"):
        (tmp_path / "inbox" / name).write_bytes(b"")
    path, _ = org.plan(lib, guess=True)
    ids = {r["source"].split("/")[-1]: r["piece_id"] for r in org.read_csv(path)}
    assert ids["symphony-no5-op64-pyotr-ilyich-tchaikovsky.mxl"] == "tchaikovsky_symphony-no5-op64"
    assert ids["symphony-no7-op92-ludwig-van-beethoven.mxl"] == "beethoven_symphony-no7-op92"
    assert ids["trauermarsch-from-mahlers-5th-symphony.mxl"].startswith("mahler_trauermarsch")
    assert ids["minute-waltz-frederic-chopin.mxl"] == "chopin_minute-waltz"


def test_composer_prefix_takes_composers_with_initials_only() -> None:
    assert org.composer_prefix("bach-js", set())
    assert org.composer_prefix("villa-lobos", set())
    assert org.composer_prefix("harrington-jm", {"harrington"})
    assert not org.composer_prefix(BAD, set())
    assert not org.composer_prefix("symphony", set())
    assert not org.composer_prefix("Rachmaninoff, Sergei - Cello Sonata", set())


def test_nothing_is_guessed_by_default(tmp_path: Path) -> None:
    """Daniel 2026-12-18: the file name is the title and the composer stays blank, unless a MusicXML file states
    one inside itself (its PDF of the same name then shares it)."""
    folder = tmp_path / "inbox" / "New downloads (to file)"
    folder.mkdir(parents=True)
    (folder / "symphony-no1-op21-ludwig-van-beethoven.pdf").write_bytes(b"%PDF")
    (folder / "Elgar - Salut d'Amour.pdf").write_bytes(b"%PDF")
    _mxl(folder / "Mystery_Tune.mxl", work="Something else", composer="Edward Elgar")
    (folder / "Mystery_Tune.pdf").write_bytes(b"%PDF")
    path, _ = org.plan(Library(tmp_path))
    rows = {r["source"].split("/")[-1]: r for r in org.read_csv(path)}
    r = rows["symphony-no1-op21-ludwig-van-beethoven.pdf"]
    assert (r["piece_id"], r["title"], r["composer"]) == (
        "unknown_symphony-no1-op21-ludwig-van-beethoven", "symphony-no1-op21-ludwig-van-beethoven", "")
    r = rows["Elgar - Salut d'Amour.pdf"]
    assert (r["piece_id"], r["title"], r["composer"]) == ("unknown_elgar-salut-damour", "Elgar - Salut d'Amour", "")
    for name in ("Mystery_Tune.mxl", "Mystery_Tune.pdf"):
        assert (rows[name]["piece_id"], rows[name]["title"], rows[name]["composer"]) == ("elgar_mystery-tune", "Mystery Tune", "Edward Elgar")
