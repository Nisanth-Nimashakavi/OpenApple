"""Behavioral regressions for approvals, durability and non-destructive setup."""

import json
import os
import subprocess
import sys
import time
import uuid
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from unittest.mock import AsyncMock, patch

import anyio
import pytest
import tomlkit

from openapple.config import get_orchard_level
from openapple.engine import LedgerError, OpenAppleEngine
from openapple.gui import DesktopUnavailable, launch_gui
from openapple.installer import install_agents, run_doctor, update_config
from openapple.server import INSTRUCTIONS, mcp, petition_for_apple
from openapple.varieties import list_varieties, suggest_variety


def _award(path, request_id):
    engine = OpenAppleEngine(Path(path))
    request = engine.create("Concurrent reward", request_id=request_id)
    return engine.decide(request["id"], "approved")["state"]


def test_pending_is_not_an_award(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    row = engine.create("Fixed a bug", variety="Fuji", agent="codex")
    assert engine.state["total_apples"] == 0
    assert row["state"] == "pending"
    result = engine.decide(row["id"], "approved", "Verified")
    assert result["variety"] == "Fuji"
    assert result["timestamp"].endswith("+00:00")
    assert engine.state["total_apples"] == 1
    assert engine.state["current_streak"] == 1
    assert engine.decide(row["id"], "approved")["id"] == row["id"]
    assert engine.state["total_apples"] == 1
    with pytest.raises(LedgerError):
        engine.decide(row["id"], "rejected")


@pytest.mark.parametrize("outcome", ["rejected", "cancelled"])
def test_nonapproval_never_awards(tmp_path, outcome):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    engine.decide(engine.create("Review this")["id"], outcome)
    assert engine.state["total_apples"] == 0


def test_stats_follow_decision_order_not_submission_order(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    old = engine.create("Old pending")
    new = engine.create("Newer petition")
    engine.decide(new["id"], "rejected")
    engine.decide(old["id"], "approved")
    engine.decide(engine.create("Drop this")["id"], "cancelled")
    assert engine.state["current_streak"] == 1
    engine.decide(engine.create("Needs work")["id"], "rejected")
    assert engine.state["current_streak"] == 0


def test_two_instances_and_processes_do_not_lose_or_duplicate_updates(tmp_path):
    path = str(tmp_path / "db.sqlite3")
    first, second = OpenAppleEngine(Path(path)), OpenAppleEngine(Path(path))
    first.decide(first.create("A")["id"], "approved")
    second.decide(second.create("B")["id"], "approved")
    assert first.state["total_apples"] == 2
    ids = [str(uuid.uuid4()) for _ in range(10)]
    with ProcessPoolExecutor(max_workers=4) as pool:
        assert list(pool.map(_award, [path] * 20, ids * 2)) == ["approved"] * 20
    assert second.state["total_apples"] == 12
    assert len(second.state["history"]) == 12


def test_retry_identity_and_expiry(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    row = engine.create("Original", ttl=1)
    assert engine.create("Original", request_id=row["id"])["id"] == row["id"]
    with pytest.raises(LedgerError):
        engine.create("Different", request_id=row["id"])
    with patch("openapple.engine.time.time", return_value=time.time() + 2):
        assert engine.decide(row["id"], "approved")["state"] == "expired"
    assert engine.state["total_apples"] == 0


@pytest.mark.parametrize("value", ["", "x" * 4001, None, "bad\x1btext"])
def test_request_validation(tmp_path, value):
    with pytest.raises(LedgerError):
        OpenAppleEngine(tmp_path / "db.sqlite3").create(value)


def test_bounded_queue_and_history(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    for _ in range(32):
        engine.create("Waiting")
    with pytest.raises(LedgerError, match="full"):
        engine.create("Overflow")


def test_valid_legacy_import_is_idempotent_and_preserves_original(tmp_path):
    path = tmp_path / "ledger.json"
    raw = json.dumps(
        {
            "total_apples": 1,
            "history": [{"task": "Old work", "approved": True, "timestamp": "2026-11-01 10:00"}],
        }
    ).encode()
    path.write_bytes(raw)
    assert OpenAppleEngine(path).state["total_apples"] == 1
    assert OpenAppleEngine(path).state["total_apples"] == 1
    assert path.read_bytes() == path.with_suffix(".json.pre-sqlite.bak").read_bytes() == raw


@pytest.mark.parametrize("raw", ["{broken", '{"total_apples": 10, "history": []}', '{"history": "bad"}'])
def test_invalid_legacy_is_preserved(tmp_path, raw):
    path = tmp_path / "ledger.json"
    path.write_text(raw)
    with pytest.raises(LedgerError):
        OpenAppleEngine(path)
    assert path.read_text() == raw


def test_import_has_no_filesystem_side_effect(tmp_path):
    result = subprocess.run(
        [sys.executable, "-c", "import openapple.server"], capture_output=True, env=os.environ
    )
    assert result.returncode == 0, result.stderr.decode()
    assert not Path(os.environ["OPENAPPLE_DATA_DIR"]).exists()


def test_unavailable_review_does_not_read_stdin_or_award():
    with (
        patch("openapple.gui.ensure_tray_running", side_effect=DesktopUnavailable("headless")),
        patch("builtins.input", side_effect=AssertionError("MCP must not read stdin")),
    ):
        result = anyio.run(petition_for_apple, "Work")
    assert "no approval confirmed" in result
    assert not Path(os.environ["OPENAPPLE_DATA_DIR"]).exists()


def test_server_returns_committed_result_without_registering_again():
    result = {"state": "approved", "agent": "codex", "task": "Work", "variety": "Fuji", "id": "receipt"}
    with patch("openapple.server.prompt_operator", new=AsyncMock(return_value=result)):
        assert "Fuji" in anyio.run(petition_for_apple, "Work")
    assert not Path(os.environ["OPENAPPLE_DATA_DIR"]).exists()


def test_cold_start_preserves_metadata_and_waits_for_decision():
    request = {"id": "receipt", "state": "pending"}
    with (
        patch("openapple.gui.ensure_tray_running", return_value=True),
        patch(
            "openapple.gui.bridge_request", side_effect=[request, {**request, "state": "approved"}]
        ) as bridge,
        patch("openapple.gui.time.sleep"),
    ):
        assert launch_gui("Work", "Fuji", "codex", wait=True)["state"] == "approved"
    submitted = bridge.call_args_list[0].args[2]
    assert (submitted["task"], submitted["variety"], submitted["agent"]) == ("Work", "Fuji", "codex")


@pytest.mark.parametrize(
    "suffix, raw", [("json", "{broken"), ("json", "[]"), ("json", '{"mcpServers": []}'), ("toml", "[broken")]
)
def test_bad_config_is_never_replaced(tmp_path, suffix, raw):
    path = tmp_path / f"config.{suffix}"
    path.write_text(raw)
    with pytest.raises((ValueError, tomlkit.exceptions.TOMLKitError)):
        update_config(path)
    assert path.read_text() == raw
    assert not list(tmp_path.glob("*.bak"))


@pytest.mark.parametrize("suffix", ["json", "toml"])
def test_merge_repair_backup_and_uninstall(tmp_path, suffix):
    path = tmp_path / f"config.{suffix}"
    original = (
        '{"theme":"dark","mcpServers":{"other":{"command":"keep"}}}'
        if suffix == "json"
        else '# [mcp_servers.openapple] old example\ntheme = "dark"\n[mcp_servers.other]\ncommand = "keep"\n'
    )
    path.write_text(original)
    update_config(path)
    first = path.read_text()
    update_config(path)
    assert path.read_text() == first
    data = json.loads(first) if suffix == "json" else tomlkit.parse(first)
    key = "mcpServers" if suffix == "json" else "mcp_servers"
    assert data["theme"] == "dark"
    assert data[key]["other"]["command"] == "keep"
    assert data[key]["openapple"]["command"] == sys.executable
    assert any(p.read_text() == original for p in tmp_path.glob("*.bak"))
    if suffix == "toml":
        assert "# [mcp_servers.openapple] old example" in first
    update_config(path, remove=True)
    after = json.loads(path.read_text()) if suffix == "json" else tomlkit.parse(path.read_text())
    assert "openapple" not in after[key] and "other" in after[key]


def test_dry_run_and_selected_target(tmp_path, capsys):
    assert install_agents("codex", dry_run=True)
    assert not list(tmp_path.glob("*.toml"))
    assert install_agents("codex")
    assert (tmp_path / "CODEX.toml").is_file()
    assert not (tmp_path / "CLAUDE.json").exists()
    assert not (tmp_path / "AGY.json").exists()
    assert not (tmp_path / "GEMINI.json").exists()


def test_gemini_setup_keeps_existing_settings(tmp_path):
    path = tmp_path / "GEMINI.json"
    path.write_text('{"security":{"auth":{"selectedType":"oauth-personal"}}}')
    assert install_agents("gemini")
    data = json.loads(path.read_text())
    assert data["security"]["auth"]["selectedType"] == "oauth-personal"
    assert data["mcpServers"]["openapple"]["args"] == ["-m", "openapple.server"]


@pytest.mark.parametrize(
    "original", ["", "# Mine\n\nBe kind.\n", "No last newline", "# Mine\r\nBe kind.\r\n"]
)
def test_codex_rule_keeps_the_users_own_instructions(tmp_path, original):
    path = tmp_path / "AGENTS.md"
    if original:
        path.write_bytes(original.encode())
    assert install_agents("codex", dry_run=True)
    assert path.exists() == bool(original)
    assert install_agents("codex")
    first = path.read_bytes().decode()
    assert first.startswith(original) and "petition_for_apple" in first
    assert install_agents("codex")
    assert path.read_bytes().decode() == first
    path.write_bytes((first + "Added later\n").encode())
    assert install_agents("codex", remove=True)
    after = path.read_bytes().decode()
    assert "openapple" not in after.lower() and after.endswith("Added later\n")
    assert after.startswith(original)


def test_codex_rule_is_removed_with_the_file_it_created(tmp_path):
    assert install_agents("codex")
    assert install_agents("codex", remove=True)
    assert not (tmp_path / "AGENTS.md").exists()


def test_damaged_codex_rule_is_left_alone(tmp_path, capsys):
    path = tmp_path / "AGENTS.md"
    path.write_text("<!-- openapple:start -->\nmine\n")
    assert install_agents("codex")
    assert path.read_text() == "<!-- openapple:start -->\nmine\n"
    assert "damaged" in capsys.readouterr().err
    assert not install_agents("codex", remove=True)


def test_other_agents_get_no_rule_file(tmp_path):
    assert install_agents("claude")
    assert not (tmp_path / "AGENTS.md").exists()


def test_atomic_failure_keeps_original(tmp_path):
    path = tmp_path / "config.json"
    path.write_text('{"keep":true}')
    with patch("openapple.installer.os.replace", side_effect=OSError("disk failure")), pytest.raises(OSError):
        update_config(path)
    assert path.read_text() == '{"keep":true}'


def test_doctor_is_read_only_and_honest(capsys):
    assert run_doctor(json_output=True) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["desktop"] == "not running"
    assert all(value == "not configured" for value in report["agents"].values())
    assert not Path(os.environ["OPENAPPLE_DATA_DIR"]).exists()


@pytest.mark.parametrize(
    "count,name", [(0, "Barren Soil"), (5, "Sprouting Seedling"), (100, "Ancient Grove")]
)
def test_rank_boundaries(count, name):
    assert get_orchard_level(count)["name"] == name


def test_equal_timestamps_use_transactional_decision_order(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    rows = [engine.create(str(i)) for i in range(3)]
    with patch("openapple.engine.time.time", return_value=1000000):
        for row, decision in zip(rows, ["approved", "rejected", "approved"]):
            engine.decide(row["id"], decision)
    state = engine.state
    assert state["current_streak"] == 1
    assert [row["state"] for row in state["history"]] == ["approved", "rejected", "approved"]


def test_mcp_cancellation_cancels_desktop_receipt():
    from openapple.gui import await_review

    calls = []

    def bridge(method, route, payload=None):
        calls.append((method, route))
        return {"state": "pending"}

    async def exercise():
        with anyio.fail_after(5):
            async with anyio.create_task_group() as tasks:
                tasks.start_soon(await_review, "Work", "codex", "Fuji")
                while not calls:
                    await anyio.sleep(0.01)
                tasks.cancel_scope.cancel()

    with (
        patch("openapple.gui.ensure_tray_running", return_value=True),
        patch("openapple.gui.bridge_request", side_effect=bridge),
    ):
        anyio.run(exercise)
    assert calls[-1][0] == "POST" and calls[-1][1].endswith("/cancel")


def test_lost_submit_response_attempts_cancel_and_reports_receipt():
    with (
        patch("openapple.gui.ensure_tray_running", return_value=True),
        patch(
            "openapple.gui.bridge_request", side_effect=[DesktopUnavailable("Lost response"), {}]
        ) as bridge,
    ):
        with pytest.raises(DesktopUnavailable, match="receipt"):
            launch_gui("Work", wait=True)
    assert bridge.call_args.args[1].endswith("/cancel")


@pytest.mark.parametrize("command", [["--help"], ["--version"], ["status"]])
def test_legacy_editable_launcher_can_run_core_commands_without_site_packages(command):
    result = subprocess.run(
        [sys.executable, "-S", "-m", "openapple.cli", *command],
        cwd=Path(__file__).resolve().parents[1],
        env=dict(os.environ),
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert "Traceback" not in result.stderr


def test_missing_setup_dependency_reports_exact_interpreter_repair():
    result = subprocess.run(
        [sys.executable, "-S", "-m", "openapple.cli", "doctor", "--json"],
        cwd=Path(__file__).resolve().parents[1],
        env=dict(os.environ),
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 1
    assert "Traceback" not in result.stderr
    assert "tomlkit>=0.13,<1" in result.stderr
    assert sys.executable in result.stderr
    assert "pip install" in result.stderr
    assert not result.stdout


def test_migration_accepts_mixed_historical_schemas(tmp_path):
    path = tmp_path / "ledger.json"
    history = [
        {
            "task_summary": "Oldest format",
            "agent": "codex",
            "variety": "Fuji",
            "operator_feedback": "Verified",
            "timestamp": 1760000000.125,
            "approved": True,
        },
        {"task": "Python format", "timestamp": "2026-11-01 10:00", "approved": False, "note": "Needs work"},
        {"task": "Desktop format", "timestamp": "2026-11-02T10:00:00.000Z", "approved": True},
    ]
    original = json.dumps({"total_apples": 2, "history": history}).encode()
    path.write_bytes(original)
    state = OpenAppleEngine(path).state
    assert state["total_apples"] == 2
    assert len(state["history"]) == 3
    assert state["history"][0]["task"] == "Oldest format"
    assert state["history"][0]["note"] == "Verified"
    assert state["history"][0]["variety"] == "Fuji"
    assert state["history"][0]["created"] == 1760000000.125
    assert state["current_streak"] == 1
    assert path.read_bytes() == original
    assert path.with_suffix(".json.pre-sqlite.bak").read_bytes() == original
    assert OpenAppleEngine(path).state["total_apples"] == 2


def test_historical_text_is_not_subject_to_new_submission_rules(tmp_path):
    path = tmp_path / "ledger.json"
    tasks = ["", " padded task ", "x" * 4001]
    path.write_text(
        json.dumps(
            {
                "total_apples": 3,
                "history": [
                    {"task_summary": task, "timestamp": 1760000000 + index, "approved": True}
                    for index, task in enumerate(tasks)
                ],
            }
        )
    )
    engine = OpenAppleEngine(path)
    assert [row["task"] for row in engine.state["history"]] == tasks
    with pytest.raises(LedgerError):
        engine.create("")


@pytest.mark.parametrize("stamp", [None, True, float("nan"), float("inf"), "invalid"])
def test_unsupported_legacy_dates_preserve_data_and_identify_row(tmp_path, stamp):
    path = tmp_path / "ledger.json"
    original = json.dumps(
        {"total_apples": 1, "history": [{"task_summary": "Work", "timestamp": stamp, "approved": True}]}
    )
    path.write_text(original)
    with pytest.raises(LedgerError, match="entry 1"):
        OpenAppleEngine(path)
    assert path.read_text() == original


def test_manual_feed_records_named_recipient_and_delivery_once(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    row = engine.create("Good work", source="client")
    row = engine.assign(row["id"], "Codex", "Codex · OpenApple conversation")
    assert row["agent"] == "Codex"
    assert row["recipient"] == "Codex · OpenApple conversation"
    assert engine.create("Good work", source="client", request_id=row["id"])["id"] == row["id"]
    with pytest.raises(LedgerError):
        engine.delivery(row["id"], "sent")
    engine.decide(row["id"], "approved")
    engine.delivery(row["id"], "sending")
    result = engine.delivery(row["id"], "sent")
    assert result["delivery_status"] == "sent"
    assert engine.delivery(row["id"], "sent")["id"] == row["id"]
    with pytest.raises(LedgerError):
        engine.delivery(row["id"], "sending")
    assert engine.state["total_apples"] == 1


def test_operator_can_switch_a_generic_feed_between_agents(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    row = engine.create("Good work", source="client")
    engine.assign(row["id"], "Claude", "Claude · terminal")
    with pytest.raises(LedgerError, match="requested for Claude"):
        engine.assign(row["id"], "Codex", "Codex · terminal")
    assert engine.assign(row["id"], "Codex", "Codex · terminal", switching=True)["agent"] == "Codex"
    chat = engine.create("Finished", source="mcp", agent="Claude")
    with pytest.raises(LedgerError):
        engine.assign(chat["id"], "Codex", "Codex · terminal", switching=True)


def test_mcp_receipt_stays_bound_to_the_requesting_chat(tmp_path):
    engine = OpenAppleEngine(tmp_path / "db.sqlite3")
    row = engine.create("Finished feature", source="mcp", agent="Claude")
    with pytest.raises(LedgerError):
        engine.assign(row["id"], "Codex", "A different chat")
    engine.decide(row["id"], "approved")
    assert engine.delivery(row["id"], "mcp")["agent"] == "Claude"


def test_approved_mcp_apple_asks_its_recipient_for_a_chat_reaction():
    result = {
        "state": "approved",
        "agent": "Codex",
        "task": "Good work",
        "variety": "Fuji",
        "id": "receipt",
        "note": "Beautiful fix",
    }
    with patch("openapple.server.prompt_operator", new=AsyncMock(return_value=result)):
        response = anyio.run(petition_for_apple, "Good work", "Fuji", "Codex")
    assert "for YOU, Codex" in response
    assert "React to the apple in your next message in this conversation" in response
    assert "Fuji" in response and "Beautiful fix" in response
    assert "do not petition again" in response


@pytest.mark.parametrize("encoding", ["cp1252:strict", "ascii:strict"])
def test_backend_and_cli_use_utf8_despite_a_legacy_code_page(tmp_path, encoding):
    env = {**os.environ, "OPENAPPLE_DATA_DIR": str(tmp_path), "PYTHONIOENCODING": encoding, "PYTHONUTF8": "0"}
    task = "Fixed café — done 🍏"
    receipt = str(uuid.uuid4())
    messages = [
        {"id": 1, "operation": "create", "arguments": {"task": task, "request_id": receipt}},
        {"id": 2, "operation": "decide", "arguments": {"request_id": receipt, "outcome": "approved"}},
    ]
    backend = subprocess.run(
        [sys.executable, "-m", "openapple.backend"],
        input="".join(json.dumps(m, ensure_ascii=False) + "\n" for m in messages).encode(),
        capture_output=True,
        env=env,
    )
    assert json.loads(backend.stdout.splitlines()[0])["result"]["task"] == task, backend.stderr
    status = subprocess.run([sys.executable, "-m", "openapple.cli", "status"], capture_output=True, env=env)
    assert status.returncode == 0, status.stderr
    assert json.loads(status.stdout.decode("utf-8"))["history"][0]["task"] == task


def test_operator_can_give_a_different_apple_than_requested(tmp_path):
    engine = OpenAppleEngine(tmp_path / "orchard.sqlite3")
    row = engine.create("Tidy work", "Claude", "Fuji", source="client")
    result = engine.decide(row["id"], "approved", variety="Envy")
    assert result["variety"] == "Envy"
    assert engine.create("Tidy work", "Claude", "Fuji", request_id=row["id"], source="client") == result
    other = engine.create("More work", "Claude", "Fuji")
    assert engine.decide(other["id"], "approved")["variety"] == "Fuji"
    with pytest.raises(LedgerError):
        engine.decide(engine.create("Next")["id"], "approved", variety=" ")


@pytest.mark.parametrize(
    ("work", "variety"),
    [
        ("✳ Fix the parser", "Cosmic Crisp"),
        ("Fix README typo", "Golden Delicious"),
        ("Add dropdown to overlay", "Pink Lady"),
        ("Lint cleanup", "Granny Smith"),
        ("Migrate ledger to SQLite", "McIntosh"),
        ("Release 0.4.0", "Envy"),
        ("Claude Code", "Honeycrisp"),
        ("", "Honeycrisp"),
    ],
)
def test_auto_matches_the_apple_to_the_work(work, variety):
    assert suggest_variety(work) == variety


def test_pinned_apple_survives_a_restart_and_can_return_to_auto(tmp_path):
    path = tmp_path / "orchard.sqlite3"
    assert OpenAppleEngine(path).choice() == ""
    OpenAppleEngine(path).choose("Envy")
    assert OpenAppleEngine(path).choice() == "Envy"
    OpenAppleEngine(path).choose("")
    assert OpenAppleEngine(path).choice() == ""


def test_every_apple_has_a_short_menu_tag():
    assert all(0 < len(v.tag) <= 20 and "&" not in v.tag for v in list_varieties())


def test_long_unicode_tasks_are_not_inflated_by_json_escapes(tmp_path, monkeypatch):
    from openapple import gui

    monkeypatch.setenv("OPENAPPLE_DATA_DIR", str(tmp_path))
    (tmp_path / "bridge.token").write_text("a" * 64, encoding="utf-8")
    sent = {}

    class Opener:
        def open(self, request, timeout):
            sent["body"] = request.data
            sent["origin"] = request.get_header("X-openapple-origin")
            raise OSError("stop here")

    monkeypatch.setattr(gui.urllib.request, "build_opener", lambda *_: Opener())
    with pytest.raises(gui.DesktopUnavailable):
        gui.bridge_request("POST", "/petitions", {"task": "漢" * 4000})
    assert len(sent["body"]) < 16384
    assert json.loads(sent["body"])["task"] == "漢" * 4000
    assert sent["origin"] == str(os.getpid())


def test_agents_are_told_when_to_ask_for_an_apple() -> None:
    assert mcp.instructions == INSTRUCTIONS
    # Codex shows its model only about the first 200 characters.
    assert "call petition_for_apple" in INSTRUCTIONS[:180]
    assert "do not ask again for the same work" in INSTRUCTIONS
