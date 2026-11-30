#!/usr/bin/env python3
"""Run the installer against real release archives and simulated host services."""
import json
import os
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

home = Path.home()
state = home / ".local/state/osota"
units = home / ".config/systemd/user"
share = home / ".local/share/osota"
runtime = home / "run"
fixtures = home / "fixture"
repository = Path(__file__).resolve().parent.parent


def mock(command, args):
    if command == "curl":
        url = next(arg for arg in args if arg.startswith("https://"))
        if url.endswith("/releases/latest"):
            print('{"tag_name":"v0.1.0"}')
        else:
            content = (Path("/release") / url.split("/")[-1]).read_bytes()
            if os.environ.get("OSOTA_CORRUPT") and url.endswith(".tar.gz"):
                content += b"corrupted"
            Path(args[args.index("-o") + 1]).write_bytes(content)
    elif command == "tailscale":
        if args[0] == "status":
            print(json.dumps({
                "BackendState": "Running",
                "Self": {"DNSName": "fixture.example.ts.net.", "TailscaleIPs": ["127.0.0.1"], "UserID": 1},
                "User": {"1": {"LoginName": "owner@example.test"}},
            }))
        elif args[0] == "cert":
            paths = dict(arg[2:].split("=", 1) for arg in args[1:] if arg.startswith("--"))
            subprocess.run([
                "openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
                "-nodes", "-days", "2", "-subj", "/CN=" + args[-1],
                "-addext", "subjectAltName=DNS:" + args[-1],
                "-out", paths["cert-file"], "-keyout", paths["key-file"],
            ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            return 2
    elif command == "docker":
        if os.environ.get("OSOTA_NO_DOCKER"):
            print("Unexpected Docker invocation in host mode", file=sys.stderr)
            return 1
        if args[0] == "info":
            print("fixture")
        elif args[:2] == ["image", "inspect"]:
            label = fixtures / args[-1].split(":")[-1]
            if not label.exists():
                return 1
            print(label.read_text())
        elif args[:2] == ["container", "ls"]:
            removing = fixtures / "container-removing"
            if removing.exists():
                remaining = int(removing.read_text())
                print("old-osota-container")
                if remaining > 1:
                    removing.write_text(str(remaining - 1))
                else:
                    removing.unlink()
        elif args[0] == "build":
            tag = args[args.index("-t") + 1].split(":")[-1]
            (fixtures / tag).write_text(args[args.index("--label") + 1].split("=", 1)[1])
            with (fixtures / "builds").open("a") as log:
                print(tag, file=log)
        else:
            return 2
    elif command == "loginctl":
        print("yes")
    elif command == "tmux":
        return 0
    elif command == "sleep":
        return 0
    elif command == "systemctl":
        with (fixtures / "systemctl").open("a") as log:
            print(" ".join(args), file=log)
        action, unit = args[1], args[-1]
        active, enabled = fixtures / (unit + ".active"), fixtures / (unit + ".enabled")
        if action == "is-active":
            return int(not active.exists())
        if action == "is-enabled":
            return int(not enabled.exists())
        if action == "disable":
            enabled.unlink(missing_ok=True)
        if action == "stop":
            for stopped in args[2:]:
                flag = fixtures / (stopped + ".active")
                if (stopped == "osota-workspace.service" and flag.exists()
                        and "--name osota-workspace" in (units / stopped).read_text()):
                    (fixtures / "container-removing").write_text("2")
                flag.unlink(missing_ok=True)
        if action == "enable":
            if unit == "osota-workspace.service" and "--now" in args and os.environ.get("OSOTA_FAIL_WORKSPACE"):
                return 1
            enabled.touch()
        if action == "start" or action == "enable" and "--now" in args:
            if unit == "osota-workspace.service" and (fixtures / "container-removing").exists():
                print("Container name is still in use", file=sys.stderr)
                return 1
            active.touch()
            if unit == "osota.service":
                (state / "data/workspace").mkdir(parents=True, exist_ok=True)
            else:
                path = runtime / "osota/terminal.sock"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.unlink(missing_ok=True)
                with socket.socket(socket.AF_UNIX) as relay:
                    relay.bind(str(path))
    else:
        return 2
    return 0


def test():
    fixtures.mkdir()
    with tempfile.TemporaryDirectory() as directory, socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = str(listener.getsockname()[1])
        for command in ("curl", "tailscale", "systemctl", "docker", "loginctl", "sleep", "tmux"):
            (Path(directory) / command).symlink_to(Path(__file__).resolve())
        env = dict(os.environ, PATH=directory + ":" + os.environ["PATH"], XDG_RUNTIME_DIR=str(runtime))

        def install(*args, expected=0, **extra):
            result = subprocess.run(["bash", "-s", "--", "--port", port, *args],
                                    input=(repository / "install.sh").read_bytes(),
                                    env=dict(env, **extra), capture_output=True)
            assert result.returncode == expected, (result.stdout, result.stderr)
            return result.stdout + result.stderr

        assert b"with host Terminal" in install("--check", OSOTA_NO_DOCKER="1")
        assert not units.exists()
        assert b"Release checksum mismatch" in install("--check", expected=1, OSOTA_CORRUPT="1")
        if len(sys.argv) > 1 and sys.argv[1] == "--fresh-host":
            assert b"with host Terminal" in install(OSOTA_NO_DOCKER="1")
            assert "-login-shell" in (units / "osota-workspace.service").read_text()
            assert "OSOTA_TERMINAL_MODE=host" in (state / "config").read_text()
            assert not (fixtures / "builds").exists()
            print("Fresh host-mode install passed without Docker.")
            return
        assert b"with container Terminal" in install("--terminal", "container")
        assert (share / "current").resolve().name == "v0.1.0"
        marker = state / "data/workspace/keep.txt"
        marker.write_text("persistent")
        previous = (fixtures / "systemctl").read_text()
        assert b"with container Terminal" in install()
        calls = (fixtures / "systemctl").read_text()[len(previous):]
        assert "stop " not in calls and (fixtures / "builds").read_text().splitlines() == ["v0.1.0"]
        config = state / "config"
        config.write_text(config.read_text().replace("OSOTA_TERMINAL_MODE=container\n", ""))
        assert b"Pass --upgrade" in install("--version", "v0.2.0", expected=1)
        assert b"with container Terminal" in install("--version", "v0.2.0", "--upgrade")
        assert (share / "current").resolve().name == "v0.2.0"
        failed = install("--version", "v0.3.0", "--upgrade", expected=1, OSOTA_FAIL_WORKSPACE="1")
        assert b"Restoring the previous service configuration" in failed
        assert (share / "current").resolve().name == "v0.2.0", (failed, (share / "current").resolve())
        for unit in ("osota.service", "osota-workspace.service"):
            assert (fixtures / (unit + ".active")).exists()
        assert marker.read_text() == "persistent"
        assert b"with host Terminal" in install("--version", "v0.4.0", "--terminal", "host", "--upgrade")
        assert "-login-shell" in (units / "osota-workspace.service").read_text()
        assert "OSOTA_TERMINAL_MODE=host" in (state / "config").read_text()
        assert marker.read_text() == "persistent"
        assert b"with host Terminal" in install("--version", "v0.4.0", OSOTA_NO_DOCKER="1")
        print("Installer checks passed: checksum validation, original container mode, upgrade guard, delayed cleanup, rollback, and migration to host mode.")


if __name__ == "__main__":
    command = Path(sys.argv[0]).name
    if command == "test-installer.py":
        test()
    else:
        sys.exit(mock(command, sys.argv[1:]))
