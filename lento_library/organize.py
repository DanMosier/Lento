"""Filing an existing, unorganized score folder into the library layout, one batch at a time.

  plan   scans every score file in inbox/ and writes organize-plan.csv: for each file, its batch (the folder
         it is in inside inbox/), the piece_id and variant it would get, and action "move". Nothing is moved. Edit the
         CSV in Excel or Sheets: fix ids, set action to "skip" for anything that should stay where it is.
  apply  moves the files of one batch as the plan says, adds catalog rows for the PDFs, and logs every move to
         organize-log.csv, so that batch can be put back with `undo`.
  undo   moves a batch's files back where they were (from organize-log.csv).

Files that belong together (a PDF, the MusicXML made from it, its quality report) share a stem, so they move
together and keep sharing one.
"""

from __future__ import annotations

import csv
import datetime
import json
import re
import shutil
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from lento_library.library import (
    COLUMNS,
    ID_RE,
    INDEX_NAME,
    KINDS,
    MUSESCORE,
    OUTSIDE_READERS,
    REQUESTS,
    VARIANT_RE,
    Library,
)

PLAN = "organize-plan.csv"
LOG = "organize-log.csv"
PLAN_COLUMNS = ["batch", "source", "piece_id", "variant", "action", "composer", "title", "note", "added"]
LOG_COLUMNS = ["batch", "source", "dest", "moved"]
SCORE_EXT = set(KINDS) | set(MUSESCORE)
INBOX = "inbox"  # the app's splitter saves pieces in inbox/<PDF name> (split)/: each such folder is its own batch


def slug(text: str) -> str:
    text = re.sub(r"['’`´](?=\w)", "", text)  # "Fiddl'osophy" -> "fiddlosophy"
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


PARTICLES = {"von", "van", "de", "der", "den", "d", "la", "le", "du", "da", "di", "jr", "sr", "zu"}
MAX_TITLE = 60  # keeps pieces/<id>/<id>__<variant>.pdf well inside Windows' 260-character path limit

# Surnames (as slugs) recognised anywhere in a file name that gives no "Last, First - Title". Composers already in
# the library's pieces/ are recognised too.
COMPOSERS = set("""
albeniz albinoni arensky arriaga bach barber bartok beethoven bellini berlioz bernstein bizet bloch boccherini
borodin brahms breval bridge britten bruch casals cassado chopin corelli couperin cui czerny davydov debussy delius
dotzauer dukas duport dvorak einaudi elgar faure franck gabrielli gershwin glass glazunov glinka gluck goltermann
gounod granados grieg grutzmacher handel haydn hindemith holst hummel ibert janacek kabalevsky khachaturian klengel
kodaly kreisler kummer lalo lee liszt mahler marais marcello massenet mendelssohn monteverdi mozart mussorgsky
offenbach paganini pergolesi piatti piazzolla popper poulenc prokofiev puccini purcell rachmaninoff rachmaninov
ravel respighi romberg rossini saint-saens sammartini satie scarlatti schnittke schroeder schubert schumann
servais shostakovich sibelius smetana squire stamitz strauss stravinsky suzuki tartini telemann tchaikovsky
trowell vaughan-williams verdi villa-lobos vivaldi wagner weber werner ysaye rimsky-korsakov speer lago
galamian deckert caccini genischta martini miaskowsky ropartz rozycki stradella varelas wachs pachelbel battanchon
bobrowicz jacobowsky flesch sevcik feuillard mooney schroeder gershwin offenbach osbourne
""".split())
# Spellings and mangled names in downloads -> the surname used here
ALIASES = {"tchaikowsky": "tchaikovsky", "tschaikowsky": "tchaikovsky", "ajkovskij": "tchaikovsky", "cajkovskij": "tchaikovsky",
           "dvok": "dvorak", "dvorak": "dvorak", "faur": "faure", "saint-sans": "saint-saens", "rachmaninov": "rachmaninoff",
           "schostakowitsch": "shostakovich", "chopins": "chopin", "prokofieff": "prokofiev"}
# Famous works whose file names often leave out the composer
WORKS = [(r"nutcracker|swan lake|1812", "tchaikovsky"), (r"danse macabre", "saint-saens"), (r"rhapsody in blue", "gershwin"),
         (r"\bla mer\b", "debussy"), (r"cello suite no|suite no\.? ?1 for solo cello|bwv ?100[7-9]|bwv ?101[0-2]", "bach")]
# Given names that go with a surname in a file name ("frederic-chopin", "Pyotr_Ilyich_Tchaikovsky")
GIVEN = set("""
frederic francois f gustav sergei pyotr ptr ili ilyich ilich ilitch antonin antonn claude gabriel camille johann sebastian j s js
wolfgang amadeus ludwig van d dmitri david julius nikolai w h edward felix franz giuseppe george max ozzy
bela béla jean joseph carl karl modest edvard leos johannes robert richard igor maurice sergey sergej anton
""".split())
# Library prefixes that are not composers to look for in a file name (they are common words or initials)
_NOT_SURNAMES = {"strings", "version", "solo", "part", "clef", "institute", "david", "music", "suite", "cello", "unknown",
                 "exercises", "excerpts", "traditional", "the", "la", "le", "de", "di", "da", "von", "van"}
# Words around a name that are not first names ("Symphony No 5 ... Pyotr Ilyich Tchaikovsky")
_NOT_NAMES = {"symphony", "sonata", "concerto", "suite", "no", "op", "opus", "movt", "mvt", "movement", "cello",
              "violin", "viola", "piano", "for", "and", "in", "the", "of", "major", "minor", "part", "score"}
# Instruments a file name may end with: the part the file is
_PARTS = {"cello": "cello", "violoncello": "cello", "violoncelle": "cello", "violin": "violin", "viola": "viola",
          "piano": "piano", "flute": "flute", "clarinet": "clarinet", "oboe": "oboe", "bassoon": "bassoon",
          "horn": "horn", "trumpet": "trumpet", "guitar": "guitar", "harp": "harp"}
PART_NAMES = set(_PARTS.values())
# Pieces with no composer get the kind of piece as the first half of their id, e.g. exercises_major-scales-2-octave
_NO_COMPOSER = [("exercises", r"scales?|arpeggios?|double stops|exercises?|etudes?|études?|studies|method|technique"
                 r"|bow(ing)?|warm[- ]?ups?|level"),
                ("excerpts", r"excerpts?"), ("traditional", r"folk|traditional|trad\\b|carols?|hymns?")]
# Catalogue numbers that name their composer
_CATALOGUES = {"bwv": "bach", "rv": "vivaldi", "hwv": "handel", "hob": "haydn", "kv": "mozart", "twv": "telemann"}
_NUMBER_WORDS = {"op", "no", "nr", "bwv", "k", "kv", "rv", "hob", "d", "vol", "woo", "opus", "s", "l", "hwv", "twv"}


def strip_number(stem: str) -> str:
    return re.sub(r"^\s*\d+\s*[-.)]\s*", "", stem)  # "74 - Mozart ..." -> "Mozart ..."


def initials(first: str) -> str:
    """'Johann Sebastian' -> 'js', 'J.S' -> 'js', 'CPE' -> 'cpe', 'Fr' -> 'f', 'Ludwig van' -> 'l'."""
    out = ""
    for tok in re.split(r"[\s.\-]+", unicodedata.normalize("NFKD", first)):
        tok = re.sub(r"[^A-Za-z]", "", tok)
        if not tok or tok.lower() in PARTICLES:
            continue
        out += tok.lower() if tok.isupper() and len(tok) <= 4 else tok[0].lower()
    return out


@dataclass
class Name:
    composer: str  # "Bach, Johann Sebastian" as written, or ""
    surname: str  # slug
    first: str  # initials
    title: str  # what is left of the file name
    variant: str
    from_inside: bool = False  # the title came from inside the MusicXML
    inside_title: str = ""  # the MusicXML's own title, when the file name's was kept


