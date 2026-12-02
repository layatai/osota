# Remote windows: platform-neutral protocol

Status: [Linux Apps](../README.md#linux-apps) supports an opt-in managed X11 session. The [loopback-only demo](../README.md#preview-the-remote-windows-protocol) still exercises the shared-session contract. The [opt-in native Wayland preview](wayland-preview.md) uses the same protocol and Apps drawer alongside X11. Windows and macOS are later targets.

## Boundary

```text
Osota web desktop  <-- window protocol over WebTransport -->  Osota Go gateway
                                                                    |
                                                              DesktopBackend
                                                                    |
                                                  Linux / Windows / macOS agent
```

Osota owns **web** window placement, chrome, focus and the Dock. The agent owns native window discovery, capture, input delivery and application lifecycle. Moving, snapping or minimizing a window in Osota does not move or minimize it on the host. Resizing the native content is a separate, optional request. The browser renders pixels; it receives neither native window handles nor compositor-specific commands.

The Go gateway authenticates the owner and authorizes sessions. It connects to each configured backend over private local IPC. Each agent has its own WebTransport endpoint, connection and input lease, so reconnecting one agent does not close windows or streams from another. A future Windows or macOS agent can live on a different machine without changing the browser protocol. Host enrollment, agent authentication and remote IPC transport are separate work; never accept an agent address from the browser.

## Session and window model

```ts
type Session = {
  id: string;                 // opaque, gateway-assigned
  generation: string;         // changes when the backing desktop is replaced
  mode: 'managed' | 'shared';
  resizeLimit?: { width: number; height: number }; // maximum native content size
  apps: { id: string; label: string; iconPng?: string }[]; // empty if launch is unavailable
};

type RemoteWindow = {
  id: string;                 // stable and never reassigned within a generation
  title: string;
  parentId?: string;          // owned dialog or transient window
  modal?: boolean;            // blocks only the named parent
  iconPng?: string;           // base64 PNG, at most 4 KiB decoded
  content: { width: number; height: number; revision: number }; // logical units
  state: 'ready' | 'unavailable'; // e.g. temporarily uncapturable while minimized
  can: { input: boolean; resize: boolean; requestClose: boolean };
};
```

A **managed** session launches allowlisted apps in a desktop owned by the agent. A **shared** session exposes only windows the host user explicitly shares. Shared does not imply headless: a shared window can still appear on the host's physical desktop. Its Osota close button dismisses the web view, not the native window. If a managed app can close, that action asks the app to close and lets it prompt to save; only a window removal confirms that it actually closed.

Features are determined by session mode and current per-window capabilities, not OS names. Capture permission does not grant control. Losing input permission makes the view read-only. Revoking a share stops capture and removes the window, including its last frame, from the client. Dialogs are either included in their parent's capture with correct input routing, or exposed as owned windows when the adapter can capture them separately.

The [web window manager](../web/src/main.ts) currently keeps one window per built-in app name. Keep that lookup for built-ins and key remote instances by `(endpoint, session ID, generation, window ID)`. Multiple native windows can have the same app and title. Reuse the same window shell and phone layout for both kinds of window.

## Backend interface

Keep the same semantics at both boundaries without requiring the same wire format. The Go backend contract only needs three operations:

| Operation | Contract |
|---|---|
| `Attach(session)` | Return a session/window snapshot followed by ordered window upsert and remove events. Report capture and capability changes through upserts. |
| `Command(session, command)` | Execute an allowed launch, focus, resize, key/pointer/scroll input, release-input or request-close operation. Return a correlated result or a typed error (`denied`, `unsupported`, `stale`, `unavailable`). |
| `Watch(session, window)` | Return frames for one authorized window until cancelled, removed or revoked. Watching is independent of app lifetime. |

The adapter maps these operations to its native APIs. Unsupported actions must be rejected at the gateway or adapter even if the UI already hides them. A successful resize result means the request was accepted; the next window event supplies the actual content size.

## Wire behavior

- **Control:** Negotiate a protocol version on attach. Use one reliable ordered stream for the initial snapshot, window events, commands and results. Bind every subscription and command to that connection's session generation. After reconnect, obtain a fresh snapshot and reconcile windows by ID. A new generation invalidates old windows and streams. Don't replay input or a launch whose result was lost.
- **Frames:** Use separate per-window media streams so a slow viewer doesn't block input. Start the prototype with self-contained PNG frames: tag each with pixel dimensions, window identity and the matching content revision. Send an initial frame on watch, then on damage; stop watching hidden windows and keep only the latest pending frame. Discard frames that arrive after removal or from an old generation. Negotiate video only after measuring; the existing Browser WebCodecs path is a candidate, but its Chromium protocol stays separate.
- **Input:** Map CSS pointer positions inside the drawn image (excluding letterboxing) to logical content coordinates. Tag coordinate events with the content revision and drop stale ones after a resize. Inject input only into an authorized focused target; if the agent can't confirm the target, do not inject. Only one viewer controls the session at a time. Release held keys and buttons on blur, control loss or disconnect. OS-specific key mapping stays in the adapter.
- **Lifetime:** Loss of the web connection releases input and frame subscriptions, not native apps. Keep the graphics agent separate from `osota.service`, as with the workspace relay. No persistence in browser storage for window pixels or input.

### Preview wire format

`CONNECT /remote-desktop` and the optional `CONNECT /remote-desktop/wayland` use the same WebTransport protocol. The client opens the first bidirectional stream and sends `{"version":1}`. The server replies with `{"version":1,"snapshot":{…}}`. Control messages are newline-delimited JSON. The client sends an increasing, nonzero `uint32` `id` with exactly one of `command`, `watch` (window ID), or `unwatch` (window ID). The server sends `{ "reply": id }` with an optional typed `error`, and sends window changes as `event.upsert` or `event.remove`.

For each accepted watch, the server opens a unidirectional stream. It starts with the watch request ID (`uint32`, big-endian). Each frame starts with four big-endian `uint32`s: content revision, pixel width, pixel height, and PNG byte length; the PNG bytes follow. The protocol bounds frames at 4096 × 4096 and 4 MiB, with one viewer/controller. The X11 agent uses a private 2560 × 1440 display; the Wayland preview supports up to 1920 × 1080. If the browser window is larger than the agent's limit, Osota requests the same aspect ratio at a smaller size. Agents can send a smaller PNG for a large, hard-to-compress frame without changing the logical coordinates used for input. X11 samples visible windows at up to 10 Hz, skipping unchanged pixels. It implements allowlisted launch, focus, resize, pointer/scroll, keyboard, and cooperative close. Closing a native window uses `WM_DELETE_WINDOW` when available; it never kills the process.

## Adapters and rollout

| Platform | Starting adapter | Constraints |
|---|---|---|
| Linux | Private Xvfb with XComposite capture and XTEST input, behind the existing agent boundary. | Chosen over reimplementing an Xpra client. X11 apps and X11 toolkit modes are supported. The [Wayland preview](wayland-preview.md) wraps Xpra's experimental compositor in a separate private agent. |
| Windows | An agent in the signed-in user's interactive session, using [Windows Graphics Capture](https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/screen-capture) for selected windows. | Start view-only. [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) is subject to UIPI; do not promise control of elevated windows or secure desktops. Treat RemoteApp or a managed session as a later adapter. |
| macOS | A signed-in user agent using [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit) for selected windows. | Capture needs Screen Recording permission. Validate input/window management separately with [Accessibility authorization](https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions). Do not promise headless sessions or controllability of every captured window. |

1. **Contract first:** test the gateway and browser with a fake backend that publishes two windows with the same title, a dialog, and a read-only shared window. Verify independent focus, no input after revocation, and reconnect into the same or a new generation. Test that the same UI handles capability changes without branching by platform.
2. **Linux first:** implement one adapter and prove launch, resize, input and app-driven close on MacPro. Reconnect to an unsaved document after a browser reload and an Osota service restart. Measure frame bandwidth and input-to-visible latency with two windows open.
3. **Windows and macOS next:** implement view-only sharing through the same contract. Add input, resize or close only where the OS, permissions and target checks allow it. Test permission revocation, window closure and host lock on real machines.

Out of scope for v1: screen-wide sharing, clipboard, file transfer, audio, input to protected surfaces, and an arbitrary remote command API.
