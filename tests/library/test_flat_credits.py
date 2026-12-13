"""Flat out of credits on the watcher's side (lento_library/flat_state.py): noticed in the converter's output,
remembered in requests/_flat.json and _status.json, Flat skipped until credits are back, and nothing left waiting in
the queue. Run just these with:  python -m pytest tests/library/test_flat_credits.py -v
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from test_library import make_library

from lento_library import flat_state, watch
from lento_library.cli import main
from lento_library.library import Library


def setup(root: Path, engines: list[str], requests: dict[str, dict]) -> Path:
    make_library(root)
    folder = root / "pieces" / "faure_elegie_op24"
    folder.mkdir()
    req = root / "requests"
    req.mkdir()
    for stem, body in requests.items():
        (folder / f"{stem}.pdf").write_bytes(b"%PDF")
        (req / f"convert__{stem}.json").write_text(json.dumps(body))
    (root / "lento-secrets.json").write_text(json.dumps({"flat_token": "secret-tok-123"}), encoding="utf-8")
    (root / "lento-convert.json").write_text(json.dumps({"engines": engines, "fallback": "unreliable"}), encoding="utf-8")
    return folder


def fake_converter(root: Path, out_of_credits: bool) -> str:
    """Stands in for the converter: with Flat first in --engines it says Flat ran out (and, with another engine
    after it, reads the PDF with that one, as the real fallback does); otherwise it writes the MusicXML. The options
    it was given go in calls.jsonl."""
    fake = root / "fake_convert.py"
    fake.write_text(
        "import sys, pathlib, json\n"
        "a = sys.argv[2:]\n"
        f"root = pathlib.Path({str(root)!r})\n"
        "with open(root / 'calls.jsonl', 'a') as f: f.write(json.dumps(a) + '\\n')\n"
        "only = a[a.index('--only') + 1].split(',') if '--only' in a else None\n"
        "skip = a[a.index('--skip') + 1].split(',') if '--skip' in a else []\n"
        "engines = a[a.index('--engines') + 1].split(',') if '--engines' in a else ['homr']\n"
        "pdfs = [p for p in sorted(pathlib.Path(sys.argv[1]).glob('*.pdf'))\n"
        "        if (only is None or p.name in only) and p.name not in skip and not p.with_suffix('.musicxml').exists()]\n"
        "for i, p in enumerate(pdfs, 1):\n"
        "    print(f'      engine {engines[0]}: {p.name}', flush=True)\n"
        f"    if engines[0] == 'flat' and {out_of_credits!r}:\n"
        "        print('      flat: out of credits: Flat is out of credits: buy a page pack', flush=True)\n"
        "        if len(engines) == 1:\n"
        "            print(f'[{i}/{len(pdfs)}] FAILED: {p.name} -> Flat is out of credits: buy a page pack (0.2s)', flush=True)\n"
        "            continue\n"
        "    p.with_suffix('.musicxml').write_text('<score-partwise/>')\n"
        "    print(f'[{i}/{len(pdfs)}] CONVERTED: {p.name} -> {p.stem}.musicxml (1.0s)', flush=True)\n"
    )
    return f'"{sys.executable}" "{fake}"'


def calls(root: Path) -> list[list[str]]:
    p = root / "calls.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.is_file() else []


def engines_of(args: list[str]) -> str:
    return args[args.index("--engines") + 1]


def test_the_marker_matches_the_converters() -> None:
    from lento_convertpdf import flat_runner

    assert flat_state.OUT_OF_CREDITS == flat_runner.OUT_OF_CREDITS
    assert str(flat_runner.out_of_credits()).startswith(flat_state.OUT_OF_CREDITS)


def test_out_of_credits_flags_flat_and_the_next_batch_skips_it(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(flat_state, "credits_left", lambda tok, timeout=10: 0)
    folder = setup(tmp_path, ["flat", "homr"], {"faure_elegie_op24__imslp": {}})
    cmd = fake_converter(tmp_path, out_of_credits=True)
    assert main(["convert", "--root", str(tmp_path), "--converter", cmd]) == 0
    assert (folder / "faure_elegie_op24__imslp.musicxml").is_file()  # the next engine read it
    flag = flat_state.read(Library(tmp_path))
    assert flag["out_of_credits"] and flag["pdf"] == "faure_elegie_op24__imslp.pdf"
    assert flag["token"] == flat_state.token_id("secret-tok-123") and "secret-tok-123" not in json.dumps(flag)
    assert "FLAT IS OUT OF CREDITS" in capsys.readouterr().out
    # a second PDF: Flat is left out of the engine order
    (folder / "faure_elegie_op24__cello.pdf").write_bytes(b"%PDF")
    (tmp_path / "requests" / "convert__faure_elegie_op24__cello.json").write_text("{}")
    assert main(["convert", "--root", str(tmp_path), "--converter", cmd]) == 0
    assert engines_of(calls(tmp_path)[-1]) == "homr"
    assert "skipping Flat: out of credits since" in capsys.readouterr().out


def test_flat_alone_fails_at_once_with_the_reason(tmp_path, monkeypatch):
    monkeypatch.setattr(flat_state, "credits_left", lambda tok, timeout=10: 0)
    setup(tmp_path, ["flat"], {"faure_elegie_op24__imslp": {}})
    assert main(["convert", "--root", str(tmp_path), "--converter", fake_converter(tmp_path, True)]) == 1
    lib = Library(tmp_path)
    assert lib.failure_reason("faure_elegie_op24__imslp").startswith("Flat is out of credits")
    assert not lib.requests()  # nothing left waiting in the queue
    assert flat_state.read(lib)["out_of_credits"]


def test_send_to_flat_queued_before_it_ran_out_fails_without_running(tmp_path):
    lib_root = tmp_path
    setup(lib_root, ["homr"], {"faure_elegie_op24__imslp": {"engine": "flat", "requested": "2026-12-13T10:00:00Z"}})
    lib = Library(lib_root)
    flat_state.flag(lib, "other.pdf", "Flat is out of credits")
    data = flat_state.read(lib)
    data["since"] = "2026-12-13T11:00:00+00:00"
    flat_state._write(lib, data)
    assert main(["convert", "--root", str(lib_root), "--converter", fake_converter(lib_root, True)]) == 1
    assert not [c for c in calls(lib_root) if "--only" in c]  # never sent to Flat
    assert "not sent" in lib.failure_reason("faure_elegie_op24__imslp")
    assert not lib.requests()


def test_send_to_flat_pressed_after_it_ran_out_tries_again(tmp_path):
    setup(tmp_path, ["homr"], {"faure_elegie_op24__imslp": {"engine": "flat", "requested": "2026-12-13T12:00:00Z"}})
    lib = Library(tmp_path)
    flat_state.flag(lib, "other.pdf", "Flat is out of credits")
    data = flat_state.read(lib)
    data["since"] = "2026-12-13T11:00:00+00:00"
    flat_state._write(lib, data)
    assert main(["convert", "--root", str(tmp_path), "--converter", fake_converter(tmp_path, False)]) == 0
    assert engines_of(calls(tmp_path)[0]) == "flat"
    assert not flat_state.read(lib)["out_of_credits"]


def test_the_flag_clears_when_credits_are_back_or_the_token_changes(tmp_path, monkeypatch):
    setup(tmp_path, ["flat"], {})
    lib = Library(tmp_path)
    flat_state.flag(lib, "a.pdf", "Flat is out of credits")
    assert flat_state.active(lib, ask=lambda tok: 0, force_check=True)
    assert flat_state.read(lib)["credits"] == 0
    assert not flat_state.active(lib, ask=lambda tok: 30, force_check=True)  # bought a pack
    assert "30 credits" in flat_state.read(lib)["why"]
    flat_state.flag(lib, "a.pdf", "Flat is out of credits")
    assert flat_state.active(lib, ask=lambda tok: None, force_check=True)  # offline: can't tell, stays flagged
    (tmp_path / "lento-secrets.json").write_text(json.dumps({"flat_token": "new"}), encoding="utf-8")
    assert not flat_state.active(lib, ask=lambda tok: 0)


def test_try_flat_again_from_settings(tmp_path):
    setup(tmp_path, ["flat"], {})
    lib = Library(tmp_path)
    flat_state.flag(lib, "a.pdf", "Flat is out of credits")
    (tmp_path / "requests" / "flat_retry__20261213.json").write_text("{}")
    assert flat_state.handle_retries(lib)
    assert not flat_state.read(lib)["out_of_credits"]
    assert not flat_state.retry_requests(lib)


def test_without_flat_keeps_flat_when_it_is_the_only_engine():
    assert flat_state.without_flat(["--engines", "flat,homr", "--fallback", "off"]) == ["--engines", "homr", "--fallback", "off"]
    assert flat_state.without_flat(["--engines", "flat", "--fallback", "off"]) == ["--engines", "flat", "--fallback", "off"]
    assert flat_state.without_flat([]) == []


def test_credit_lines_are_recognised():
    assert flat_state.is_credit_line("flat: out of credits: Flat is out of credits (2 left)") == "Flat is out of credits (2 left)"
    assert flat_state.is_credit_line("homr crashed; Flat is out of credits: buy") == "Flat is out of credits: buy"
    assert flat_state.is_credit_line("homr crashed") is None


def test_status_carries_the_flag_and_the_engine_reading(tmp_path):
    setup(tmp_path, ["flat"], {})
    lib = Library(tmp_path)
    status = watch.Status(lib, 30)
    status.write("idle", [])
    assert "flat" not in status.data
    flat_state.flag(lib, "a.pdf", "Flat is out of credits")
    pdf = tmp_path / "pieces" / "faure_elegie_op24" / "a.pdf"
    batch = watch.Batch(status, [pdf])
    batch.folder(1, 1, pdf.parent, [pdf])
    batch.engine("a.pdf", "flat")
    saved = json.loads((tmp_path / "requests" / "_status.json").read_text())
    assert saved["engine"] == {"pdf": "a.pdf", "engine": "flat"}
    assert saved["flat"]["out_of_credits"] and saved["flat"]["pdf"] == "a.pdf"
    batch.line("a.pdf", "failed", 0.2, "Flat is out of credits")
    assert "engine" not in json.loads((tmp_path / "requests" / "_status.json").read_text())
    flat_state.clear(lib, "test")
    status.write("idle", [])
    assert "flat" not in json.loads((tmp_path / "requests" / "_status.json").read_text())
