"""Check the private bridge upgrade using a new home and fabricated settings."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tomllib


def check_upgrade(root):
    root = root.resolve()
    assert root != Path.home().resolve()
    settings = root / ".codex" / "config.toml"
    support = root / "Library/Application Support/Canopy"
    older = support / "Bridge 2"
    updated = support / "Bridge 2.2"
    registration = support / "Before Canopy 2.2/canopy-registration.json"
    fake_cli = root / ".local/bin/canopy"
    skill = root / ".agents/skills/canopy"
    node = shutil.which("node")
    assert node
    env = {"HOME": str(root), "CODEX_HOME": str(settings.parent), "PATH": os.environ["PATH"]}
    assert subprocess.check_output(
        [sys.executable, "-c", "from pathlib import Path; print(Path.home())"],
        env=env, text=True
    ).strip() == str(root)

    def install(success):
        response = subprocess.run(
            [sys.executable, "scripts/install-local.py", "--bridge-only", "--configure-codex"],
            env=env, capture_output=True, text=True, timeout=60
        )
        assert (response.returncode == 0) == success, response.stderr[-400:]
        return response.stderr

    settings.parent.mkdir()
    for folder in (older, fake_cli.parent, skill):
        folder.mkdir(parents=True)
    previous = older / "canopy-mcp.cjs"
    previous.write_text("test-only previous version")
    fake_cli.write_text("# Canopy private local command\n# old wrapper\n")
    (skill / ".canopy-local").write_bytes(b"uk.canopy.diskspace\n")
    (skill / "SKILL.md").write_text("test-only previous skill")
    # The unrelated entry, ordering, comments and user-specified timeout must survive.
    prefix = '[mcp_servers.example]\ncommand = "/bin/echo"\nargs = ["fixture"]\n\n'
    suffix = '\ntool_timeout_sec = 220\nenabled = true\n# leave this comment\n'
    start = prefix + "[mcp_servers.canopy]\ncommand = " + json.dumps(node) + "\nargs = "
    wrong = start + '["unrelated-server"]' + suffix
    settings.write_text(wrong)
    assert "different or disabled" in install(False)
    assert settings.read_text() == wrong and not updated.exists()
    settings.write_text(start + json.dumps([str(previous)]) + suffix)
    install(True)
    assert json.loads(registration.read_text())["args"] == [str(previous)]
    expected = start + json.dumps([str(updated / "canopy-mcp.cjs")]) + suffix
    assert settings.read_text() == expected
    assert tomllib.loads(expected)["mcp_servers"]["canopy"]["tool_timeout_sec"] == 220
    assert previous.read_text() == "test-only previous version"
    assert (registration.parent / "skill/SKILL.md").read_text() == "test-only previous skill"
    assert "# old wrapper" in (registration.parent / "canopy").read_text()
    assert (skill / "SKILL.md").read_bytes() == Path("codex/canopy/SKILL.md").read_bytes()
    assert (updated / "canopy-mcp.cjs").read_bytes() == Path("dist/canopy-mcp.cjs").read_bytes()
    assert str(updated) in fake_cli.read_text()
    changed = settings.stat().st_mtime_ns
    install(True)
    assert settings.read_text() == expected and settings.stat().st_mtime_ns == changed
    assert json.loads(registration.read_text())["args"] == [str(previous)]


if __name__ == "__main__":
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="canopy-installer-") as folder:
        check_upgrade(Path(folder))
    print("Installer · conflict refusal, isolated upgrade, previous files, settings and repeat install passed.")