def _clean(stem: str) -> tuple[str, bool]:
    """A file name as words: "Dvorak_Cello_Concerto" -> "Dvorak Cello Concerto", download noise taken off.
    Returns (text, numbered): numbered when it started with a track number ("02 - ...")."""
    text = re.sub(r"\s*\(\d\)$", "", stem.strip())  # "Aerials (1)": a second download of the same file
    while (m := re.match(r"^(IMSLP\d+|PMLP\d+|\d{5,})[-_ ]+", text, flags=re.IGNORECASE)):
        text = text[m.end():]  # IMSLP and download-site numbers
    text = re.sub(r"(?<![A-Za-z0-9])\d{9,}(?![A-Za-z0-9])", " ", text)  # "..._1795992603620": a download's timestamp
    text = text.strip(" -_.+")  # "--Ravel - la valse", "-Cello Scales-"
    text = re.sub(r"-{2,}", " - ", text.replace("_", " ").replace("+", " "))
    if " " not in text.strip():
        text = re.sub(r"(?<=[A-Za-z0-9])-(?=[A-Za-z])|(?<=[A-Za-z])-(?=\d)", " ", text)  # "holst-the-planets-op-32"
    numbered_text = strip_number(text).strip()
    return re.sub(r"\s+", " ", numbered_text), numbered_text != text.strip()


def _plausible_name(last: str, first: str) -> bool:
    """Whether "Last, First" from a file name looks like a person, not text read from a scan ("Ani), New")."""
    ok = re.compile(r"^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.\- ]*$")
    if not (ok.match(last.strip()) and ok.match(first.strip())):
        return False
    words = {w.lower().strip(".") for w in f"{last} {first}".split()}
    return len(last.strip()) >= 2 and not words & (_NOT_NAMES | {"scales", "volume", "institute", "music", "archives"})


def _surname(word: str, known: set[str]) -> str | None:
    cand = slug(word.removesuffix("'s"))
    cand = ALIASES.get(cand, cand)
    if cand in known:
        return cand
    if len(cand) >= 6 and cand.endswith("s") and cand[:-1] in COMPOSERS:  # "mahlers-5th": an apostrophe lost in a slug
        return cand[:-1]
    return None


def find_composer(text: str, known: set[str]) -> tuple[str, str] | None:
    """(surname slug, the text without the composer) for a known composer named anywhere in text, by a
    catalogue number (BWV) or by a famous work (Nutcracker)."""
    words = text.split(" ")
    for i in range(len(words)):
        for n in (2, 1):
            if i + n > len(words):
                continue
            cand = _surname(" ".join(words[i : i + n]), known)
            if not cand:
                continue
            start, end = i, i + n
            while start > 0 and (slug(words[start - 1]) in GIVEN or re.fullmatch(r"([A-Za-z]\.)+[A-Za-z]?\.?", words[start - 1])):
                start -= 1  # "Pyotr Ilyich Tchaikovsky", "frederic chopin": the given names go too
            if start > 0 and words[start - 1].lower() in ("by", "de", "di", "von", "-by"):
                start -= 1  # "funeral march by chopin", "melancolie de chopin"
            while end < len(words) and slug(words[end]) in GIVEN and end + 1 < len(words) and _surname(words[end + 1], known):
                end += 1
            rest = [w for w in words[:start] + words[end:] if _surname(w, known) != cand]
            while rest and (slug(rest[-1]) in GIVEN or re.fullmatch(r"([A-Za-z]\.)+[A-Za-z]?\.?", rest[-1])):
                rest.pop()  # "... Gustav", "... J.S."
            title = re.sub(r"^\s*[-–,.]+\s*|\s*[-–,.(]+\s*$", "", " ".join(rest))
            return cand, re.sub(r"\s+-\s+-\s+", " - ", title).strip() or text
    for word in words:  # "gershwinanamericaninparisfullscore": a name glued to the title
        low = slug(word)
        for name in known:
            if len(name) >= 6 and low.startswith(name) and len(low) > len(name) + 3:
                return name, text
    cat = re.search(r"\b(" + "|".join(_CATALOGUES) + r")\s*\.?\s*\d", text, re.IGNORECASE)
    if cat and _CATALOGUES[cat.group(1).lower()] in known:
        return _CATALOGUES[cat.group(1).lower()], text
    for pattern, name in WORKS:
        if re.search(pattern, text, re.IGNORECASE) and name in known:
            return name, text
    return None


def no_composer(title: str) -> str:
    """The first half of the id for a piece without a composer: exercises (scales too), excerpts, traditional or unknown."""
    for kind, pattern in _NO_COMPOSER:
        if re.search(rf"\b({pattern})\b", title, re.IGNORECASE):
            return kind
    return "unknown"


def parse(parts: tuple[str, ...], stem: str, known: set[str] | None = None) -> Name:
    """Reads composer, title and part from where a file is and what it is called.

    "Bach, Johann Sebastian/Bach, Johann Sebastian - Cello Suite No.1 C.pdf" -> bach / js / Cello Suite No.1 / cello
    "Compilations/.../02 - Bartok Concerto for Orchestra-1.pdf"            -> bartok / Concerto for Orchestra excerpt 1
    "Major Scales - 2 Octave.pdf" (no composer)                               -> exercises / Major Scales - 2 Octave
    """
    known = COMPOSERS if known is None else known
    folder = parts[0] if len(parts) > 1 else ""
    text, numbered = _clean(stem)
    composer = ""
    m = re.match(r"^([^,]+),(.+?)\s+-\s+(.+)$", text)  # "Last, First - Title": the name as written beats a garbled folder name
    if m and _plausible_name(m.group(1), m.group(2)):
        composer, text = f"{m.group(1).strip()},{m.group(2)}".strip(), m.group(3).strip()
    elif "," in folder and _plausible_name(*folder.split(",", 1)):
        composer = folder
        pre, sep, rest = text.partition(" - ")  # "di Lasso - I know a Young Maiden" in "Lasso, di"
        if sep and slug(folder.split(",")[0]) in slug(pre).split("-"):
            text = rest.strip()
    elif m and slug(m.group(1)).split("-")[0] in known:  # "Squire.(Triste.), W. H - At Twilight"
        composer, text = "", m.group(3).strip()
        return _finish(Name("", slug(m.group(1)).split("-")[0], "", text, "score"), numbered)
    elif m:  # a "Last, First" that is not a name: keep the words as the title
        text = f"{m.group(1)} {m.group(2)} {m.group(3)}"
        text = re.sub(r"[^\w\s.'&()-]", " ", text)
        text = re.sub(r"\s+", " ", text).strip()
    variant, text = _part_and_excerpt(text, numbered)
    if composer:
        last, _, first = composer.partition(",")
        surname, first = slug(last) or "unknown", initials(first)
    else:
        found = find_composer(text, known)
        if found:
            surname, text = found
            first = ""
        else:  # scale sheets, exercises and the like have no composer
            surname, first = no_composer(text), ""
    return Name(composer, surname, first, text, variant)


def _finish(name: Name, numbered: bool) -> Name:
    name.variant, name.title = _part_and_excerpt(name.title, numbered)
    return name


