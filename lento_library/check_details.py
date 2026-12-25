"""Checking the details of pieces already in the library against IMSLP (and MusicBrainz), for Daniel to approve.

The same lookup that names new downloads (lento_library.lookup) is run on every piece in pieces/: the piece's
composer and title are searched on IMSLP, and the best work page is read for its full details: the work's title,
key, opus or catalogue number, year, style and instrumentation. From those a fuller title is made
("Cello Sonata No.3 in A major, Op.69"; a movement keeps its name: "Cello Suite No.1 in G major, BWV 1007: Prelude").
When IMSLP has nothing (a work still in copyright), MusicBrainz is asked for the title and composer.

Nothing in the library changes by itself. What was found goes into details-check.json in the library folder, which
the app's Library > Details window shows beside the piece's details now. There Daniel takes the suggestion (and can
change it first), or keeps his own, and either way the piece is **locked**: its details are written into catalog.csv
with locked=yes, and the check never looks at it again until he unlocks it. Unlocking clears its last check, so it
is looked up afresh.

The app can't change the PC's files, so it leaves requests/details__<id>.json (lock, unlock, check again, or save the
details of a piece that stays locked); the watcher does them and answers in requests/_details.json.

The first run is long (a few seconds a piece, as IMSLP is a volunteer site and is asked one thing a second): the
watcher does it a little at a time while idle, giving way to anything asked from the app, and carries on where it
stopped after a restart. After that only new pieces, unlocked ones, and ones asked to be checked again are looked up.
`lento-library check-details` does it now, from a terminal.
"""

from __future__ import annotations

import datetime
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

from lento_library import filelog
from lento_library import lookup
from lento_library.library import COLUMNS, KINDS, REQUESTS, Library, is_piece_name, score_stem, variant_of

CHECK_FILE = "details-check.json"
REQ_PREFIX = "details__"
ANSWERS = "_details.json"
KEEP_ANSWERS = 20
FIELDS = ("composer", "title", "catalog_no", "key", "year", "genre", "instrumentation")  # what the check suggests
EDITABLE = (*FIELDS, "level", "youtube")  # what the app may write (Library › piece › Edit has the level and recording too)
CLEARABLE = {"youtube"}  # sent as "" to take it off (other blank fields keep what catalog.csv has)
YOUTUBE_RE = re.compile(r"^https://youtu\.be/[A-Za-z0-9_-]{11}(\?t=\d{1,6})?$")  # as the app writes it
STEPS = {"lock", "unlock", "recheck", "save", "lookup"}
SKIP_PREFIXES = ("exercises", "excerpts")  # made here, or bits of many works: nothing for IMSLP to name
MB_API = "https://musicbrainz.org/ws/2/work"


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


# ---- reading an IMSLP work page ----

_KEYS = {"c": "C", "d": "D", "e": "E", "f": "F", "g": "G", "a": "A", "b": "B"}


def key_name(code: str) -> str:
    """IMSLP's {{Key|...}} code to words: "A" -> "A major", "a" -> "A minor", "Bb" -> "B-flat major",
    "f#" -> "F-sharp minor". Anything else comes back as it was."""
    code = code.strip()
    m = re.fullmatch(r"([A-Ga-g])(b|#|s|-?flat|-?sharp)?", code)
    if not m:
        return code
    acc = (m.group(2) or "").lower().lstrip("-")
    acc = {"b": "-flat", "flat": "-flat", "#": "-sharp", "s": "-sharp", "sharp": "-sharp"}.get(acc, "")
    return f"{_KEYS[m.group(1).lower()]}{acc} {'minor' if m.group(1).islower() else 'major'}"


def _unwiki(text: str) -> str:
    """Wiki markup to plain text: {{Key|A}} -> A major, [[a|b]] -> b, other templates and tags dropped."""
    text = re.sub(r"(?i)\{\{\s*(?:Key|K)\s*\|\s*([^}|]+)\}\}", lambda m: key_name(m.group(1)), text)
    text = re.sub(r"\{\{[^{}]*\}\}", "", text)
    text = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"<[^>]+>|'''?", "", text)
    return re.sub(r"\s+", " ", text).strip(" ;,")


