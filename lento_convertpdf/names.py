"""Human-readable score names, "Composer - Title", shared by the PDF splitter and the library's folder rename
(lento_library/rename.py), so a piece is named the same way wherever it gets a name."""

from __future__ import annotations

import re

MAX_PART = 110  # characters kept of each part (composer, title): Windows paths stop at 260 in all


def safe_name(name: str, fallback: str = "Untitled Piece") -> str:
    """`name` with what Windows and Drive refuse in a file name (<>:"/\\|?* and control characters) turned into
    spaces, runs of spaces made one, and dots, dashes and underscores trimmed from the ends."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .-_")
    return cleaned[:MAX_PART].rstrip(" .-_") if cleaned else fallback


def composer_title(composer: str, title: str, fallback: str = "Untitled Piece") -> str:
    """ "Composer - Title", made safe for a file name, without an extension. Just the title when there is no
    composer, or when the title already names the composer (e.g. "Bach: Cello Suite No. 1")."""
    safe_title = safe_name(title or fallback, fallback)
    safe_comp = safe_name(composer, "") if composer else ""
    if safe_comp and safe_comp.lower() not in safe_title.lower():
        return f"{safe_comp} - {safe_title}"
    return safe_title
