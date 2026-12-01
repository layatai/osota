#!/usr/bin/env python3
"""Export menu-visible Linux app names, without launch commands, as JSON."""
from collections import Counter
import json

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio

apps = [(app.get_name(), app.get_id()) for app in Gio.AppInfo.get_all() if app.should_show()]
counts = Counter(name for name, _ in apps)
names = [f"{name} ({desktop_id.removesuffix('.desktop')})" if counts[name] > 1 and desktop_id else name
         for name, desktop_id in apps]
print(json.dumps(sorted(names, key=lambda name: (name.casefold(), name)), ensure_ascii=False))
