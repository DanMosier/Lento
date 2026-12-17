"""Runs inside Sheet Music Scanner's own venv (gregology/sheet-music-scanner-model): reads page images and writes
out/tokens.json, the tokens of every line of every page. lento_bench/sms_tokens.py turns them into MusicXML.

    python sms_reader.py OUT_FOLDER page_0001.png [page_0002.png ...]
"""

import json
import os
import sys
from pathlib import Path


def main() -> int:
    out, images = Path(sys.argv[1]), [Path(p) for p in sys.argv[2:]]
    from sheet_model.hub import load

    device = os.environ.get("LENTO_BENCH_DEVICE") or None
    if device == "cuda":
        import torch

        device = "cuda" if torch.cuda.is_available() else "cpu"
    scanner = load(device=device)
    result = {"pages": []}
    for image in images:
        page = scanner.read(str(image))
        result["pages"].append({
            "image": image.name,
            "lines": [{"tokens": list(line.pitches), "sure": [round(s, 4) for s in line.sure]} for line in page.lines],
            "failed": page.failed, "mended": page.mended,
        })
        print(f"read {image.name}: {len(page.lines)} lines", flush=True)
    out.mkdir(parents=True, exist_ok=True)
    (out / "tokens.json").write_text(json.dumps(result), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