def _part_and_excerpt(text: str, numbered: bool) -> tuple[str, str]:
    """(variant, title): the part a file is ("... Cello", "Op.65P"), and "excerpt N" for a split file ("...-5")."""
    variant = "score"
    text = re.sub(r"\s+P\s*&\s*C$", "", text)  # "P & C": piano and cello, i.e. the whole score
    pm = re.match(r"^(.*?)(?:\s+|(?<=[\d.]))([CP])$", text)  # "Op.65P", "Op. 31 C": the piano or cello part
    wm = re.match(r"^(.*\S)[\s-]+(" + "|".join(_PARTS) + r")$", text, re.IGNORECASE)
    if pm and pm.group(1):
        text, variant = pm.group(1).rstrip(" .,-"), "cello" if pm.group(2) == "C" else "piano"
    elif (wm and wm.group(1).split()[-1].lower() not in {"for", "and", "solo", "et", "pour", "violoncelle", "&", "para", "per", "fur", "für"}
          and wm.group(1).split()[-1].lower() not in _PARTS  # "... violin cello": a duo, so the score
          and not re.search(r"orchestra|quartet|quintet|trio|ensemble|choir", wm.group(1), re.IGNORECASE)):
        text, variant = wm.group(1).rstrip(" .,-"), _PARTS[wm.group(2).lower()]
    else:
        sm = re.search(r"\bfor (" + "|".join(_PARTS) + r") solo\b", text, re.IGNORECASE)
        if sm and _PARTS[sm.group(1).lower()] != "cello":
            variant = _PARTS[sm.group(1).lower()]  # a violin piece among the cello downloads
    # "Bartok Concerto for Orchestra-5": excerpt 5. After a digit only in numbered files ("34 - ... mvt 4-1"),
    # since "Op.4 nos. 1-5" is a range; never after "Op", "No", "BWV"...
    em = re.match(r"^(.*[A-Za-z)])-(\d{1,2})$", text) or (numbered and re.match(r"^(.*\S)-(\d{1,2})$", text))
    if em and re.split(r"[\s.-]+", em.group(1).lower())[-1] not in _NUMBER_WORDS:
        text = f"{em.group(1)} excerpt {em.group(2)}"
    return variant, text


def title_slug(text: str) -> str:
    """The title as an id, at most MAX_TITLE long. A long title keeps the number it ends with ("... Op. 8, Piece 12"),
    or every piece of a split book would get the same id."""
    s = slug(text) or "untitled"
    if len(s) > MAX_TITLE:
        m = _END_NUMBER.search(s)
        tail = m.group(0) if m else ""
        s = s[:MAX_TITLE - len(tail)].rsplit("-", 1)[0] + tail
    return s


_END_NUMBER = re.compile(r"-(?:(?:piece|no|nr|mvt|movement|pages?|excerpt|part|vol|book|etude|exercise)-)?\d{1,4}[a-z]?$")


# ---- one PDF and one MusicXML per piece (Daniel, 2026-12-24) ----

def scores_in(folder: Path) -> dict[str, set[str]]:
    """The piece folder's score stems by kind ("pdf", "musicxml"). A Soundslice reading beside its PDF isn't counted:
    it replaces the PDF's MusicXML."""
    out: dict[str, set[str]] = {}
    if folder.is_dir():
        for p in folder.iterdir():
            kind = KINDS.get(p.suffix.lower())
            if kind and p.is_file() and not any(p.stem.endswith(f"-{r}") for r in OUTSIDE_READERS):
                out.setdefault(kind, set()).add(p.stem)
    return out


class OnePerPiece:
    """Gives every file being filed a piece of its own: a piece holds one PDF and one MusicXML at most. A MusicXML and
    a PDF with the same name in the same folder stay together; any other second PDF (or MusicXML) gets a new piece
    id: "<id>-piano-part" for a named part, else "<id>-2", "<id>-3"..."""

    def __init__(self, lib: Library):
        self.lib = lib
        self.taken: dict[tuple[str, str], str] = {}  # (piece id, kind) -> the file (without extension) that has it
        self.given: dict[tuple[str, str], str] = {}  # (file without extension, id asked for) -> id given
        self.disk: dict[str, set[str]] = {}

    @staticmethod
    def _who(source: str) -> str:
        return str(Path(source).with_suffix("")).lower()

    def _free(self, pid: str, kind: str, who: str) -> bool:
        if pid not in self.disk:
            self.disk[pid] = set(scores_in(self.lib.pieces / pid))
        return kind not in self.disk[pid] and self.taken.get((pid, kind), who) == who

    def keep(self, source: str, pid: str) -> None:
        self.taken.setdefault((pid, self._kind(source)), self._who(source))

    @staticmethod
    def _kind(source: str) -> str:
        ext = Path(source).suffix.lower()
        return KINDS.get(ext, ext)

    def place(self, source: str, pid: str, variant: str) -> str:
        """The piece id this file goes to."""
        who, kind = self._who(source), self._kind(source)
        base = f"{pid}-{variant}-part" if variant in PART_NAMES else pid
        tries = [self.given.get((who, pid), pid), pid, base]
        n = 2
        while not self._free(tries[0], kind, who):
            tries.pop(0)
            if not tries:
                tries.append(f"{base}-{n}")
                n += 1
        self.taken[(tries[0], kind)] = who
        self.given[(who, pid)] = tries[0]
        return tries[0]


_SMALL_WORDS = {"a", "an", "and", "the", "of", "for", "in", "on", "to", "from", "with", "by", "de", "la", "le", "les", "et", "da",
                "di", "del", "en", "y", "para", "per", "pour", "und", "zu", "am", "im"}


def tidy_title(text: str, surname: str = "") -> str:
    """A title as words for the catalog, with no dashes or underscores used as spaces:
    "Cello-Scales-and-Arpeggios" -> "Cello Scales and Arpeggios", "Op. 22 Mvt 2 - tempo di valse" -> "Op. 22 Mvt 2,
    tempo di valse", "- mahler-symphony-no-4" (composer mahler) -> "symphony no 4". Number ranges ("1-4") stay."""
    text = text.replace("_", " ")
    text = re.sub(r"\s+[-–—]+\s+", ", ", f" {text} ")  # "Mvt 2 - tempo": a dash between parts
    text = re.sub(r"-(?!(?<=\d-)\d+(?![^\W\d_]))", " ", text)  # "Cello-Scales", "No-4", "9-2nd"; a range "1-4" stays
    text = re.sub(r"\s+", " ", text).strip(" ,.-–—")
    letters = re.sub(r"[^A-Za-zÀ-ÿ]", "", text)
    upper = sum(c.isupper() for c in letters) / len(letters) if letters else 0
    if letters and (letters.islower() or (upper > 0.7 and len(letters) > 4)):  # "symphony no 9", "30 ESCALAS PARA CELLO"
        text = " ".join(w.lower() if i and w.lower() in _SMALL_WORDS else (w.upper() if re.fullmatch(r"[ivxIVX]{1,4}\.?", w) and w.lower() not in ("i",) or w in ("I",) else w[:1].upper() + w[1:].lower() if w[:1].isalpha() else w.lower())
                        for i, w in enumerate(text.split(" ")))
    if surname:  # the composer again at the start of the title: "Mahler Symphony No 4" under mahler
        words = text.split(" ")
        k = 0
        while k < len(words) and (slug(words[k]) in GIVEN or slug(words[k]) == surname or slug(words[k]) in surname.split("-")):
            k += 1
        if 0 < k < len(words) and any(slug(w) in (surname, *surname.split("-")) for w in words[:k]):
            text = " ".join(words[k:]).strip(" ,.-–—")
    return text[:1].upper() + text[1:]


def tidy_composer(text: str) -> str:
    """Underscores and stray dashes off a composer as written ("Antonin_Dvorak" -> "Antonin Dvorak"); a hyphen inside a
    name stays ("Saint-Saëns", "Villa-Lobos")."""
    text = re.sub(r"\s*[-–—]\s+|\s+[-–—]\s*", " ", text.replace("_", " "))
    return re.sub(r"\s+", " ", text).strip(" ,.-–—")


def display_surname(surname: str) -> str:
    """'saint-saens' -> 'Saint-Saens', for the composer column when only the surname is known."""
    return "-".join(w.capitalize() for w in surname.split("-"))


_PLACEHOLDER_TITLES = {"title", "untitled", "untitled score", "score", "composer", "subtitle", "new score", "piece", "song",
                       "sheet music", "music", "cello", "my score", "partitura", "sans titre", "titel", "unbenannt"}


