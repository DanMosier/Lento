"""Runs inside homr's environment:  python homr_bridge.py trace.json <homr arguments>

Starts homr's own main() and, on the side, records what homr knows but does not report: how sure the decoder
was of each symbol, and whether the layout of a page was lost. As long as every system has the same instruments it
only observes, and the score homr writes is unchanged. Where instruments come and go, homr would mix them up; the
score is then read one system at a time instead (system_reader.py), if it has labels to tell them apart.
If homr's internals move in an update, the trace holds an error and homr still runs.
"""

import importlib.util
import json
import os
import sys
from pathlib import Path

trace_path = Path(sys.argv[1])
sys.argv = ["homr", *sys.argv[2:]]
trace: dict = {"pages": []}

import homr.main as homr_main  # noqa: E402


class LayoutChanged(BaseException):
    """Ends homr's own run. Not an Exception, so that homr does not report it as a failure."""


class PianoUnclear(BaseException):
    """Ends a run that reads the piano alone (piano_only.py): on some page it isn't plain which staves are the piano's."""


def load(name: str):
    """Import a file from this folder. The folder is not on the path: its names could hide homr's modules."""
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def observe() -> None:
    import numpy as np
    from homr import pdf_utils, staff_parsing
    from homr.autocrop import autocrop_with_offset
    from homr.model import MultiStaff
    from homr.system_repair import _layout
    from homr.transformer.decoder_inference import ScoreDecoder

    def top_probability(logits) -> float:
        z = logits[0, -1].astype(np.float64)
        z = np.exp(z - z.max())
        return float(z.max() / z.sum())

    class Recorder:
        """Stands in for the decoder's session and looks at each step's output."""

        def __init__(self, net, binding) -> None:
            self.net, self.binding = net, binding
            self.steps: list[list[float]] = []

        def run_with_iobinding(self, iobinding) -> None:
            self.net.run_with_iobinding(iobinding=iobinding)
            try:
                outputs = self.binding.get_outputs()
                self.steps.append([top_probability(outputs[i].numpy()) for i in (0, 1, 2)])  # rhythm, pitch, accidental
            except Exception as exc:
                trace["error"] = repr(exc)

    generate = ScoreDecoder.generate
    parse_staffs = homr_main.parse_staffs
    process_image = homr_main.process_image
    assign_parts = staff_parsing._assign_parts
    run_homr = homr_main.run_homr
    crops: list[tuple[int, int, int, int]] = []
    watch: dict = {"on": True, "layout": None}

    def traced_generate(self, *args, **kwargs):
        net, recorder = self.net, Recorder(self.net, self.io_binding)
        self.net = recorder
        try:
            symbols = generate(self, *args, **kwargs)
        finally:
            self.net = net
        read = [
            round(min(step) if symbol.rhythm.startswith("note") else step[0], 3)
            for symbol, step in zip(symbols, recorder.steps)
        ]
        if trace["pages"]:
            trace["pages"][-1]["reads"].append(read)
        return symbols

    def traced_process_image(*args, **kwargs):
        trace["pages"].append({"page": len(trace["pages"]) + 1, "reads": [], "systems": [], "flattened": False})
        return process_image(*args, **kwargs)

    def flattened(staffs) -> bool:
        return len({len(system.staffs) for system in staffs}) > 1 and assign_parts(staffs) is None

    def recorded_autocrop(image):
        result, (x, y) = autocrop_with_offset(image)
        crops.append((int(x), int(y), image.shape[1], image.shape[0]))
        return result

    def traced_run_homr(images, config, xml_generator_args) -> None:
        watch["images"] = list(images)
        try:
            run_homr(images, config, xml_generator_args)
            return
        except LayoutChanged as change:
            trace["layout_changed"] = str(change)
            trace["pages"] = []
            trace.pop("pair_labels", None)  # read system by system now, where labels already part the staves
            watch["on"] = False
        out = str(Path(images[0]).with_suffix(".musicxml"))
        try:
            for name in ("instruments", "system_merge"):
                load(name)
            done = load("system_reader").read(images, sys.argv[-1], crops, config, xml_generator_args, trace, out)
        except Exception as exc:
            print(f"Reading system by system failed: {exc!r}", file=sys.stderr)
            raise
        if not done:
            trace["pages"] = []
            if os.environ.get("LENTO_PART_APART") and read_piano_only(images, config, xml_generator_args):
                return
            run_homr(images, config, xml_generator_args)  # no labels to go by: homr's own reading, flagged

    def read_piano_only(images, config, xml_generator_args) -> bool:
        """The solo line is read from its own part: without it, every line of music has the same staves."""
        repair, pick = homr_main.repair_systems, load("piano_only").pianos

        def only_pianos(debug, staffs):
            found = pick(repair(debug, staffs))
            if found is None:
                raise PianoUnclear
            return [MultiStaff([staff], []) for staff in found]

        homr_main.repair_systems = only_pianos
        try:
            run_homr(images, config, xml_generator_args)
        except PianoUnclear:
            trace["pages"] = []
            return False
        finally:
            homr_main.repair_systems = repair
        trace.pop("layout_changed", None)
        trace["piano_only"] = True
        return True

    def traced_parse_staffs(debug, staffs, *args, **kwargs):
        if watch["on"]:
            # What homr takes for the instruments of this page; across pages it goes by their order alone
            layout = max((_layout(system) for system in staffs), key=len)
            watch["layout"] = watch["layout"] or layout
            if flattened(staffs) or layout != watch["layout"]:
                raise LayoutChanged(f"page {len(trace['pages'])}")
        voices = parse_staffs(debug, staffs, *args, **kwargs)
        page = trace["pages"][-1]
        try:
            from homr import title_detection

            mapping = kwargs.get("page_to_input_image") or (args[3] if len(args) > 3 else None)
            page["multirests"] = load("multirests").expand(debug, voices, staffs, mapping, title_detection._reader)
        except Exception as exc:  # reading the numbers is a nicety: homr's own reading stands
            trace["multirest_error"] = repr(exc)
        if watch["on"] and any(s.is_grandstaff for system in staffs for s in system.staffs):
            try:  # a pair with a label beside each staff is two instruments, not a piano (staff_split.py)
                record_pair_labels(staffs, kwargs.get("page_to_input_image") or (args[3] if len(args) > 3 else None))
            except Exception as exc:  # a nicety: homr's own reading stands
                trace["pair_labels_error"] = repr(exc)
        page["systems"] = [len(system.staffs) for system in staffs]
        # as printed: a piano's pair is one of homr's staffs, but two on the page (layout_check.py)
        page["staves"] = sum(2 if s.is_grandstaff else 1 for system in staffs for s in system.staffs)
        page["parts"] = len(voices)
        page["flattened"] = flattened(staffs)
        return voices

    def record_pair_labels(staffs, mapping) -> None:
        if mapping is None or not watch.get("images"):
            return
        if "labels" not in watch:
            for name in ("instruments", "system_merge"):
                load(name)
            watch["reader"] = load("system_reader")
            watch["labels"] = watch["reader"].PageLabels(sys.argv[-1], crops)
        number = len(trace["pages"])
        path = watch["images"][min(number, len(watch["images"])) - 1]
        found = watch["reader"].pair_labels(number, path, staffs, mapping, watch["labels"])
        known = trace.setdefault("pair_labels", {})
        for part, seen in found.items():
            if sum(map(bool, seen)) > sum(map(bool, known.get(str(part), []))):
                known[str(part)] = seen

    ScoreDecoder.generate = traced_generate
    homr_main.parse_staffs = traced_parse_staffs
    homr_main.process_image = traced_process_image
    homr_main.run_homr = traced_run_homr
    pdf_utils.autocrop = recorded_autocrop


