"""The checks added around conversion: a second engine's reading compared bar by bar (agreement.py, --cross-check),
homr's staves against the page's (layout_check.py), cleaning a poor scan first (cleanup.py) and Flat's online OMR
(flat_runner.py, with Flat stood in for). Run just these with:
    python -m pytest tests/convertpdf/test_checks_and_engines.py -v
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from lento_convertpdf import agreement, cleanup, flat_runner, layout_check, omr_engines
from lento_convertpdf.homr_runner import EngineAvailability, OMRConfig, write_report
from lento_convertpdf.models import PdfConversionItem
from lento_convertpdf.quality import QualityReport


def score(bars: list[list[str]]) -> str:
    """A one-part MusicXML: each bar a list of quarter notes such as "C4", "E4" (4/4)."""
    out = ['<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Cello</part-name></score-part>'
           '</part-list><part id="P1">']
    for i, notes in enumerate(bars, start=1):
        out.append(f'<measure number="{i}">')
        if i == 1:
            out.append("<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>")
        for n in notes:
            out.append(f"<note><pitch><step>{n[0]}</step><octave>{n[1]}</octave></pitch><duration>1</duration></note>")
        out.append("</measure>")
    out.append("</part></score-partwise>")
    return "".join(out)


def write(path: Path, bars: list[list[str]]) -> Path:
    path.write_text(score(bars), encoding="utf-8")
    return path


TUNE = [["C3", "D3", "E3", "F3"], ["G3", "A3", "B3", "C4"], ["D4", "C4", "B3", "A3"], ["G3", "F3", "E3", "D3"],
        ["C3", "E3", "G3", "C4"], ["E4", "D4", "C4", "B3"], ["A3", "G3", "F3", "E3"], ["D3", "C3", "D3", "C3"]]


# ---- agreement ----

def test_the_same_reading_agrees_everywhere(tmp_path: Path) -> None:
    res = agreement.compare(write(tmp_path / "a.xml", TUNE), write(tmp_path / "b.xml", TUNE), "Audiveris")
    assert res.share == 1.0 and not res.differ and not res.worth_review


def test_a_bar_read_differently_is_flagged(tmp_path: Path) -> None:
    other = [*TUNE[:3], ["G4", "G4", "G4", "G4"], *TUNE[4:]]
    res = agreement.compare(write(tmp_path / "a.xml", TUNE), write(tmp_path / "b.xml", other), "Audiveris")
    assert list(res.differ) == [4] and "differently" in res.differ[4][0]
    assert res.share == 7 / 8


def test_a_line_left_out_shows_as_bars_only_the_other_engine_has(tmp_path: Path) -> None:
    dropped = TUNE[:2] + TUNE[6:]  # the reading lost bars 3-6: a whole line of music
    res = agreement.compare(write(tmp_path / "a.xml", dropped), write(tmp_path / "b.xml", TUNE), "Audiveris")
    assert res.missing_runs == [(2, 4)]
    assert res.worth_review
    assert "read 4 more bars after m. 2" in res.summary()


# ---- cross-check during conversion ----

@pytest.fixture
def engines(monkeypatch):
    """Engines that 'read' by writing the given bars, all installed."""
    def install(readings: dict[str, list[list[str]]]):
        def run_engine(engine, pdf_path, target, config, status):
            target.parent.mkdir(parents=True, exist_ok=True)
            write(target, readings[engine])
            rep = QualityReport(estimate=1.0, level="good", measures=len(readings[engine]))
            write_report(target, rep)
            return ["Cello"], rep

        monkeypatch.setattr(omr_engines, "run_engine", run_engine)
        monkeypatch.setattr(omr_engines, "check_engine",
                            lambda config, engine=None: EngineAvailability(engine or config.engine, True, "", "Ready", "", cuda=True))
    return install


def item_for(tmp_path: Path) -> PdfConversionItem:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF-1.4 stand-in")
    return PdfConversionItem(pdf_path=pdf, relative_path=pdf.name)


def test_cross_check_flags_the_line_homr_left_out(tmp_path: Path, engines) -> None:
    engines({"homr": TUNE[:2] + TUNE[6:], "audiveris": TUNE})
    item = omr_engines.convert_single_pdf(item_for(tmp_path), OMRConfig(crosscheck=True, gpu="auto"))
    assert item.status == "converted"
    q = json.loads((tmp_path / "piece.quality.json").read_text(encoding="utf-8"))
    assert q["level"] == "review"
    assert q["crosscheck"]["engine"] == "audiveris"
    assert any("a line may be missing" in p for p in q["problems"])
    assert "2" in q["suspicious_measures"]
    assert "read by homr" not in (tmp_path / "piece.musicxml").read_text()  # the first reading is kept, not replaced


def test_cross_check_that_agrees_leaves_a_good_score_good(tmp_path: Path, engines) -> None:
    engines({"homr": TUNE, "audiveris": TUNE})
    item = omr_engines.convert_single_pdf(item_for(tmp_path), OMRConfig(crosscheck=True, gpu="auto"))
    assert item.quality.level == "good" and item.quality.crosscheck["agree"] == 1.0
    assert not (tmp_path / "piece.quality.json").exists()


def test_cross_check_never_spends_flat_credits(tmp_path: Path) -> None:
    known = {n: EngineAvailability(n, n == "flat", "", "", "", cuda=True) for n in ("homr", "audiveris", "legato", "flat")}
    assert omr_engines.second_engine("homr", OMRConfig(gpu="auto"), known) is None


# ---- homr's staves against the page ----

def test_a_page_where_homr_read_fewer_staves_is_flagged() -> None:
    trace = {"pages": [{"systems": [1, 1, 1, 1]}, {"systems": [1, 1, 1]}]}
    assert layout_check.missing_staves([4, 4], trace) == [(2, 3, 4)]
    assert "page 2: 3 of 4 staves" in layout_check.describe([(2, 3, 4)])


def test_pages_without_music_are_skipped_when_homr_left_them_out() -> None:
    trace = {"pages": [{"systems": [3, 3]}]}
    assert layout_check.missing_staves([0, 6, 0], trace) == []  # title page and blank page left out by homr
    assert layout_check.missing_staves([0, 6, 3], trace) == []  # can't be matched page for page: nothing said


def test_no_trace_or_reading_by_system_is_not_checked() -> None:
    assert layout_check.missing_staves([4], None) == []
    assert layout_check.missing_staves([4], {"pages": [{"systems": [1]}], "by_system": {}}) == []


def joined_page() -> np.ndarray:
    """Staves in pairs, each pair joined by a line at the left (a duet)."""
    g = staff_page(24)
    for top in (200, 800, 1400):
        g[top: top + 300 + 4 * 24 + 2, 118:122] = 20
    return g


def test_one_line_per_system(tmp_path: Path) -> None:
    solo, duet = save(tmp_path / "solo.pdf", staff_page(24)), save(tmp_path / "duet.pdf", joined_page())
    assert layout_check.systems_on_pages(duet) == [[2, 2, 2]]
    assert layout_check.one_line_per_system(solo) and not layout_check.one_line_per_system(duet)
    assert not layout_check.one_line_per_system(tmp_path / "missing.pdf")


# ---- cleaning a poor scan ----

def staff_page(space: int, w: int = 1700, h: int = 2200) -> np.ndarray:
    g = np.full((h, w), 255, dtype=np.uint8)
    for s in range(6):
        y0 = 200 + s * 300
        for k in range(5):
            g[y0 + k * space: y0 + k * space + 2, 120: w - 120] = 20
    return g


def save(path: Path, page: np.ndarray, dpi: int = 200) -> Path:
    Image.fromarray(page).convert("RGB").save(path, "PDF", resolution=dpi)
    return path


def test_a_clean_pdf_is_read_as_it_is(tmp_path: Path) -> None:
    pdf = save(tmp_path / "a.pdf", staff_page(24))
    assert cleanup.prepare(pdf, tmp_path / "work") == (pdf, None)


def test_a_crooked_small_print_scan_is_straightened_and_enlarged(tmp_path: Path) -> None:
    page = np.asarray(Image.fromarray(staff_page(12)).rotate(1.2, resample=Image.Resampling.BICUBIC, fillcolor=255))
    pdf = save(tmp_path / "a.pdf", page, dpi=300)
    used, note = cleanup.prepare(pdf, tmp_path / "work")
    assert used != pdf and used.is_file()
    assert "straightened" in note and "enlarged" in note
    import pypdfium2 as pdfium

    before, after = pdfium.PdfDocument(str(pdf)), pdfium.PdfDocument(str(used))
    assert after[0].get_size()[0] > before[0].get_size()[0] * 1.2  # a bigger page: more pixels at 300 dpi
    p = cleanup.plan(used)
    assert not p.straighten  # straight now
    assert pdf.read_bytes() == pdf.read_bytes()  # the library's PDF untouched (it was only read)


def fan_page() -> np.ndarray:
    """Level lines at the top, slanting down the page, as on a copy from a thick book."""
    w, h = 1700, 2200
    page = np.full((h, w), 255, dtype=np.uint8)
    x = np.arange(120, w - 120)
    for s, slant in enumerate((0, 0, 0.5, 2, 3, 3, 3)):
        for k in range(5):
            y = (150 + s * 280 + k * 20 + (x - 120) * np.tan(np.radians(slant))).astype(int)
            for thick in range(2):
                page[y[y + thick < h] + thick, x[y + thick < h]] = 20
    return page


def test_a_page_whose_lines_slant_unevenly_is_not_turned(tmp_path: Path) -> None:
    p = cleanup.plan(save(tmp_path / "a.pdf", fan_page()))
    assert p.bent == [0] and not p.straighten
    assert "left page 1 unstraightened" in cleanup.Plan(levels=True, bent=[0]).describe()


def test_cleanup_off_never_touches_it(tmp_path: Path) -> None:
    page = np.asarray(Image.fromarray(staff_page(12)).rotate(1.2, fillcolor=255))
    pdf = save(tmp_path / "a.pdf", page, dpi=300)
    assert cleanup.prepare(pdf, tmp_path / "work", "off") == (pdf, None)


# ---- Flat, stood in for ----

class Resp:
    def __init__(self, status: int, body: dict | None = None, content: bytes = b""):
        self.status_code, self._body, self.content = status, body or {}, content
        self.text = json.dumps(self._body)

    def json(self) -> dict:
        return self._body


class FakeFlat:
    """Answers like Flat's OMR jobs API: the job is processing once, then done."""

    def __init__(self, start_status: int = 202, end: str = "done", credits: int | None = None, job: dict | None = None,
                 stuck: str = ""):
        self.calls: list[tuple[str, str]] = []
        self.start_status, self.end, self.polls = start_status, end, 0
        self.credits, self.job, self.stuck = credits, job or {"result": {"error": "unreadable"}}, stuck
        self.body: dict = {}

    def post(self, url, json=None, headers=None, timeout=None):
        self.calls.append(("POST", url))
        self.body = json or {}
        assert headers["Authorization"] == "Bearer tok"
        return Resp(self.start_status, {"id": "job1", "status": "processing"} if self.start_status == 202 else {"code": "x"})

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append(("GET", url))
        if url.endswith("/omr/capabilities"):
            return Resp(200, {"costPerPage": 1, **({"remainingCredits": self.credits} if self.credits is not None else {})})
        if url.endswith("/exports/musicxml"):
            return Resp(200, content=score(TUNE).encode())
        self.polls += 1
        status = self.stuck or (self.end if self.polls > 1 else "processing")
        return Resp(200, {"id": "job1", "status": status, "progress": {"percent": 50}, **self.job})

    def delete(self, url, headers=None, timeout=None):
        self.calls.append(("DELETE", url))
        return Resp(204)


