"""Shared test setup for lento_library."""

from __future__ import annotations

import pytest

from lento_library import watch


@pytest.fixture(autouse=True)
def no_online_details_check(monkeypatch: pytest.MonkeyPatch) -> None:
    """The watcher checks library pieces on IMSLP while idle; tests of the watcher must not go online for it.
    (tests/library/test_check_details.py tests the check itself, against a fake IMSLP.)"""
    monkeypatch.setattr(watch, "check_library_details", lambda lib: float("inf"))


@pytest.fixture(autouse=True)
def no_pdf_maker(monkeypatch: pytest.MonkeyPatch) -> None:
    """Making PDFs from MusicXML runs MuseScore or a browser, which tests mustn't start unasked.
    (tests/library/test_make_pdfs.py sets its own fake maker, or the real one when it's installed.)"""
    from lento_library import make_pdfs

    monkeypatch.setattr(make_pdfs, "find_maker", lambda *a, **k: (None, "no PDF maker in tests"))


@pytest.fixture(autouse=True)
def own_app_dir(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> None:
    """The PC's own Lento folder (Drive sign-in, local library.json) is a fresh one per test, so a real sign-in on
    the machine running the tests is never used and nothing is uploaded."""
    monkeypatch.setenv("LENTO_APP_DIR", str(tmp_path_factory.mktemp("lento-app")))
