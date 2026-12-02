# Pi Native in Osota

Pi is an optional desktop app backed by a **separately installed native Rust
runtime**, using its versioned JSON C ABI (version 1). The public Osota repository
contains the adapter, UI, tests and integration documentation only. It does not
vendor, download, rebuild or redistribute private runtime source or binaries.
Access to Osota does not grant access to the runtime's source repository.

## What is integrated

- Lazy-loaded Pi app in the dock, Osota menu, launcher and global Session menu.
- Native conversation, Unicode streaming, model/effort selection, usage and errors.
- Offline mock provider: ordinary chat and `/echo hello` need no credentials.
- Explicit allow/deny for the harmless host `echo` tool; native continuation after
  results, denial or cancellation. No shell, filesystem or arbitrary host tools.
- Stop during streaming, a pending approval or model discovery; fresh-turn recovery.
- OpenAI Responses and Codex Responses connections with **session-only** credentials
  and native model discovery. This is not full Pi SDK/provider parity.

The browser renders a presentation projection; it is not an agent engine. Native
Pi owns the conversation, provider HTTP/SSE, argument validation, scheduling and
cancellation. The Go host additionally binds echo execution to the exact approved
request ID, call ID and arguments. Provider text and tool arguments render as text,
not HTML. The Go API does not accept tools, tool results, raw provider frames, OAuth
commands or arbitrary native commands from the browser.

## Install the optional runtime

Use a trusted, authorized Pi Native checkout and build a compatible shared library
for the **server's architecture and libc**. For a checkout exposing the `pi-native`
Cargo package:

```sh
cd /path/to/authorized/pi-native
cargo build --locked --release -p pi-native
# Linux output: target/release/libpi_native.so
```

Keep the runtime outside the workspace and outside Osota's managed release
folder. Do not publish it in Osota assets or release archives. Preserve the
runtime's own license and third-party notices in any authorized distribution.
Stop the desktop before replacing an installed library; existing processes may
still have it mapped. The separate Terminal service need not be stopped.

Python 3 with its standard-library `ctypes` module must be installed on the server
(already an Osota installer prerequisite). No pip packages or Node service are
needed. A normal `CGO_ENABLED=0` Osota binary remains usable without the runtime.

For the user-service installation, use `systemctl --user edit osota.service` and
add a drop-in like this, replacing the path with a real absolute path readable by
the service account:

```ini
[Service]
Environment=OSOTA_PI_NATIVE_LIBRARY=/absolute/path/to/libpi_native.so
```

Then restart with `systemctl --user restart osota.service`. A systemd drop-in is
preferable to adding custom entries to the installer's generated config, which an
upgrade can replace. For the system-wide installation, use the equivalent system
service drop-in. Do not put provider tokens in either file.

For a local preview or another service manager, pass
`-pi-native-library /absolute/path/to/libpi_native.so`, or export
`OSOTA_PI_NATIVE_LIBRARY` when starting Osota. The flag overrides the environment.
The browser cannot select a library path. Missing files, load errors, mismatched
architectures or an unsupported ABI fail with a generic setup message, not a
JavaScript fallback. Other Osota apps remain usable.

Open **Pi** and try `Hello 世界 🦀`, then `/echo hello`. Select **Allow** or **Deny**.
**Connection…** can switch to a live provider with your own API key/access token;
Codex also requires the associated ChatGPT account ID. OpenAI/Codex requests go
from the native server process to the fixed provider endpoints, not directly from
the browser. No live-provider calls are made by the test suite.

## Process and credential boundaries

Each Pi window/tab gets its own native session in a child process:

```text
Osota UI → owner-protected Go API → private stdin/stdout pipes
        → python3 -I (embedded, thin ctypes adapter) → Rust Pi Native C ABI
```

Python performs only ABI loading, allocation/free and JSON pipe forwarding. It
contains no agent, tool or provider logic. Isolated mode excludes user Python
packages/PYTHONPATH. The child receives a minimal environment, not the host's auth
environment or HOME. Credentials travel in request bodies and private pipes, not
process arguments, URLs or environment variables. Child stderr is discarded;
loader failures do not reveal private paths. Child core dumps are disabled.
Every pointer returned by `pi_poll` is freed using `pi_string_free`.

Credentials and conversations are not saved by Osota to localStorage, workspace
files, config or application logs. There is no credential import from shared auth
stores and no background sign-in. Raw native history, reasoning replay signatures
and credential events are excluded from the browser projection. Explicit thinking
summary deltas can be viewed with **Show thinking**.

**New Session** and window **Close** terminate/reap the old child and discard its
conversation/connection. Closing a browser tab or losing connectivity may prevent
the final DELETE request: sessions without API activity expire after two minutes
(the reaper runs every 30 seconds). Restarting Osota closes all sessions. Merely
minimizing the window does not stop its native request. Credentials must be entered
again after a reset/restart; there is no automatic OAuth refresh.

This is application-level non-persistence, **not a secure-memory or OS sandbox
claim**. The server account can inspect its processes; OS swap, host compromise
and browser diagnostics are outside this guarantee. `-I` is interpreter isolation,
not a filesystem/network sandbox. The operator-selected library is trusted native
server code. The existing Tailscale owner, same-origin and HTTP/3 guards apply to
all `/api/pi` routes. The configured library is also added to Files' protected
paths. The harmless tool scope is not permission to extend this adapter with shell
execution without a separate policy and tests.