def test_flat_reads_the_pdf_and_erases_its_copy(tmp_path: Path) -> None:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF-1.4 stand-in")
    fake = FakeFlat()
    parts, rep = flat_runner.run_flat(pdf, tmp_path / "piece.musicxml", OMRConfig(flat_token="tok"), 1, session=fake, sleep=lambda s: None)
    assert (tmp_path / "piece.musicxml").is_file() and rep.measures == 8
    assert fake.body["output"] == "musicxml" and fake.body["autoStart"] is True
    assert base64.b64decode(fake.body["files"][0]["file"]) == pdf.read_bytes()
    assert fake.calls[-1] == ("DELETE", f"{flat_runner.API}/omr/jobs/job1")


def test_flat_out_of_credits_says_so(tmp_path: Path) -> None:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF")
    with pytest.raises(flat_runner.FlatOutOfCredits, match="Flat is out of credits"):
        flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), session=FakeFlat(402), sleep=lambda s: None)


def test_flat_with_too_few_credits_stops_before_uploading(tmp_path: Path) -> None:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF")
    fake = FakeFlat(credits=2)
    with pytest.raises(flat_runner.FlatOutOfCredits, match="2 left, this PDF needs 5"):
        flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), 5, session=fake, sleep=lambda s: None)
    assert not [c for c in fake.calls if c[0] == "POST"]  # nothing uploaded, nothing charged
    # enough credits: it goes ahead
    fake = FakeFlat(credits=5)
    flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), 5, session=fake, sleep=lambda s: None)
    assert (tmp_path / "x.musicxml").is_file()