def embedded_title(path: Path) -> str:
    """The title a MusicXML file gives itself: <work-title>, with <movement-title> when that adds to it. "" when there
    is none, or only a placeholder that notation programs fill in ("Untitled score", "Title")."""
    try:
        root = _musicxml_root(path)
    except Exception:
        return ""
    if root is None:
        return ""
    found: dict[str, str] = {}
    for el in root.iter():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag in ("work-title", "movement-title") and tag not in found and (el.text or "").strip():
            found[tag] = " ".join((el.text or "").split())
        if len(found) == 2:
            break

    def real(t: str) -> bool:
        low = t.lower().strip(" .:-")
        return bool(low) and low not in _PLACEHOLDER_TITLES and bool(re.search(r"[A-Za-zÀ-ÿ]{2}", t)) and not low.endswith((".mscz", ".xml", ".mxl"))

    work, movement = found.get("work-title", ""), found.get("movement-title", "")
    work, movement = (work if real(work) else ""), (movement if real(movement) else "")
    if work and movement and slug(movement) not in slug(work) and slug(work) not in slug(movement):
        return f"{work}, {movement}"
    return work or movement


def scan(lib: Library) -> list[Path]:
    """The score files waiting to be filed: everything in inbox/, and nothing else. The library reads only inbox/
    and pieces/, so other folders in the library (corrections/, Lento Example Pieces/, Originals (pre-split)/, ...)
    and loose files at its top never show up in Import new PDFs. New downloads go in inbox/."""
    inbox = lib.root / INBOX
    if not inbox.is_dir():
        return []
    return [p for p in sorted(inbox.rglob("*")) if p.is_file() and p.suffix.lower() in SCORE_EXT]


def outside_inbox(lib: Library) -> bool:
    """True when organize-plan.csv still lists a file outside inbox/ (from a plan made before Import read only
    inbox/), so the watcher plans again and those rows drop out. Nothing is moved."""
    return any(not r.get("source", "").startswith(f"{INBOX}/") for r in read_csv(lib.root / PLAN))


_KINDS_WITHOUT_COMPOSER = ("unknown", "exercises", "excerpts", "traditional")
_NOT_A_COMPOSER = {"composer", "unknown", "anonymous", "administrator", "user", "owner", "musescore", "finale", "sibelius software",
                   "copyright", "arranger", "transcribed", "public domain"}


def _musicxml_root(path: Path):
    import xml.etree.ElementTree as ET
    import zipfile

    if path.suffix.lower() == ".mxl":
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
            root_file = ""
            if "META-INF/container.xml" in names:
                for el in ET.fromstring(zf.read("META-INF/container.xml")).iter():
                    if el.tag.endswith("rootfile") and el.get("full-path"):
                        root_file = el.get("full-path", "")
                        break
            if root_file not in names:
                root_file = next((n for n in names if n.lower().endswith((".xml", ".musicxml")) and not n.startswith("META-INF")), "")
            return ET.fromstring(zf.read(root_file)) if root_file else None
    return ET.parse(path).getroot()


def _composer_part(text: str) -> str:
    """The composer in a credit: "Chopin arr. Austin Harning" -> "Chopin", "Ludwig van Beethoven (1770-1827)" ->
    "Ludwig van Beethoven", "W.H. Squire, arr. Daniel E." -> "W.H. Squire". "" for a placeholder or an arranger alone."""
    text = re.split(r"arr\.|\barr\b|\b(arranged|arrangement|transcri\w*|trascri\w*|orch\w*|adapted|edited|ed\.|after)\b|/", text, flags=re.IGNORECASE)[0]
    text = re.sub(r"\([^)]*\)|\b\d{3,4}\b|[–-]\s*$", " ", text)
    text = re.sub(r"^\s*(music by|by|composer:?|words and music by)\s+", "", text, flags=re.IGNORECASE)
    text = " ".join(text.replace(",", " , ").split()).strip(" ,.-–")
    text = text.replace(" , ", ", ")
    if not re.search(r"[A-Za-zÀ-ÿ]{3}", text) or text.lower() in _NOT_A_COMPOSER or re.search(r"composer|arranger", text, re.IGNORECASE):
        return ""
    return text if len(text.split()) <= 5 else ""


def embedded_composer(path: Path, known: set[str]) -> str:
    """The composer a score file names inside itself: MusicXML's <creator type="composer"> (or a composer named
    in its credits), a PDF's author field, or a known composer printed on a PDF's first page. "" if none.
    Arrangers and transcribers are left out ("Chopin arr. X" gives Chopin)."""
    texts: list[str] = []
    try:
        if path.suffix.lower() in (".mxl", ".musicxml", ".xml"):
            root = _musicxml_root(path)
            if root is None:
                return ""
            creator = ""
            for el in root.iter():
                tag = el.tag.rsplit("}", 1)[-1]
                if tag == "creator" and el.get("type", "composer") == "composer" and (el.text or "").strip() and not creator:
                    creator = _composer_part(" ".join(el.text.split()))
                if tag == "credit-words" and el.text:
                    texts.append(el.text)
            # a well-known composer in the printed credits beats the creator field, which is often the arranger
            from_credits = _known_in(texts)
            return from_credits or creator
        elif path.suffix.lower() == ".pdf":
            import logging

            from pypdf import PdfReader

            logging.getLogger("pypdf").setLevel(logging.ERROR)  # damaged downloads warn a lot

            reader = PdfReader(str(path))
            if reader.is_encrypted:
                reader.decrypt("")  # most "encrypted" sheet music only forbids editing
            author = (reader.metadata or {}).get("/Author") if reader.metadata else None
            if author:
                texts.append(str(author))
            if reader.pages:
                texts.append((reader.pages[0].extract_text() or "")[:1500])
    except Exception:  # an unreadable file just has no details
        return ""
    return _known_in(texts)


def _known_in(texts: list[str]) -> str:
    """A well-known composer (the built-in list only: names from the library can be title words) named on a line
    of credits or title-page text, without any arranger."""
    for text in texts:
        for line in text.splitlines():
            line = _composer_part(" ".join(re.sub(r"[_+]", " ", line).split()))
            found = find_composer(line, COMPOSERS) if line else None
            if found and len(line) < 60 and any(_surname(w, COMPOSERS) for w in re.split(r"[\s,]+", line)):
                return found[0].title()  # "CAN CAN, OFFENBACH" -> "Offenbach"
    return ""


def _surname_of(name: str) -> str:
    """'Pyotr Ilyich Tchaikovsky' -> 'tchaikovsky', 'Bach, J.S.' -> 'bach', 'Hidetoshi Sato' -> 'sato'."""
    name = re.sub(r"\([^)]*\)|\d+", " ", name)
    if "," in name:
        return slug(name.split(",")[0])
    words = [w for w in re.split(r"\s+", name.strip()) if w and slug(w) not in GIVEN and not w.endswith(".")]
    last = slug(words[-1]) if words else slug(name)
    return ALIASES.get(last, last)


_IGNORED = {"in", "for", "and", "the", "of", "a", "no", "op", "cello", "violoncello", "major", "minor", "score", "part", "excerpt"}


def _words(title: str) -> set[str]:
    return {w for w in slug(title).split("-") if w not in _IGNORED}


def _catalog_surnames(lib: Library) -> set[str]:
    """Surnames from the composer column of catalog.csv ("Beethoven, Ludwig van" -> "beethoven")."""
    try:
        return {_surname_of(r.get("composer", "")) for r in lib.catalog() if r.get("composer", "").strip()} - {""}
    except Exception:
        return set()


def composer_prefix(prefix: str, surnames: set[str]) -> bool:
    """Whether the first half of a piece id names a composer ("bach-js", "villa-lobos", "popper") and not a title
    that ended up there ("symphony-no-2-in-e-minor-op-27-3rd-movement-sergei-rachmaninoff"). Only a known composer's
    surname counts, with or without initials after it, so a title word like "symphony" or "waltz" is never learned
    as a composer and stuck onto every new file that has it in its name."""
    if not prefix or not re.fullmatch(r"[a-z]+(-[a-z]+)*", prefix):
        return False
    names = COMPOSERS | surnames
    parts = prefix.split("-")
    if prefix in names or ALIASES.get(prefix) in names:
        return True
    return len(parts) > 1 and len(parts[-1]) <= 3 and "-".join(parts[:-1]) in names


