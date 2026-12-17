"""Builds the frozen benchmark folder: every test page with its answer key, listed in manifest.json with hashes.

    lento-bench build                       # all sets that can be found on this PC
    lento-bench build --sets imported photos

The folder (D:\\Coding\\datasets\\lento-benchmark by default, LENTO_BENCH_DIR to change it) is built once and then
left alone, so every engine, now and later, is judged on the very same files. Building again only adds what is
missing; a changed source is reported, not silently replaced. Nothing here goes in the repository: the pieces are
Daniel's library and outside datasets.

Sets
- fixtures: the two synthetic scores in tests/fixtures (always there, a quick smoke test).
- imported: about 20 pieces Daniel added as MusicXML that the watcher drew as PDFs (picks.json). The MusicXML is
  the answer key, so this is the cleanest test there is.
- imported-scan: the same PDFs made to look like scans (lento_bench.degrade), to see who copes with real paper.
- photos: hand-checked phone photos from github.com/liebharc/sheet-music-photos (page.musicxml beside photos/).
- quartet-cello: the quartet cello parts in D:\\Coding\\datasets\\quartet-cello, if there.
- gregology-photos, gregology-survey: huggingface.co/datasets/gregology/sheet-music-scanner-eval (CC BY 4.0):
  114 iPhone photos of 18 printed pages, and OpenScore string quartet part pages (cello parts only kept).
- corrections-heldout: scores Daniel corrected by hand that homr retraining never learns from (held-out fifth).
"""

from __future__ import annotations

import datetime
import hashlib
import json
import os
import re
import shutil
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable

from . import pages

VERSION = 1
MANIFEST = "manifest.json"
ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "synthetic"
ALL_SETS = ("fixtures", "imported", "imported-scan", "photos", "quartet-cello", "gregology-photos",
            "gregology-survey", "corrections-heldout")
QUICK = {"fixtures": 0, "imported": 5, "imported-scan": 5, "photos": 7, "gregology-photos": 10,
         "gregology-survey": 10, "quartet-cello": 3, "corrections-heldout": 5}
QUICK_MAX_PAGES = 10  # the quick round leaves longer scores (up to 195 pages) to the full one
SKIP_WORDS = ("reading", "corrected", "gieblyn", "exercises_")
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp")
GREGOLOGY = "gregology/sheet-music-scanner-eval"


def bench_dir() -> Path:
    if os.environ.get("LENTO_BENCH_DIR"):
        return Path(os.environ["LENTO_BENCH_DIR"])
    return Path(r"D:\Coding\datasets\lento-benchmark") if sys.platform == "win32" else Path.home() / "lento-benchmark"


def datasets_dir() -> Path:
    return bench_dir().parent


def default_library() -> Path:
    return Path(os.environ.get("LENTO_LIBRARY", r"G:\My Drive\Sheet Music\Cello"))


@dataclass
class Item:
    set: str
    name: str
    source: str  # page PDF or image, relative to the benchmark folder
    reference: str  # answer-key MusicXML, relative to the benchmark folder
    sha256: str = ""
    pages: int = 1
    origin: str = ""  # where it was copied from
    flags: list[str] = field(default_factory=list)  # e.g. "single-part", "photo", "scan-like", "trained-on:openscore"
    difficulty: dict = field(default_factory=dict)  # lento_bench.difficulty of the answer key (level, score, features)

    @property
    def key(self) -> str:
        return f"{self.set}/{self.name}"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80] or "piece"


# ---- manifest -----------------------------------------------------------------------------------------------------


def load_manifest(root: Path | None = None) -> list[Item]:
    root = root or bench_dir()
    try:
        data = json.loads((root / MANIFEST).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [Item(**{k: v for k, v in it.items() if k in Item.__dataclass_fields__}) for it in data.get("items", [])]


def save_manifest(root: Path, items: list[Item]) -> None:
    data = {"version": VERSION, "built": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "items": [asdict(i) for i in sorted(items, key=lambda i: (ALL_SETS.index(i.set) if i.set in ALL_SETS else 99, i.name))]}
    tmp = root / (MANIFEST + ".part")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, root / MANIFEST)


