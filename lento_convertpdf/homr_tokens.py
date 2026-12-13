"""Runs inside homr's environment, from homr's own folder:  python homr_tokens.py plan.json

Writes the right answer for each staff picture homr_training.py chose: the corrected score's bars for that staff,
in homr's own training notation (a .tokens file beside the picture), using homr's training code so the answers are
exactly what homr's own training data looks like. Each line of music starts with the clef and key in force, as on
the page. Prints one "picture,tokens" index line per staff to the plan's index file.

The plan (homr_training.plan_staffs) lists the lines of music in order: how many corrected bars each holds, the
picture of each part's staff on it, and whether the line was lined up with the corrected score well enough to use.
"""

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.getcwd())  # run with -I from homr's folder: its training code isn't installed as a package


def main() -> int:
    plan = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    from homr.circle_of_fifths import strip_naturals
    from training.omr_datasets.convert_lieder import MeasureCutter, contains_only_supported_clefs
    from training.omr_datasets.music_xml_parser import music_xml_file_to_tokens
    from training.transformer.training_vocabulary import token_lines_to_str

    voices = music_xml_file_to_tokens(plan["corrected"])
    total = sum(s["bars"] for s in plan["systems"])
    if len(voices) != plan["parts"] or any(len(v) != total for v in voices):
        print(f"SKIP the corrected score has {[len(v) for v in voices]} bars per part, the plan {total}", file=sys.stderr)
        return 3
    cutters = [MeasureCutter(list(v)) for v in voices]
    lines = []
    for system in plan["systems"]:
        for part, cutter in enumerate(cutters):
            symbols = cutter.extract_measures(system["bars"])
            picture = system["files"][part] if part < len(system.get("files") or []) else ""
            if not system["ok"] or not picture or not contains_only_supported_clefs(symbols):
                continue
            tokens = Path(picture).with_suffix(".tokens")
            tokens.write_text(token_lines_to_str(strip_naturals(symbols)), encoding="utf-8")
            lines.append(f"{picture},{tokens}")
    Path(plan["index"]).write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")
    print(f"WROTE {len(lines)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
