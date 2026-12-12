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


def test_cross_check_and_cleanup_become_converter_options(tmp_path):
    settings(tmp_path, {"engines": ["homr"], "fallback": "off", "crosscheck": True, "cleanup": "off"})
    assert engine_args(Library(tmp_path)) == ["--engines", "homr", "--fallback", "off", "--cross-check", "--cleanup", "off"]
    settings(tmp_path, {"crosscheck": True})  # no engine order: only the cross-check
    assert engine_args(Library(tmp_path)) == ["--cross-check"]


def test_the_flat_token_goes_to_the_converter_by_environment(tmp_path):
    from lento_library.cli import secret_env

    assert secret_env(Library(tmp_path)) == {}
    (tmp_path / "lento-secrets.json").write_text(json.dumps({"flat_token": " tok "}), encoding="utf-8")
    assert secret_env(Library(tmp_path)) == {"FLAT_API_TOKEN": "tok"}


def test_send_to_flat_converts_that_pdf_with_flat_alone(tmp_path):
    """A request naming an engine (the app's Send to Flat) runs the converter for that PDF only, with that engine and
    no fallback; the folder's other requests run as the settings say, without it."""
    make_library(tmp_path)
    folder = tmp_path / "pieces" / "faure_elegie_op24"
    folder.mkdir()
    for v in ("imslp", "cello"):
        (folder / f"faure_elegie_op24__{v}.pdf").write_bytes(b"%PDF")
    req = tmp_path / "requests"
    req.mkdir()
    (req / "convert__faure_elegie_op24__imslp.json").write_text(json.dumps({"engine": "flat"}))
    (req / "convert__faure_elegie_op24__cello.json").write_text("{}")
    (tmp_path / "lento-secrets.json").write_text(json.dumps({"flat_token": "tok"}), encoding="utf-8")
    settings(tmp_path, {"engines": ["homr", "audiveris"], "fallback": "unreliable"})
    fake = tmp_path / "fake_convert.py"
    fake.write_text(
        "import sys, pathlib, json, os\n"
        "a = sys.argv[2:]\n"
        "only = a[a.index('--only') + 1].split(',') if '--only' in a else None\n"
        "skip = a[a.index('--skip') + 1].split(',') if '--skip' in a else []\n"
        "for p in pathlib.Path(sys.argv[1]).glob('*.pdf'):\n"
        "    if (only is None or p.name in only) and p.name not in skip and not p.with_suffix('.musicxml').exists():\n"
        "        p.with_suffix('.musicxml').write_text(json.dumps({'args': a, 'token': os.environ.get('FLAT_API_TOKEN')}))\n"
    )
    assert main(["convert", "--root", str(tmp_path), "--converter", f'"{sys.executable}" "{fake}"']) == 0
    flat = json.loads((folder / "faure_elegie_op24__imslp.musicxml").read_text())
    rest = json.loads((folder / "faure_elegie_op24__cello.musicxml").read_text())
    assert flat["args"][flat["args"].index("--engines") + 1] == "flat"
    assert flat["args"][flat["args"].index("--fallback") + 1] == "off"
    assert rest["args"][rest["args"].index("--engines") + 1] == "homr,audiveris"
    assert flat["token"] == rest["token"] == "tok"
    assert not list(req.glob("convert__*.json"))  # both done
