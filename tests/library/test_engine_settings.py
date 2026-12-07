"""The app's PDF conversion engine settings (lento-convert.json) reaching the converter, and the watcher telling the
app which engines this PC has. Run just these with:  python -m pytest tests/library/test_engine_settings.py -v
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from test_library import make_library

from lento_library import watch
from lento_library.cli import engine_args, main
from lento_library.library import Library


def settings(root: Path, data: object) -> None:
    (root / "lento-convert.json").write_text(json.dumps(data), encoding="utf-8")


def test_no_settings_file_keeps_the_converter_default(tmp_path):
    assert engine_args(Library(tmp_path)) == []


def test_order_and_fallback_become_converter_options(tmp_path):
    settings(tmp_path, {"engines": ["legato", "homr"], "fallback": "unreliable"})
    assert engine_args(Library(tmp_path)) == ["--engines", "legato,homr", "--fallback", "unreliable"]


def test_odd_values_are_cleaned_up(tmp_path):
    settings(tmp_path, {"engines": ["HOMR", "homr", "a b; rm", 3, "oemer"], "fallback": "always"})
    assert engine_args(Library(tmp_path)) == ["--engines", "homr,oemer", "--fallback", "off"]


def test_broken_settings_file_is_ignored(tmp_path):
    (tmp_path / "lento-convert.json").write_text("{not json", encoding="utf-8")
    assert engine_args(Library(tmp_path)) == []
    settings(tmp_path, ["homr"])
    assert engine_args(Library(tmp_path)) == []


def test_convert_passes_the_settings_to_the_converter(tmp_path):
    make_library(tmp_path)
    faure = tmp_path / "pieces" / "faure_elegie_op24"
    faure.mkdir()
    (faure / "faure_elegie_op24__imslp.pdf").write_bytes(b"%PDF")
    (tmp_path / "requests").mkdir()
    (tmp_path / "requests" / "convert__faure_elegie_op24__imslp.json").write_text("{}")
    settings(tmp_path, {"engines": ["homr", "legato"], "fallback": "review"})
    # a stand-in converter that writes the options it was given into the MusicXML
    fake = tmp_path / "fake_convert.py"
    fake.write_text(
        "import sys, pathlib, json\n"
        "for p in pathlib.Path(sys.argv[1]).glob('*.pdf'):\n"
        "    p.with_suffix('.musicxml').write_text(json.dumps(sys.argv[2:]))\n"
    )
    assert main(["convert", "--root", str(tmp_path), "--converter", f'"{sys.executable}" "{fake}"']) == 0
    given = json.loads((faure / "faure_elegie_op24__imslp.musicxml").read_text())
    assert given[given.index("--engines") + 1] == "homr,legato"
    assert given[given.index("--fallback") + 1] == "review"


def test_watcher_asks_the_converter_which_engines_are_installed(tmp_path):
    fake = tmp_path / "fake_convert.py"
    fake.write_text('print("starting up")\nprint(\'{"engines": {"homr": true, "legato": false}}\')\n')
    assert watch.engines_installed([sys.executable, str(fake)]) == {"homr": True, "legato": False}


def test_older_converter_without_the_option_reports_nothing(tmp_path):
    fake = tmp_path / "fake_convert.py"
    fake.write_text("import sys\nsys.exit(2)\n")
    assert watch.engines_installed([sys.executable, str(fake)]) is None
    assert watch.engines_installed([str(tmp_path / "missing.exe")]) is None


def test_installed_engines_go_into_the_status_file(tmp_path):
    fake = tmp_path / "fake_convert.py"
    fake.write_text('print(\'{"engines": {"homr": true}}\')\n')
    status = watch.Status(Library(tmp_path), 30)
    (tmp_path / "requests").mkdir()
    watch.report_engines(status, [sys.executable, str(fake)]).join(timeout=60)
    status.write("idle", [])
    saved = json.loads((tmp_path / "requests" / "_status.json").read_text(encoding="utf-8"))
    assert saved["engines"] == {"homr": True}