def work_info(wikitext: str) -> dict[str, str | list[str]]:
    """The WORK INFO part of an IMSLP work page: {"Work Title": ..., "Key": ..., "movements": [...]}."""
    start = wikitext.find("*****WORK INFO*****")
    if start < 0:
        return {}
    end = wikitext.find("*****", start + 20)
    part = wikitext[start: end if end > 0 else None]
    out: dict[str, str | list[str]] = {}
    field = None
    lines: dict[str, list[str]] = {}
    for line in part.splitlines():
        m = re.match(r"^\|\s*([^=|]+?)\s*=(.*)$", line)
        if m:
            field = m.group(1).strip()
            lines[field] = [m.group(2)]
        elif field:
            lines[field].append(line)
    for k, v in lines.items():
        if k.startswith("Number of Movements"):
            out["movements"] = [_unwiki(re.sub(r"\([^)]*\)", "", x[1:])) for x in v if x.strip().startswith("#")]
            continue
        out[k] = _unwiki(" ".join(x for x in v if not x.strip().startswith("#")))
    return out


def _year(text: str) -> str:
    m = re.search(r"\b(1[0-9]{3}|20[0-9]{2})(\s*[-–]\s*\d{2,4})?", text)
    return m.group(0).replace(" ", "") if m else ""


def full_title(work: str, key: str, opus: str) -> str:
    """"Cello Sonata No.3" + "A major" + "Op.69" -> "Cello Sonata No.3 in A major, Op.69" (each only if the title
    doesn't say it already)."""
    t = work.strip()
    low = lookup._norm(t)
    if key and not re.search(r"\b(major|minor)\b", t, re.I):
        t += f" in {key}"
    if opus and lookup._norm(opus) not in low:
        t += f", {opus}"
    return t


def movement(mine: str, work_title: str, movements: list[str]) -> str:
    """The movement of the work the library's title names, if it names one: "Cello Suite 1 Prelude" of the
    Cello Suite No.1 -> "Prelude". Blank when the title is the whole work."""
    left = [w for w in lookup.words(mine) if not w.isdigit() and w not in lookup.words(work_title) and w not in lookup._INSTRUMENTS]
    if not left or not movements:
        return ""
    best, best_n = "", 0
    for m in movements:
        name = re.sub(r"^\s*(?:[IVX]+|\d+)\.\s*", "", m).strip()
        n = len(set(left) & set(lookup.words(name)))
        if n > best_n:
            best, best_n = name, n
    return best if best_n else ""


def composer_name(imslp: str) -> str:
    """"Beethoven, Ludwig van" -> "Ludwig van Beethoven"."""
    last, _, first = imslp.partition(",")
    return " ".join(filter(None, [first.strip(), last.strip()]))


class Sites:
    """IMSLP (through lookup.Imslp, with its pause and its composer lists kept for the run) and MusicBrainz."""

    def __init__(self, fetch: Callable[[str], dict] | None = None, pause: float = lookup.PAUSE_S):
        self.imslp = lookup.Imslp(fetch, pause)
        self.fetch = fetch or lookup.Imslp._get
        self.pause = pause
        self.last_mb = 0.0

    def wikitext(self, page: str) -> tuple[str, str]:
        """A work page's text and its real title (a page like "Cello Sonata No.3" is often a redirect to
        "Cello Sonata No.3, Op.69", which is followed)."""
        data = self.imslp.call(prop="revisions", rvprop="content", rvslots="main", redirects="1", titles=page)
        for p in data.get("query", {}).get("pages", {}).values():
            revs = p.get("revisions") or []
            if revs:
                r = revs[0]
                return r.get("*") or r.get("slots", {}).get("main", {}).get("*", ""), p.get("title") or page
        return "", page

    def musicbrainz(self, title: str, surname: str) -> list[dict]:
        wait = max(self.pause, 1.0) - (time.monotonic() - self.last_mb)
        if wait > 0 and self.pause:
            time.sleep(wait)
        self.last_mb = time.monotonic()
        q = f'work:({" ".join(lookup.words(title)[:6])})' + (f" AND artist:{surname}" if surname else "")
        data = self.fetch(f"{MB_API}?{urllib.parse.urlencode({'query': q, 'fmt': 'json', 'limit': '5'})}")
        return data.get("works", []) if isinstance(data, dict) else []