## Limits and API

Four sessions maximum per Osota server. Each accepts at most 64 prompts, 32 KiB
of UTF-8 prompt text per command and 128 KiB command bodies. The event backlog is
bounded to 2,048 events / 1 MiB; cumulative projected events are capped at 8 MiB.
Exceeding a stream/backlog budget closes the child rather than dropping an approval
or growing memory indefinitely. The browser separately bounds displayed text and
marks trimming; this does not rewrite native conversation history. Native runtime
limits also apply.

| Method | Route | Behavior |
|---|---|---|
| GET | `/api/pi` | Configured status, ABI and enabled tool names; no private path |
| POST | `/api/pi/sessions` | Start a session; return an unguessable in-memory ID |
| GET | `/api/pi/sessions/{id}/events?after=N` | Cursor-based projected events; `no-store` |
| POST | `/api/pi/sessions/{id}/commands` | Validated `prompt`, `select`, `approve`, `stop`, `connect`, `discover` |
| DELETE | `/api/pi/sessions/{id}` | Terminate/reap the child; idempotent |

Commands return HTTP 202 with `{ "accepted": true }` for **queue acceptance**, not
successful provider execution. Errors/completion arrive as native events. Polling
uses the last received cursor to acknowledge events and retains unacknowledged
events for retries; a stale cursor is rejected rather than silently skipping data.
The browser does not automatically retry uncertain prompt delivery.

## Reproducible checks

Ordinary public checks need no private runtime and no credentials:

```sh
go test -race ./...
go vet ./...
(cd web && bun install --frozen-lockfile && bun run typecheck && bun test && bun run build)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o build/osota-amd64 ./cmd/osota
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o build/osota-arm64 ./cmd/osota
```

Public CI runs these checks. Real-core integration tests are explicitly opt-in
and are skipped without the separately supplied library:

```sh
OSOTA_PI_NATIVE_TEST_LIBRARY=/absolute/path/to/libpi_native.so \
  go test -race -v ./...
```

For actual browser execution, start a disposable **loopback** Go preview from the
README with the real Bun build and `-pi-native-library`, for example on port 8447.
The script uses a fresh headless Chromium profile and only the offline native
provider. It does not operate your usual browser profile or read its credentials.

```sh
mkdir -p build/tmp
npm install --prefix build/browser --no-package-lock --no-audit --no-fund playwright@1.57.0
TMPDIR="$PWD/build/tmp" \
  OSOTA_PLAYWRIGHT_MODULE="$PWD/build/browser/node_modules/playwright/index.mjs" \
  OSOTA_PI_BROWSER_URL=https://127.0.0.1:8447 \
  OSOTA_CHROMIUM=/usr/bin/chromium \
  node scripts/test-pi-browser.mjs
```

For the missing-runtime case, start a second preview without the library option
and run the same script with `OSOTA_PI_BROWSER_EXPECT_UNAVAILABLE=1` and that
preview's URL. Screenshots and JSON results are written under ignored
`build/pi-browser/`. Stop the previews afterward. If `/tmp` has a per-user quota,
keep the shown project-local TMPDIR for both browser checks and Go builds.

### Verified locally (2026-12-02)

Reverified after rebasing onto `backup/pre-liquid-glass` (`8df0835`).

Linux x86-64, Go 1.27.4, Bun 1.3.14, TypeScript 5.9.3, system Chromium and a local
Pi Native ABI 1 library implementing the Pi 1.7.0 subset:

- All Go packages pass race-enabled tests and `go vet`; 14 native-adapter tests
  include three real-core integration tests. A fourth native test executes chat
  through the actual desktop server over HTTP/3. Route guards and the native Stop
  completion barrier are tested separately. A stalled HTTP poll writer cannot
  hold the session lock and block Stop.
- 28 frontend unit tests pass, including seven presentation-projection regressions;
  type checking and the actual Bun production build pass.
- Real browser + Go + Python/C ABI + Rust execution passes Unicode/keyboard chat,
  model/effort changes, echo allow/deny, pending-approval Stop/recovery, streaming
  Stop, Connection-sheet synthetic credential clearing, session reset and window
  Close. No browser runtime errors. Missing-runtime UI checked separately.
- Browser flows pass at 1280×800, 1512×982 and 1010×1266, including 360px window
  controls and long-transcript geometry. Override `OSOTA_PI_BROWSER_WIDTH`,
  `OSOTA_PI_BROWSER_HEIGHT` and `OSOTA_PI_BROWSER_OUTPUT` to repeat those sizes.
  Browser inspection
  found flex-shrunk transcript rows overlapping after resize; a failing geometry
  assertion was added and fixed by keeping message rows from shrinking.
- Static Linux amd64 and arm64 Go builds pass. Only x86-64 native execution is
  verified; arm64 here is cross-compilation, not device/runtime execution.

Not verified: live inference/catalogs or paid endpoints, genuine credentials,
OAuth/PKCE/device sign-in/refresh, attachment UI, extra tools/providers, persistence,
Tailscale deployment on the owner's machines, Safari/mobile browsers, Mac native
execution, or the desktop's cold-load/drag/keystroke performance gates. Public CI
alone does not certify native or real-browser execution. This integration inherits
the native runtime's documented subset/parity limits; it does not claim full Pi SDK
compatibility.
