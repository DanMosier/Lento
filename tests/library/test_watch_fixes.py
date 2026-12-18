"""A score changed in the app (<score>.fixed) is put in place by the watcher, also in the middle of a batch."""

from pathlib import Path

from lento_library.library import Library
from lento_library.watch import apply_app_fixes


def test_apply_app_fixes_puts_a_saved_tempo_in_place(tmp_path: Path, capsys) -> None:
    piece = tmp_path / "pieces" / "swan"
    piece.mkdir(parents=True)
    (piece / "swan.pdf").write_bytes(b"%PDF")
    (piece / "swan.musicxml").write_text("<old/>")
    (piece / "swan.musicxml.fixed").write_text("<slower/>")
    assert apply_app_fixes(Library(tmp_path), "mid-batch") == ["swan/swan.musicxml"]
    assert (piece / "swan.musicxml").read_text() == "<slower/>"
    assert not (piece / "swan.musicxml.fixed").exists()
    assert "applied fixes from the app mid-batch: swan/swan.musicxml" in capsys.readouterr().out


def test_apply_app_fixes_never_raises(capsys) -> None:
    class Broken:
        def apply_fixes(self) -> list[str]:
            raise OSError("Drive busy")

    assert apply_app_fixes(Broken(), "mid-batch") == []  # type: ignore[arg-type]
    assert "couldn't apply fixes from the app mid-batch: Drive busy" in capsys.readouterr().out