def _library_prefixes(lib: Library) -> tuple[dict[str, str], dict[str, set[str]]]:
    """From pieces/: composer prefix by surname ("bach" -> "bach-js", the most used), and title words by piece id.
    Only prefixes that name a composer count (see composer_prefix): readable "Composer - Title" folders and ids
    that begin with a title are left out."""
    counts: dict[str, dict[str, int]] = {}
    titles: dict[str, set[str]] = {}
    surnames = _catalog_surnames(lib)
    for folder in lib.folders():
        prefix, _, title = folder.name.partition("_")
        titles[folder.name] = _words(title)
        if not composer_prefix(prefix, surnames):
            continue
        for key in {prefix, prefix.split("-")[0]}:
            counts.setdefault(key, {}).setdefault(prefix, 0)
            counts[key][prefix] += 1
    best = {k: (k if k in v else max(v, key=lambda p: v[p])) for k, v in counts.items()}
    return best, titles


AS_NAMED = "named as the file is (no guessing)"


def file_title(path: Path) -> str:
    """The title a file gets when nothing is guessed: its own name, without the extension ("_" read as a space)."""
    stem = re.sub(r"\s*\(\d\)$", "", path.stem)  # "Aerials (1)": a second download of the same file
    return re.sub(r"\s+", " ", stem.replace("_", " ")).strip() or "Untitled"


def stated_composer(path: Path) -> str:
    """The composer a MusicXML file states in its <creator type="composer"> ("" for a PDF, a placeholder like
    "Composer", or an arranger alone). Nothing is read from the file name or guessed from printed text."""
    if path.suffix.lower() not in (".mxl", ".musicxml", ".xml"):
        return ""
    try:
        root = _musicxml_root(path)
    except Exception:
        return ""
    if root is None:
        return ""
    for el in root.iter():
        if el.tag.rsplit("}", 1)[-1] == "creator" and el.get("type", "composer") == "composer" and (el.text or "").strip():
            return _composer_part(" ".join(el.text.split()))
    return ""


def _plan_as_named(files: list[Path], old: dict[str, dict[str, str]], lib: Library) -> list[dict[str, str]]:
    """Rows for new files with no guessing (Daniel, 2026-12-18): the title is the file name and the composer is the
    one a MusicXML file states inside itself, else blank. A PDF takes the composer of the MusicXML of the same name
    beside it, so the two stay one piece. The id is "<composer surname>_<title>", or "unknown_<title>"."""
    stated: dict[tuple[Path, str], str] = {}
    for p in files:
        if p.relative_to(lib.root).as_posix() not in old:
            who = stated_composer(p)
            if who and _surname_of(who):
                stated.setdefault((p.parent, p.stem.lower()), who)
    rows = []
    for p in files:
        rel = p.relative_to(lib.root).as_posix()
        if rel in old:
            continue
        composer = stated.get((p.parent, p.stem.lower()), "")
        title = file_title(p)
        comp = slug(_surname_of(composer)) if composer else "unknown"
        rows.append({"batch": batch_of(p.relative_to(lib.root).parts), "source": rel,
                     "piece_id": f"{comp or 'unknown'}_{title_slug(title)}", "variant": "score", "action": "move",
                     "composer": tidy_composer(composer), "title": title,
                     "note": "; ".join(filter(None, [AS_NAMED, f"composer from inside the file: {composer}" if composer else ""])),
                     "added": _added(p)})
    return rows


def plan(lib: Library, fresh: bool = False, guess: bool = False) -> tuple[Path, int]:
    """Writes organize-plan.csv, keeping the rows of a plan already there (so edits survive a re-run) unless
    `fresh`. Files already moved (in organize-log.csv) are never planned again.

    Without `guess` (the default, and what the watcher's automatic filing uses) nothing is guessed: each new file
    is titled by its own file name, with the composer only if a MusicXML file states one (see _plan_as_named).
    With `guess` (lento-library organize plan --guess) composer and title are read from the file name and folder.

    Rows marked "check" are not moved by apply: a second download of the same file, a file whose name in pieces/
    is already taken (the exact same piece_id, variant and file type), or a scan without a name. The note column
    says which; change action to "move" to file it. A name that is only similar to a piece already filed is fine:
    it is filed as usual."""
    path = lib.root / PLAN
    if fresh:
        from lento_library import lookup

        lookup.forget(lib)  # new guesses for every file: look them all up again
    old = {} if fresh else {r["source"]: r for r in read_csv(path)}
    files = scan(lib)
    if guess:
        return _finish_plan(lib, path, old, files, _plan_guessed(lib, old, files))
    # pieces the app's splitter saved were named by Daniel in the splitter ("01 - Bach - Cello Suite No. 1"), so
    # their names are read as before; everything else is named as the file is
    split = [p for p in files if batch_of(p.relative_to(lib.root).parts).endswith(" (split)")]
    rest = [p for p in files if p not in set(split)]
    rows = _plan_guessed(lib, old, split) if split else []
    return _finish_plan(lib, path, old, files, rows + _plan_as_named(rest, old, lib))