def suggest(title: str, surname: str, sites: Sites, known: set[str] | None = None) -> dict | None:
    """What IMSLP (or else MusicBrainz) says about a piece: {"found": {field: value}, "source", "page", "url",
    "score", "sure"}, or None when neither knows it."""
    m = lookup.find(title, surname, sites.imslp, known)
    if m and m.score >= lookup.MAYBE:
        text, page = sites.wikitext(m.page)
        if page != m.page:
            t, c = lookup.split_page(page)
            m = lookup.Match(page, t, c or m.composer, m.score)
        section = re.search(r"\{\{\s*PopSection\s*\|([^}|]+)", text)  # a movement with a page of its own: Le cygne
        part = ""
        if section:
            part = m.title
            text, page = sites.wikitext(section.group(1).strip())
        info = work_info(text)
        work = str(info.get("Work Title") or m.title)
        key = str(info.get("Key") or "")
        opus = str(info.get("Opus/Catalogue Number") or "")
        if not re.search(r"\d", opus):
            opus = ""
        opus = opus.split(";")[0].strip()
        full = full_title(work, key, opus)
        mov = movement(title, full, [str(x) for x in info.get("movements") or []])
        if part:  # "Le cygne (from Le Carnaval des Animaux)": the work's key and instruments aren't the movement's
            full, mov, key = f"{part} (from {work})", "", ""
            info.pop("Instrumentation", None)
        found = {"composer": composer_name(m.composer), "title": f"{full}: {mov}" if mov else full}
        for field, value in (("catalog_no", opus), ("key", key), ("year", _year(str(info.get("Year/Date of Composition") or ""))),
                             ("genre", str(info.get("Piece Style") or "")), ("instrumentation", str(info.get("Instrumentation") or ""))):
            if value:
                found[field] = value
        return {"found": found, "source": "IMSLP", "page": m.page, "url": m.url, "score": m.score, "sure": m.score >= lookup.SURE}
    try:
        works = sites.musicbrainz(title, surname)
    except Exception:  # MusicBrainz is only the second try; IMSLP's answer (none) stands
        works = []
    mine = lookup.words(title)
    for w in works:
        name = w.get("title") or ""
        composers = [r.get("artist", {}).get("name", "") for r in w.get("relations") or []
                     if r.get("type") in ("composer", "writer") and r.get("artist")]
        if surname and not any(lookup._norm(c.split()[-1]) == lookup._norm(surname.split("-")[0]) for c in composers if c.split()):
            continue
        s = lookup.score(mine, "", f"{name} ({composers[0] if composers else 'x'})")
        if s >= lookup.MAYBE:
            found = {"title": name}
            if composers:
                found["composer"] = composers[0]
            url = f"https://musicbrainz.org/work/{w['id']}" if w.get("id") else ""
            return {"found": found, "source": "MusicBrainz", "page": name, "url": url, "score": s, "sure": s >= lookup.SURE}
    return None


# ---- the library side ----

def read_checks(lib: Library) -> dict:
    try:
        data = json.loads((lib.data / CHECK_FILE).read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("pieces"), dict):
            return data
    except (OSError, ValueError):
        pass
    return {"format": "lento-details-check", "version": 1, "pieces": {}}


