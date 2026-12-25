"""Score headers that match the library: each MusicXML's title, composer and year are set from the piece's details in
catalog.csv, and printed at the top of the first page at a moderate size.

What it changes in a MusicXML (only the header before <part-list>; the notes, parts and layout are left byte for byte):
- <work><work-title> is the piece's title, and <movement-title> is taken out (apps such as the Practice screen show a
  movement title as a second, smaller title, which would repeat it);
- <identification><creator type="composer"> is the composer, and the year goes in
  <miscellaneous-field name="year"> (MusicXML has no field of its own for when a piece was written);
- the first page's title and composer credits are replaced by two of Lento's: the title centred at TITLE_PT points
  and "Composer (year)" on the right at COMPOSER_PT points. Other credits (lyricist, copyright, page text) stay.
  Untyped credits that only repeat the old title or composer go, so the header isn't printed twice.

Only details the catalog has are used: a piece with no title in catalog.csv keeps its MusicXML's own title (the
library's guess from the folder name is not good enough to print). catalog.csv is only read, never written.

The header a file had before its first change is kept in requests/_headers.json, so `lento-library headers --undo`
can put it back. Each file's size and time are noted there too, so the watcher's look at an unchanged library is a
quick one (it reads no MusicXML). A file changed this way is not a correction: it gets no .orig, so homr's learning
from corrections (corrections.py) is not misled, and a PDF drawn from the MusicXML (make_pdfs.py) is drawn again.

The PC watcher does this by itself while idle (see watch.py). By hand:

    lento-library headers              # every piece
    lento-library headers PIECE_ID     # just these pieces
    lento-library headers --dry-run    # list what would change, change nothing
    lento-library headers --undo       # put back the headers the files had before
"""

from __future__ import annotations

import copy
import datetime
import io
import json
import os
import re
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Callable

from lento_library.library import KINDS, REQUESTS, Library, is_piece_name

STATE_FILE = "_headers.json"  # in requests/
VERSION = 1  # bump when the header Lento writes changes, so every file is looked at again
BUDGET = 20.0  # seconds of work per look, like the watcher's other background jobs
TITLE_PT = "20"  # points: readable without crowding the first system (MuseScore's default title is 22)
COMPOSER_PT = "11"
TITLE_LIKE_PT = 16  # an untyped, centred credit this big at the top of page 1 is an old title, and goes
TOP_BAND = 0.15  # "the top of the page": its top 15%
# when a file has no page size of its own: A4 (in millimetres), turned into tenths with its scaling (else 40 per 7 mm)
A4_MM, TENTHS_PER_MM, MARGIN = (210.0, 297.0), 40 / 7, 70.0
HEADER_TAGS = ("work", "movement-number", "movement-title", "identification", "defaults", "credit")
IDENT_ORDER = ("creator", "rights", "encoding", "source", "relation", "miscellaneous")
LOCKED = ("yes", "true", "1")


# ---- what the library says ----

def wanted(lib: Library) -> dict[str, dict[str, str]]:
    """piece_id -> {"title", "composer", "year"} from catalog.csv: the first row that has each one (as library.json
    does), and only what is filled in."""
    out: dict[str, dict[str, str]] = {}
    for r in lib.catalog():
        d = out.setdefault(r["piece_id"], {})
        for k in ("title", "composer", "year"):
            v = " ".join((r.get(k) or "").split())
            if v and k not in d:
                d[k] = v
    return {pid: d for pid, d in out.items() if d}


def composer_line(composer: str, year: str) -> str:
    if composer and year:
        return f"{composer} ({year})"
    return composer or year


# ---- reading and writing the header ----

_ROOT_OPEN = re.compile(rb"<score-(?:partwise|timewise)\b[^>]*>")
_PART_LIST = re.compile(rb"<part-list[\s>/]")


def split_header(data: bytes) -> tuple[bytes, bytes, bytes]:
    """(everything up to and with the root's opening tag, the header, <part-list> onwards). ValueError if the file
    isn't laid out as MusicXML."""
    m = _ROOT_OPEN.search(data)
    if not m:
        raise ValueError("not a MusicXML score (no <score-partwise>)")
    p = _PART_LIST.search(data, m.end())
    if not p:
        raise ValueError("not a MusicXML score (no <part-list>)")
    return data[: m.end()], data[m.end(): p.start()], data[p.start():]


