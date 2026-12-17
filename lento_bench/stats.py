"""Confidence intervals for the benchmark, counted by piece.

Pages of one piece (and the photos of one printed page, and the scan-like copy of a clean PDF) are not independent
tests: an engine that trips over a piece usually trips on all of its pages. So the intervals resample whole pieces
(a cluster bootstrap), where a piece is "every test page with the same answer key". With few pieces the intervals are
wide, which is the honest answer; they narrow as pieces are added, fastest when they are added across all
difficulty levels rather than piling up easy ones.
"""

from __future__ import annotations

import random
from collections import defaultdict
from typing import Iterable

RESAMPLES = 2000
SEED = 1234  # the same intervals every time the report is rebuilt


def mean(values: Iterable[float]) -> float | None:
    values = list(values)
    return sum(values) / len(values) if values else None


def cluster_ci(pairs: list[tuple[str, float]], level: float = 0.95) -> tuple[float | None, float | None, float | None]:
    """(mean, low, high) of the values, resampling the groups they come in. pairs: (group, value)."""
    if not pairs:
        return None, None, None
    groups: dict[str, list[float]] = defaultdict(list)
    for g, v in pairs:
        groups[g].append(v)
    clusters = list(groups.values())
    centre = mean(v for _, v in pairs)
    if len(clusters) < 2:
        return centre, None, None
    rng = random.Random(SEED)
    stats = []
    for _ in range(RESAMPLES):
        total = count = 0.0
        for _ in clusters:
            c = clusters[rng.randrange(len(clusters))]
            total += sum(c)
            count += len(c)
        stats.append(total / count)
    stats.sort()
    lo = stats[int((1 - level) / 2 * RESAMPLES)]
    hi = stats[min(RESAMPLES - 1, int((1 + level) / 2 * RESAMPLES))]
    return centre, lo, hi


def paired_gap(rows: list[dict], engine: str, baseline: str, key: str = "strict_f1") -> dict | None:
    """How much better engine reads than baseline on the same test pages (failures count 0), with an interval."""
    by = {(r["engine"], r["item"]): r for r in rows if r.get("status") in ("ok", "failed")}
    pairs = []
    for (e, item), r in by.items():
        if e != engine or (baseline, item) not in by:
            continue
        b = by[(baseline, item)]
        pairs.append((r.get("group") or item, float(r.get(key) or 0.0) - float(b.get(key) or 0.0)))
    if not pairs:
        return None
    centre, lo, hi = cluster_ci(pairs)
    return {"engine": engine, "pages": len(pairs), "pieces": len({g for g, _ in pairs}), "gap": centre, "low": lo,
            "high": hi}
