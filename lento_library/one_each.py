"""One PDF and one MusicXML per piece: the clean-up for pieces that hold more (Daniel, 2026-12-24).

A piece used to be able to hold several scores: a cello part and a piano part, or, when a split book's long title was
cut short, all of its pieces ("... Op. 8, Piece 1" to "Piece 59" under one id). Works group pieces now, so each score
gets a piece of its own and the work keeps them together:

- One score keeps the piece's id (the cello part, else the first), so favorites, setlists and links stay right.
- Every other score moves to a new piece folder with everything beside it that is named after it (quality report,
  review, crop, .orig...), its catalog row, and its records in requests/, corrections/ and _cleaned/.
- They go into the work the piece is in, or the work that was waiting for these files, or a new work.

    plan    (the default) writes requests/one-each-plan.csv, one line per score. Nothing moves.
    apply   does what the last plan listed, and only the pieces that still look the same. A zip of every record it
            changes goes to requests/backups/, and each move is logged in requests/_one_each.json as it happens.
    undo    puts the last applied clean-up back.

The PC watcher does a step for requests/one-each__<id>.json {"step": "plan" | "apply" | "undo"}.
"""

from __future__ import annotations

import csv
import datetime
import json
import os
import re
import secrets
import zipfile
from pathlib import Path

from lento_library import organize, rename
from lento_library.library import (CLEANED, CORRECTIONS, ID_RE, KINDS, LISTS_NAME, MAX_PIECE_NAME, REQUESTS, WORKS_NAME, Library,
                                   is_piece_name, score_stem, split_stem)

REQ_PREFIX = "one-each__"
STATE = "_one_each.json"
PLAN_CSV = "one-each-plan.csv"
STEPS = {"plan", "apply", "undo"}
MIRRORS = (CLEANED, CORRECTIONS)  # folders with a <piece>/ folder of files named after the scores


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def _natural(s: str) -> list:
    return [(0, int(x), "") if x.isdigit() else (1, 0, x.lower()) for x in re.split(r"(\d+)", s) if x]