try:
    observe()
except Exception as exc:
    trace["error"] = repr(exc)


def report_pages() -> None:
    """Prints "LENTO_PAGE i/n" as homr starts each page, so Lento can show how far a PDF has got."""
    run, process = homr_main.run_homr, homr_main.process_image
    pages = {"done": 0, "total": 0}

    def counted_run(images, *args, **kwargs):
        pages["done"], pages["total"] = 0, len(images)
        return run(images, *args, **kwargs)

    def counted_process(*args, **kwargs):
        pages["done"] += 1
        if pages["total"]:
            print(f"LENTO_PAGE {min(pages['done'], pages['total'])}/{pages['total']}", flush=True)
        return process(*args, **kwargs)

    homr_main.run_homr, homr_main.process_image = counted_run, counted_process


try:
    report_pages()
except Exception as exc:  # homr's internals moved: no page progress, the conversion still runs
    trace["pages_error"] = repr(exc)


def use_model(folder: str) -> None:
    """LENTO_HOMR_MODEL: read with a homr model retrained on Daniel's corrections (homr_training.py) instead of homr's
    own. The folder holds model.json and the encoder and decoder it names; homr looks its models up through
    FilePaths, so pointing those there is all it takes."""
    from homr.transformer import configs

    info = json.loads((Path(folder) / "model.json").read_text(encoding="utf-8"))
    files = {k: str(Path(folder) / info[k]) for k in ("encoder", "decoder")}
    for k in ("encoder_fp16", "decoder_fp16"):
        files[k] = str(Path(folder) / info[k]) if info.get(k) else files[k.removesuffix("_fp16")]
    missing = [f for f in files.values() if not os.path.isfile(f)]
    if missing:
        raise FileNotFoundError(f"model files missing: {missing}")
    original = configs.FilePaths.__init__

    def init(self) -> None:
        original(self)
        self.encoder_path, self.decoder_path = files["encoder"], files["decoder"]
        self.encoder_path_fp16, self.decoder_path_fp16 = files["encoder_fp16"], files["decoder_fp16"]

    configs.FilePaths.__init__ = init
    trace["model"] = str(info.get("name") or Path(folder).name)