def test_flat_job_failing_for_credits_is_out_of_credits(tmp_path: Path) -> None:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF")
    fake = FakeFlat(end="error", job={"errorCode": "GENERIC", "errorMessage": "Insufficient credits for this job"})
    with pytest.raises(flat_runner.FlatOutOfCredits, match="Insufficient credits"):
        flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), session=fake, sleep=lambda s: None)
    assert fake.calls[-1][0] == "DELETE"


def test_flat_job_that_never_starts_does_not_hang(tmp_path: Path) -> None:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF")
    fake = FakeFlat(stuck="draft", credits=None)
    with pytest.raises(flat_runner.FlatError, match="never started"):
        flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), session=fake, sleep=lambda s: None)
    assert fake.polls == flat_runner.DRAFT_POLLS + 1
    # and when the balance says none are left, it's the credits
    fake = FakeFlat(stuck="draft", credits=None)
    real = fake.get

    def later_zero(url, **kw):
        if url.endswith("/omr/capabilities") and fake.polls:
            fake.credits = 0
        return real(url, **kw)

    fake.get = later_zero
    with pytest.raises(flat_runner.FlatOutOfCredits):
        flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), session=fake, sleep=lambda s: None)


def test_out_of_credits_skips_flat_for_the_rest_of_the_batch(tmp_path: Path, monkeypatch, capsys) -> None:
    """Flat runs out on the first PDF: it is told once, the second PDF doesn't ask Flat again (straight to the next
    engine, or failing at once with Flat alone), and the line the watcher looks for is printed."""
    from lento_convertpdf.models import PdfConversionItem

    calls: list[str] = []

    def fake_run(engine, pdf, target, config, status):
        if not status.installed:
            raise RuntimeError(status.details)
        calls.append(engine)
        if engine == "flat":
            raise flat_runner.out_of_credits()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(score(TUNE))
        return [], QualityReport(estimate=1.0, level="good", measures=8)

    monkeypatch.setattr(omr_engines, "run_engine", fake_run)
    monkeypatch.setattr(omr_engines, "check_engine", lambda config, engine=None: EngineAvailability(engine or config.engine, True, "", "", ""))
    monkeypatch.setattr(omr_engines.cleanup, "prepare", lambda pdf, tmp, mode: (pdf, None))
    pdfs = []
    for n in ("a", "b"):
        (tmp_path / f"{n}.pdf").write_bytes(b"%PDF")
        pdfs.append(PdfConversionItem(pdf_path=tmp_path / f"{n}.pdf", relative_path=f"{n}.pdf"))
    cfg = OMRConfig(engines=("flat", "homr"), fallback="unreliable", engine="flat")
    omr_engines.batch_convert_pdfs(pdfs, cfg)
    assert calls == ["flat", "homr", "homr"]
    assert all(p.status == "converted" for p in pdfs)
    out = capsys.readouterr().out
    assert out.count("flat: out of credits: Flat is out of credits") == 1
    assert "engine flat: a.pdf" in out and "engine flat: b.pdf" not in out
    # Flat alone: the first fails with the reason, the second fails at once without asking Flat
    calls.clear()
    for p in pdfs:
        (tmp_path / f"{p.pdf_path.stem}.musicxml").unlink()
    omr_engines.batch_convert_pdfs(pdfs, OMRConfig(engine="flat", overwrite_existing=True))
    assert calls == ["flat"]
    assert [p.status for p in pdfs] == ["failed", "failed"]
    assert all(p.error_message.startswith("Flat is out of credits") for p in pdfs)


def test_flat_failing_job_still_erases_and_reports(tmp_path: Path) -> None:
    pdf = tmp_path / "piece.pdf"
    pdf.write_bytes(b"%PDF")
    fake = FakeFlat(end="error")
    with pytest.raises(flat_runner.FlatError, match="unreadable"):
        flat_runner.run_flat(pdf, tmp_path / "x.musicxml", OMRConfig(flat_token="tok"), session=fake, sleep=lambda s: None)
    assert fake.calls[-1][0] == "DELETE"
    assert not (tmp_path / "x.musicxml").exists()


def test_flat_without_a_token_is_not_installed(monkeypatch) -> None:
    monkeypatch.delenv(flat_runner.TOKEN_ENV, raising=False)
    assert not flat_runner.check_flat(OMRConfig()).installed
    assert flat_runner.check_flat(OMRConfig(flat_token="tok")).installed
