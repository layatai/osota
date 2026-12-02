#!/usr/bin/env python3
"""Opt-in Osota Wayland spike. Requires the pinned external Xpra compositor and Pillow.

This is not part of the installed gateway or X11 service. The only Osota endpoint
is a private Unix socket speaking the existing local desktop-agent protocol.
"""
import argparse
import base64
import io
import json
import os
import queue
import re
import secrets
import select
import signal
import socket
import socketserver
import struct
import subprocess
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit


MAX_WINDOWS = 8
MAX_PNG = 4 << 20
MAX_WIDTH, MAX_HEIGHT = 1920, 1080  # The pinned Xpra headless output size.
MODIFIERS = {"Shift": "shift", "Control": "control", "Alt": "mod1", "Meta": "mod4"}
KEYS = {"Enter": "Return", "Backspace": "BackSpace", "Escape": "Escape", "Space": "space",
        "Tab": "Tab", "Delete": "Delete", "Home": "Home", "End": "End",
        "PageUp": "Prior", "PageDown": "Next", "Minus": "minus", "Equal": "equal",
        "Comma": "comma", "Period": "period", "Slash": "slash", "Backslash": "backslash",
        "Quote": "apostrophe", "Backquote": "grave", "Semicolon": "semicolon",
        "BracketLeft": "bracketleft", "BracketRight": "bracketright"}
KEYS.update({"Key" + chr(n): chr(n).lower() for n in range(65, 91)})
KEYS.update({f"Digit{i}": str(i) for i in range(10)})
KEYS.update({"Arrow" + side: side for side in ("Left", "Right", "Up", "Down")})
KEYS.update({prefix + side: symbol + "_" + side[0] for side in ("Left", "Right")
             for prefix, symbol in (("Shift", "Shift"), ("Control", "Control"), ("Alt", "Alt"), ("Meta", "Super"))})


def png_icon(path, image):
    if not Path(path).is_absolute():
        raise ValueError("icons must be absolute PNG paths")
    with open(path, "rb") as f:
        data = f.read(64 * 1024 + 1)
    if len(data) > 64 * 1024:
        raise ValueError("icon is larger than 64 KiB")
    with image.open(io.BytesIO(data), formats=["PNG"]) as img:
        if max(img.size) > 128:
            raise ValueError("icon is larger than 128×128")
        img.thumbnail((48, 48))
        out = io.BytesIO()
        img.convert("RGBA").save(out, "PNG")
    return base64.b64encode(out.getvalue()).decode() if out.tell() <= 4096 else ""


def read_apps(path, image):
    with open(path, "rb") as f:
        data = f.read(65537)
    if len(data) > 65536:
        raise ValueError("apps configuration is too large")
    apps = json.loads(data)
    if not isinstance(apps, list) or not 1 <= len(apps) <= 32:
        raise ValueError("configure 1–32 allowlisted apps")
    result = {}
    for app in apps:
        ident, name, argv = app["id"], app["label"], app["exec"]
        if (not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", ident) or ident in result
                or not name.strip() or len(name) > 100 or not isinstance(argv, list) or not argv
                or not all(isinstance(arg, str) and "\0" not in arg for arg in argv)
                or not Path(argv[0]).is_absolute()):
            raise ValueError(f"invalid allowlist entry: {ident!r}")
        row = {"id": ident, "label": name}
        if app.get("icon"):
            row["iconPng"] = png_icon(app["icon"], image)
        result[ident] = row, argv
    return result


@dataclass
class Surface:
    native: object
    title: str = ""
    app_id: str = ""
    parent: int = 0
    popup: bool = False
    position: tuple = (0, 0)
    size: tuple = (0, 0)
    visible: bool = False
    image: object = None
    revision: int = 1