def _photos_spread(items: list[Item]) -> list[Item]:
    """gregology-photos has several photos of each sheet (a1-flat-01, a1-angle-01): one of each sheet first, then the
    second ones and so on, and a different condition from sheet to sheet, so a few photos still cover many sheets."""
    sheets: dict[str, list[Item]] = {}
    for it in items:
        if it.set == "gregology-photos":
            sheets.setdefault(it.name.split("-")[0], []).append(it)
    turned = [photos[i % len(photos):] + photos[:i % len(photos)] for i, photos in enumerate(sheets.values())]
    spread = iter([photos[k] for k in range(max(map(len, turned), default=0)) for photos in turned if k < len(photos)])
    return [next(spread) if it.set == "gregology-photos" else it for it in items]


def select(items: list[Item], sets: Iterable[str] | None = None, quick: bool = False) -> list[Item]:
    """The items to run: chosen sets, and with quick only the first few short ones of each (always the same few)."""
    wanted = set(sets) if sets else None
    if quick:
        items = _photos_spread(items)
    out: list[Item] = []
    count: dict[str, int] = {}
    for it in items:
        if wanted and it.set not in wanted:
            continue
        if quick:
            if it.pages > QUICK_MAX_PAGES:
                continue
            limit = QUICK.get(it.set, 5)
            if limit and count.get(it.set, 0) >= limit:
                continue
            count[it.set] = count.get(it.set, 0) + 1
        out.append(it)
    return out


def _difficulty(reference: Path) -> dict:
    from .difficulty import difficulty

    try:
        return difficulty(reference)
    except Exception as e:  # noqa: BLE001 - an odd file gets no score rather than stopping the build
        return {"error": f"{type(e).__name__}: {e}"[:200]}


def add_difficulty(root: Path, items: list[Item]) -> int:
    """Fill in the difficulty of items built before it existed (it comes from the answer key, which never changes)."""
    n = 0
    for it in items:
        if not it.difficulty:
            it.difficulty = _difficulty(root / it.reference)
            n += 1
    return n


# ---- copying one test page in -------------------------------------------------------------------------------------


def _add(root: Path, have: dict[str, Item], set_name: str, name: str, source: Path, reference: Path,
         flags: list[str], log: Callable[[str], None]) -> Item | None:
    name = slug(name)
    key = f"{set_name}/{name}"
    folder = root / set_name / name
    src_dest = folder / ("score" + source.suffix.lower())
    ref_dest = folder / "score.musicxml"
    old = have.get(key)
    if old:
        if source.is_file() and sha256(source) != old.sha256:
            log(f"  {key}: the source has changed since the benchmark was built; kept the frozen copy")
        return old
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, src_dest)
    pages.to_musicxml(reference, ref_dest)
    count = pages.page_count(src_dest) if src_dest.suffix == ".pdf" else 1
    item = Item(set_name, name, str(src_dest.relative_to(root)).replace("\\", "/"),
                str(ref_dest.relative_to(root)).replace("\\", "/"), sha256(src_dest), count, str(source), flags,
                _difficulty(ref_dest))
    have[key] = item
    log(f"  added {key} ({count} page{'s' if count != 1 else ''})")
    return item


# ---- the sets -----------------------------------------------------------------------------------------------------


def build_fixtures(root: Path, have: dict[str, Item], log: Callable[[str], None], **_: Any) -> int:
    n = 0
    for pdf in sorted(FIXTURES.glob("*.pdf")):
        ref = pdf.with_suffix(".musicxml")
        if ref.is_file() and _add(root, have, "fixtures", pdf.stem, pdf, ref, ["synthetic"], log):
            n += 1
    return n


def load_picks() -> dict[str, list[str]]:
    return json.loads((Path(__file__).with_name("picks.json")).read_text(encoding="utf-8"))


