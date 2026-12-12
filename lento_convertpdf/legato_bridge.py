"""Runs inside Legato's environment:  python legato_bridge.py SOURCE OUT.musicxml --model M --device D

LEGATO (https://github.com/guang-yng/legato, models at huggingface.co/guang-yang) reads a score image and
writes ABC notation. This script renders a PDF, runs the model, and turns the ABC into MusicXML with the
abc2xml.py that ships in the Legato repository (its utils/ folder).

Legato-2 (guang-yang/legato-2) finds the systems with its own YOLO detector and reads them one at a time, each with
the ABC so far as context. Its pipeline (legato.pipeline.Legato2, in the Legato code since December 2026) is used
when the installed code has it, with the model kept as plain files in models/legato-2 beside the repository.
Otherwise the original model (LegatoModel, guang-yang/legato) reads each page on its own and the pages are joined.

Progress lines start with LENTO_; the last line is LENTO_DONE or an error.
"""

import argparse
import os
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp")

# This folder's file names (models.py, quality.py, ...) must not hide the modules Legato imports.
_HERE = str(Path(__file__).resolve().parent)
sys.path[:] = [p for p in sys.path if p and Path(p).resolve() != Path(_HERE)]


def log(text: str) -> None:
    print(text, flush=True)


def legato_root(given: Path | None) -> Path:
    """The Legato repository: where its legato/ package and utils/abc2xml.py live. The repository is not an
    installable package, so its folder goes on the path."""
    if given:
        sys.path.insert(0, str(given))
    import legato

    # legato/ has no __init__.py (a namespace package), so legato.__file__ is None: use the folder it was found in
    return Path(next(iter(legato.__path__))).resolve().parent


def render(source: Path, work: Path, dpi: int) -> list[Path]:
    """One PNG per page (an image input is used as it is)."""
    if source.suffix.lower() in IMAGE_SUFFIXES:
        return [source]
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(str(source))
    pages = []
    for i in range(len(doc)):
        image = doc[i].render(scale=dpi / 72).to_pil().convert("RGB")
        path = work / f"page_{i + 1}.png"
        image.save(path)
        pages.append(path)
    doc.close()
    return pages


def stack(pages: list[Path], work: Path) -> Path:
    """The pages one under another, as Legato-2 reads a PDF."""
    if len(pages) == 1:
        return pages[0]
    from PIL import Image

    images = [Image.open(p).convert("RGB") for p in pages]
    width = max(im.width for im in images)
    tall = Image.new("RGB", (width, sum(im.height for im in images)), "white")
    y = 0
    for im in images:
        tall.paste(im, (0, y))
        y += im.height
    path = work / "score_tall.png"
    tall.save(path)
    return path


LEGATO2_NAMES = ("guang-yang/legato-2", "guangyangmusic/legato-2")


def model_folder(model: str, root: Path) -> Path | None:
    """Legato-2 as a plain folder of files. A folder given as --model is used as it is. The Hugging Face name is
    downloaded once into models/legato-2 beside the Legato repository, as plain files: the usual Hugging Face cache
    links files together, which Windows refuses without Developer Mode (WinError 1314)."""
    given = Path(model)
    if given.is_dir():
        return given
    if model.rstrip("/") not in LEGATO2_NAMES:
        return None
    folder = root.parent / "models" / "legato-2"
    if (folder / "model.safetensors").is_file() and (folder / "segmenter.pt").is_file():
        return folder
    from huggingface_hub import snapshot_download

    log("LENTO_NOTE downloading Legato-2 (about 2 GB, once) into " + str(folder))
    snapshot_download(repo_id=LEGATO2_NAMES[0], local_dir=str(folder))
    return folder


def _load_without_meta() -> None:
    """LegatoModel.from_pretrained always fetches its vision encoder from meta-llama/Llama-3.2-11B-Vision, a
    separate gated download, although Legato-2's own model.safetensors already holds that encoder. Load the whole
    model from the folder instead (every weight is there: 0 missing, 0 unexpected)."""
    from transformers import MllamaForConditionalGeneration

    from legato.models import LegatoModel
    from legato.models.configuration_legato import LegatoConfig  # type: ignore[import-not-found]

    def from_pretrained(cls, path, *args, **kwargs):  # noqa: ARG001
        kwargs.pop("load_pretrained_encoder", None)
        return MllamaForConditionalGeneration.from_pretrained(path, config=LegatoConfig.from_pretrained(path), **kwargs)

    LegatoModel.from_pretrained = classmethod(from_pretrained)


CONTEXT_TOKENS = 1024  # how much of the music so far each system is read with
SYSTEM_TOKENS = 1024  # the most a system may write: a page of junk (a bad photo) otherwise runs for minutes


