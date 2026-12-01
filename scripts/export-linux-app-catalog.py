#!/usr/bin/env python3
"""Export menu-visible Linux apps, without native launch commands, as JSON."""
from collections import Counter
import json
from pathlib import Path
import shlex
import sys
from urllib.parse import urlsplit

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio

def direct_website(app):
    if app.get_executable() != "omarchy-launch-webapp":
        return None
    try:
        cmd = shlex.split(app.get_commandline() or "")
        if len(cmd) != 2 or cmd[0] != "omarchy-launch-webapp":
            return None
        address = cmd[1]
        url = urlsplit(address)
        if (url.scheme == "https" and url.hostname and url.username is None and
                not any(c.isspace() or c == "\\" for c in address)):
            return address
    except ValueError:
        pass
    return None


# Optional arguments are local X11/Wayland allowlist files. Export their labels only.
allowed = {entry["label"] for path in sys.argv[1:] for entry in json.loads(Path(path).read_text())}
apps = [app for app in Gio.AppInfo.get_all() if app.should_show()]
counts = Counter(app.get_name() for app in apps)
rows = []
for app in apps:
    name, desktop_id = app.get_name(), app.get_id()
    label = f"{name} ({desktop_id.removesuffix('.desktop')})" if counts[name] > 1 and desktop_id else name
    row = {"label": label}
    if label in allowed:
        row["native"] = True
    elif url := direct_website(app):
        row["url"] = url
    rows.append(row)
print(json.dumps(sorted(rows, key=lambda row: (row["label"].casefold(), row["label"])), ensure_ascii=False))
