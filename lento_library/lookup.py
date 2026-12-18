"""Looking new downloads up online: the piece a file name means, from IMSLP's catalogue of works.

IMSLP names every work page "Title (Last, First)", e.g. "Hungarian Rhapsody, Op.68 (Popper, David)", which is the
composer and title the library wants. For each file in organize-plan.csv not looked up yet, the words of its planned
title (and composer, when known) are searched among IMSLP's page titles, and the best page is scored by how many
of those words it shares:

- a sure match (most words shared, and the composer agrees when the plan has one) renames the row: composer and
  title from IMSLP, piece_id rebuilt from them, and the note says "IMSLP: <page>";
- a likely one only goes in the note ("IMSLP maybe: <page>"), to copy in by hand;
- no match changes nothing.

Files that share a name (a PDF and its MusicXML) are looked up once and renamed together. What was found is kept in
organize-lookup.json, so a row is never looked up twice and an edit made in the app is never overwritten by a later
look. Runs on the PC (the watcher does it by itself while idle, a few files per look); `lento-library organize lookup`
does them all now.
"""

from __future__ import annotations

import json
import re
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from lento_library import filelog
from lento_library.library import Library

CACHE = "organize-lookup.json"
API = "https://imslp.org/api.php"
AGENT = "Lento-library/1.0 (+https://github.com/DanMosier/Lento)"
PAUSE_S = 1.0  # between requests: IMSLP is a volunteer site
SURE, MAYBE = 0.75, 0.5

# words that say nothing about which piece it is
_FILLER = {"in", "for", "and", "the", "of", "a", "an", "op", "opus", "no", "nr", "number", "major", "minor", "flat", "sharp",
           "score", "part", "solo", "full", "version", "arr", "arranged", "by", "with",
           "movement", "mvt", "mov", "movt", "excerpt", "excerpts", "sheet", "music", "pdf", "free", "printable", "de", "la",
           "le", "et", "pour", "per", "fur", "und", "von", "sheetmusic", "musescore"}
# instruments: a page naming none fits any file ("Kol Nidrei, Op.47"), but a Piano Sonata is not a Cello Sonata
_INSTRUMENTS = {"cello", "cellos", "violoncello", "violoncellos", "piano", "violin", "violins", "viola", "flute", "clarinet",
                "oboe", "bassoon", "horn", "trumpet", "guitar", "organ", "harp", "voice", "orchestra", "strings", "string",
                "keyboard", "harpsichord", "bass", "contrabass", "quartet", "trio", "quintet", "ensemble", "choir", "chorus"}
_CELLO = {"cello", "cellos", "violoncello", "violoncellos"}


@dataclass
class Match:
    page: str  # "Hungarian Rhapsody, Op.68 (Popper, David)"
    title: str  # "Hungarian Rhapsody, Op.68"
    composer: str  # "Popper, David"
    score: float

    @property
    def url(self) -> str:
        return "https://imslp.org/wiki/" + urllib.parse.quote(self.page.replace(" ", "_"))


def _norm(word: str) -> str:
    import unicodedata

    w = unicodedata.normalize("NFKD", word).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", w)


_KEY = re.compile(r"(?<![\w.])([A-Ga-g])(?:[\s-]?(flat|sharp|♭|♯|#|b(?=[\s-])))?[\s-]+(major|minor|maj|min|dur|moll)\b", re.I)


def _key(m: re.Match) -> str:
    acc = {"flat": "b", "♭": "b", "b": "b", "sharp": "s", "♯": "s", "#": "s"}.get((m.group(2) or "").lower(), "")
    return f" key{m.group(1).lower()}{acc}{'m' if m.group(3).lower() in ('minor', 'min', 'moll') else ''} "


def words(text: str) -> list[str]:
    """The words of a title that tell pieces apart: "Cello Sonata No.4 in C major, Op.102" -> cello sonata 4 keyc 102
    (a key is one word, so the B of "B minor" isn't the B of a catalogue number "B.10")."""
    out = []
    text = _KEY.sub(_key, text)
    text = re.sub(r"(?i)\b(op|no|nr|bwv|kv|k|d|rv|hob|woo|bv)\.?(?=\d)", r"\1 ", text)  # "op47" -> "op 47"
    for raw in re.split(r"[\s,.;:()/\-–_'’`]+", text):
        w = _norm(raw)
        if w and w not in _FILLER:
            out.append(w)
    return out


