"""Install this Mac's private Canopy app, standalone bridge and Codex skill."""

import fcntl
import json
import os
import platform
import plistlib
import shlex
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

os.umask(0o077)
base = Path(__file__).resolve().parents[1]
home = Path.home()
support = home / "Library/Application Support/Canopy"
# An existing Codex process may have the 2.1 native module memory-mapped.
# A distinct bridge lets it finish without changing the bytes it is using.
bridge = support / "Bridge 2.2"
prior_bridge = support / "Bridge 2"
legacy_bridge = support / "Bridge"
backups = support / "Before Canopy 2.2"
skill = home / ".agents/skills/canopy"
binary = home / ".local/bin/canopy"
node = shutil.which("node")
if (
    not node
    or int(subprocess.check_output([node, "-p", 'process.versions.node.split(".")[0]']))
    < 22
):
    raise RuntimeError("Canopy needs a local Node runtime with node:sqlite.")
subprocess.run(
    [node, "-e", "if(!require('node:sqlite').DatabaseSync)process.exit(1)"], check=True
)
config = Path(os.environ.get("CODEX_HOME", str(home / ".codex"))) / "config.toml"
bundle_id = "uk.canopy.diskspace.v22"
app = home / "Applications/Canopy 2.2.app"
built = base / "out-v22/Canopy 2.2.app"
if platform.system() != "Darwin" or platform.machine() != "arm64":
    raise RuntimeError("This build is for Apple silicon Macs.")
script = bridge / "canopy-mcp.cjs"
configure = "--configure-codex" in sys.argv
cli_header = b"# Canopy private local command"
marker = b"uk.canopy.diskspace\n"


def private_folder(path):
    if path.is_symlink():
        raise RuntimeError("Unexpected folder link at " + str(path))
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    if not path.is_dir() or path.stat().st_uid != os.getuid():
        raise RuntimeError("Expected an owner-controlled folder")


def write_owned(path, body, mode=0o600, original=None):
    if path.is_symlink() or path.exists() and not path.is_file():
        raise RuntimeError("Unexpected file type at " + str(path))
    creating = not path.exists()
    flags = os.O_RDWR | os.O_NOFOLLOW
    if creating:
        flags |= os.O_CREAT | os.O_EXCL
    with os.fdopen(os.open(path, flags, mode), "r+b") as out:
        fcntl.flock(out, fcntl.LOCK_EX)
        info = os.fstat(out.fileno())
        if info.st_uid != os.getuid() or info.st_nlink != 1:
            raise RuntimeError("Unexpected owner or file links.")
        previous = out.read()
        if original is not None and previous != original:
            raise RuntimeError(
                "Canopy settings changed during installation. Re-run the check."
            )
        if previous == body:
            return
        try:
            out.seek(0)
            out.write(body)
            out.truncate()
            out.flush()
            os.fsync(out.fileno())
            if path != config:
                os.fchmod(out.fileno(), mode)
        except Exception:
            out.seek(0)
            out.write(previous)
            out.truncate()
            out.flush()
            os.fsync(out.fileno())
            raise
    if path.read_bytes() != body:
        raise RuntimeError("Could not verify the installed Canopy file.")


def verify(path):
    subprocess.run(
        ["/usr/bin/codesign", "--verify", "--deep", "--strict", str(path)], check=True
    )
    if path.suffix == ".app":
        if (
            path.is_symlink()
            or plistlib.loads((path / "Contents/Info.plist").read_bytes())[
                "CFBundleIdentifier"
            ]
            != bundle_id
        ):
            raise RuntimeError("An unrelated app has this name. Left it untouched.")
        if path == built:
            for label, folder in [
                ("canopy-system.node", "build"),
                ("desktop.cjs", "dist"),
                ("canopy-verify.cjs", "dist"),
                ("UI/index.html", "dist"),
                ("UI/app.css", "dist"),
                ("UI/app.js", "dist"),
            ]:
                if (path / "Contents/Resources" / label).read_bytes() != (
                    base / folder / Path(label).name
                ).read_bytes():
                    raise RuntimeError("Rebuild the current Canopy 2.2 resources.")
        if (
            path == built
            and (path / "Contents/Resources/canopy-transfer").read_bytes()
            != (base / "build/canopy-transfer").read_bytes()
        ):
            raise RuntimeError("Repackage the current transfer helper.")
        if (path / "Contents/Resources/canopy-scan").read_bytes() != (
            base / "build/canopy-scan"
        ).read_bytes() and path == built:
            raise RuntimeError(
                "The scanner changed since the last package. Rebuild the app."
            )


for dest in [bridge, skill]:
    if dest.is_symlink() or (
        dest.exists()
        and (
            not (dest / ".canopy-local").is_file()
            or (dest / ".canopy-local").read_bytes() != marker
        )
    ):
        raise RuntimeError("A different installation owns " + str(dest))
if (
    binary.is_symlink()
    or binary.exists()
    and cli_header not in binary.read_bytes()[:90]
):
    raise RuntimeError("A different command already uses this name.")