def _read(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rename._write(path, json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8"))


# ---- the plan ----

def _sources(lib: Library) -> dict[tuple[str, str], str]:
    """(piece id, file name) -> where organize filed it from. The last filing wins."""
    out = {}
    for r in organize.read_csv(lib.root / organize.LOG):
        parts = rename._parts(r.get("dest", ""))
        if r.get("moved") == "yes" and len(parts) == 3 and parts[0] == "pieces":
            out[(parts[1], parts[2])] = r["source"]
    return out


def _label(variant: str, source: str, title: str) -> str:
    """What tells this score from the others: its number in the split book, its part, or its place in the piece."""
    batch, _, name = source.rpartition("/")
    if batch.endswith(" (split)"):
        m = re.search(r"\b((?:Piece|No\.?)\s*\d+)$", title, re.IGNORECASE) or re.match(r"(\d{1,3}) - ", name)
        if m:
            return m[1] if not m[1].isdigit() else f"Piece {int(m[1])}"
    if variant in organize.PART_NAMES:
        return f"{variant} part"
    if variant in ("", "score"):
        return "score"
    m = re.fullmatch(r"score-(\d+)", variant)
    return f"score {m[1]}" if m else variant.replace("-", " ")


def _new_id(pid: str, label: str, taken: set[str]) -> str:
    n = 1
    while True:
        tail = label if n == 1 else f"{label} {n}"
        end = f"-{organize.slug(tail)}" if ID_RE.match(pid) else f", {tail}"
        new = pid[: MAX_PIECE_NAME - len(end)].rstrip(" ,.-_") + end
        if new.lower() not in taken and is_piece_name(new):
            taken.add(new.lower())
            return new
        n += 1


def plan(lib: Library) -> list[dict]:
    """The pieces with more than one PDF or MusicXML, each {"piece", "title", "scores": [{"stem", "variant", "files",
    "new" (piece id, the piece's own for the one that stays), "title", "source"}]} in order."""
    rows: dict[tuple[str, str], dict[str, str]] = {}
    for r in lib.catalog():
        rows[(r["piece_id"], r["file"])] = r  # a name used again for another file: the later row is the file there now
    sources = _sources(lib)
    folders = [f for f in lib.folders() if is_piece_name(f.name)]
    taken = {f.name.lower() for f in folders} | {r["piece_id"].lower() for r in lib.catalog()}
    out = []
    for folder in folders:
        kinds = organize.scores_in(folder)
        if all(len(v) < 2 for v in kinds.values()):
            continue
        pid = folder.name
        own = rename.stems_in(folder)
        stems = {**{s: split_stem(s)[1] or "score" for s in set().union(*kinds.values())}, **own}
        scores = []
        for stem, variant in stems.items():
            names = [p.name for p in folder.iterdir() if p.is_file() and _owner(p.name, stems) == stem]
            main = next((n for n in sorted(names, key=lambda n: not n.lower().endswith(".pdf")) if Path(n).suffix.lower() in KINDS), "")
            if not main:
                continue  # a MuseScore file alone: not a score the app opens
            row = rows.get((pid, main), {})
            source = sources.get((pid, main)) or row.get("source", "")
            scores.append({"stem": stem, "variant": variant, "files": sorted(names), "main": main, "own": stem in own,
                           "title": " ".join((row.get("title") or "").split()), "source": source})
        split = [s for s in scores if s["source"].rpartition("/")[0].endswith(" (split)")]
        in_book = len(split) == len(scores)
        scores.sort(key=lambda s: (not s["own"], _natural(s["source"]) if in_book else
                                   [(s["variant"] != "cello", s["variant"] != "score", _natural(s["variant"]))]))
        titles = [s["title"].lower() for s in scores]
        base = next((s["title"] for s in scores if s["title"]), "") or rename.details(lib).get(pid, {}).get("title", "") or _title(pid)
        distinct = all(titles) and len(set(titles)) == len(titles)
        parts = any(s["variant"] in organize.PART_NAMES for s in scores)
        used: set[str] = set()
        for i, s in enumerate(scores):
            label = _label(s["variant"], s["source"], s["title"])
            n, first = 2, label
            while label.lower() in used:
                label, n = f"{first} {n}", n + 1
            used.add(label.lower())
            s["new"] = pid if i == 0 else _new_id(pid, label, taken)
            if not distinct:
                plain = i == 0 and label == "score" and not parts  # only copies beside it: it needs no "score" to tell it apart
                s["title"] = base if plain or label.lower() in base.lower() else f"{base}, {label}"
        out.append({"piece": pid, "title": base, "scores": scores})
    return out


def _title(pid: str) -> str:
    from lento_library.library import title_from_id

    return title_from_id(pid)


def _owner(name: str, stems: dict[str, str]) -> str | None:
    """The score a file in the folder is named after (the longest name that fits)."""
    return next((s for s in sorted(stems, key=len, reverse=True)
                 if name.startswith(s) and (len(name) == len(s) or name[len(s)] in ".- ")), None)


def write_plan(lib: Library) -> dict:
    entries = plan(lib)
    state = _read(lib.root / REQUESTS / STATE)
    state.update({"format": "lento-one-each", "version": 1, "planned_at": _now(), "plan": entries})
    _save(lib.root / REQUESTS / STATE, state)
    works = _works_by_piece(lib)
    waiting = _waiting(lib)
    with (lib.root / REQUESTS / PLAN_CSV).open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["work", "work is", "piece now", "file now", "what happens", "new piece", "title"])
        for e in entries:
            hit = works.get(e["piece"]) or next((waiting[s["source"]] for s in e["scores"] if s["source"] in waiting), None)
            for s in e["scores"]:
                w.writerow([hit["title"] if hit else e["title"], "there already" if hit else "new", e["piece"], s["main"],
                            "stays" if s["new"] == e["piece"] else "moves", s["new"], s["title"]])
    moving = sum(len(e["scores"]) - 1 for e in entries)
    return {"ok": True, "message": f"plan: {len(entries)} piece(s) hold more than one score, {moving} score(s) would get a piece "
            f"of their own; nothing moved (see {REQUESTS}/{PLAN_CSV})"}


# ---- records ----

class ScoreMapper(rename.Mapper):
    """rename.Mapper for scores that move to another piece while the old piece stays. The old id alone means the piece
    that stays, so it only changes next to a file that moved: in a path (<piece>/<file>), or in a record that names the
    piece and the file in two fields."""

    PIECE_FIELDS = ("piece", "piece_id", "pid", "id")

    def __init__(self, moved: dict[tuple[str, str], tuple[str, str]], stems: dict[tuple[str, str], tuple[str, str]]):
        super().__init__({o[1]: n[1] for o, n in moved.items()}, {o[1]: n[1] for o, n in stems.items()})
        self.moved = moved
        self.pieces = {**moved, **stems}

    def text(self, s: str) -> str:
        if "/" not in s and "\\" not in s:
            # a score's stem can also be its piece's id ("Bach - Suite"): alone, it means the piece
            return s if any(s == o[0] for o in self.moved) else self.token(s)
        parts = re.split(r"([/\\])", s)
        for i in range(2, len(parts), 2):
            stem = re.sub(r"\.(?:pdf|musicxml|mxl|xml|mscz|mscx)(?:\..*)?$|\.(?:reading|corrected|quality|review|import|source|crop|"
                          r"rendered)\..*$", "", parts[i], flags=re.IGNORECASE)
            new = self.pieces.get((parts[i - 2], parts[i]))
            if new:
                parts[i - 2], parts[i] = new
            elif (hit := self.pieces.get((parts[i - 2], stem))):
                parts[i - 2], parts[i] = hit[0], hit[1] + parts[i][len(stem):]
        return "".join(parts)

    def value(self, v):
        if isinstance(v, dict):
            out = super().value(v)
            for f in self.PIECE_FIELDS:
                new = next((n[0] for x in v.values() if isinstance(x, str) and isinstance(v.get(f), str)
                            and (n := self.moved.get((v[f], x)))), None)
                if new and f in out:
                    out[f] = new
            return out
        return super().value(v)

    def reverse(self) -> ScoreMapper:
        stems = {o: n for o, n in self.pieces.items() if o not in self.moved}
        return ScoreMapper({n: o for o, n in self.moved.items()}, {n: o for o, n in stems.items()})


def _records(lib: Library, pieces: set[str]) -> list[Path]:
    """The records that can name these scores: in the library folder and requests/, and in the pieces' own folders.
    catalog.csv, works and setlists are changed on their own."""
    skip = {*rename.NOT_RECORDS, lib.catalog_path.name, WORKS_NAME, LISTS_NAME, STATE}
    dirs = [lib.root, lib.root / REQUESTS, *(top / p for p in sorted(pieces) for top in (lib.pieces, *(lib.root / m for m in MIRRORS)))]
    return sorted(p for d in dirs if d.is_dir() for p in d.iterdir()
                  if p.is_file() and p.suffix.lower() in (".json", ".csv") and p.name not in skip and p.name != PLAN_CSV)


# ---- works ----

def _load_works(lib: Library) -> dict:
    data = _read(lib.root / WORKS_NAME)
    if not isinstance(data.get("works"), dict):
        data = {"format": "lento-works", "version": 1, **data, "works": {}}
    return data


def _live(data: dict) -> list[dict]:
    return [w for w in data["works"].values() if isinstance(w, dict) and not w.get("deleted") and isinstance(w.get("movements"), list)]


def _works_by_piece(lib: Library) -> dict[str, dict]:
    return {m: w for w in _live(_load_works(lib)) for m in w["movements"]}


def _waiting(lib: Library) -> dict[str, dict]:
    """Source path in inbox/ -> the work still waiting for it."""
    return {m.removeprefix("inbox:"): w for m, w in _works_by_piece(lib).items() if m.startswith("inbox:")}


def _touch(w: dict) -> None:
    now = int(datetime.datetime.now().timestamp() * 1000)
    w["updated"] = max(now, int(w.get("updated") or 0) + 1)  # newer, so the app's merge keeps this copy


def _group(data: dict, piece: str, ids: list[str], title: str, sources: dict[str, str]) -> dict:
    """Puts these pieces (in order, `piece` one of them) in one work: the work that has the piece, the one waiting for
    their files, or a new one. `sources` is piece id -> the file it was filed from."""
    entries = {f"inbox:{s}": p for p, s in sources.items() if s}
    wanted = {f"inbox:{sources[i]}" for i in ids if sources.get(i)}
    live = _live(data)
    work = next((w for w in live if piece in w["movements"]), None) or next((w for w in live if wanted & set(w["movements"])), None)
    if work is None:
        wid = f"w{int(datetime.datetime.now().timestamp() * 1000):x}{secrets.token_hex(3)}"
        now = int(datetime.datetime.now().timestamp() * 1000)
        work = data["works"][wid] = {"id": wid, "title": title or piece, "movements": [], "created": now, "updated": now}
    ms = list(dict.fromkeys(entries.get(m, m) for m in work["movements"]))
    missing = [i for i in ids if i not in ms]
    at = ms.index(piece) + 1 if piece in ms else len(ms)
    ms[at:at] = [i for i in missing if i != piece]
    if piece not in ms:
        ms.insert(at, piece)
    # the pieces of one split book, in the book's order
    books = {sources.get(m, "").rpartition("/")[0] for m in ms}
    if len(books) == 1 and books.pop().endswith(" (split)"):
        ms.sort(key=lambda m: _natural(sources[m]))
    if ms != work["movements"]:
        work["movements"] = ms
        _touch(work)
    return work


def _piece_sources(lib: Library) -> dict[str, str]:
    return {pid: src for (pid, name), src in _sources(lib).items() if Path(name).suffix.lower() in KINDS and (lib.pieces / pid / name).is_file()}


def keep_together(lib: Library, piece: str, others: list[str], title: str) -> None:
    """Adds `others` to the work `piece` is in, making one when there is none."""
    data = _load_works(lib)
    _group(data, piece, [piece, *others], title, _piece_sources(lib))
    _save(lib.root / WORKS_NAME, data)


_seen: dict[str, tuple] = {}  # library folder -> the files' times when link_filed last looked


def link_filed(lib: Library, force: bool = False) -> int:
    """Swaps entries of works and setlists still waiting for a PDF in inbox/ ("inbox:<path>") for the piece it was
    filed as. Filing does that itself, but a work saved in the app just as its split PDFs are filed reaches the PC too
    late. A piece still holding several scores is left for the clean-up. Returns how many entries changed."""
    def times() -> tuple:
        out = []
        for name in (WORKS_NAME, LISTS_NAME, organize.LOG):
            try:
                out.append((lib.root / name).stat().st_mtime_ns)
            except OSError:
                out.append(0)
        return tuple(out)

    key = str(lib.root)
    if not force and _seen.get(key) == times():
        return 0
    changed = 0
    filed: dict[str, str] | None = None
    for name, group, field in ((WORKS_NAME, "works", "movements"), (LISTS_NAME, "setlists", "pieces")):
        data = _read(lib.root / name)
        lists = [x for x in (data.get(group) or {}).values() if isinstance(x, dict) and not x.get("deleted") and isinstance(x.get(field), list)]
        waiting = {m for x in lists for m in x[field] if isinstance(m, str) and m.startswith("inbox:")}
        if not waiting:
            continue
        if filed is None:
            filed = {f"inbox:{src}": pid for pid, src in _piece_sources(lib).items()}
        swap = {m: filed[m] for m in waiting if m in filed and not (lib.root / m.removeprefix("inbox:")).exists()
                and all(len(v) < 2 for v in organize.scores_in(lib.pieces / filed[m]).values())}
        if not swap:
            continue
        for x in lists:
            new = list(dict.fromkeys(swap.get(m, m) for m in x[field]))
            if new != x[field]:
                changed += sum(m in swap for m in x[field])
                x[field] = new
                _touch(x)
        _save(lib.root / name, data)
    _seen[key] = times()
    return changed


# ---- applying ----

SHARED = ("composer", "catalog_no", "key", "tags", "year", "genre", "level", "instrumentation", "youtube", "locked")


def _catalog_after(rows: list[dict[str, str]], entries: list[dict]) -> list[dict[str, str]]:
    """The catalog with one row for each score, under its new piece. Details only one of the piece's rows had go to all
    of them, since the piece showed them for all. Rows of files that are gone from these pieces are dropped."""
    pieces = {e["piece"] for e in entries}
    out = [r for r in rows if r["piece_id"] not in pieces]
    for e in entries:
        mine = [r for r in rows if r["piece_id"] == e["piece"]]
        shared = {k: next((r[k] for r in mine if r.get(k)), "") for k in SHARED}
        by_file = {r["file"]: r for r in mine}
        blank = {k: "" for k in (mine[0] if mine else rows[0] if rows else {})}
        for s in e["scores"]:
            row = dict(by_file.get(s["main"]) or {**blank, "added": datetime.date.today().isoformat()})
            row.update({k: row.get(k) or v for k, v in shared.items()})
            row.update(piece_id=s["new"], title=s["title"])
            if s["new"] != e["piece"]:
                row.update(file=_renamed(s, s["main"]), variant="score")
            else:
                row.update(file=s["main"], variant=s["variant"])
            out.append(row)
    return out


def _renamed(s: dict, name: str) -> str:
    return score_stem(s["new"], "score") + name[len(s["stem"]):]


def apply(lib: Library) -> dict:
    """Does what the saved plan lists. A piece whose files changed since the plan is left alone."""
    state = _read(lib.root / REQUESTS / STATE)
    saved = state.get("plan")
    if not isinstance(saved, list):
        return {"ok": False, "message": "no plan yet: make the plan first and look at it"}
    now = {e["piece"]: e for e in plan(lib)}
    todo = [e for e in saved if now.get(e["piece"]) == e]
    problems = [f"{e['piece']}: changed since the plan, left alone" for e in saved if e not in todo]
    if not todo:
        return {"ok": not problems, "message": "; ".join(["nothing to move", *problems])}
    recs = _records(lib, {e["piece"] for e in todo})
    backups = lib.root / REQUESTS / rename.BACKUPS
    backups.mkdir(parents=True, exist_ok=True)
    backup = backups / f"one-each-{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}.zip"
    with zipfile.ZipFile(backup, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in [*recs, lib.catalog_path, lib.root / WORKS_NAME, lib.root / LISTS_NAME]:
            if p.is_file():
                zf.write(p, p.relative_to(lib.root).as_posix())
    before = lib.catalog()
    works_before = _load_works(lib)
    pieces = {e["piece"] for e in todo}
    batch: dict = {"at": _now(), "backup": backup.relative_to(lib.root).as_posix(), "moves": [], "scores": [],
                   "catalog": [r for r in before if r["piece_id"] in pieces], "works": {}, "undone": False}
    state.setdefault("batches", []).append(batch)
    state.pop("plan", None)
    path = lib.root / REQUESTS / STATE
    _save(path, state)
    done = []
    for e in todo:
        stems = {s["stem"]: s["variant"] for s in e["scores"]}
        moves = []
        for top in (lib.pieces, *(lib.root / m for m in MIRRORS)):
            folder = top / e["piece"]
            if folder.is_dir():
                for p in sorted(folder.iterdir()):
                    s = next((s for s in e["scores"] if s["stem"] == _owner(p.name, stems)), None)
                    if s and p.is_file() and s["new"] != e["piece"]:
                        moves.append((p, top / s["new"] / _renamed(s, p.name)))
        moved = []
        try:
            for src, dest in moves:
                if dest.exists():
                    raise FileExistsError(f"{dest.relative_to(lib.root)} is already there")
                dest.parent.mkdir(parents=True, exist_ok=True)
                os.replace(src, dest)
                moved.append([src.relative_to(lib.root).as_posix(), dest.relative_to(lib.root).as_posix()])
        except OSError as err:  # all of a piece or none of it
            for old, new in reversed(moved):
                os.replace(lib.root / new, lib.root / old)
                _drop_empty((lib.root / new).parent)
            problems.append(f"{e['piece']}: {err}")
            continue
        batch["moves"] += moved
        batch["scores"] += [[e["piece"], s["stem"], s["new"], score_stem(s["new"], "score")] for s in e["scores"] if s["new"] != e["piece"]]
        done.append(e)
        _save(path, state)  # after every piece, so a crash leaves an exact record
    lib.write_catalog(_catalog_after(before, done))
    _rewrite(lib, recs, _mapper(batch))
    data = _load_works(lib)
    sources = _piece_sources(lib)
    for e in done:
        w = _group(data, e["piece"], [s["new"] for s in e["scores"]], e["title"], sources)
        batch["works"].setdefault(w["id"], works_before["works"].get(w["id"]))
    _save(lib.root / WORKS_NAME, data)
    _save(path, state)
    link_filed(lib, force=True)
    lib.write_index("one PDF and one MusicXML per piece")
    msg = f"gave {len(batch['scores'])} score(s) from {len(done)} piece(s) a piece of their own, in {len(batch['works'])} work(s)"
    return {"ok": not problems, "message": "; ".join([msg, *problems])}


def _drop_empty(folder: Path) -> None:
    if folder.is_dir() and not any(folder.iterdir()):
        folder.rmdir()


def _mapper(batch: dict) -> ScoreMapper:
    moved = {}
    for old, new in batch["moves"]:
        o, n = old.split("/"), new.split("/")
        moved[(o[-2], o[-1])] = (n[-2], n[-1])
    return ScoreMapper(moved, {(p, stem): (new, new_stem) for p, stem, new, new_stem in batch["scores"]})


def _rewrite(lib: Library, recs: list[Path], mapper: ScoreMapper) -> None:
    for p in recs:
        where = p if p.is_file() else lib.root / mapper.text(p.relative_to(lib.root).as_posix())  # it moved with its score
        data = rename.rewrite(where, mapper) if where.is_file() else None
        if data is not None:
            rename._write(where, data)
    for p in sorted((lib.root / REQUESTS).glob("*__*.json")):  # convert__<score>.json, failed__<score>.json
        new = p.with_name(mapper.token(p.name))
        if new != p and not new.exists():
            os.replace(p, new)


def undo(lib: Library) -> dict:
    """Puts the last applied clean-up back: files, records, catalog rows and works as they were."""
    path = lib.root / REQUESTS / STATE
    state = _read(path)
    batch = next((b for b in reversed(state.get("batches") or []) if not b.get("undone")), None)
    if batch is None:
        return {"ok": True, "message": "nothing to undo"}
    new_ids = {s[2] for s in batch["scores"]}
    recs = _records(lib, new_ids | {s[0] for s in batch["scores"]})
    problems, back = [], 0
    for old, new in reversed(batch["moves"]):
        src, dest = lib.root / new, lib.root / old
        if not src.is_file() or dest.exists():
            problems.append(f"{new} is gone" if not src.is_file() else f"{old} is there again")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        os.replace(src, dest)
        back += 1
    mapper = _mapper(batch).reverse()
    # files made since (a MusicXML converted under the new name) go back with their score
    for piece, stem, new, new_stem in batch["scores"]:
        for top in (lib.pieces, *(lib.root / m for m in MIRRORS)):
            folder = top / new
            for p in sorted(folder.iterdir()) if folder.is_dir() else []:
                dest = top / piece / (stem + p.name[len(new_stem):])
                if p.is_file() and p.name.startswith(new_stem) and not dest.exists():
                    os.replace(p, dest)
            _drop_empty(folder)
    _rewrite(lib, recs, mapper)
    old_pieces = {r["piece_id"] for r in batch["catalog"]} | {s[0] for s in batch["scores"]}
    lib.write_catalog([r for r in lib.catalog() if r["piece_id"] not in old_pieces | new_ids] + batch["catalog"])
    data = _load_works(lib)
    for wid, was in batch["works"].items():
        w = data["works"].get(wid)
        if not w:
            continue
        w["movements"] = list(was["movements"]) if was else []
        if not was:
            w["deleted"] = True
        _touch(w)
    _save(lib.root / WORKS_NAME, data)
    batch["undone"] = _now()
    _save(path, state)
    lib.write_index("one PDF per piece was undone")
    return {"ok": not problems, "message": "; ".join([f"put {back} file(s) back", *problems[:5]])}


# ---- asked for through Drive ----

def requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{REQ_PREFIX}*.json")) if d.is_dir() else []


def handle_requests(lib: Library) -> list[dict]:
    """Does each one-each__<id>.json, oldest first, deleting it once done; the last answer is kept in _one_each.json."""
    out = []
    for path in requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        step = req.get("step", "plan") if isinstance(req, dict) else "plan"
        try:
            res = {"plan": write_plan, "apply": apply, "undo": undo}[step](lib) if step in STEPS else {"ok": False, "message": f"unknown step '{step}'"}
        except Exception as e:  # a request must never stop the watcher
            res = {"ok": False, "message": f"failed: {e}"}
        path.unlink(missing_ok=True)
        res = {"at": _now(), "step": step, **res}
        state = _read(lib.root / REQUESTS / STATE)
        state["last"] = res
        _save(lib.root / REQUESTS / STATE, state)
        out.append(res)
    return out