def _encoding(data: bytes) -> str:
    m = re.match(rb"<\?xml[^>]*encoding=[\"']([A-Za-z0-9_.-]+)", data)
    return m.group(1).decode("ascii") if m else "utf-8"


def parse_header(header: bytes, encoding: str = "utf-8") -> list[ET.Element]:
    text = header.decode(encoding)
    return list(ET.fromstring(f"<h>{text}</h>"))


def _norm(s: str | None) -> str:
    return " ".join((s or "").split()).casefold()


def _text(el: ET.Element) -> str:
    return " ".join(" ".join((w.text or "").split()) for w in el.iter("credit-words")).strip()


def current(elements: list[ET.Element]) -> dict[str, str]:
    """The title, composer and year a header gives now."""
    out = {"title": "", "composer": "", "year": "", "movement": ""}
    for el in elements:
        if el.tag == "work":
            out["title"] = " ".join((el.findtext("work-title") or "").split())
        elif el.tag == "movement-title":
            out["movement"] = " ".join((el.text or "").split())
        elif el.tag == "identification":
            for c in el.findall("creator"):
                if c.get("type") == "composer" and not out["composer"]:
                    out["composer"] = " ".join((c.text or "").split())
            for f in el.iter("miscellaneous-field"):
                if f.get("name") == "year":
                    out["year"] = " ".join((f.text or "").split())
    return out


def _page(elements: list[ET.Element]) -> tuple[float, float, float, float]:
    """(page width, page height, left margin, right margin) in tenths, from <defaults>."""
    per_mm = TENTHS_PER_MM
    for el in elements:
        if el.tag == "defaults":
            try:
                per_mm = float(el.findtext("scaling/tenths") or 0) / float(el.findtext("scaling/millimeters") or 0)
            except (ValueError, ZeroDivisionError):
                pass
    w, h, left, right = round(A4_MM[0] * per_mm), round(A4_MM[1] * per_mm), MARGIN, MARGIN
    for el in elements:
        if el.tag != "defaults":
            continue
        pl = el.find("page-layout")
        if pl is None:
            break
        try:
            w = float(pl.findtext("page-width") or w)
            h = float(pl.findtext("page-height") or h)
            m = pl.find("page-margins")
            if m is not None:
                left = float(m.findtext("left-margin") or left)
                right = float(m.findtext("right-margin") or right)
        except ValueError:
            pass
    return w, h, left, right


def _credit(kind: str, text: str, x: float, y: float, justify: str, size: str) -> ET.Element:
    c = ET.Element("credit", {"page": "1"})
    ET.SubElement(c, "credit-type").text = kind
    ET.SubElement(c, "credit-words", {"default-x": f"{x:g}", "default-y": f"{y:g}", "justify": justify,
                                      "valign": "top", "font-size": size}).text = text
    return c


def _num(v: str | None) -> str:
    return f"{float(v):g}" if v not in (None, "") else ""


def _is_lento(c: ET.Element, title: str, line: str, w: float, h: float, right: float) -> bool:
    """True when a credit is exactly what new_header would write."""
    types = [t.text for t in c.findall("credit-type")]
    words = c.findall("credit-words")
    if c.get("page", "1") != "1" or len(types) != 1 or len(words) != 1:
        return False
    a = words[0].attrib
    if types[0] == "title":
        want = (title, _num(str(w / 2)), _num(str(h - MARGIN)), "center", TITLE_PT)
    elif types[0] == "composer":
        want = (line, _num(str(w - right)), _num(str(h - MARGIN - 95)), "right", COMPOSER_PT)
    else:
        return False
    return (_text(c), _num(a.get("default-x")), _num(a.get("default-y")), a.get("justify"), a.get("font-size")) == want


def _title_like(c: ET.Element, page_height: float) -> bool:
    """An untyped credit printed like a title: centred, large (TITLE_LIKE_PT or more), at the top of the page.
    (Scores from MuseScore and others often print their title that way, without saying it is the title.)"""
    w = c.find("credit-words")
    if w is None or (w.get("justify") or w.get("halign")) != "center":
        return False
    try:
        size = float(re.sub(r"[^\d.]", "", w.get("font-size") or "") or 0)
        y = float(w.get("default-y") or 0)
    except ValueError:
        return False
    return size >= TITLE_LIKE_PT and y >= page_height * (1 - TOP_BAND)


