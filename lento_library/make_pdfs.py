"""PDFs made from MusicXML: any score in the library that has MusicXML but no PDF beside it gets one, made on the PC.

Which program draws the PDF, best first:
1. MuseScore 3 or 4, if it is installed (the same program the .mscz export uses; found the same way, or give
   --musescore, or set LENTO_MUSESCORE).
2. Verovio (a free music engraver, installed with Lento) draws the pages, and Microsoft Edge or Google Chrome,
   run hidden, prints them to PDF (set LENTO_BROWSER to use another Chromium-based browser).
If neither works, nothing is made, and the log says what to install. A score MuseScore can't draw is tried once more on
its own (one that crashes MuseScore takes the rest of its batch with it), then with Verovio.

Rules it keeps:
- It never overwrites a PDF it didn't make. A new PDF is written beside the MusicXML as <same name>.pdf only if no
  PDF of that name is there, and it is put in place in a way that fails rather than replace one that appeared
  meanwhile.
- Each PDF it made has a record beside it, <name>.rendered.json (which program, the MusicXML it came from, and a
  fingerprint of the PDF). That record is how the rest of Lento knows the PDF is a drawing of the MusicXML and not a
  scan: it is left out of scan grading, the split scan, cleanup and conversion (there is nothing to read back), and
  library.json marks it "rendered".
- When the MusicXML changes later (a fix from the Review window, a new exercise), the PDF is made again, but only if
  the PDF is still exactly the one it made. A PDF replaced by hand is left alone.
- Pieces with a MuseScore file (.mscz/.mscx) are skipped: MuseScore's own export makes their PDF.
- A MusicXML that fails is noted in requests/_make_pdfs.json and not tried again until it changes, or until Lento gets
  better at drawing them (RECIPE).

The PC watcher does this on its own while idle, a few files at a time (see watch.py). By hand:

    lento-library make-pdfs                 # every MusicXML with no PDF
    lento-library make-pdfs PIECE_ID ...    # just these pieces
    lento-library make-pdfs --dry-run       # list what it would make, make nothing
"""

from __future__ import annotations

import base64
import datetime
import hashlib
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable

from lento_library.library import (COLUMNS, KINDS, MUSESCORE, RENDERED_SUFFIX, REQUESTS, Library, count_pages,
                                   is_piece_name, read_rendered, variant_of)

STATE_FILE = "_make_pdfs.json"  # in requests/: MusicXML that failed, so it isn't tried again until it changes
RECIPE = 2  # raised when the way PDFs are made improves: scores that failed before are tried again
BUDGET = 20.0  # seconds of work per look, like the watcher's other background jobs
MUSESCORE_BATCH = 4  # files per MuseScore run: it is slow to start, but one run shouldn't hold the watcher long
XML_ORDER = (".musicxml", ".mxl", ".xml")  # when a piece has two MusicXML files of the same name, the first is used
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0

BROWSERS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]
BROWSERS_ON_PATH = ["msedge", "chrome", "google-chrome", "chromium", "chromium-browser"]

