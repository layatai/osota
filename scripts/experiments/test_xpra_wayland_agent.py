"""Portable regression checks; the real compositor is exercised by the Chrome preview."""
import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest
from types import SimpleNamespace


spec = importlib.util.spec_from_file_location("wayland_preview", pathlib.Path(__file__).with_name("xpra-wayland-agent.py"))
agent = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = agent
spec.loader.exec_module(agent)


class WaylandPreviewTests(unittest.TestCase):
    def test_popup_commit_keeps_position_separate_from_size(self):
        desktop = agent.Desktop.__new__(agent.Desktop)
        desktop.surfaces = {
            1: agent.Surface(SimpleNamespace(wid=1)),
            2: agent.Surface(SimpleNamespace(wid=2), parent=1, popup=True),
            3: agent.Surface(SimpleNamespace(wid=3), parent=2, popup=True, position=(5, 7)),
        }
        desktop.dirty = set()
        desktop.popup_commit(2, True, (20, 82), (317, 383), True)
        self.assertEqual(desktop.surfaces[2].size, (317, 383))
        self.assertEqual(desktop.root_position(3), (1, 25, 89))
        self.assertEqual(desktop.dirty, {1})

    def test_queued_input_cannot_reach_an_unmapped_window(self):
        desktop = agent.Desktop.__new__(agent.Desktop)
        desktop.windows = {"1": {"id": "1"}}
        desktop.surfaces = {1: agent.Surface(SimpleNamespace(wid=1), visible=True)}
        desktop.dirty = set()
        desktop.destroy(1)
        self.assertEqual(desktop.execute({"kind": "key", "window": "1", "code": "KeyQ", "phase": "up"}), "stale")

    def test_close_requests_only_reach_live_unblocked_toplevels(self):
        closed = []
        native = SimpleNamespace(wid=1, request_close=lambda: closed.append(1) or True)
        desktop = agent.Desktop.__new__(agent.Desktop)
        desktop.windows = {"1": {"id": "1"}, "2": {"id": "2", "parentId": "1", "modal": True}}
        desktop.surfaces = {1: agent.Surface(native, visible=True)}
        cmd = {"kind": "requestClose", "window": "1"}
        self.assertEqual(desktop.execute(cmd), "denied")
        del desktop.windows["2"]
        self.assertIsNone(desktop.execute(cmd))
        self.assertEqual(closed, [1])
        del native.request_close
        self.assertEqual(desktop.execute(cmd), "unsupported")

    def test_allowlist_rejects_relative_executables(self):
        with tempfile.TemporaryDirectory() as directory:
            file = pathlib.Path(directory) / "apps.json"
            entry = {"id": "foot", "label": "Foot", "exec": ["foot"]}
            file.write_text(json.dumps([entry]))
            with self.assertRaises(ValueError):
                agent.read_apps(file, None)
            entry["exec"] = ["/usr/bin/foot", "--title=Foot"]
            file.write_text(json.dumps([entry]))
            self.assertEqual(agent.read_apps(file, None)["foot"], ({"id": "foot", "label": "Foot"}, entry["exec"]))


if __name__ == "__main__":
    unittest.main()