def new_header(elements: list[ET.Element], want: dict[str, str]) -> list[ET.Element]:
    """The header with the title, composer and year in `want` (the ones it has) and Lento's credits for them."""
    now = current(elements)
    title = want.get("title") or now["title"] or now["movement"]
    composer = want.get("composer") or now["composer"]
    year = want.get("year") or now["year"]
    line = composer_line(composer, year)
    old = {_norm(v) for v in (now["title"], now["movement"], now["composer"], composer_line(now["composer"], now["year"]),
                              title, composer, line) if v}
    w, h, _, right = _page(elements)
    out: dict[str, list[ET.Element]] = {t: [] for t in HEADER_TAGS}
    for el in elements:
        if el.tag in out:
            out[el.tag].append(copy.deepcopy(el))
    if want.get("title"):
        work = out["work"][0] if out["work"] else ET.Element("work")
        wt = work.find("work-title")
        if wt is None:
            wt = ET.Element("work-title")
            work.insert(len(work.findall("work-number")), wt)  # work-number comes first
        wt.text = title
        out["work"] = [work]
        out["movement-title"] = []
    if want.get("composer") or want.get("year"):
        ident = out["identification"][0] if out["identification"] else ET.Element("identification")
        if want.get("composer"):
            creators = [c for c in ident.findall("creator") if c.get("type") == "composer"]
            for c in creators[1:]:
                ident.remove(c)
            c = creators[0] if creators else ET.Element("creator", {"type": "composer"})
            c.text = composer
            if not creators:
                ident.insert(0, c)
        if want.get("year"):
            misc = ident.find("miscellaneous")
            if misc is None:
                misc = ET.SubElement(ident, "miscellaneous")
            field = next((f for f in misc.findall("miscellaneous-field") if f.get("name") == "year"), None)
            if field is None:
                field = ET.SubElement(misc, "miscellaneous-field", {"name": "year"})
            field.text = year
        ident[:] = sorted(ident, key=lambda e: IDENT_ORDER.index(e.tag) if e.tag in IDENT_ORDER else len(IDENT_ORDER))
        out["identification"] = [ident]
    kept = []
    for c in out["credit"]:
        types = {(t.text or "").strip() for t in c.findall("credit-type")}
        if types & {"title", "subtitle", "composer"}:
            continue  # replaced by Lento's
        if not types and c.get("page", "1") == "1" and _text(c) and (_norm(_text(c)) in old or _title_like(c, h)):
            continue  # an untyped credit that repeats the old title or composer, or is the old title
        kept.append(c)
    ours = []
    if title:
        ours.append(_credit("title", title, w / 2, h - MARGIN, "center", TITLE_PT))
    if line:
        ours.append(_credit("composer", line, w - right, h - MARGIN - 95, "right", COMPOSER_PT))
    out["credit"] = ours + kept
    return [el for t in HEADER_TAGS for el in out[t]]


def needs_change(elements: list[ET.Element], want: dict[str, str]) -> bool:
    now = current(elements)
    if want.get("title") and (now["title"] != want["title"] or any(e.tag == "movement-title" for e in elements)):
        return True
    if want.get("composer") and now["composer"] != want["composer"]:
        return True
    if want.get("year") and now["year"] != want["year"]:
        return True
    title = want.get("title") or now["title"] or now["movement"]
    line = composer_line(want.get("composer") or now["composer"], want.get("year") or now["year"])
    w, h, _, right = _page(elements)
    credits = [e for e in elements if e.tag == "credit"]
    typed = [c for c in credits if {(t.text or "").strip() for t in c.findall("credit-type")} & {"title", "subtitle", "composer"}]
    lento = [c for c in typed if _is_lento(c, title, line, w, h, right)]
    return len(lento) != len(typed) or len(lento) != bool(title) + bool(line)


def serialize(elements: list[ET.Element], indent: bytes) -> bytes:
    parts = []
    for el in elements:
        el.tail = None
        ET.indent(el, space="  ", level=1)
        parts.append(indent + ET.tostring(el, encoding="unicode").encode("utf-8"))
    return b"".join(parts) + indent