def split_page(page: str) -> tuple[str, str]:
    """"Hungarian Rhapsody, Op.68 (Popper, David)" -> ("Hungarian Rhapsody, Op.68", "Popper, David")."""
    m = re.match(r"^(.*)\s+\(([^()]+)\)\s*$", page)
    return (m.group(1).strip(), m.group(2).strip()) if m else (page.strip(), "")


def score(mine: list[str], surname: str, page: str) -> float:
    """How well an IMSLP page fits a file: the share of the file's title words the page has (numbers count double,
    since they are what tell No.1 from No.2), times a penalty when the composers disagree."""
    title, composer = split_page(page)
    if not composer or page.startswith(("List of", "Wishlist", "Category:")) or "/" in title:
        return 0.0
    theirs_all = set(words(title))
    mine_i = {("cello" if w in _CELLO else w) for w in mine if w in _INSTRUMENTS}
    theirs_i = {("cello" if w in _CELLO else w) for w in theirs_all if w in _INSTRUMENTS}
    mine_set = {w for w in mine if w not in _INSTRUMENTS}
    theirs = theirs_all - _INSTRUMENTS
    if not mine_set or not theirs:
        return 0.0
    weight = lambda w: 2.0 if w.isdigit() else 0.5 if w.startswith("key") else 1.0  # a key often goes unnamed
    have = sum(weight(w) for w in mine_set if w in theirs)
    # extra words on the page cost a little (an opus or catalogue number the file name left out, less)
    extra = sum(0.25 if w.isdigit() or w.startswith("key") or w in ("bwv", "hob", "kv", "k", "d", "rv", "woo", "bv", "hk") else 0.5 for w in theirs - mine_set)
    total = sum(weight(w) for w in mine_set) + extra
    s = have / total if total else 0.0
    if mine_i and theirs_i and not (mine_i & theirs_i):
        s *= 0.3  # Cello Sonata No.1 is not Piano Sonata No.1
    elif mine_i and not theirs_i and any(not w.isdigit() and len(w) > 3 for w in theirs - mine_set):
        s *= 0.85  # "Cello Suite 1, Prelude" is likely not "English Suite No.1, Prelude": sure only without such a word
    nums_mine = {w for w in mine_set if w.isdigit()}
    nums_theirs = {w for w in theirs if w.isdigit()}
    if nums_mine and nums_theirs and not (nums_mine & nums_theirs):
        s *= 0.4  # Symphony No.5 is not Symphony No.9
    keys_mine = {w for w in mine_set if w.startswith("key")}
    keys_theirs = {w for w in theirs if w.startswith("key")}
    if keys_mine and keys_theirs and not (keys_mine & keys_theirs):
        s *= 0.4  # the Cello Concerto in B minor is not the one in A major
    if surname:
        last = _norm(composer.split(",")[0])
        if last and last != _norm(surname.replace("-", "")) and _norm(surname.split("-")[0]) != last:
            s *= 0.3
    return round(s, 3)