def imported_candidates(library: Path) -> list[tuple[str, Path, Path]]:
    """(label, PDF, MusicXML) for every PDF the PC drew from a MusicXML Daniel added himself."""
    try:
        index = json.loads((library / "library.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    out = []
    for piece in index.get("pieces", []):
        for f in piece.get("files", []):
            name = f.get("name", "")
            if f.get("kind") != "pdf" or not f.get("rendered") or not f.get("musicxml"):
                continue
            if f.get("made_by") != "added" or any(w in name.lower() or w in piece["id"].lower() for w in SKIP_WORDS):
                continue
            folder = library / "pieces" / piece["id"]
            pdf, xml = folder / name, folder / f["musicxml"]
            if pdf.is_file() and xml.is_file():
                label = f"{piece.get('composer', '')} {piece.get('title', '')} {piece['id']} {name}"
                out.append((label, pdf, xml))
    return out


def pick_imported(candidates: list[tuple[str, Path, Path]], picks: dict[str, list[str]]) -> list[tuple[str, Path, Path]]:
    """The pieces named in picks.json, in its order; an alternate stands in for each one not found."""
    def norm(s: str) -> str:
        import unicodedata

        return re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower())

    def find(want: str, used: set[Path]) -> tuple[str, Path, Path] | None:
        words = norm(want).split()
        for c in candidates:
            if c[1] not in used and all(w in norm(c[0]) for w in words):
                return c
        return None

    chosen: list[tuple[str, Path, Path]] = []
    used: set[Path] = set()
    alternates = list(picks.get("alternates", []))
    for want in picks.get("pieces", []):
        hit = find(want, used)
        while hit is None and alternates:
            hit = find(alternates.pop(0), used)
        if hit:
            used.add(hit[1])
            chosen.append((want, hit[1], hit[2]))
    return chosen


def build_imported(root: Path, have: dict[str, Item], log: Callable[[str], None], library: Path | None = None,
                   **_: Any) -> int:
    library = library or default_library()
    candidates = imported_candidates(library)
    if not candidates:
        log(f"  no drawn PDFs of added MusicXML found in {library} (is Google Drive running?)")
        return 0
    n = 0
    for label, pdf, xml in pick_imported(candidates, load_picks()):
        if _add(root, have, "imported", pdf.parent.name, pdf, xml, ["rendered"], log):
            n += 1
    return n


def build_imported_scan(root: Path, have: dict[str, Item], log: Callable[[str], None], **_: Any) -> int:
    from .degrade import degrade_pdf

    n = 0
    for it in [i for i in have.values() if i.set == "imported"]:
        key = f"imported-scan/{it.name}"
        if key in have:
            n += 1
            continue
        folder = root / "imported-scan" / it.name
        folder.mkdir(parents=True, exist_ok=True)
        pdf = folder / "score.pdf"
        degrade_pdf(root / it.source, pdf, seed=it.name)  # every source is called score.pdf
        shutil.copy2(root / it.reference, folder / "score.musicxml")
        have[key] = Item("imported-scan", it.name, str(pdf.relative_to(root)).replace("\\", "/"),
                         str((folder / "score.musicxml").relative_to(root)).replace("\\", "/"), sha256(pdf), it.pages,
                         it.source, ["scan-like"], dict(it.difficulty))
        log(f"  added {key}")
        n += 1
    return n


def build_photos(root: Path, have: dict[str, Item], log: Callable[[str], None], **_: Any) -> int:
    base = datasets_dir() / "sheet-music-photos"
    if not base.is_dir():
        log(f"  {base} not found (git clone https://github.com/liebharc/sheet-music-photos there)")
        return 0
    n = 0
    for ref in sorted(base.rglob("page.musicxml")):
        for photo in sorted(p for p in (ref.parent / "photos").glob("*") if p.suffix.lower() in IMAGE_SUFFIXES):
            if _add(root, have, "photos", f"{ref.parent.name}-{photo.stem}", photo, ref, ["photo"], log):
                n += 1
    return n


def build_quartet_cello(root: Path, have: dict[str, Item], log: Callable[[str], None], **_: Any) -> int:
    base = datasets_dir() / "quartet-cello"
    if not base.is_dir():
        log(f"  {base} not found; skipped")
        return 0
    n = 0
    for src in sorted(p for p in base.rglob("*") if p.suffix.lower() in (".pdf", *IMAGE_SUFFIXES)):
        ref = next((src.with_suffix(e) for e in (".musicxml", ".mxl", ".xml") if src.with_suffix(e).is_file()), None)
        if ref and _add(root, have, "quartet-cello", src.stem, src, ref, ["single-part", "trained-on:openscore"], log):
            n += 1
    return n


def _gregology(log: Callable[[str], None]) -> Path | None:
    target = datasets_dir() / "sheet-music-scanner-eval"
    if (target / "photos").is_dir() and (target / "survey").is_dir():
        return target
    try:
        from huggingface_hub import snapshot_download
    except ImportError:
        log("  huggingface_hub isn't installed (uv pip install -e .[bench])")
        return None
    log(f"  downloading {GREGOLOGY} (photos and survey, a few hundred MB) to {target}")
    snapshot_download(GREGOLOGY, repo_type="dataset", local_dir=str(target),
                      allow_patterns=["photos/*", "photos/**", "survey/*", "README.md"])
    return target


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    out = []
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                out.append(json.loads(line))
    except (OSError, ValueError):
        pass
    return out


def build_gregology_photos(root: Path, have: dict[str, Item], log: Callable[[str], None], **_: Any) -> int:
    base = _gregology(log)
    if not base:
        return 0
    sheets = {p.stem.lower(): p for p in (base / "photos" / "sheets").rglob("*") if p.suffix.lower() in (".musicxml", ".mxl", ".xml")}
    meta = {Path(str(m.get("file_name") or m.get("image") or m.get("file") or "")).name: m
            for m in _read_jsonl(base / "photos" / "metadata.jsonl")}
    n = 0
    for photo in sorted((base / "photos").glob("*.jpg")):
        m = meta.get(photo.name, {})
        sheet = str(m.get("sheet") or photo.stem.split("-")[0]).lower()
        truth = base / "photos" / str(m.get("truth") or "-")  # "sheets/a.musicxml": sheets a1 and a2 share one answer
        ref = truth if truth.is_file() else sheets.get(sheet)
        if not ref:
            log(f"  {photo.name}: no answer key for sheet {sheet!r}; skipped")
            continue
        flags = ["photo", "single-part"] + ([f"condition:{m['condition']}"] if m.get("condition") else [])
        if _add(root, have, "gregology-photos", photo.stem, photo, ref, flags, log):
            n += 1
    return n


def build_gregology_survey(root: Path, have: dict[str, Item], log: Callable[[str], None], **_: Any) -> int:
    from .score import is_cello

    base = _gregology(log)
    if not base:
        return 0
    # the files are only numbered (10307350-3.png); the part's name is in the metadata
    parts = {str(m.get("file_name")): str(m.get("part") or "") for m in _read_jsonl(base / "survey" / "metadata.jsonl")}
    n = 0
    for png in sorted((base / "survey").glob("*.png")):
        ref = png.with_suffix(".musicxml")
        if ref.is_file() and is_cello(parts.get(png.name, "")):
            if _add(root, have, "gregology-survey", png.stem, png, ref, ["single-part", "trained-on:openscore"], log):
                n += 1
    return n


def build_corrections_heldout(root: Path, have: dict[str, Item], log: Callable[[str], None],
                              library: Path | None = None, **_: Any) -> int:
    from lento_convertpdf.homr_training import held_out, trainable
    from lento_library.library import Library

    lib = Library(library or default_library())
    n = 0
    try:
        recs = trainable(lib)
    except OSError as e:
        log(f"  couldn't read corrections: {e}")
        return 0
    for rec in recs:
        if not held_out(rec["piece"]):
            continue
        stem = Path(rec["score"]).stem
        corrected = lib.root / "corrections" / rec["piece"] / f"{stem}.corrected.musicxml"
        if corrected.is_file() and _add(root, have, "corrections-heldout", f"{rec['piece']}-{stem}",
                                        lib.root / rec["pdf"], corrected, ["real-scan"], log):
            n += 1
    return n


BUILDERS: dict[str, Callable[..., int]] = {
    "fixtures": build_fixtures, "imported": build_imported, "imported-scan": build_imported_scan,
    "photos": build_photos, "quartet-cello": build_quartet_cello, "gregology-photos": build_gregology_photos,
    "gregology-survey": build_gregology_survey, "corrections-heldout": build_corrections_heldout,
}


def build(sets: Iterable[str] | None = None, root: Path | None = None, library: Path | None = None,
          log: Callable[[str], None] = print) -> list[Item]:
    root = root or bench_dir()
    root.mkdir(parents=True, exist_ok=True)
    have = {i.key: i for i in load_manifest(root)}
    for name in sets or ALL_SETS:
        log(f"{name}:")
        try:
            count = BUILDERS[name](root, have, log, library=library)
        except Exception as e:  # one missing dataset shouldn't stop the others
            log(f"  failed: {type(e).__name__}: {e}")
            count = 0
        log(f"  {count} in the set")
        save_manifest(root, list(have.values()))
    if add_difficulty(root, list(have.values())):
        save_manifest(root, list(have.values()))
    return list(have.values())