def read_legato2(pages: list[Path], work: Path, folder: Path, device: str, whole: bool) -> list[str]:
    """Legato-2's own pipeline: its detector finds the systems on each page, and each system is read with the ABC
    so far as context, across pages too, so page 2 keeps page 1's key, metre and voices. Pages are detected one at
    a time: the detector shrinks its image to 640 pixels, which loses the systems of a long score stacked into one
    image (--whole does that anyway, as the authors do)."""
    _load_without_meta()
    import torch
    from PIL import Image
    from transformers import GenerationConfig

    from legato.pipeline import Legato2  # type: ignore[import-not-found]

    omr = Legato2.from_pretrained(str(folder), device=device, fp16=device.startswith("cuda"))
    # the system detector runs on the CPU (about 0.3 s a page): torchvision is often a CPU-only build, whose NMS step
    # fails on CUDA ("Could not run 'torchvision::nms' ... from the 'CUDA' backend"); the transcriber stays on the GPU
    detect = omr.segmenter
    omr.segmenter = lambda *a, **k: detect(*a, **{**k, "device": "cpu"})

    systems: list[tuple[int, str]] = []  # (page number, system image)
    sources = [stack(pages, work)] if whole else pages
    for n, page in enumerate(sources, start=1):
        out = work / f"systems_{n}"
        out.mkdir(exist_ok=True)
        systems += [(n, path) for path in omr.segment(str(page), str(out))]
    log(f"LENTO_NOTE {len(systems)} systems on {len(sources)} page(s)")

    tokenizer = omr.processor.tokenizer
    try:
        from utils.merge_abc import merge_abc, merge_abc_by_voice  # type: ignore[import-not-found]
    except ImportError:
        merge_abc = merge_abc_by_voice = None

    def generate(path: str, prefix: str, beams: int) -> str:
        ids = tokenizer(prefix, add_special_tokens=False)["input_ids"]
        if len(ids) > CONTEXT_TOKENS:
            prefix = tokenizer.decode(ids[-CONTEXT_TOKENS:])
        config = GenerationConfig(max_new_tokens=SYSTEM_TOKENS, num_beams=beams, repetition_penalty=omr.repetition_penalty)
        with Image.open(path) as img:
            inputs = omr.processor(images=[img], prefixes=[prefix], return_tensors="pt", padding=True, truncation=True)
        inputs.pop("token_type_ids", None)
        inputs = {k: v.to(device) for k, v in inputs.items()}
        with torch.no_grad():
            out = omr.model.generate(**inputs, generation_config=config, use_model_defaults=False)
        return tokenizer.decode(out[0][len(inputs["input_ids"][0]):], skip_special_tokens=True)

    def fits(kept: list[str], text: str) -> bool:
        if not text.strip() or text.count('"') % 2:
            return False  # an annotation that never closes: the model lost its way (often at a rehearsal letter)
        if merge_abc_by_voice is None:
            return True
        try:
            merge_abc_by_voice(kept + [text])
            return True
        except Exception:
            return False

    kept: list[str] = []
    shown = 0
    for k, (n, path) in enumerate(systems, start=1):
        if n != shown:
            log(f"LENTO_PAGE {n}/{len(sources)}")
            shown = n
        prefix = "".join(kept)
        text = generate(path, prefix, omr.beam_size)
        if not fits(kept, text):
            retry = generate(path, prefix, RETRY_BEAMS)
            if fits(kept, retry):
                log(f"LENTO_NOTE system {k} read again with {RETRY_BEAMS} beams")
                text = retry
            else:
                # keep the bars before the point where it went wrong, if they make sense on their own
                cut = salvage(text)
                if cut and fits(kept, cut):
                    log(f"LENTO_NOTE system {k} only partly read")
                    text = cut
                else:
                    log(f"LENTO_NOTE system {k} could not be read and is left out")
                    continue
        kept.append(text)
        try:
            live_bars([merge_abc(kept)] if merge_abc is not None else ["".join(kept)])
        except Exception:
            pass
    if not kept:
        raise RuntimeError("Legato-2 could not read any system")
    if merge_abc is not None:
        try:
            return [merge_abc(kept)]
        except Exception as exc:
            log(f"LENTO_NOTE systems joined as they are: {exc}")
    return ["".join(kept)]


RETRY_BEAMS = 4
LIVE_EVERY = 5.0  # seconds between live writes: the app looks every 15 s, and abc2xml takes a moment
_live = {"at": 0.0, "root": None}


def live_bars(abcs: list[str], joined: bool = True) -> None:
    """The reading so far, as MusicXML, for the app's Watch live (lento_library/live.py): only when the watcher
    asked for it (LENTO_LIVE_XML), at most every LIVE_EVERY seconds, and never worth failing a conversion over."""
    import os
    import time

    dest = os.environ.get("LENTO_LIVE_XML")
    if not dest or not abcs or time.monotonic() - _live["at"] < LIVE_EVERY:
        return
    _live["at"] = time.monotonic()
    try:
        scores = [to_musicxml(a, _live["root"]) for a in abcs]
        out = Path(dest)
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp")
        tmp.write_bytes(ET.tostring(join(scores), encoding="utf-8", xml_declaration=True))
        tmp.replace(out)
    except Exception:
        pass