def dump_staffs(folder: str) -> None:
    """LENTO_STAFF_DUMP: save every staff picture homr reads, as the transformer sees it, with where it is on the
    page (homr_training.py pairs each with the corrected bars to retrain homr). Changes nothing in the reading."""
    import cv2
    from homr import staff_parsing

    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    manifest = (out / "staffs.jsonl").open("w", encoding="utf-8")
    prepare = staff_parsing.prepare_staff_image
    page_rows: dict = {"rows": None, "page": 0}

    held: dict = {}
    ends = ("barline", "doublebarline", "bolddoublebarline", "repeatEnd", "repeatEndStart")

    def traced_prepare(debug, index, staff, image, *args, **kwargs):
        result = prepare(debug, index, staff, image, *args, **kwargs)
        held["image"] = result[0]
        return result

    def traced_parse_image(debug, index, staff, *args, **kwargs):
        held.pop("image", None)
        symbols = parse_image(debug, index, staff, *args, **kwargs)
        try:
            row = slot = -1
            for r, multi in enumerate(page_rows["rows"] or []):
                for k, s in enumerate(multi.staffs):
                    if s is staff:
                        row, slot = r, k
            # bars on this staff: what ends one, and what follows the last line if it has notes or rests
            bars = 0
            tail = False
            for sym in symbols:
                if sym.rhythm in ends:
                    bars += 1
                    tail = False
                elif sym.rhythm.startswith(("note", "rest")):
                    tail = True
            bars += 1 if tail else 0
            name = f"p{page_rows['page']:03d}_r{row:02d}_s{slot:02d}.png"
            if "image" in held:
                cv2.imwrite(str(out / name), held["image"])
            manifest.write(json.dumps({"page": page_rows["page"], "row": row, "slot": slot, "file": name, "bars": bars,
                                       "symbols": len(symbols), "grandstaff": bool(getattr(staff, "is_grandstaff", False))}) + "\n")
            manifest.flush()
        except Exception as exc:  # a picture not saved is a picture not trained on
            trace["dump_error"] = repr(exc)
        return symbols

    parse_image = staff_parsing.parse_staff_image
    staff_parsing.prepare_staff_image = traced_prepare
    staff_parsing.parse_staff_image = traced_parse_image
    # homr.main calls parse_staffs through its own name, which observe() may have wrapped: wrap the outermost
    inner = homr_main.parse_staffs

    def outer(debug, staffs, *args, **kwargs):
        page_rows["page"] += 1
        page_rows["rows"] = staffs
        manifest.write(json.dumps({"page": page_rows["page"], "rows": [len(r.staffs) for r in staffs]}) + "\n")
        manifest.flush()
        return inner(debug, staffs, *args, **kwargs)

    homr_main.parse_staffs = outer


MIN_LONE = 3


def keep_lines_apart() -> None:
    """LENTO_LONE_LINES: the page itself shows no line joining any two staves (layout_check.py), so staves homr groups
    into one system are separate lines of music. homr's model can take a dark scan edge for the line at the start of a
    system. Only once homr too has seen a few lines standing alone, so a score Lento misjudged keeps its systems."""
    from homr import staff_relations
    from homr.model import MultiStaff

    group = staff_relations.group_staffs
    seen = {"lone": 0, "page": 0}

    def parted(staffs, pairs, probabilities):
        systems = group(staffs, pairs, probabilities)
        seen["page"] += 1
        lone = sum(1 for s in systems if len(s.staffs) == 1 and not s.staffs[0].is_grandstaff)
        seen["lone"] += lone
        if lone == len(systems) or seen["lone"] < MIN_LONE:
            return systems
        trace.setdefault("lines_parted", []).append(seen["page"])
        return sorted((MultiStaff([s], []) for s in staffs), key=lambda system: system.staffs[0].min_y)

    staff_relations.group_staffs = parted


def lento_options() -> None:
    if os.environ.get("LENTO_LONE_LINES", ""):
        try:
            keep_lines_apart()
        except Exception as exc:  # homr's internals moved: homr's own grouping stands
            trace["lone_lines_error"] = repr(exc)

    model = os.environ.get("LENTO_HOMR_MODEL", "")
    if model:
        try:
            use_model(model)
        except Exception as exc:  # the retrained model is broken or gone: homr's own reads, and the trace says why
            trace["model_error"] = repr(exc)
    dump = os.environ.get("LENTO_STAFF_DUMP", "")
    if dump:
        dump_staffs(dump)


try:
    lento_options()
except Exception as exc:
    trace["options_error"] = repr(exc)

try:
    homr_main.main()
finally:
    trace_path.write_text(json.dumps(trace), encoding="utf-8")