def _indent(header: bytes) -> bytes:
    m = re.match(rb"\s*", header)
    ws = m.group(0) if m else b""
    return ws if ws.strip() == b"" and ws else b"\n  "


def rewrite(data: bytes, want: dict[str, str]) -> bytes | None:
    """The MusicXML with its header synced to `want`, or None when it already is. Only the header part changes."""
    head, header, rest = split_header(data)
    enc = _encoding(data)
    elements = parse_header(header, enc)
    if not needs_change(elements, want):
        return None
    new = serialize(new_header(elements, want), _indent(header))
    if enc.lower().replace("-", "") != "utf8":
        new = new.decode("utf-8").encode(enc, errors="xmlcharrefreplace")
    return head + new + rest


# ---- files (.musicxml, .xml and compressed .mxl) ----

def _mxl_root(zf: zipfile.ZipFile) -> str:
    names = zf.namelist()
    if "META-INF/container.xml" in names:
        for el in ET.fromstring(zf.read("META-INF/container.xml")).iter():
            if el.tag.endswith("rootfile") and el.get("full-path") in names:
                return el.get("full-path", "")
    return next((n for n in names if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")), "")


def read_score(path: Path) -> bytes:
    if path.suffix.lower() == ".mxl":
        with zipfile.ZipFile(path) as zf:
            return zf.read(_mxl_root(zf))
    return path.read_bytes()


def write_score(path: Path, data: bytes) -> None:
    """Puts the new bytes in place in one step (a half-written score is never synced by Drive)."""
    part = path.with_name(path.name + ".part")
    if path.suffix.lower() == ".mxl":
        buf = io.BytesIO()
        with zipfile.ZipFile(path) as src, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as dst:
            root = _mxl_root(src)
            for info in src.infolist():
                dst.writestr(info, data if info.filename == root else src.read(info.filename))
        part.write_bytes(buf.getvalue())
    else:
        part.write_bytes(data)
    os.replace(part, path)


# ---- the record in requests/ ----

def stamp(path: Path) -> list[int]:
    st = path.stat()
    return [st.st_size, int(st.st_mtime)]


def load_state(lib: Library) -> dict:
    try:
        data = json.loads((lib.data / REQUESTS / STATE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict) or not isinstance(data.get("files"), dict):
        data = {}
    data.setdefault("files", {})
    return data


def save_state(lib: Library, state: dict) -> None:
    d = lib.data / REQUESTS
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / (STATE_FILE + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, d / STATE_FILE)


def key(xml: Path) -> str:
    return f"{xml.parent.name}/{xml.name}"


def scores(lib: Library, only: list[str] | None = None) -> list[Path]:
    out = []
    for folder in lib.folders():
        if not is_piece_name(folder.name) or (only and folder.name not in only):
            continue
        try:
            files = sorted(p for p in folder.iterdir() if p.is_file())
        except OSError:
            continue
        out += [p for p in files if KINDS.get(p.suffix.lower()) == "musicxml"]
    return out


def todo(lib: Library, only: list[str] | None = None, state: dict | None = None,
         want: dict[str, dict[str, str]] | None = None) -> list[tuple[Path, dict[str, str]]]:
    """(MusicXML, details) for every score that may need its header synced: everything except files whose size,
    time and details are as they were when last looked at."""
    state = load_state(lib) if state is None else state
    want = wanted(lib) if want is None else want
    files = state["files"]
    out = []
    for xml in scores(lib, only):
        w = want.get(xml.parent.name)
        if not w:
            continue
        try:
            s = stamp(xml)
        except OSError:
            continue
        if s[0] == 0:
            continue  # Google Drive still downloading it
        rec = files.get(key(xml))
        if isinstance(rec, dict) and rec.get("stamp") == s and rec.get("want") == w and rec.get("version") == VERSION:
            continue
        out.append((xml, w))
    return out


def sync_file(xml: Path, want: dict[str, str], rec: dict | None, dry_run: bool = False) -> tuple[bool, dict | None]:
    """(changed, new record). Raises OSError/ValueError/ET.ParseError for a file it can't read."""
    data = read_score(xml)
    new = rewrite(data, want)
    rec = dict(rec) if isinstance(rec, dict) else {}
    if new is not None and not dry_run:
        if "before" not in rec:  # the header the file had before Lento's first change, for --undo
            _, header, _ = split_header(data)
            rec["before"] = header.decode(_encoding(data))
        write_score(xml, new)
    rec.update(stamp=stamp(xml), want=want, version=VERSION)
    return new is not None, rec


def run(lib: Library, budget_s: float | None = BUDGET, stop: Callable[[], bool] | None = None,
        only: list[str] | None = None, dry_run: bool = False, say: Callable[[str], None] = print) -> dict:
    """Syncs headers for up to budget_s seconds (None: all). Returns {"checked", "changed", "failed", "left"}."""
    started = time.monotonic()
    state = load_state(lib)
    items = todo(lib, only, state)
    n = {"checked": 0, "changed": 0, "failed": 0, "left": 0}
    i = 0
    for xml, w in items:
        if (stop and stop()) or (budget_s is not None and time.monotonic() - started >= budget_s):
            break
        i += 1
        k = key(xml)
        try:
            changed, rec = sync_file(xml, w, state["files"].get(k), dry_run)
        except (OSError, ValueError, ET.ParseError, zipfile.BadZipFile, KeyError) as e:
            n["failed"] += 1
            say(f"score header: {k}: couldn't read it ({e})")
            try:  # not tried again until the file or its details change
                state["files"][k] = {**(state["files"].get(k) or {}), "stamp": stamp(xml), "want": w,
                                     "version": VERSION, "error": str(e)[:300]}
            except OSError:
                pass
            continue
        n["checked"] += 1
        if changed:
            n["changed"] += 1
            say(f"score header: {k}{' would be' if dry_run else ''} set to " + " / ".join(
                v for v in (w.get("title"), composer_line(w.get("composer", ""), w.get("year", ""))) if v))
        if not dry_run:
            rec.pop("error", None)
            state["files"][k] = rec
    n["left"] = len(items) - i
    if not dry_run and i:
        state["at"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        save_state(lib, state)
    return n


def undo(lib: Library, only: list[str] | None = None, say: Callable[[str], None] = print) -> int:
    """Puts back the header each file had before Lento first changed it. The watcher would sync them again, so stop
    it first (or take the details out of catalog.csv). Returns how many files were put back."""
    state = load_state(lib)
    done = 0
    for xml in scores(lib, only):
        rec = state["files"].get(key(xml))
        if not isinstance(rec, dict) or "before" not in rec:
            continue
        try:
            data = read_score(xml)
            head, _, rest = split_header(data)
            write_score(xml, head + rec["before"].encode(_encoding(data)) + rest)
        except (OSError, ValueError, zipfile.BadZipFile, KeyError) as e:
            say(f"score header: {key(xml)}: couldn't put it back ({e})")
            continue
        state["files"].pop(key(xml))
        done += 1
        say(f"score header: {key(xml)} put back")
    if done:
        save_state(lib, state)
    return done



def for_verovio(data: bytes) -> tuple[bytes, bool]:
    """The score as Verovio should draw it, and whether it has Lento's header. Verovio prints credits that share a
    vertical alignment on one line, so in the copy it draws the composer line is moved to its own line below the
    title (valign bottom). Verovio also prints every credit at one size; verovio_pages in make_pdfs.py makes the
    title its TITLE_PT/COMPOSER_PT times bigger. Other scores are drawn as they are."""
    try:
        head, header, rest = split_header(data)
        enc = _encoding(data)
        elements = parse_header(header, enc)
    except (ValueError, ET.ParseError, UnicodeDecodeError):
        return data, False
    credits = [e for e in elements if e.tag == "credit"]
    first = credits[0] if credits else None
    words = first.find("credit-words") if first is not None else None
    if words is None or first.findtext("credit-type") != "title" or words.get("font-size") != TITLE_PT:
        return data, False  # not a header Lento wrote (Lento's title credit always comes first)
    for c in credits:
        if c.findtext("credit-type") == "composer":
            for w in c.findall("credit-words"):
                w.set("valign", "bottom")
    new = serialize(elements, _indent(header))
    if enc.lower().replace("-", "") != "utf8":
        new = new.decode("utf-8").encode(enc, errors="xmlcharrefreplace")
    return head + new + rest, True