class Imslp:
    """IMSLP's API with a pause between requests. `fetch` can be swapped in tests. A composer's list of works is
    fetched once per run."""

    def __init__(self, fetch: Callable[[str], dict] | None = None, pause: float = PAUSE_S):
        self.fetch = fetch or self._get
        self.pause = pause
        self.last = 0.0
        self.works: dict[str, list[str]] = {}

    @staticmethod
    def _get(url: str) -> dict:
        req = urllib.request.Request(url, headers={"User-Agent": AGENT})
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read().decode("utf-8"))

    def call(self, **params: str) -> dict:
        wait = self.pause - (time.monotonic() - self.last)
        if wait > 0:
            time.sleep(wait)
        self.last = time.monotonic()
        return self.fetch(f"{API}?{urllib.parse.urlencode({'action': 'query', 'format': 'json', **params})}")

    def search(self, query: str, limit: int = 10) -> list[str]:
        """Work pages whose title has these words (accents count: "Elegie" doesn't find "Élégie")."""
        data = self.call(list="search", srsearch=query, srwhat="title", srnamespace="0", srlimit=str(limit))
        return [r["title"] for r in data.get("query", {}).get("search", []) if r.get("title")]

    def composer_works(self, surname: str) -> list[str]:
        """Every work page of the composer with this surname ("faure", or "bach-js" for J.S. Bach), from their IMSLP
        category; the one with the most works when several share the surname. Finds accented names the search misses."""
        if surname in self.works:
            return self.works[surname]
        last, _, initials = surname.partition("-")
        if surname.replace("-", "") and _norm(surname.replace("-", "")) in _HYPHENATED:
            last, initials = surname, ""
        want = _norm(last.replace("-", ""))
        out: list[str] = []
        if len(want) >= 3:
            data = self.call(list="allpages", apnamespace="14", apprefix=want[:3].capitalize(), aplimit="500")
            cats = []
            for p in data.get("query", {}).get("allpages", []):
                name = p.get("title", "").removeprefix("Category:")
                sur, _, first = name.partition(",")
                if "@" in name or _norm(sur.replace("-", "")) != want or not first.strip():
                    continue
                if initials and "".join(_norm(w)[:1] for w in re.split(r"[\s.\-]+", first) if _norm(w)) != initials:
                    continue
                cats.append("Category:" + name)
            if cats:
                info = self.call(prop="categoryinfo", titles="|".join(cats[:40]))  # a redirect counts 0 pages
                pages = info.get("query", {}).get("pages", {})
                best = max(pages.values(), key=lambda p: p.get("categoryinfo", {}).get("pages", 0), default=None)
                if best and best.get("categoryinfo", {}).get("pages", 0):
                    params = {"list": "categorymembers", "cmtitle": best["title"], "cmnamespace": "0", "cmlimit": "500"}
                    for _ in range(6):  # 3000 works is plenty, even for Bach
                        data = self.call(**params)
                        out += [m["title"] for m in data.get("query", {}).get("categorymembers", []) if m.get("title")]
                        more = data.get("continue", {}).get("cmcontinue")
                        if not more:
                            break
                        params["cmcontinue"] = more
        self.works[surname] = out
        return out


# surnames that have a hyphen of their own (not "bach-js": Bach, initials J.S.)
_HYPHENATED = {"saintsaens", "villalobos", "rimskykorsakov", "castelnuovotedesco", "mendelssohnbartholdy", "ippolitovivanov"}


def find(title: str, surname: str, site: Imslp, known: set[str] | None = None) -> Match | None:
    """The IMSLP work page that best fits a planned title (and composer surname, "" if unknown). Without a surname, a
    page by a composer outside `known` (the composers the library knows) is never sure, only likely: "Danse macabre"
    alone is Saint-Saëns's, not C.M. Bates's."""
    mine = words(title)
    if not [w for w in mine if w not in _INSTRUMENTS]:
        return None
    named = [w for w in mine if not w.isdigit()]
    last = surname if _norm(surname.replace("-", "")) in _HYPHENATED else surname.split("-")[0]
    queries = []
    if surname:
        queries.append(" ".join(named[:6] + [last]))
    queries.append(" ".join(named[:6]))
    core = [w for w in named if w not in _INSTRUMENTS]
    if len(core) > 3 or len(core) < len(named):
        queries.append(" ".join(core[:3] + ([last] if surname else [])))
    best: Match | None = None
    seen: set[str] = set()

    def consider(pages: list[str]) -> None:
        nonlocal best
        for page in pages:
            if page in seen:
                continue
            seen.add(page)
            s = score(mine, surname, page)
            if s and not surname and known is not None:
                comp = split_page(page)[1].split(",")[0]
                if _norm(comp.replace("-", "")) not in known:
                    s = min(s, round(SURE - 0.05, 3))
            if s and (not best or s > best.score):
                t, c = split_page(page)
                best = Match(page, t, c, s)

    for q in dict.fromkeys(q for q in queries if q.strip()):
        consider(site.search(q))
        if best and best.score >= SURE:
            return best
    if surname:  # not found by title (an accent, or the words in another order): read the composer's own list
        consider(site.composer_works(surname))
    return best