if configure:
    if config.is_symlink():
        raise RuntimeError("Cannot update a symlinked configuration.")
    old = config.read_bytes() if config.exists() else b""
    new = old
    settings = tomllib.loads(old.decode())
    servers = settings.setdefault("mcp_servers", {})
    if "canopy" not in servers:
        servers["canopy"] = {
            "command": node,
            "args": [str(script)],
            "tool_timeout_sec": 240,
        }
        extra = (
            "\n\n[mcp_servers.canopy]\ncommand = "
            + json.dumps(node)
            + "\nargs = "
            + json.dumps([str(script)])
            + "\ntool_timeout_sec = 240\n"
        )
        new += extra.encode()
    else:
        entry = servers["canopy"]
        if (
            entry.get("command") != node
            or entry.get("args")
            not in (
                [str(script)],
                [str(prior_bridge / "canopy-mcp.cjs")],
                [str(legacy_bridge / "canopy-mcp.cjs")],
            )
            or not entry.get("enabled", True)
        ):
            raise RuntimeError(
                "An existing Canopy MCP configuration is different or disabled."
            )
        if entry["args"] != [str(script)]:
            old_arg = json.dumps(entry["args"]).encode()
            if old.count(old_arg) != 1:
                raise RuntimeError(
                    "Unexpected Canopy configuration format. No user settings changed."
                )
            new = old.replace(old_arg, json.dumps([str(script)]).encode(), 1)
            entry["args"] = [str(script)]
    if tomllib.loads(new.decode()) != settings:
        raise RuntimeError("Unrelated Codex settings would have changed.")

private_folder(support)
private_folder(backups)
verify(base / "build/canopy-scan")
verify(base / "build/canopy-transfer")
verify(base / "build/canopy-system.node")
for current, label in [(bridge, "Bridge 2.2"), (binary, "canopy"), (skill, "skill")]:
    archive = backups / label
    if current.exists() and not archive.exists():
        if current.is_symlink():
            raise RuntimeError("Unexpected linked installation.")
        subprocess.run(["/usr/bin/ditto", current, archive], check=True)
if configure and old != new and not (backups / "canopy-registration.json").exists():
    previous = tomllib.loads(old.decode()).get("mcp_servers", {}).get("canopy", {})
    write_owned(
        backups / "canopy-registration.json",
        json.dumps(
            {
                k: previous[k]
                for k in ["command", "args", "tool_timeout_sec"]
                if k in previous
            }
        ).encode(),
    )
if "--bridge-only" not in sys.argv:
    verify(built)
    private_folder(app.parent)
    if app.is_symlink():
        raise RuntimeError("A linked application already exists.")
    if app.exists():
        verify(app)
    if (
        subprocess.run(["/usr/bin/pgrep", "-qx", "Canopy 2[.]2"], check=False).returncode
        == 0
    ):
        raise RuntimeError("Quit Canopy 2.2 before installing an updated build.")
    # Install alongside prior versions. No renames or removal of an existing app.
    subprocess.run(["/usr/bin/ditto", built, app], check=True)
    verify(app)
    print("Verified", app)
private_folder(bridge)
write_owned(bridge / ".canopy-local", marker)
for target, source, mode in [
    ("canopy-scan", "build/canopy-scan", 0o700),
    ("canopy-system.node", "build/canopy-system.node", 0o700),
    ("canopy-mcp.cjs", "dist/canopy-mcp.cjs", 0o600),
    ("canopy-cli.cjs", "dist/canopy-cli.cjs", 0o600),
    ("canopy-verify.cjs", "dist/canopy-verify.cjs", 0o600),
]:
    write_owned(bridge / target, (base / source).read_bytes(), mode)
verify(bridge / "canopy-scan")
verify(bridge / "canopy-system.node")
private_folder(binary.parent)
write_owned(
    binary,
    b"#!/bin/sh\n"
    + cli_header
    + b"\n"
    + (
        "exec "
        + shlex.quote(node)
        + " "
        + shlex.quote(str(bridge / "canopy-cli.cjs"))
        + ' "$@"\n'
    ).encode(),
    0o700,
)
print("Installed standalone MCP and CLI", binary)
if configure:
    private_folder(skill)
    write_owned(skill / ".canopy-local", marker)
    for dest, src in [
        ("SKILL.md", "codex/canopy/SKILL.md"),
        ("agents/openai.yaml", "codex/canopy/agents/openai.yaml"),
        ("assets/canopy.svg", "assets/Canopy.svg"),
        ("assets/canopy.png", "build/Canopy.iconset/icon_128x128@2x.png"),
    ]:
        private_folder((skill / dest).parent)
        write_owned(skill / dest, (base / src).read_bytes())
    private_folder(config.parent)
    if old != new:
        write_owned(config, new, original=old)
    if tomllib.loads(config.read_text()) != settings:
        raise RuntimeError("Codex settings did not match expected values.")
    print(
        "Registered Canopy and installed its personal skill. Other MCP configurations preserved:",
        len(servers) - 1,
    )