def _plan_guessed(lib: Library, old: dict[str, dict[str, str]], files: list[Path]) -> list[dict[str, str]]:
    """New rows with composer and title read from each file's name and folder (and a MusicXML's own title)."""
    prefixes, _ = _library_prefixes(lib)
    # composers the library already has, by the composer column of catalog.csv (piece ids alone are not enough:
    # some begin with a title word, like "can-can_")
    filed = _catalog_surnames(lib)
    from_lib = filed | set(prefixes)
    known = COMPOSERS | {k for k in from_lib if len(k) >= 4 and k not in _NOT_SURNAMES and k not in GIVEN
                         and k not in _NOT_NAMES and k not in _IGNORED}
    names = {p: parse(_naming_parts(p.relative_to(lib.root).parts), p.stem, known) for p in files}
    # a MusicXML file's own title (and composer) names it and the PDF beside it with the same name, so the two still
    # share a piece_id. Read for new files only.
    inside: dict[tuple[Path, str], tuple[str, str]] = {}
    for p in files:
        rel = p.relative_to(lib.root).as_posix()
        if rel in old or p.suffix.lower() not in (".mxl", ".musicxml", ".xml"):
            continue
        key = (p.parent, p.stem.lower())
        if key in inside and inside[key][0]:
            continue
        t = embedded_title(p)
        if t:
            inside[key] = (t, embedded_composer(p, known))
    for p in files:
        got = inside.get((p.parent, p.stem.lower()))
        if not got or p.relative_to(lib.root).as_posix() in old:
            continue
        t, who = got
        nm = names[p]
        if who and nm.surname in _KINDS_WITHOUT_COMPOSER and _surname_of(who):
            nm.composer, nm.surname = who, _surname_of(who)
        elif nm.surname in _KINDS_WITHOUT_COMPOSER:  # the composer may be in the title: "Bach - Cello Suite No. 1"
            found = find_composer(t, known)
            if found:
                nm.surname, t = found
        # the title inside wins only when it says more than the file name, or the file name says next to nothing
        # ("Symphony No. 5" inside a file called "Symphony No. 5 4th Movement" would lose the movement)
        mine, theirs = set(_words(nm.title)), set(_words(t))
        if not mine or len([w for w in mine if not w.isdigit()]) < 2 or mine <= theirs:
            nm.title = t
            nm.from_inside = True
        elif theirs - mine:  # it knows something the file name doesn't: show it, to copy in if it's right
            nm.inside_title = t
    # a surname shared by composers with different first names (the Bachs, the Rombergs) gets their initials
    firsts: dict[str, set[str]] = {}
    for n in names.values():
        if n.first:
            firsts.setdefault(n.surname, set()).add(n.first)
    families = {s for s, f in firsts.items() if len(f) > 1}
    rows: list[dict[str, str]] = []
    stems = {(p.parent, p.stem.lower(), p.suffix.lower()) for p in files}
    for p in files:
        rel = p.relative_to(lib.root).as_posix()
        if rel in old:
            continue
        batch = batch_of(p.relative_to(lib.root).parts)
        nm = names[p]
        from_inside = ""
        if nm.surname in _KINDS_WITHOUT_COMPOSER and rel not in old:
            from_inside = embedded_composer(p, known)
            if from_inside and _surname_of(from_inside):
                nm.composer, nm.surname = from_inside, _surname_of(from_inside)
        if nm.first and f"{nm.surname}-{nm.first}" in prefixes:
            comp = f"{nm.surname}-{nm.first}"  # the library already has this composer with initials
        elif nm.surname in families and nm.first:
            comp = f"{nm.surname}-{nm.first}"
        else:
            comp = prefixes.get(nm.surname, nm.surname) if nm.surname not in _KINDS_WITHOUT_COMPOSER else nm.surname
        nm.title = tidy_title(nm.title, nm.surname if nm.surname not in _KINDS_WITHOUT_COMPOSER else "")
        if nm.composer:
            nm.composer = tidy_composer(nm.composer)
        elif nm.surname not in _KINDS_WITHOUT_COMPOSER:
            nm.composer = display_surname(nm.surname)
        pid = f"{comp}_{title_slug(nm.title)}"
        variant = nm.variant
        ext = p.suffix.lower()
        action, note = "move", ""
        copy = re.match(r"^(.*?)\s*\(\d\)$", p.stem)
        if copy and (p.parent, copy.group(1).lower(), ext) in stems:
            action, note = "check", f"second download of {copy.group(1)}{p.suffix}"
        elif re.fullmatch(r"(img|scan|image|doc)[\s_-]*\d+", p.stem, re.IGNORECASE):
            action, note = "check", "a scan without a name: open it and give it one"
        elif comp == "unknown":
            note = "no composer found: add one to piece_id and composer if it has one"
        elif from_inside:
            note = f"composer from inside the file: {from_inside}"
        if nm.from_inside:
            note = "; ".join(filter(None, [note, "title from inside the MusicXML"]))
        elif nm.inside_title:
            note = "; ".join(filter(None, [note, f"title inside the MusicXML: {nm.inside_title}"]))
        name = f"{pid}__{variant}{ext}"
        if action == "move" and (lib.pieces / pid / name).exists():  # only an exact clash: similar names are filed
            action = "check"
            note = "; ".join(filter(None, [f"pieces/{pid}/{name} already exists: change the piece_id to file it as a piece of its own", note]))
        rows.append({"batch": batch, "source": rel, "piece_id": pid, "variant": variant, "action": action,
                     "composer": nm.composer, "title": nm.title, "note": note, "added": _added(p)})
    return rows


def _finish_plan(lib: Library, path: Path, old: dict[str, dict[str, str]], files: list[Path],
                 new: list[dict[str, str]]) -> tuple[Path, int]:
    """Writes the plan: rows kept from the old plan, then the new rows with the same checks as a guessed plan (a
    second download, a scan without a name, two files with one name numbered, an exact clash in pieces/)."""
    rows: list[dict[str, str]] = []
    own = OnePerPiece(lib)
    for p in files:
        rel = p.relative_to(lib.root).as_posix()
        if rel in old:
            if not old[rel].get("added"):
                old[rel]["added"] = _added(p)
            rows.append(old[rel])
            own.keep(rel, old[rel]["piece_id"])
    stems = {(p.parent, p.stem.lower(), p.suffix.lower()) for p in files}
    for r in new:
        p = lib.root / r["source"]
        ext = p.suffix.lower()
        copy = re.match(r"^(.*?)\s*\(\d\)$", p.stem)
        if copy and (p.parent, copy.group(1).lower(), ext) in stems:
            r["action"], r["note"] = "check", f"second download of {copy.group(1)}{p.suffix}"
        elif re.fullmatch(r"(img|scan|image|doc)[\s_-]*\d+", p.stem, re.IGNORECASE):
            r["action"], r["note"] = "check", "a scan without a name: open it and give it one"
        name = f"{r['piece_id']}__{r['variant']}{ext}"
        if r["action"] == "move" and (lib.pieces / r["piece_id"] / name).exists():
            r["action"] = "check"
            r["note"] = "; ".join(filter(None, [f"pieces/{r['piece_id']}/{name} already exists: change the piece_id to file it as a piece of its own", r["note"]]))
        if r["action"] == "move" and ext in KINDS:
            _give_own_piece(own, r)
        rows.append(r)
    rows.sort(key=lambda r: (r["batch"], r["source"]))
    write_csv(path, PLAN_COLUMNS, rows)
    return path, len(rows)


def _give_own_piece(own: OnePerPiece, r: dict[str, str]) -> bool:
    """Moves a plan row to a piece of its own when its piece has a file of that kind already. True when it did."""
    pid = own.place(r["source"], r["piece_id"].strip(), r["variant"].strip())
    if pid == r["piece_id"].strip():
        return False
    part = f"{r['variant']} part"
    if r["variant"] in PART_NAMES and r.get("title") and part not in r["title"].lower():
        r["title"] = f"{r['title']}, {part}"
    r["note"] = "; ".join(filter(None, [r.get("note", ""), f"{r['piece_id'].strip()} has its {own._kind(r['source'])} already: a piece of its own"]))
    r["piece_id"] = pid
    return True


def batch_of(parts: tuple[str, ...]) -> str:
    """The batch a file is filed with: its top folder, or for inbox/ the folder inside it (one split PDF)."""
    if len(parts) > 2 and parts[0] == INBOX:
        return f"{INBOX}/{parts[1]}"
    return parts[0] if len(parts) > 1 else "(top folder)"


def _naming_parts(parts: tuple[str, ...]) -> tuple[str, ...]:
    """The folders that can name a file's composer: inbox/ itself says nothing about it."""
    return parts[1:] if len(parts) > 1 and parts[0] == INBOX else parts


def unplanned_inbox(lib: Library) -> bool:
    """True when inbox/ holds a score file that organize-plan.csv doesn't list yet (new downloads, pieces the app's
    splitter just saved), so the watcher can look for new files without being asked."""
    inbox = lib.root / INBOX
    found = [p for p in inbox.rglob("*") if p.is_file() and p.suffix.lower() in SCORE_EXT] if inbox.is_dir() else []
    if not found:
        return False
    known = {r["source"] for r in read_csv(lib.root / PLAN)}
    # organize-log.csv doesn't count: a file still in inbox/ wasn't filed, even if one with the same path was before
    # (the same download dropped in again, or a folder of downloads made again with the same name)
    return any(p.relative_to(lib.root).as_posix() not in known for p in found)


def batches(lib: Library) -> dict[str, tuple[int, int]]:
    """Batch -> (files still to move, files moved)."""
    moved = {r["source"] for r in read_csv(lib.root / LOG) if r.get("moved") == "yes"}
    out: dict[str, tuple[int, int]] = {}
    for r in read_csv(lib.root / PLAN):
        if r["action"].strip().lower() != "move":
            continue
        todo, done = out.get(r["batch"], (0, 0))
        out[r["batch"]] = (todo, done + 1) if r["source"] in moved else (todo + 1, done)
    return out


