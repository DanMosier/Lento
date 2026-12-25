"""Pick out the piano's staves on a page of a score whose solo line is read from its own part (score_and_part.py).
Standard library only: homr_bridge.py loads this file inside homr's environment.

The solo line above the piano is printed small, and homr finds it in some lines of music and misses it in others. It
then loses track of which staff is which, and the piano's bars end up in two parts. The solo line is not needed: with
the piano's two staves alone, every line of music looks the same again.
"""

from __future__ import annotations

from statistics import median
from typing import Any

SMALL = 0.85  # a staff with its lines this much closer together than the piano's is printed small


def pianos(systems: list[Any]) -> list[Any] | None:
    """The piano's grand staff in each line of music (systems: homr's MultiStaffs, from the top). None when it isn't
    plain which two staves those are: nothing is guessed, and nothing but a line above the piano is left out."""
    rows = [sorted(system.staffs, key=lambda s: s.min_y) for system in systems]
    known = [s.average_unit_size for row in rows for s in row if s.is_grandstaff]
    known += [s.average_unit_size for row in rows if len(row) == 3 and not any(s.is_grandstaff for s in row) for s in row[1:]]
    if not known:
        return None
    usual = median(known)
    # Two staves on their own are a piano's, or the solo line and one of the piano's. Only where the solo line is
    # printed small is it plain which.
    solo_is_small = any(s.average_unit_size < SMALL * usual for row in rows for s in row[:1])
    found: list[Any] = []
    for row in rows:
        small = [s.average_unit_size < SMALL * usual for s in row]
        if len(row) <= 2 and row[-1].is_grandstaff and not any(s.is_grandstaff for s in row[:-1]):
            found.append(row[-1])
        elif len(row) == 1 and small[0]:
            continue  # the solo line, found on its own
        elif 2 <= len(row) <= 3 and not any(s.is_grandstaff for s in row) and not any(small[-2:]) and (len(row) == 3 or solo_is_small):
            found.append(row[-2].merge(row[-1]))
        else:
            return None
    return found or None
