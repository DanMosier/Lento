"""Shared test setup for lento_library."""

from __future__ import annotations

import pytest

from lento_library import watch


@pytest.fixture(autouse=True)
def no_online_details_check(monkeypatch: pytest.MonkeyPatch) -> None:
    """The watcher checks library pieces on IMSLP while idle; tests of the watcher must not go online for it.
    (tests/library/test_check_details.py tests the check itself, against a fake IMSLP.)"""
    monkeypatch.setattr(watch, "check_library_details", lambda lib: float("inf"))