def apply(lib: Library, batch: str, rebuild: bool = True, only: set[str] | None = None) -> tuple[list[str], list[str]]:
    """Moves one batch, or only the rows of it in `only` (by source: the files ticked in the app). Returns (moved,
    problems). Checks every row first, so a bad id moves nothing."""
    rows = [r for r in read_csv(lib.root / PLAN) if r["batch"] == batch and r["action"].strip().lower() == "move"
            and (only is None or r["source"] in only)]
    if not rows:
        raise ValueError(f"no files to move in batch '{batch}'{' among those ticked' if only is not None else ''} (see {PLAN})")
    done = {r["source"] for r in read_csv(lib.root / LOG) if r.get("moved") == "yes"}
    problems, todo = [], []
    seen: set[Path] = set()
    for r in rows:
        src = lib.root / r["source"]
        if r["source"] in done and not src.is_file():  # filed already; one still there was put back in later
            continue
        pid, var = r["piece_id"].strip(), r["variant"].strip()
        dest = lib.pieces / pid / f"{pid}__{var}{src.suffix.lower()}"
        if not ID_RE.match(pid):
            problems.append(f"{r['source']}: piece_id '{pid}' should be composer_title (lowercase, hyphens)")
        elif not VARIANT_RE.match(var):
            problems.append(f"{r['source']}: variant '{var}' should be lowercase words joined by hyphens")
        elif not src.is_file():
            problems.append(f"{r['source']}: not found")
        elif dest.exists() or dest in seen:
            problems.append(f"{r['source']}: {dest.relative_to(lib.root).as_posix()} would be taken twice")
        elif (kind := KINDS.get(dest.suffix)) and (scores_in(dest.parent).get(kind)
                                                  or any(d.parent == dest.parent and KINDS.get(d.suffix) == kind for d in seen)):
            problems.append(f"{r['source']}: {pid} has a {kind} already, and a piece holds one PDF and one MusicXML: "
                            "give this one its own piece_id")
        else:
            seen.add(dest)
            todo.append((r, src, dest))
    if problems:
        return [], problems
    log_new = not (lib.root / LOG).is_file()
    cat_rows = []
    moved = []
    today = datetime.date.today().isoformat()
    for r, src, dest in todo:
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), dest)
        entries = [{"batch": batch, "source": r["source"], "dest": dest.relative_to(lib.root).as_posix(), "moved": "yes"}]
        report = src.with_name(f"{src.stem}.quality.json")  # Lento_ConvertPDF's quality report travels with its file
        if report.is_file() and not dest.with_name(f"{dest.stem}.quality.json").exists():
            shutil.move(str(report), dest.with_name(f"{dest.stem}.quality.json"))
            entries.append({"batch": batch, "source": report.relative_to(lib.root).as_posix(),
                        "dest": dest.with_name(f"{dest.stem}.quality.json").relative_to(lib.root).as_posix(), "moved": "yes"})
        moved.append(dest.relative_to(lib.root).as_posix())
        if r["source"].startswith(f"{INBOX}/"):  # a collection made after splitting holds it as inbox:<path>
            lib.link_waiting(f"inbox:{r['source']}", r["piece_id"].strip())
        if dest.suffix == ".pdf":
            row = {c: "" for c in COLUMNS}
            row.update(piece_id=r["piece_id"].strip(), file=dest.name, variant=r["variant"].strip(), composer=r.get("composer", ""),
                       title=r.get("title", ""), source=r["source"], added=today)
            # no page count: reading every PDF would download the whole library from Drive
            cat_rows.append(row)
        with (lib.root / LOG).open("a", newline="", encoding="utf-8-sig" if log_new else "utf-8") as f:
            w = csv.DictWriter(f, fieldnames=LOG_COLUMNS)  # after every move, so a crash leaves an exact record
            if log_new:
                w.writeheader()
                log_new = False
            w.writerows(entries)
    for folder in sorted({src.parent for _, src, _ in todo}, key=lambda d: -len(d.parts)):
        # emptied folders go (undo remakes them), but inbox/ itself stays: it is where new downloads are dropped
        while folder not in (lib.root, lib.root / INBOX) and folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()
            folder = folder.parent
    lib.append_catalog(cat_rows)
    for r, _, _ in todo:  # a cello and a piano part are two pieces, kept together in one work (Daniel, 2026-12-24)
        pid, tail = r["piece_id"].strip(), f"-{r['variant'].strip()}-part"
        if pid.endswith(tail) and (lib.pieces / pid[: -len(tail)]).is_dir():
            from lento_library import one_each

            one_each.keep_together(lib, pid[: -len(tail)], [pid], r.get("title", "").removesuffix(tail.replace("-", " ").strip()).rstrip(" ,"))
    if rebuild:
        lib.write_index()
    return moved, []


def undo(lib: Library, batch: str) -> list[str]:
    """Moves a batch's files back and drops their catalog rows. Returns what was put back."""
    log = read_csv(lib.root / LOG)
    back, names = [], set()
    for r in log:
        if r["batch"] != batch or r.get("moved") != "yes":
            continue
        dest, src = lib.root / r["dest"], lib.root / r["source"]
        if dest.is_file() and not src.exists():
            src.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(dest), src)
            r["moved"] = "undone"
            back.append(r["source"])
            names.add(dest.name)
            if dest.parent.is_dir() and not any(dest.parent.iterdir()):
                dest.parent.rmdir()
            gone = not dest.parent.is_dir() or not any(f.suffix.lower() in SCORE_EXT for f in dest.parent.iterdir())
            if r["source"].startswith(f"{INBOX}/") and gone:  # the piece is gone again: "Not filed yet" in its collection
                lib.swap_in_lists(dest.parent.name, f"inbox:{r['source']}")
    write_csv(lib.root / LOG, LOG_COLUMNS, log)
    if names and lib.catalog_path.is_file():
        rows = [r for r in lib.catalog() if r["file"] not in names]
        lib.write_catalog(rows)
    if (lib.root / INDEX_NAME).exists() or lib.index_path().exists() or back:
        lib.write_index()
    return back


# ---- requests from the app ----
# The app can't change organize-plan.csv (Drive lets it change only files it made), so it leaves
# requests/organize__<id>.json: edits to plan rows, then one step. The watcher does it and answers in
# requests/_organize.json, which the app reads.
ORG_PREFIX = "organize__"
ORG_RESULT = "_organize.json"
EDITABLE = ("piece_id", "variant", "action", "composer", "title")
ACTIONS = {"move", "check", "skip"}
STEPS = {"save", "plan", "apply", "undo"}


def _added(p: Path) -> str:
    """When a new file arrived (its modified time, which a download sets), UTC, for the app's "Newest added" sort."""
    try:
        t = p.stat().st_mtime
    except OSError:
        return ""
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def edit_plan(lib: Library, edits: dict) -> tuple[int, list[str]]:
    """Writes the app's edits ({source: {field: value}}) into organize-plan.csv. Returns (rows changed, problems):
    a row that is gone (filed or deleted since) or a value that can't be right is left as it was and reported."""
    path = lib.root / PLAN
    rows = read_csv(path)
    by_source = {r["source"]: r for r in rows}
    changed, problems = 0, []
    for source, fields in (edits or {}).items():
        r = by_source.get(source)
        if r is None:
            problems.append(f"{source}: no longer in the plan")
            continue
        if not isinstance(fields, dict):
            continue
        new = {k: str(v).strip() for k, v in fields.items() if k in EDITABLE and v is not None}
        if "action" in new:
            new["action"] = new["action"].lower()
            if new["action"] not in ACTIONS:
                problems.append(f"{source}: action '{new['action']}' should be move, check or skip")
                continue
        if "piece_id" in new and not ID_RE.match(new["piece_id"]):
            problems.append(f"{source}: piece_id '{new['piece_id']}' should be composer_title (lowercase, hyphens)")
            continue
        if "variant" in new and not VARIANT_RE.match(new["variant"]):
            problems.append(f"{source}: variant '{new['variant']}' should be lowercase words joined by hyphens")
            continue
        if any(r.get(k, "") != v for k, v in new.items()):
            r.update(new)
            changed += 1
    if changed:
        write_csv(path, PLAN_COLUMNS, rows)
        from lento_library import lookup

        lookup.mark_done(lib, [s for s in (edits or {}) if s in by_source])
    return changed, problems