# Verovio's page: A4 in tenths of a millimetre, notes at a size close to a printed part
VEROVIO_OPTIONS = {"pageWidth": 2100, "pageHeight": 2970, "scale": 40, "breaks": "auto", "pageMarginLeft": 90,
                   "pageMarginRight": 90, "pageMarginTop": 80, "pageMarginBottom": 80, "spacingSystem": 12,
                   "footer": "none"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def stamp(path: Path) -> list[int]:
    """Size and modified time (whole seconds: Google Drive keeps no finer) of a file."""
    st = path.stat()
    return [st.st_size, int(st.st_mtime)]


def key(xml: Path) -> str:
    return f"{xml.parent.name}/{xml.name}"


# ---- what needs a PDF ----

def _files(folder: Path) -> list[Path]:
    try:
        return [p for p in folder.iterdir() if p.is_file()]
    except OSError:
        return []


def todo(lib: Library, only: list[str] | None = None, state: dict | None = None) -> list[tuple[Path, Path, bool]]:
    """(MusicXML, PDF it should have, refresh) for every score that needs a PDF made: refresh is False for a new PDF,
    True to make again a PDF this module made whose MusicXML has changed since. Skips MusicXML that failed before
    and hasn't changed (pass state=None to load it from requests/)."""
    failed = (load_state(lib) if state is None else state).get("files", {})
    out: list[tuple[Path, Path, bool]] = []
    for folder in lib.folders():
        if not is_piece_name(folder.name) or (only and folder.name not in only):
            continue
        files = _files(folder)
        names = {p.name.lower() for p in files}
        musescore = {p.stem.lower() for p in files if p.suffix.lower() in MUSESCORE}
        by_stem: dict[str, Path] = {}
        for p in sorted(files, key=lambda p: XML_ORDER.index(p.suffix.lower()) if p.suffix.lower() in XML_ORDER else 9):
            if KINDS.get(p.suffix.lower()) == "musicxml":
                by_stem.setdefault(p.stem.lower(), p)
        for stem, xml in sorted(by_stem.items()):
            if stem in musescore:
                continue  # MuseScore's own export makes this one's PDF
            try:
                xs = stamp(xml)
            except OSError:
                continue
            if xs[0] == 0:
                continue  # Google Drive still downloading it
            f = failed.get(key(xml))
            if isinstance(f, dict) and f.get("musicxml") == xs and f.get("recipe") == RECIPE:
                continue  # failed last time and hasn't changed
            pdf = folder / f"{xml.stem}.pdf"
            if f"{stem}.pdf" not in names:
                out.append((xml, pdf, False))
                continue
            pdf = next(p for p in files if p.name.lower() == f"{stem}.pdf")
            rec = read_rendered(pdf)
            if rec and rec.get("musicxml") == xml.name and rec.get("musicxml_stamp") != xs:
                out.append((xml, pdf, True))  # checked against its fingerprint just before it is replaced
    return out


# ---- the programs that draw ----

def find_browser(explicit: str | None = None) -> str | None:
    for c in (explicit, os.environ.get("LENTO_BROWSER")):
        if c:
            return c if Path(c).is_file() or shutil.which(c) else None
    for c in BROWSERS:
        if Path(c).is_file():
            return c
    for name in BROWSERS_ON_PATH:
        found = shutil.which(name)
        if found:
            return found
    return None


def verovio_ok() -> bool:
    try:
        import verovio  # noqa: F401
    except ImportError:
        return False
    return True


def find_maker(musescore: str | None = None, engine: str = "auto", browser: str | None = None) -> tuple[str | None, str]:
    """("musescore", program), ("verovio", browser program), or (None, what to install)."""
    from lento_library import musescore as ms

    if engine in ("auto", "musescore"):
        exe = ms.find(musescore)
        if exe:
            return "musescore", exe
        if engine == "musescore":
            return None, "MuseScore isn't installed (or give --musescore)"
    has_verovio, exe = verovio_ok(), find_browser(browser)
    if has_verovio and exe:
        return "verovio", exe
    missing = [w for w, ok in (("Verovio (pip install verovio)", has_verovio), ("Microsoft Edge or Google Chrome", exe)) if not ok]
    return None, "no way to make PDFs: install MuseScore 4, or " + " and ".join(missing)


def musescore_pdfs(exe: str, jobs: list[tuple[Path, Path]], timeout: float | None = None) -> dict[Path, str]:
    """Runs MuseScore once for several (MusicXML, PDF to write) pairs. Returns the MusicXML that failed, with why."""
    with tempfile.TemporaryDirectory(prefix="lento_pdf_ms_") as tmp:
        jf = Path(tmp) / "job.json"
        jf.write_text(json.dumps([{"in": str(_readable(x, Path(tmp) / str(i))), "out": [str(out)]} for i, (x, out) in enumerate(jobs)]),
                      encoding="utf-8")
        try:
            # -f: draw a score even when a bar's notes don't add up to its time signature (common in downloaded scores)
            subprocess.run([exe, "-f", "-j", str(jf)], check=False, timeout=timeout or 90 + 60 * len(jobs),
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                           creationflags=NO_WINDOW)
        except subprocess.TimeoutExpired:
            return {x: "MuseScore took too long" for x, out in jobs if not _pdf_ok(out)}
        except OSError as e:
            return {x: f"couldn't start MuseScore: {e}" for x, _ in jobs}
    return {x: "MuseScore made no PDF" for x, out in jobs if not _pdf_ok(out)}


def _readable(xml: Path, folder: Path) -> Path:
    """The MusicXML, or a copy in `folder` whose name says what it is: MuseScore goes by the extension, and stops to
    ask a question nobody sees when a .mxl isn't zipped (or a .musicxml is)."""
    try:
        with xml.open("rb") as f:
            zipped = f.read(2) == b"PK"
        if zipped == (xml.suffix.lower() == ".mxl"):
            return xml.resolve()
        folder.mkdir()
        copy = folder / f"{xml.stem}{'.mxl' if zipped else '.musicxml'}"
        shutil.copyfile(xml, copy)
        return copy
    except OSError:
        return xml.resolve()


def _pdf_ok(path: Path) -> bool:
    try:
        with path.open("rb") as f:
            return f.read(5) == b"%PDF-"
    except OSError:
        return False


def verovio_pages(xml: Path) -> list[str]:
    """The score drawn by Verovio, one SVG per A4 page."""
    import verovio

    from lento_library.headers import for_verovio, read_score

    tk = verovio.toolkit()
    tk.setOptions(VEROVIO_OPTIONS)
    data = xml.read_bytes()
    if data[:2] == b"PK":
        try:
            data = read_score(xml)  # the score inside the .mxl, so its header can be drawn like any other
        except (OSError, KeyError, ValueError):
            pass
    data, lento_header = for_verovio(data)
    ok = tk.loadZipDataBuffer(base64.b64encode(data).decode("ascii")) if data[:2] == b"PK" else tk.loadData(data.decode("utf-8", "replace"))
    if not ok or tk.getPageCount() < 1:
        raise ValueError("Verovio couldn't read this MusicXML")
    pages = [tk.renderToSVG(i) for i in range(1, tk.getPageCount() + 1)]
    if lento_header:
        pages[0] = bigger_title(pages[0])
    return pages


_PG_HEAD = re.compile(r'class="pgHead[^"]*"')
_ROW = re.compile(r'y="(\d+(?:\.\d+)?)"([^>]*>(?:\s*<[^>]*>)*?\s*<tspan font-size=")(\d+(?:\.\d+)?)px">')
TITLE_SCALE = 1.5  # Verovio's own title (in a score without credits) is 1.5 times its other header text


def bigger_title(svg: str) -> str:
    """Verovio prints every credit at one size and leaves room for that. The first line of the page head (Lento's
    title, see headers.for_verovio) is made TITLE_SCALE times bigger, the size Verovio gives a title of its own, and
    the lines under it move down to make room."""
    m = _PG_HEAD.search(svg)
    if not m:
        return svg
    end = svg.find("</g>", m.end())
    stop = end if end > 0 else len(svg)
    head = svg[m.end(): stop]
    rows = list(_ROW.finditer(head))
    if not rows:
        return svg
    size = float(rows[0].group(3))
    grow = size * (TITLE_SCALE - 1)
    out, last = [], 0
    for i, r in enumerate(rows):
        y = float(r.group(1)) + grow * (0.8 if i == 0 else 1.0)
        out.append(head[last: r.start()] + f'y="{round(y)}"' + r.group(2) + (f"{round(size * TITLE_SCALE)}" if i == 0 else r.group(3)) + 'px">')
        last = r.end()
    head = "".join(out) + head[last:]
    return svg[: m.end()] + head + svg[stop:]


def pages_html(pages: list[str], title: str) -> str:
    style = ("@page{size:A4;margin:0}html,body{margin:0;padding:0}"
             "div.page{width:210mm;height:297mm;page-break-after:always;break-after:page;overflow:hidden}"
             "div.page:last-child{page-break-after:auto;break-after:auto}div.page>svg{width:210mm;height:297mm}")
    body = "".join(f'<div class="page">{svg}</div>' for svg in pages)
    return f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>{html.escape(title)}</title><style>{style}</style></head><body>{body}</body></html>"


PDF_WAIT = 30.0  # seconds to wait for a PDF the browser is still writing after its command has returned


def _pdf_complete(path: Path) -> bool:
    """The PDF is there with its end marker, not half written."""
    try:
        return _pdf_ok(path) and b"%%EOF" in path.read_bytes()[-1024:]
    except OSError:
        return False


def _remove_profile(profile: str) -> None:
    """Deletes the browser's own profile, trying for a few seconds while the browser is still closing."""
    for _ in range(20):
        shutil.rmtree(profile, ignore_errors=True)
        if not os.path.exists(profile):
            return
        time.sleep(0.25)


def browser_print(browser: str, page: Path, out: Path, timeout: float = 90) -> None:
    """Prints an HTML file to PDF with a Chromium-based browser run hidden, in a profile of its own (so an open
    Edge or Chrome window isn't disturbed). On Windows, Edge's command can return at once while another of its
    processes still makes the PDF, so this waits for the whole file."""
    profile = tempfile.mkdtemp(prefix="lento_pdf_browser_")
    try:
        cmd = [browser, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
               "--disable-extensions", "--disable-background-networking", "--disable-component-update",
               "--disable-sync", f"--user-data-dir={profile}", "--no-pdf-header-footer",
               "--print-to-pdf-no-header", f"--print-to-pdf={out}", page.resolve().as_uri()]
        if sys.platform.startswith("linux") and hasattr(os, "geteuid") and os.geteuid() == 0:
            cmd.insert(1, "--no-sandbox")  # Chromium refuses to run as root otherwise (test machines)
        done = subprocess.run(cmd, check=False, timeout=timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)
        end = time.monotonic() + (PDF_WAIT if done.returncode == 0 else 0)
        while not _pdf_complete(out) and time.monotonic() < end:
            time.sleep(0.1)
    finally:
        _remove_profile(profile)
    if not _pdf_ok(out):
        raise RuntimeError("the browser made no PDF")


def verovio_pdf(browser: str, xml: Path, out: Path) -> None:
    pages = verovio_pages(xml)
    page = out.with_suffix(".html")
    page.write_text(pages_html(pages, xml.stem), encoding="utf-8")
    browser_print(browser, page, out)


# ---- putting a PDF in place ----

def place_new(made: Path, pdf: Path) -> bool:
    """Moves a finished PDF into the piece folder as `pdf`, only if no file of that name is there. Returns False
    (and leaves everything as it was) if one is."""
    part = pdf.with_name(pdf.name + ".part")
    shutil.copyfile(made, part)
    try:
        if os.name == "nt":
            os.rename(part, pdf)  # refuses if pdf exists, so a PDF that appeared meanwhile is never replaced
        else:
            try:
                os.link(part, pdf)  # refuses if pdf exists
            except FileExistsError:
                raise
            except OSError:  # a folder without hard links: look, then rename
                if pdf.exists():
                    raise FileExistsError(pdf)
                os.rename(part, pdf)
            else:
                part.unlink()
    except FileExistsError:
        part.unlink(missing_ok=True)
        return False
    return True


def place_refresh(made: Path, pdf: Path, expected_sha: str) -> bool:
    """Replaces a PDF this module made, only if it is still exactly that PDF."""
    if not pdf.is_file() or sha256(pdf) != expected_sha:
        return False
    part = pdf.with_name(pdf.name + ".part")
    shutil.copyfile(made, part)
    os.replace(part, pdf)
    return True


def write_record(pdf: Path, xml: Path, by: str, **extra) -> None:
    data = {"format": "lento-rendered", "by": by, "musicxml": xml.name, "musicxml_stamp": stamp(xml),
            "sha256": sha256(pdf), "made": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            **extra}
    rec = pdf.with_name(f"{pdf.stem}{RENDERED_SUFFIX}")
    tmp = rec.with_name(rec.name + ".tmp")
    tmp.write_text(json.dumps(data) + "\n", encoding="utf-8")
    os.replace(tmp, rec)


def catalog_row(lib: Library, pdf: Path, by: str) -> None:
    """Adds a catalog row for a made PDF, if it has none (generated exercises already have theirs)."""
    if any(r["piece_id"] == pdf.parent.name and r["file"] == pdf.name for r in lib.catalog()):
        return
    row = {c: "" for c in COLUMNS}
    stem = pdf.stem
    row.update(piece_id=pdf.parent.name, file=pdf.name, variant=variant_of(stem),
               source=f"made from MusicXML ({'MuseScore' if by == 'musescore' else 'Verovio'})",
               pages=count_pages(pdf), added=datetime.date.today().isoformat())
    lib.append_catalog([row])


# ---- state ----

def load_state(lib: Library) -> dict:
    try:
        data = json.loads((lib.root / REQUESTS / STATE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"files": {}}
    if not isinstance(data, dict) or not isinstance(data.get("files"), dict):
        return {"files": {}}
    return data


def save_state(lib: Library, state: dict) -> None:
    path = lib.root / REQUESTS / STATE_FILE
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(state, indent=1) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def adopt_exercises(lib: Library) -> list[str]:
    """PDFs that `lento-library exercise` (or an earlier cloud build) made for generated exercises, before PDFs
    had a record: marks them as made from their MusicXML, so they aren't graded as scans and are kept up to date.
    Only pieces named exercises_*, and only a PDF with MusicXML of the same name beside it."""
    adopted = []
    for folder in lib.folders():
        if not folder.name.startswith("exercises_"):
            continue
        files = _files(folder)
        xmls = {p.stem.lower(): p for p in files if KINDS.get(p.suffix.lower()) == "musicxml"}
        for pdf in files:
            if pdf.suffix.lower() != ".pdf" or pdf.stem.lower() not in xmls or read_rendered(pdf):
                continue
            try:
                write_record(pdf, xmls[pdf.stem.lower()], "earlier")
                adopted.append(f"{folder.name}/{pdf.name}")
            except OSError:
                continue
    return adopted


# ---- the job ----

def run(lib: Library, budget_s: float | None = BUDGET, stop: Callable[[], bool] | None = None, musescore: str | None = None,
        engine: str = "auto", only: list[str] | None = None, say: Callable[[str], None] = print) -> dict:
    """Makes PDFs for MusicXML that has none, for up to budget_s seconds (None: all of them). Returns counts:
    {"made", "refreshed", "failed", "left", "adopted", "maker", "why"}."""
    started = time.monotonic()
    state = load_state(lib)
    n = {"made": 0, "refreshed": 0, "failed": 0, "left": 0, "adopted": 0, "maker": None, "why": ""}
    n["adopted"] = len(adopt_exercises(lib))
    items = todo(lib, only, state)
    if not items:
        return n
    maker, how = find_maker(musescore, engine)
    n["maker"] = maker
    if not maker:
        n["why"], n["left"] = how, len(items)
        return n

    second = None  # the browser Verovio prints with, for scores MuseScore can't draw
    if maker == "musescore" and engine == "auto":
        other, browser = find_maker(engine="verovio")
        second = browser if other else None

    def out_of_time() -> bool:
        return (stop is not None and stop()) or (budget_s is not None and time.monotonic() - started >= budget_s)

    i = 0
    with tempfile.TemporaryDirectory(prefix="lento_pdfs_") as tmp:
        work = Path(tmp)
        while i < len(items) and not out_of_time():
            batch = items[i: i + (MUSESCORE_BATCH if maker == "musescore" else 1)]
            i += len(batch)
            outs = {xml: work / f"{i - len(batch) + j}_{xml.stem}.pdf" for j, (xml, _, _) in enumerate(batch)}
            if maker == "musescore":
                errors = musescore_pdfs(how, [(x, outs[x]) for x, _, _ in batch])
                if len(batch) > 1:
                    for x in list(errors):
                        del errors[x]
                        errors.update(musescore_pdfs(how, [(x, outs[x])]))
            else:
                errors = {}
                for x, _, _ in batch:
                    try:
                        verovio_pdf(how, x, outs[x])
                    except Exception as e:  # unreadable MusicXML, browser missing a font...: note it and go on
                        errors[x] = str(e) or type(e).__name__
            for xml, pdf, refresh in batch:
                k = key(xml)
                err, by = errors.get(xml), maker
                if err and second:
                    try:
                        verovio_pdf(second, xml, outs[xml])
                        err, by = None, "verovio"
                    except Exception as e:
                        err = f"{err}; Verovio: {e or type(e).__name__}"
                if not err:
                    try:
                        rec = read_rendered(pdf) if refresh else None
                        ok = place_refresh(outs[xml], pdf, rec.get("sha256", "")) if refresh and rec else (
                            False if refresh else place_new(outs[xml], pdf))
                        if not ok:
                            say(f"made PDF: {k}: left alone, a PDF of that name is there that Lento didn't make")
                            continue
                        write_record(pdf, xml, by)
                        catalog_row(lib, pdf, by)
                    except OSError as e:
                        err = f"couldn't save the PDF: {e}"
                if err:
                    n["failed"] += 1
                    try:
                        state["files"][k] = {"musicxml": stamp(xml), "error": err[:300], "by": maker, "recipe": RECIPE,
                                             "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
                    except OSError:
                        pass
                    say(f"made PDF: {k}: FAILED ({err})")
                else:
                    state["files"].pop(k, None)
                    n["refreshed" if refresh else "made"] += 1
                    say(f"made PDF: {pdf.parent.name}/{pdf.name}" + (" again (its MusicXML changed)" if refresh else "")
                        + f" with {'MuseScore' if by == 'musescore' else 'Verovio'}")
    n["left"] = len(items) - i
    state["at"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    state["maker"] = maker
    save_state(lib, state)
    return n