def write_checks(lib: Library, data: dict) -> None:
    data["at"] = _now()
    tmp = lib.data / (CHECK_FILE + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(lib.data / CHECK_FILE)  # atomic, so Drive never syncs half of it
    filelog.wrote(lib.data / CHECK_FILE, "online details checks of library pieces")


def is_locked(rows: list[dict[str, str]]) -> bool:
    return any(r.get("locked", "").strip().lower() in ("yes", "true", "1") for r in rows)


def pieces_to_check(lib: Library) -> tuple[list[tuple[str, dict[str, str]]], set[str], int]:
    """(pieces not locked and not checked yet, as (piece_id, details now)), the locked ids, how many could be checked."""
    by_id: dict[str, list[dict[str, str]]] = {}
    for r in lib.catalog():
        by_id.setdefault(r["piece_id"], []).append(r)
    done = read_checks(lib)["pieces"]
    todo, locked, total = [], set(), 0
    for folder in lib.folders():
        pid = folder.name
        if not is_piece_name(pid) or pid.split("_")[0] in SKIP_PREFIXES:
            continue
        rows = by_id.get(pid, [])
        if is_locked(rows):
            locked.add(pid)
            continue
        total += 1
        if pid in done:
            continue
        now = {f: next((r.get(f, "") for r in rows if r.get(f)), "") for f in FIELDS}
        todo.append((pid, now))
    return todo, locked, total


def check(lib: Library, sites: Sites | None = None, budget_s: float | None = None, limit: int | None = None,
          stop: Callable[[], bool] | None = None, on_piece: Callable[[int, int, str], None] | None = None) -> dict[str, int]:
    """Looks up pieces not checked yet, saving what it found in details-check.json as it goes. Stops after `budget_s`
    seconds or `limit` pieces, or when `stop()` says so, and carries on next time. Returns counts: checked, found,
    left (still to check), failed (no connection)."""
    from lento_library import organize as org

    todo, locked, total = pieces_to_check(lib)
    data = read_checks(lib)
    pieces = data["pieces"]
    for pid in [p for p in pieces if p in locked]:  # locked since (by hand in catalog.csv): nothing to suggest
        del pieces[pid]
    sites = sites or Sites()
    prefixes, _ = org._library_prefixes(lib)
    known = {lookup._norm(k.replace("-", "")) for k in org.COMPOSERS | set(prefixes)}
    started = time.monotonic()
    out = {"checked": 0, "found": 0, "left": 0, "failed": 0}
    try:
        _check_all(lib, todo, data, pieces, sites, known, started, out, budget_s, limit, stop, on_piece, total, len(locked))
    except KeyboardInterrupt:  # Ctrl+C in a terminal: keep what was found
        _save_progress(lib, data, total, len(locked))
        raise
    if out["checked"] or "total" not in data or data.get("total") != total:
        _save_progress(lib, data, total, len(locked))
    return out


def _check_all(lib, todo, data, pieces, sites, known, started, out, budget_s, limit, stop, on_piece, total, locked) -> None:
    from lento_library import organize as org

    last_save = time.monotonic()
    for i, (pid, now) in enumerate(todo):
        if (budget_s is not None and time.monotonic() - started > budget_s) or (limit is not None and out["checked"] >= limit) \
                or (stop and stop()):
            out["left"] = len(todo) - i
            break
        if on_piece:
            on_piece(i + 1, len(todo), pid)
        try:
            entry = look_up(pid, now, sites, known)
        except Exception as e:  # offline, or IMSLP down: carry on later
            out["failed"] += 1
            out["left"] = len(todo) - i
            print(f"check-details: {e}", flush=True)
            break
        if entry.get("found"):
            out["found"] += 1
        pieces[pid] = entry
        out["checked"] += 1
        if time.monotonic() - last_save > 60:  # a long run from the terminal keeps its progress
            _save_progress(lib, data, total, locked)
            last_save = time.monotonic()


def look_up(pid: str, now: dict[str, str], sites: Sites, known: set[str]) -> dict:
    """One piece's check: what IMSLP (or MusicBrainz) says about it, as details-check.json keeps it. Raises when
    offline."""
    from lento_library import organize as org

    prefix = pid.split("_")[0]
    surname = "" if prefix in org._KINDS_WITHOUT_COMPOSER else prefix
    title = now.get("title") or (pid.split("_")[1].replace("-", " ") if "_" in pid else pid)
    cat = pid.split("_")[2] if len(pid.split("_")) > 2 else ""
    if cat and not set(re.findall(r"\d+", cat)) <= set(re.findall(r"\d+", title)):
        title += " " + cat.replace("-", " ")  # the catalogue part of the id (bwv1007) tells No.1 from No.2
    s = suggest(title, surname, sites, known)
    entry: dict = {"at": _now(), "was": {k: v for k, v in now.items() if v}}
    if s:
        entry.update(s)
        if not any(s["found"].get(k) and s["found"][k] != now.get(k) for k in FIELDS):
            entry["same"] = True  # nothing new: shown apart, to lock as it is
    return entry


def _known(lib: Library) -> set[str]:
    from lento_library import organize as org

    prefixes, _ = org._library_prefixes(lib)
    return {lookup._norm(k.replace("-", "")) for k in org.COMPOSERS | set(prefixes)}


def _save_progress(lib: Library, data: dict, total: int, locked: int) -> None:
    data["total"] = total  # pieces that can be checked (not locked)
    data["locked"] = locked
    data["checked"] = sum(1 for _ in data["pieces"])
    write_checks(lib, data)


# ---- requests from the app ----

def requests(lib: Library) -> list[Path]:
    d = lib.data / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def _clean(fields: object) -> dict[str, str]:
    if not isinstance(fields, dict):
        return {}
    out = {k: re.sub(r"[\r\n]+", " ", str(v)).strip()[:300] for k, v in fields.items() if k in EDITABLE and v is not None}
    if out.get("youtube") and not YOUTUBE_RE.match(out["youtube"]):
        del out["youtube"]  # only a plain YouTube link goes in the catalog
    return out


_lookup_sites: Sites | None = None  # kept between lookups, so IMSLP's pause between calls is kept too


def handle_request(lib: Library, req: dict, index: bool = True) -> dict:
    """lock: write the given details (blank fields keep what catalog.csv has) and lock; save: the same for pieces
    that stay locked; unlock: unlock and forget the last check, so the piece is checked again; recheck: forget the
    last check of pieces not locked. Returns what to tell the app."""
    step = str(req.get("step") or "")
    asked = req.get("pieces") if isinstance(req.get("pieces"), dict) else {}
    out: dict = {"id": str(req.get("id") or ""), "step": step, "ok": True, "at": _now(), "problems": []}
    if step not in STEPS:
        return {**out, "ok": False, "message": f"unknown step '{step}'"}
    ids = [p for p in asked if isinstance(p, str) and is_piece_name(p) and (lib.pieces / p).is_dir()]
    out["problems"] = [f"{p}: not in the library" for p in asked if p not in ids]
    catalog = lib.catalog()
    by_id: dict[str, list[dict[str, str]]] = {}
    for r in catalog:
        by_id.setdefault(r["piece_id"], []).append(r)
    data = read_checks(lib)
    changed = False
    for pid in ids:
        rows = by_id.get(pid)
        if step in ("lock", "save"):
            if not rows:  # a piece with no catalog row yet (filed by hand): it gets one
                rows = [_new_row(lib, pid)]
                catalog.append(rows[0])
                by_id[pid] = rows
            fields = {k: v for k, v in _clean(asked[pid]).items() if v or k in CLEARABLE}
            for r in rows:
                r.update(fields)
                r["locked"] = "yes"
            data["pieces"].pop(pid, None)
            changed = True
        elif step == "unlock":
            for r in rows or []:
                if r.get("locked"):
                    r["locked"] = ""
                    changed = True
            data["pieces"].pop(pid, None)
        elif step == "recheck":
            if not is_locked(rows or []):
                data["pieces"].pop(pid, None)
        elif step == "lookup":  # Library › piece › Edit › Import data: look it up now, locked or not, and say what
            # was found; nothing is written to the catalog until Daniel saves
            now = {f: next((r.get(f, "") for r in rows or [] if r.get(f)), "") for f in FIELDS}
            try:
                global _lookup_sites
                _lookup_sites = _lookup_sites or Sites()
                entry = look_up(pid, now, _lookup_sites, _known(lib))
            except Exception as e:
                out["problems"].append(f"{pid}: couldn't look it up ({e})")
                continue
            out.setdefault("results", {})[pid] = entry
            if not is_locked(rows or []):
                data["pieces"][pid] = entry  # PDF review shows it too
    if changed:
        lib.write_catalog(catalog)
        if index:  # handle_requests writes it once for the whole batch
            lib.write_index()
        out["rebuilt"] = True
    _, locked, total = pieces_to_check(lib)
    _save_progress(lib, data, total, len(locked))
    verb = {"lock": "locked", "save": "saved", "unlock": "unlocked", "recheck": "will check again", "lookup": "looked up"}[step]
    out["pieces"] = len(ids)
    out["message"] = f"{verb} {len(ids)} piece{'s' if len(ids) != 1 else ''}" if step != "recheck" else f"{verb}: {len(ids)} piece{'s' if len(ids) != 1 else ''}"
    if out["problems"] and (not ids or (step == "lookup" and not out.get("results"))):
        out["ok"] = False
    return out


def _new_row(lib: Library, pid: str) -> dict[str, str]:
    files = sorted(p for p in (lib.pieces / pid).iterdir() if p.is_file() and p.suffix.lower() in KINDS)
    pdf = next((p for p in files if p.suffix.lower() == ".pdf"), None)
    stem = (pdf or files[0]).stem if (pdf or files) else score_stem(pid, "score")
    row = {c: "" for c in COLUMNS}
    row.update(piece_id=pid, file=f"{stem}.pdf", variant=variant_of(stem) or "score",
               added=datetime.date.today().isoformat())
    return row


def handle_requests(lib: Library) -> list[dict]:
    """Does every details request from the app, oldest first, deleting each once done, and keeps the recent answers
    in requests/_details.json."""
    results = []
    for path in requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        try:
            res = handle_request(lib, req if isinstance(req, dict) else {}, index=False)
        except Exception as e:  # a request must never stop the watcher
            res = {"id": str(req.get("id") or "") if isinstance(req, dict) else "", "ok": False, "at": _now(),
                   "message": f"failed: {e}", "problems": []}
        try:
            path.unlink()
        except OSError:
            pass
        results.append(res)
    if any(r.get("rebuilt") for r in results):  # once per batch: each write rebuilds the whole index for Drive to upload
        lib.write_index()
    if results:
        answers = lib.data / REQUESTS / ANSWERS
        try:
            old = json.loads(answers.read_text(encoding="utf-8")).get("recent", [])
        except (OSError, ValueError, AttributeError):
            old = []
        data = {"format": "lento-details", "version": 1, "at": _now(), "recent": [*old, *results][-KEEP_ANSWERS:]}
        tmp = answers.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        tmp.replace(answers)
    return results