class Desktop:
    def __init__(self, compositor, image, apps, workspace, runtime):
        self.compositor, self.image, self.apps, self.workspace = compositor, image, apps, workspace
        self.runtime = runtime
        self.home = str(Path(runtime) / "home")
        Path(self.home).mkdir(mode=0o700)
        self.generation = secrets.token_hex(16)
        self.surfaces = {}
        self.dirty = set()
        self.focused = self.hover = None
        self.held_keys = set()
        self.buttons = set()
        self.children = []
        self.changed = threading.Condition()
        self.lease = None
        self.windows = {}
        self.frames = {}
        self.next_frame = 0.0
        self.commands = queue.Queue(maxsize=64)
        self.compositor.connect("new-surface", self.new_surface)
        self.compositor.connect("new-popup", self.new_popup)
        self.display = self.compositor.initialize()
        self.keys = self.compositor.get_keyboard_device()
        self.keys.set_layout("us")
        self.pointer = self.compositor.get_pointer_device()

    def new_surface(self, native, title, app_id, size):
        item = Surface(native, title, app_id, size=size)
        self.register(item)
        native.connect("map", lambda wid, title, app_id, size: self.mapped(wid, size, title, app_id))
        native.connect("commit", lambda wid, mapped, size, *_: self.set_size(wid, size) if mapped else None)
        native.connect("title", lambda wid, title: setattr(self.surfaces[wid], "title", title))
        native.connect("app-id", lambda wid, app_id: setattr(self.surfaces[wid], "app_id", app_id))
        native.connect("set-parent", lambda wid, owner: setattr(self.surfaces[wid], "parent", owner))

    def new_popup(self, owner, native, position, size):
        item = Surface(native, parent=owner, popup=True, position=position, size=size)
        self.register(item)
        native.connect("map", lambda wid, pos, size: (self.reposition(wid, pos), self.mapped(wid, size)))
        native.connect("commit", self.popup_commit)
        native.connect("reposition", self.reposition)

    def popup_commit(self, wid, mapped, position, size, _has_image):
        if mapped:
            self.reposition(wid, position)
            self.set_size(wid, size)

    def register(self, item):
        native = item.native
        self.surfaces[native.wid] = item
        native.connect("surface-image", self.receive_image)
        native.connect("unmap", self.unmap)
        native.connect("destroy", self.destroy)

    def root_position(self, wid):
        x = y = 0
        seen = set()
        while wid in self.surfaces and wid not in seen:
            seen.add(wid)
            item = self.surfaces[wid]
            if not item.popup:
                return wid, x, y
            dx, dy = item.position
            x, y, wid = x + dx, y + dy, item.parent
        return None, 0, 0

    def mark(self, wid):
        owner, _, _ = self.root_position(wid)
        if owner is not None:
            self.dirty.add(owner)

    def mapped(self, wid, size, title=None, app_id=None):
        item = self.surfaces[wid]
        item.visible = True
        if title is not None:
            item.title = title
        if app_id is not None:
            item.app_id = app_id
        self.set_size(wid, size)
        self.mark(wid)

    def set_size(self, wid, size):
        item = self.surfaces[wid]
        if min(size) > 0 and item.size != size:
            item.size = size
            item.revision += 1
            self.mark(wid)

    def reposition(self, wid, pos):
        self.surfaces[wid].position = pos
        self.mark(wid)

    def unmap(self, wid):
        self.mark(wid)
        self.surfaces[wid].visible = False

    def mapped_surface(self, wid):
        item = self.surfaces.get(wid)
        return item if item is not None and item.visible else None

    def reconcile_input(self):
        # Do not send new input or configure events from inside a surface teardown callback.
        if self.focused is not None and self.mapped_surface(self.focused) is None:
            self.release()
        elif self.hover is not None and self.mapped_surface(self.hover) is None:
            self.pointer.leave_surface()
            self.hover = None
            self.buttons.clear()

    def destroy(self, wid):
        self.unmap(wid)
        del self.surfaces[wid]

    def receive_image(self, wid, native):
        width, height = native.get_width(), native.get_height()
        if not 0 < width <= MAX_WIDTH or not 0 < height <= MAX_HEIGHT:
            return
        fmt = native.get_pixel_format()
        if fmt not in {"RGB", "BGR", "RGBX", "BGRX", "RGBA", "BGRA"}:
            return
        mode = "RGBA" if fmt in {"RGBA", "BGRA"} else "RGB"
        image = self.image.frombytes(mode, (width, height), bytes(native.get_pixels()), "raw", fmt, native.get_rowstride())
        self.surfaces[wid].image = image.convert("RGBA")
        self.mark(wid)

    def popups(self, wid):
        for ident, item in self.surfaces.items():
            if item.popup and item.visible and item.image is not None:
                root, x, y = self.root_position(ident)
                if root == wid:
                    yield ident, item, x, y

    def frame(self, wid, item):
        image = item.image.resize(item.size) if item.image.size != item.size else item.image.copy()
        for _, popup, x, y in self.popups(wid):
            layer = popup.image
            if popup.size != layer.size and min(popup.size) > 0:
                layer = layer.resize(popup.size)
            image.alpha_composite(layer, (x, y))
        for step in (1, 2):
            if step > 1:
                image = image.resize(((image.width + 1) // 2, (image.height + 1) // 2), self.image.Resampling.BILINEAR)
            out = io.BytesIO()
            image.save(out, "PNG", compress_level=1)
            if out.tell() <= MAX_PNG:
                return struct.pack(">IIII", item.revision, image.width, image.height, out.tell()) + out.getvalue()
        return None

    def refresh(self):
        windows = {}
        for wid, item in self.surfaces.items():
            w, h = item.size
            if item.popup or not item.visible or item.image is None or not (0 < w <= MAX_WIDTH and 0 < h <= MAX_HEIGHT):
                continue
            if len(windows) == MAX_WINDOWS:
                break
            key = str(wid)
            windows[key] = {"id": key, "title": (item.title or item.app_id or "Wayland window")[:128], "state": "ready",
                            "content": {"width": w, "height": h, "revision": item.revision},
                            "can": {"input": True, "resize": True,
                                    "requestClose": callable(getattr(item.native, "request_close", None))}}
        for key, window in windows.items():
            item = self.surfaces[int(key)]
            if item.parent and str(item.parent) in windows:
                # shortcut: the pinned Xpra compositor reports ownership but not the xdg-dialog modal hint.
                window["parentId"] = str(item.parent)
                window["modal"] = True
        with self.changed:
            now = time.monotonic()
            if now >= self.next_frame:
                self.next_frame = now + 0.1
                dirty, self.dirty = self.dirty, set()
                for key in windows:
                    if int(key) in dirty or key not in self.frames:
                        payload = self.frame(int(key), self.surfaces[int(key)])
                        if payload is not None:
                            self.frames[key] = payload
            for key in self.windows.keys() - windows.keys():
                self.frames.pop(key, None)
            self.windows = windows
            self.changed.notify_all()

    def modifiers(self):
        self.keys.update_modifiers(tuple(name for prefix, name in MODIFIERS.items()
                                         if any(code.startswith(prefix) for code in self.held_keys)))

    def release(self):
        if self.mapped_surface(self.hover):
            for button in self.buttons:
                self.pointer.click(button, False, {})
        self.buttons.clear()
        focused = self.mapped_surface(self.focused)
        if focused:
            for code in self.held_keys:
                key, _ = self.keys.get_keycode_for_keyname(KEYS.get(code, ""))
                if key >= 0:
                    self.keys.press_key(key, False)
        self.held_keys.clear()
        self.modifiers()
        self.pointer.leave_surface()
        self.keys.focus(0)
        if focused:
            focused.native.focus(False)
        self.focused = self.hover = None

    def execute(self, cmd):
        kind, target = cmd.get("kind"), cmd.get("window", "")
        if kind == "releaseInput":
            if not target or target == str(self.focused):
                self.release()
            return None
        if kind == "launch":
            app = self.apps.get(cmd.get("app"))
            if app is None:
                return "denied"
            self.children = [child for child in self.children if child.poll() is None]
            if len(self.children) >= MAX_WINDOWS or len(self.windows) >= MAX_WINDOWS:
                return "unavailable"
            env = {"HOME": self.home, "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "TERM": "xterm-256color",
                   "XDG_RUNTIME_DIR": self.runtime, "WAYLAND_DISPLAY": self.display,
                   "GDK_BACKEND": "wayland", "QT_QPA_PLATFORM": "wayland", "XDG_SESSION_TYPE": "wayland"}
            self.children.append(subprocess.Popen(app[1], cwd=self.workspace, env=env, stdin=subprocess.DEVNULL))
            return None
        if target not in self.windows:
            return "stale"
        wid = int(target)
        item = self.mapped_surface(wid)
        if item is None:
            return "stale"
        if any(w.get("modal") and w.get("parentId") == target for w in self.windows.values()):
            return "denied"
        if kind == "requestClose":
            close = getattr(item.native, "request_close", None)
            if not callable(close):
                return "unsupported"
            return None if close() else "stale"
        if kind == "focus":
            if self.focused != wid:
                self.release()
                self.focused = wid
                item.native.focus(True)
                self.keys.focus(item.native.xdg_surface_ptr)
            return None
        if kind == "resize":
            w, h = int(cmd.get("width", 0)), int(cmd.get("height", 0))
            if not (120 <= w <= MAX_WIDTH and 80 <= h <= MAX_HEIGHT):
                return "unsupported"
            item.native.resize(w, h)
            return None
        if self.focused != wid:
            return "denied"
        if kind == "key":
            code, phase = cmd.get("code"), cmd.get("phase")
            key, _ = self.keys.get_keycode_for_keyname(KEYS.get(code, ""))
            if key < 0 or phase not in {"down", "up"}:
                return "unsupported"
            if phase == "down":
                self.held_keys.add(code)
            else:
                self.held_keys.discard(code)
            self.modifiers()
            self.keys.press_key(key, phase == "down")
            return None
        if kind not in {"pointer", "scroll"}:
            return "unsupported"
        x, y = float(cmd.get("x", 0)), float(cmd.get("y", 0))
        if cmd.get("revision") != item.revision:
            return "stale"
        if not (0 <= x < item.size[0] and 0 <= y < item.size[1]):
            return "unsupported"
        dest, sx, sy = item, int(x), int(y)
        for _, popup, dx, dy in self.popups(wid):
            if 0 <= x - dx < popup.size[0] and 0 <= y - dy < popup.size[1]:
                dest, sx, sy = popup, int(x - dx), int(y - dy)
        if self.hover != dest.native.wid:
            if not self.pointer.enter_surface(dest.native.xdg_surface_ptr, sx, sy):
                return "denied"
            self.hover = dest.native.wid
        self.pointer.move_pointer(sx, sy, {})
        if kind == "scroll":
            delta = float(cmd.get("deltaY", 0))
            if delta:
                self.pointer.click(4 if delta < 0 else 5, True, {})
            return None
        phase, button = cmd.get("phase"), cmd.get("button", 0)
        if phase == "move":
            return None
        if phase not in {"down", "up"} or button not in {0, 1, 2}:
            return "unsupported"
        if phase == "down":
            self.buttons.add(button + 1)
        else:
            self.buttons.discard(button + 1)
        self.pointer.click(button + 1, phase == "down", {})
        return None

    def pump(self, stopped):
        fd = self.compositor.get_event_loop_fd()
        while not stopped.is_set():
            select.select([fd], [], [], 0.025)
            self.compositor.process_events()
            self.reconcile_input()
            while not self.commands.empty():
                cmd, lease, response = self.commands.get_nowait()
                try:
                    error = self.execute(cmd) if lease is self.lease else "denied"
                except (ValueError, TypeError, OSError, OverflowError):
                    error = "unavailable"
                response.put_nowait(error)
            # Wayland apps wait for frame callbacks even when no browser is watching.
            for item in self.surfaces.values():
                if item.visible:
                    item.native.frame_done()
            self.refresh()
            self.compositor.flush()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def log_message(self, *_):
        pass

    @property
    def desktop(self):
        return self.server.desktop

    def reply(self, error=None, content_type=None):
        self.send_response(400 if error else 200 if content_type else 204)
        if error:
            self.send_header("Osota-Error", error)
        if content_type:
            self.send_header("Content-Type", content_type)
        self.end_headers()

    def line(self, value):
        self.wfile.write(json.dumps(value, separators=(",", ":")).encode() + b"\n")

    def disconnected(self):
        return bool(select.select([self.connection], [], [], 0)[0]) and not self.connection.recv(1, socket.MSG_PEEK)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/session":
            return self.session()
        query = parse_qs(url.query)
        if url.path != "/frames":
            return self.reply("unsupported")
        if query.get("generation") != [self.desktop.generation]:
            return self.reply("stale")
        key = query.get("window", [""])[0]
        with self.desktop.changed:
            lease = self.desktop.lease
            if lease is None or key not in self.desktop.windows:
                return self.reply("unavailable")
        self.reply(content_type="application/octet-stream")
        last = None
        try:
            while True:
                with self.desktop.changed:
                    if lease is not self.desktop.lease or key not in self.desktop.windows:
                        return
                    frame = self.desktop.frames.get(key)
                    if not frame or frame is last:
                        if self.disconnected():
                            return
                        self.desktop.changed.wait(0.25)
                        continue
                self.wfile.write(frame)
                last = frame
        except (ConnectionError, TimeoutError):
            pass

    def session(self):
        d = self.desktop
        lease = object()
        with d.changed:
            if d.lease is not None:
                return self.reply("denied")
            d.lease = lease
            previous = d.windows
        try:
            self.reply(content_type="application/x-ndjson")
            self.line({"id": "wayland-preview", "generation": d.generation, "mode": "managed",
                       "apps": [row for row, _ in d.apps.values()], "windows": list(previous.values()),
                       "resizeLimit": {"width": MAX_WIDTH, "height": MAX_HEIGHT}})
            while True:
                with d.changed:
                    d.changed.wait(0.1)
                    current = d.windows
                for ident in previous.keys() - current.keys():
                    self.line({"remove": ident})
                for ident, window in current.items():
                    if previous.get(ident) != window:
                        self.line({"upsert": window})
                if current == previous and self.disconnected():
                    return
                previous = current
        except (ConnectionError, TimeoutError):
            pass
        finally:
            # Release the seat before another viewer can take the lease.
            response = queue.Queue(maxsize=1)
            try:
                d.commands.put(({"kind": "releaseInput"}, lease, response), timeout=1)
                response.get(timeout=1)
            except (queue.Full, queue.Empty):
                pass
            with d.changed:
                d.lease = None
                d.changed.notify_all()

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path != "/command":
            return self.reply("unsupported")
        if parse_qs(url.query).get("generation") != [self.desktop.generation]:
            return self.reply("stale")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            cmd = json.loads(self.rfile.read(length)) if 0 < length <= 16384 else None
        except (ValueError, TimeoutError):
            cmd = None
        if not isinstance(cmd, dict):
            return self.reply("unsupported")
        lease = self.desktop.lease
        if lease is None:
            return self.reply("denied")
        response = queue.Queue(maxsize=1)
        try:
            self.desktop.commands.put_nowait((cmd, lease, response))
            self.reply(response.get(timeout=2))
        except (queue.Full, queue.Empty):
            self.reply("unavailable")


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True


def main():
    if os.geteuid() == 0:
        raise SystemExit("run the Wayland preview as an unprivileged user")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--socket", type=Path, required=True)
    parser.add_argument("--apps", type=Path, required=True)
    parser.add_argument("--workspace", type=Path, required=True)
    args = parser.parse_args()
    if not all(path.is_absolute() for path in (args.socket, args.apps, args.workspace)):
        parser.error("paths must be absolute")
    args.socket.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if args.socket.parent.stat().st_mode & 0o077:
        parser.error("socket directory must be private (0700)")
    os.umask(0o077)
    from PIL import Image
    from xpra.server import features
    from xpra.wayland.server.compositor import WaylandCompositor

    features.clipboard = False
    apps = read_apps(args.apps, Image)
    stopped = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stopped.set())
    with TemporaryDirectory(prefix="wl-", dir=args.socket.parent) as runtime:
        os.environ.pop("DISPLAY", None)
        os.environ.pop("WAYLAND_DISPLAY", None)
        os.environ.update(XDG_RUNTIME_DIR=runtime, WLR_RENDERER="pixman", XPRA_WAYLAND_GPU="no")
        desktop = Desktop(WaylandCompositor(), Image, apps, args.workspace, runtime)
        try:
            with Server(str(args.socket), Handler) as server:
                server.desktop = desktop
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                print(f"Wayland preview ready: {args.socket}", flush=True)
                try:
                    desktop.pump(stopped)
                finally:
                    server.shutdown()
                    args.socket.unlink(missing_ok=True)
        finally:
            for child in desktop.children:
                if child.poll() is None:
                    child.terminate()
            desktop.pointer.cleanup()
            desktop.keys.cleanup()
            desktop.compositor.cleanup()


if __name__ == "__main__":
    main()
