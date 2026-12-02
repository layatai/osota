"""Mock Osota API for local UI testing: static files plus /api backed by a temp directory."""
import hashlib, json, os, shutil, sys, tempfile, time, uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

STATIC = sys.argv[1]
PORT = int(sys.argv[2])
ROOT = tempfile.mkdtemp(prefix="osota-mock-")
LOCATIONS = {"Workspace": os.path.join(ROOT, "ws"), "Home": os.path.join(ROOT, "home")}
for p in LOCATIONS.values():
    os.makedirs(p)
os.makedirs(os.path.join(LOCATIONS["Workspace"], "src"))
open(os.path.join(LOCATIONS["Workspace"], "README.md"), "w").write("# Demo\n\nHello from the mock workspace.\n")
open(os.path.join(LOCATIONS["Workspace"], "src", "main.js"), "w").write("console.log('hi')\n")
NOTES = {}


def version(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=STATIC, **k)

    def log_message(self, *a):
        pass

    def send_json(self, value, status=200):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def fail(self, status, message):
        body = message.encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def resolve(self, q, key="path", location=None):
        base = LOCATIONS.get(location or q.get("location", ["Workspace"])[0])
        rel = q.get(key, ["."])[0]
        full = os.path.realpath(os.path.join(base, rel))
        if not full.startswith(os.path.realpath(base)):
            raise PermissionError
        return full

    def route(self, method):
        url = urlparse(self.path)
        q = parse_qs(url.query)
        p = url.path
        if not p.startswith("/api/"):
            return super().do_GET() if method == "GET" else self.fail(405, "no")
        try:
            if p == "/api/health":
                self.send_response(204)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            if p == "/api/tailscale":
                return self.send_json({"state": "running",
                    "self": {"name": "macpro", "hostname": "MacPro", "dnsName": "macpro.example.ts.net",
                             "addresses": ["100.64.0.1", "fd7a:115c:a1e0::1"], "online": True},
                    "devices": [{"name": "work-mac", "hostname": "Work Mac", "dnsName": "work-mac.example.ts.net",
                                 "addresses": ["100.64.0.12"], "online": True},
                                {"name": "archive", "hostname": "Archive", "addresses": ["100.64.0.31"], "online": False}],
                    "exitNode": {"name": "work-mac", "online": True}})
            if p == "/api/agent-usage":
                return self.send_json([
                    {"id": "codex", "name": "Codex", "tierLabel": "Pro", "todaySessions": 3,
                     "todayTotalTokens": 243000, "limits": [{"label": "Weekly", "percent": 0.64}]},
                    {"id": "claude", "name": "Claude Code", "tierLabel": "Max", "limitsStale": True,
                     "limits": [{"label": "Session", "percent": 0.26}, {"label": "Weekly", "percent": 0.83}]},
                ])
            if p == "/api/locations":
                return self.send_json(list(LOCATIONS))
            if p == "/api/files":
                d = self.resolve(q)
                rel = q.get("path", ["."])[0]
                out = []
                for name in sorted(os.listdir(d)):
                    f = os.path.join(d, name)
                    st = os.stat(f)
                    out.append({"name": name, "path": name if rel == "." else f"{rel}/{name}",
                                "kind": "folder" if os.path.isdir(f) else "file", "size": st.st_size,
                                "modified": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(st.st_mtime))})
                out.sort(key=lambda e: (e["kind"] != "folder", e["name"].lower()))
                return self.send_json(out)
            if p == "/api/file":
                f = self.resolve(q)
                if method == "GET":
                    if not os.path.isfile(f):
                        return self.fail(404, "Not found")
                    data = open(f, "rb").read()
                    return self.send_json({"content": data.decode(), "version": version(data)})
                if method == "PUT":
                    req = json.loads(self.body())
                    if req["version"] and (not os.path.exists(f) or version(open(f, "rb").read()) != req["version"]):
                        return self.fail(409, "The file changed")
                    if not req["version"] and os.path.exists(f):
                        return self.fail(409, "A file with that name already exists")
                    data = req["content"].encode()
                    open(f, "wb").write(data)
                    return self.send_json({"content": req["content"], "version": version(data)})
                if method == "DELETE":
                    shutil.rmtree(f) if os.path.isdir(f) else os.remove(f)
                    return self.send_json(None, 204) if False else (self.send_response(204), self.end_headers())
            if p == "/api/folder" and method == "POST":
                os.makedirs(self.resolve(q))
                self.send_response(204); self.end_headers(); return
            if p == "/api/transfer" and method == "POST":
                req = json.loads(self.body())
                src = self.resolve({"path": [req["from"]]}, location=q["location"][0])
                dst = self.resolve({"path": [req["to"]]}, location=req["destination"])
                if os.path.exists(dst):
                    return self.fail(409, "Destination exists")
                if req["operation"] == "move":
                    shutil.move(src, dst)
                elif os.path.isdir(src):
                    shutil.copytree(src, dst)
                else:
                    shutil.copy2(src, dst)
                self.send_response(204); self.end_headers(); return
            if p == "/api/upload" and method == "PUT":
                open(self.resolve(q), "wb").write(self.body())
                self.send_response(204); self.end_headers(); return
            if p == "/api/download":
                data = open(self.resolve(q), "rb").read()
                self.send_response(200)
                self.send_header("Content-Disposition", "attachment")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers(); self.wfile.write(data); return
            if p == "/api/notes":
                if method == "GET":
                    return self.send_json(sorted(NOTES.values(), key=lambda n: n["updated"], reverse=True))
                if method == "PUT":
                    req = json.loads(self.body())
                    if req["id"] and NOTES.get(req["id"], {}).get("version") != req["version"]:
                        return self.fail(409, "This note changed elsewhere")
                    note = {"id": req["id"] or uuid.uuid4().hex[:8], "title": req["title"] or "Untitled note",
                            "body": req["body"], "version": uuid.uuid4().hex[:8],
                            "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                    NOTES[note["id"]] = note
                    return self.send_json(note)
                if method == "DELETE":
                    NOTES.pop(q["id"][0], None)
                    self.send_response(204); self.end_headers(); return
            return self.fail(404, "Unknown API")
        except PermissionError:
            return self.fail(403, "Outside location")
        except FileNotFoundError:
            return self.fail(404, "Not found")
        except FileExistsError:
            return self.fail(409, "Already exists")

    def do_GET(self): self.route("GET")
    def do_PUT(self): self.route("PUT")
    def do_POST(self): self.route("POST")
    def do_DELETE(self): self.route("DELETE")


print("mock root", ROOT, flush=True)
ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