def filed_batches(lib: Library) -> list[dict]:
    """The batches that can be put back with undo: how many files each moved."""
    counts: dict[str, int] = {}
    for r in read_csv(lib.root / LOG):
        if r.get("moved") == "yes" and not r["source"].endswith(".quality.json"):
            counts[r["batch"]] = counts.get(r["batch"], 0) + 1
    return [{"batch": b, "files": n} for b, n in sorted(counts.items())]


def organize_requests(lib: Library) -> list[Path]:
    d = lib.root / REQUESTS
    return sorted(d.glob(f"{ORG_PREFIX}*.json")) if d.is_dir() else []


RECENT_ANSWERS = 20


def write_result(lib: Library, last: dict | None) -> None:
    path = lib.root / REQUESTS / ORG_RESULT
    data: dict = {"format": "lento-organize", "version": 1}
    try:
        data.update(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    if last is not None:
        data["last"] = last
        # the last few answers by id: two requests can be answered between two looks from a phone, and an app waiting
        # for the first must still find its answer
        recent = [r for r in data.get("recent", []) if isinstance(r, dict) and r.get("id") != last.get("id")]
        brief = {k: last[k] for k in ("id", "step", "batch", "ok", "message", "moved", "at") if k in last}
        data["recent"] = (recent + [brief])[-RECENT_ANSWERS:]
    data["at"] = _now()
    data["filed"] = filed_batches(lib)
    path.parent.mkdir(exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    tmp.replace(path)


def handle_request(lib: Library, req: dict) -> dict:
    """Does one request from the app: its edits, then its step. Returns what to tell the app."""
    step = str(req.get("step") or "save")
    batch = str(req.get("batch") or "")
    out: dict = {"id": str(req.get("id") or ""), "step": step, "batch": batch, "ok": True, "problems": [], "at": _now()}
    if step not in STEPS:
        return {**out, "ok": False, "message": f"unknown step '{step}'"}
    changed, problems = edit_plan(lib, req.get("edits") or {})
    out["changed"] = changed
    out["problems"] = problems
    msg = f"saved {changed} change{'s' if changed != 1 else ''}" if changed or step == "save" else ""
    if step == "plan":
        _, n = plan(lib, fresh=bool(req.get("fresh")))
        msg = (msg + "; " if msg else "") + (f"made a new plan: {n} files" if req.get("fresh") else f"looked for new files: {n} in the plan")
    elif step == "apply":
        if not batch:
            return {**out, "ok": False, "message": "no batch named"}
        try:
            sources = req.get("sources")
            only = {str(x) for x in sources} if isinstance(sources, list) and sources else None
            moved, bad = apply(lib, batch, only=only)
        except ValueError as e:
            return {**out, "ok": False, "message": str(e)}
        if bad:
            return {**out, "ok": False, "problems": problems + bad, "message": f"nothing was moved: {len(bad)} row(s) need fixing"}
        plan(lib)  # filed rows drop out of the plan; new files in the meantime are added
        out["moved"] = len(moved)
        msg = (msg + "; " if msg else "") + f"filed {len(moved)} file{'s' if len(moved) != 1 else ''}"
    elif step == "undo":
        if not batch:
            return {**out, "ok": False, "message": "no batch named"}
        back = undo(lib, batch)
        plan(lib)  # the files put back are planned again
        out["moved"] = len(back)
        msg = f"put back {len(back)} file{'s' if len(back) != 1 else ''}"
    out["message"] = msg
    if problems and step == "save":
        out["ok"] = False
    return out


def handle_requests(lib: Library) -> list[dict]:
    """Does every organize request from the app, oldest first, deleting each once done. Returns the results."""
    results = []
    for path in organize_requests(lib):
        try:
            if path.stat().st_size == 0:
                continue  # Drive still downloading it
            req = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue  # half-written: next look
        try:
            res = handle_request(lib, req if isinstance(req, dict) else {})
        except Exception as e:  # a request must never stop the watcher
            res = {"id": str(req.get("id") or "") if isinstance(req, dict) else "", "ok": False, "at": _now(),
                   "step": str(req.get("step") or "") if isinstance(req, dict) else "", "message": f"failed: {e}", "problems": []}
        try:
            path.unlink()
        except OSError:
            pass
        write_result(lib, res)
        results.append(res)
    return results


def read_csv(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        return []
    with path.open(newline="", encoding="utf-8-sig") as f:
        return [{k: (v or "") for k, v in r.items() if k} for r in csv.DictReader(f)]


def write_csv(path: Path, columns: list[str], rows: list[dict[str, str]]) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", newline="", encoding="utf-8-sig") as f:  # BOM so Excel reads accents right
        w = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    tmp.replace(path)


SETTLE_S = 60.0  # a file in inbox/ untouched this long is whole (Google Drive for Desktop may still be writing it)


def is_inbox(batch: str) -> bool:
    """Batches filed by themselves: inbox/ and each folder in it (a split saved there, a folder of downloads)."""
    return batch == INBOX or batch.startswith(f"{INBOX}/")


def _resolve(lib: Library, rows: list[dict[str, str]]) -> list[str]:
    """Makes every inbox row fileable without anyone looking at it: a "check" row (a second download, an exact
    name clash, a scan with no name) becomes "move", as a piece of its own if its piece has one. Returns a line
    for each row changed, for the watcher's log."""
    own = OnePerPiece(lib)
    for r in rows:
        if r["action"].strip().lower() == "move" and not is_inbox(r["batch"]):
            own.keep(r["source"], r["piece_id"].strip())
    said = []
    for r in rows:
        if not is_inbox(r["batch"]) or r["action"].strip().lower() == "skip":
            continue
        was, why = r["action"].strip().lower(), r.get("note") or "that piece has one already"
        moved = _give_own_piece(own, r)
        if moved or was != "move":
            r["action"] = "move"
            r["note"] = "; ".join(filter(None, [r.get("note", ""), "filed automatically"]))
            said.append(f"{r['source']}: {why}: filed as pieces/{r['piece_id']}/{r['piece_id']}__{r['variant']}{Path(r['source']).suffix.lower()}")
    return said


def auto_file(lib: Library, settle_s: float = SETTLE_S, now: float | None = None) -> dict:
    """Files everything in inbox/ into pieces/ by itself, with the names the plan gives (no one checks them first):
    plans new files, resolves clashes, then moves each inbox batch. Files still arriving (modified in the last
    `settle_s` seconds) wait for the next look. library.json is not rebuilt here: the caller writes it once.
    Returns {"moved": [dest...], "notes": [line...], "problems": [line...]}."""
    import time as _time

    out: dict = {"moved": [], "notes": [], "problems": []}
    if not (lib.root / INBOX).is_dir():
        return out
    if unplanned_inbox(lib):
        plan(lib)
    path = lib.root / PLAN
    rows = read_csv(path)
    done = {r["source"] for r in read_csv(lib.root / LOG) if r.get("moved") == "yes"}
    notes = _resolve(lib, rows)
    if notes:
        write_csv(path, PLAN_COLUMNS, rows)
        out["notes"] += notes
    t = _time.time() if now is None else now
    ready: dict[str, set[str]] = {}
    for r in rows:
        if not is_inbox(r["batch"]) or r["action"].strip().lower() != "move":
            continue
        src = lib.root / r["source"]
        if r["source"] in done and not src.is_file():  # a file filed before and dropped in again is filed again
            continue
        try:
            if t - src.stat().st_mtime < settle_s:
                continue
        except OSError:
            continue  # gone (moved or deleted by hand): the next plan drops it
        ready.setdefault(r["batch"], set()).add(r["source"])
    for batch, only in sorted(ready.items()):
        try:
            moved, bad = apply(lib, batch, rebuild=False, only=only)
        except ValueError as e:
            out["problems"].append(str(e))
            continue
        out["moved"] += moved
        out["problems"] += bad
    if out["moved"]:
        plan(lib)  # filed rows drop out of the plan
    return out