def _cache(lib: Library) -> dict:
    try:
        return json.loads((lib.root / CACHE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _save_cache(lib: Library, data: dict) -> None:
    tmp = lib.root / (CACHE + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    tmp.replace(lib.root / CACHE)
    filelog.wrote(lib.root / CACHE, "IMSLP lookups of new downloads, so they aren't looked up again")


def lookup_plan(lib: Library, site: Imslp | None = None, budget_s: float | None = None, limit: int | None = None,
                stop: Callable[[], bool] | None = None) -> dict[str, int]:
    """Looks up the plan's files not looked up yet (a PDF and its MusicXML once), renaming rows with a sure match.
    Stops after `budget_s` seconds or `limit` lookups, or when `stop()` says so, and carries on next time.
    Returns counts: looked, renamed, maybe, left (still to look up), failed (no connection)."""
    from lento_library import organize as org

    path = lib.root / org.PLAN
    rows = org.read_csv(path)
    cache = _cache(lib)
    done: dict = cache.setdefault("sources", {})
    site = site or Imslp()
    started = time.monotonic()
    out = {"looked": 0, "renamed": 0, "maybe": 0, "left": 0, "failed": 0}
    groups: dict[str, list[dict[str, str]]] = {}
    for r in rows:
        if r["source"] in done or r.get("action", "").strip().lower() not in ("move", "check") \
                or r["piece_id"].split("_")[0] in ("exercises", "excerpts") \
                or org.AS_NAMED in r.get("note", ""):  # not works IMSLP would name; or named as the file is, on purpose
            continue
        groups.setdefault(re.sub(r"\.[^./]+$", "", r["source"]).lower(), []).append(r)
    prefixes, _ = org._library_prefixes(lib)
    known = {_norm(k.replace("-", "")) for k in org.COMPOSERS | set(prefixes)}
    changed = False
    for key, group in groups.items():
        if (budget_s is not None and time.monotonic() - started > budget_s) or (limit is not None and out["looked"] >= limit) \
                or (stop and stop()):
            out["left"] += len(group)
            continue
        first = group[0]
        prefix = first["piece_id"].split("_")[0]
        surname = "" if prefix in org._KINDS_WITHOUT_COMPOSER else prefix
        title = first.get("title") or first["piece_id"].partition("_")[2].replace("-", " ")
        try:
            m = find(title, surname, site, known)
        except Exception as e:  # offline, or IMSLP down: try again later
            out["failed"] += 1
            out["left"] += len(group)
            print(f"lookup: {e}", flush=True)
            break
        out["looked"] += 1
        for r in group:
            done[r["source"]] = {"page": m.page, "score": m.score} if m else {}
        if not m or m.score < MAYBE:
            continue
        if m.score >= SURE:
            last, _, first_names = m.composer.partition(",")
            sur = org.slug(last) or "unknown"
            comp = prefix if surname else prefixes.get(sur, sur)  # the plan's prefix keeps its initials ("bach-js")
            pid = f"{comp}_{org.title_slug(m.title)}"
            composer = " ".join(filter(None, [first_names.strip(), last.strip()]))  # "Popper, David" -> "David Popper"
            for r in group:
                r["piece_id"], r["composer"], r["title"] = pid, composer, m.title
                r["note"] = "; ".join(filter(None, [_drop_lookup(r.get("note", "")), f"IMSLP: {m.page}"]))
            out["renamed"] += 1
        else:
            for r in group:
                r["note"] = "; ".join(filter(None, [_drop_lookup(r.get("note", "")), f"IMSLP maybe: {m.page}"]))
            out["maybe"] += 1
        changed = True
    if changed:
        _renumber(rows)
        org.write_csv(path, org.PLAN_COLUMNS, rows)
    if out["looked"]:
        _save_cache(lib, cache)
    return out


def mark_done(lib: Library, sources: list[str]) -> None:
    """Rows edited by hand (in the app) are never looked up afterwards, so a later look can't undo the edit."""
    cache = _cache(lib)
    done = cache.setdefault("sources", {})
    new = [s for s in sources if s not in done]
    if new:
        for s in new:
            done[s] = {"edited": True}
        _save_cache(lib, cache)


def forget(lib: Library) -> None:
    """Starts the lookups over (a fresh plan has new guesses for every file)."""
    try:
        (lib.root / CACHE).unlink()
    except OSError:
        pass


def _drop_lookup(note: str) -> str:
    """The note without an earlier lookup's part, and without "no composer found" once one is."""
    parts = [p for p in note.split("; ") if p and not p.startswith(("IMSLP", "no composer found"))]
    return "; ".join(parts)


def _renumber(rows: list[dict[str, str]]) -> None:
    """Two files renamed to the same piece_id and variant (two downloads of one piece): number the later ones, as
    the planner does, so filing doesn't refuse the batch."""
    taken: set[tuple[str, str, str]] = set()
    for r in rows:
        ext = Path(r["source"]).suffix.lower()
        base, var, n = r["variant"], r["variant"], 2
        while (r["piece_id"], var, ext) in taken:
            var, n = f"{base}-{n}", n + 1
        r["variant"] = var
        taken.add((r["piece_id"], var, ext))