def salvage(text: str) -> str:
    """A system's ABC up to its last bar line before an annotation that never closes ("" if nothing is left)."""
    if text.count('"') % 2:
        text = text[: text.rfind('"')]
    end = text.rfind("|")
    if end <= 0:
        return ""
    return text[: end + 1] + "\n"


def read_legato1(pages: list[Path], model: str, device: str, beams: int) -> list[str]:
    import torch
    from PIL import Image
    from transformers import AutoProcessor, GenerationConfig

    from legato.models import LegatoModel

    net = LegatoModel.from_pretrained(model).to(device=device)
    if device.startswith("cuda"):
        net = net.half()
    processor = AutoProcessor.from_pretrained(model)
    config = GenerationConfig(max_length=2048, num_beams=beams, repetition_penalty=1.1)
    abcs = []
    for i, page in enumerate(pages, start=1):
        log(f"LENTO_PAGE {i}/{len(pages)}")
        inputs = processor(images=[Image.open(page).convert("RGB")], truncation=True, return_tensors="pt")
        inputs = {k: v.to(device) for k, v in inputs.items()}
        with torch.no_grad():
            out = net.generate(**inputs, generation_config=config, use_model_defaults=False)
        abcs.append(processor.batch_decode(out.tolist(), skip_special_tokens=True)[0])
        live_bars(abcs, joined=True)
    return abcs


def to_musicxml(abc: str, root: Path) -> ET.Element:
    """ABC -> MusicXML with Legato's own clean-up and its copy of abc2xml."""
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    try:
        from utils.convert import cleanup_abc  # type: ignore[import-not-found]

        abc = cleanup_abc(abc)
    except Exception as exc:  # the clean-up is a nicety; abc2xml copes with most raw output
        log(f"LENTO_NOTE ABC clean-up skipped: {exc}")
    res = subprocess.run(
        [sys.executable, "-X", "utf8", str(root / "utils" / "abc2xml.py"), "-"],
        input=abc.encode("utf-8"),
        capture_output=True,
        check=False,
    )
    text = res.stdout.decode("utf-8", "replace").strip()
    if res.returncode != 0 or not text:
        raise RuntimeError(f"abc2xml could not convert Legato's ABC: {res.stderr.decode('utf-8', 'replace').strip()[-300:]}")
    return ET.fromstring(text)


def join(scores: list[ET.Element]) -> ET.Element:
    """Append the measures of later pages to the first page's parts, by position, renumbering them."""
    first = scores[0]
    parts = first.findall("part")
    count = max((len(p.findall("measure")) for p in parts), default=0)
    for later in scores[1:]:
        added = 0
        for k, part in enumerate(later.findall("part")):
            if k >= len(parts):
                break
            measures = part.findall("measure")
            for n, measure in enumerate(measures, start=1):
                measure.set("number", str(count + n))
                parts[k].append(measure)
            added = max(added, len(measures))
        count += added
    return first


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--model", default="guang-yang/legato-2", help="a Hugging Face name or a folder")
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--dpi", type=int, default=200)
    parser.add_argument("--beams", type=int, default=1)
    parser.add_argument("--whole", action="store_true", help="Legato-2: read all pages as one tall image")
    parser.add_argument("--abc", type=Path, help="also save the raw ABC here")
    parser.add_argument("--root", type=Path, help="the Legato repository (default: wherever legato imports from)")
    args = parser.parse_args()

    root = legato_root(args.root)
    _live["root"] = root
    with tempfile.TemporaryDirectory(prefix="legato_pages_") as tmp:
        work = Path(tmp)
        pages = render(args.source, work, args.dpi)
        if not pages:
            raise RuntimeError("the PDF has no pages")
        try:
            import legato.pipeline  # noqa: F401  # type: ignore[import-not-found]

            has_pipeline = True
        except ImportError:
            has_pipeline = False
        folder = model_folder(args.model, root) if has_pipeline else None
        if folder is not None:
            log(f"LENTO_READER legato2-pipeline {folder}")
            abcs = read_legato2(pages, work, folder, args.device, args.whole)
        else:
            model = args.model
            if model.rstrip("/") in LEGATO2_NAMES:
                # Legato-2 needs its pipeline (system detector + context); without it, read with the first model
                model = "guang-yang/legato"
                log("LENTO_NOTE this Legato code has no Legato-2 pipeline (git pull in the legato folder); "
                    "reading with guang-yang/legato instead")
            log(f"LENTO_READER legato-model-per-page {model}")
            abcs = read_legato1(pages, model, args.device, args.beams)

    if args.abc:
        args.abc.write_text("\n\n%% next page\n\n".join(abcs), encoding="utf-8")
    score = join([to_musicxml(abc, root) for abc in abcs])
    args.output.write_bytes(ET.tostring(score, encoding="utf-8", xml_declaration=True))
    log("LENTO_DONE")
    return 0


if __name__ == "__main__":
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    try:
        sys.exit(main())
    except Exception as exc:
        log(f"LENTO_ERROR {type(exc).__name__}: {exc}")
        sys.exit(1)
