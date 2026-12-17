"""Moved to lento_bench/compare.py (the engine benchmark scores with it too). Kept so old commands still work:

    python tests/convertpdf/compare_musicxml.py reference.musicxml candidate.musicxml
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from lento_bench.compare import *  # noqa: E402,F401,F403
from lento_bench.compare import _pitches, align, compare, load, main, report  # noqa: E402,F401

if __name__ == "__main__":
    sys.exit(main())
