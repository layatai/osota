---
name: osota-preview
description: Build, run and verify the Osota web desktop locally (on the Mac, without the Linux host) using the real Bun production build, a Python mock of the Osota API, and the built-in browser pane. Use this whenever you change anything under web/ (apps, the Osota UI SDK, the menu bar, calendar, settings, CSS) and need to see it working or check it before committing or opening a PR — including "preview it", "test it in the browser", "does it still work", "check the layout", or reproducing a review comment. Also use it to run the web unit tests, the type check, and the SDK browser check.
---

# Previewing and verifying Osota locally

Osota's server is Go on a Linux host behind Tailscale, which is usually not reachable or runnable from the Mac you work on (Go may not even be installed). The web desktop, though, only needs its `/api/*` endpoints, so a small Python mock lets you exercise every app except a live Terminal for real: files actually move, notes and calendar events are actually stored.

Verify against the **real Bun build** (`web/build.ts`), not a hand-rolled bundle. Bun's output is what ships; for example, it once failed only because two lazy chunks imported the same CSS file, something an esbuild preview never showed.

## 1. Static checks (fast, run first)

```bash
cd web && npx -y bun@1.3.3 test
```
```bash
cd web && npx -y -p typescript@5.9 tsc --noEmit -p .
```

Bun is run through `npx` because it is usually not installed globally. Tests live next to their code as `*.test.ts` (e.g. `src/apps/calculator.test.ts`, `src/calendar/format.test.ts`). Add one for any non-trivial pure logic you write — the date-format tests caught two real bugs.

## 2. Production build

```bash
cd web && npx -y bun@1.3.3 run build.ts
```

This writes `web/dist/` (gitignored). If it fails with "Multiple files share the same output path", a stylesheet is imported by more than one lazily loaded module; import it once from `src/main.ts` (as `ui/ui.css` is) or keep it in a single importer.

Worth checking after the build: the entry script named in `dist/index.html` should stay small (≈16 KB). App code and the SDK must load lazily, so `grep` the entry chunk for something app-specific (e.g. `calendar-popover`, `NavigationSplitView`) and expect no match.

## 3. Mock backend + browser pane

Add (or reuse) this entry in `.claude/launch.json`, then start it with `preview_start` using the name:

```json
{
  "version": "0.0.1",
  "configurations": [
    {
      "name": "osota-mock",
      "runtimeExecutable": "python3",
      "runtimeArgs": ["-I", ".claude/skills/osota-preview/scripts/mock_server.py", "web/dist", "4181"],
      "port": 4181
    }
  ]
}
```

`scripts/mock_server.py` serves the static build and implements `/api/locations`, `/api/files`, `/api/file` (GET/PUT/DELETE with version checks → 409), `/api/folder`, `/api/transfer`, `/api/upload`, `/api/download` and `/api/notes`, backed by a fresh temp directory with two locations (Workspace, Home) and a couple of sample files. It does **not** do WebTransport, so Terminal always shows "Workspace disconnected"; that is expected. Restarting the server gives a clean slate.

Set a realistic viewport with `resize_window` (1280×800 is the reference size) and reset it to `desktop` when done.

## 4. Driving the desktop

Prefer `javascript_tool` scripts that act and then return a JSON summary of what happened; they are faster and more precise than clicking by coordinates. Take a screenshot (or `zoom`) at the end to judge the look. Patterns that work:

- **Open an app**: click its dock item — `[...document.querySelectorAll('.dock-item')].find(b => b.textContent.includes('Notes')).click()`, then wait ~800 ms for the lazy chunk.
- **Windows** are `.desktop-window[data-app=<name>]`; the focused app's menus are `#app-menus summary`.
- **Keyboard shortcuts** (menu commands, calendar keys): dispatch on the focused element — `el.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }))`. The returned event's `defaultPrevented` tells you whether the menu bar swallowed it, which matters: a disabled ⌘S must not fall through to Chrome's Save Page.
- **Text input**: set `.value`, then dispatch `input` (or `change` for `<select>`, date and time inputs).
- **Drag and drop**: create one `new DataTransfer()` and dispatch `dragstart` on the source, `dragover` + `drop` on the target, `dragend` on the source, all with `{ bubbles: true, cancelable: true, dataTransfer }`. Then confirm on the server with `fetch('/api/files?path=.&location=Home')`.
- **Server state**: call the mock API directly with `fetch` to seed data (e.g. PUT notes) or to confirm a write.
- **Narrow layouts**: set `win.style.width = '380px'` on a window and check container-query behavior (sidebars hide; pickers appear).

Gotchas learned the hard way:
- **Dialogs in background tabs**: a `<dialog>`'s `close` event is delayed while its tab is hidden. If a sheet/alert check fails oddly, `tabs_select` the tab and rerun.
- **The user may be using the same tab.** If tool output says they clicked, re-query state instead of assuming it is as you left it.
- **localStorage** holds desktop and calendar settings (`osota.desktop`, `osota.calendar`); clear them before a test that depends on defaults and after tests that change them.
- Reload (`location.reload()`) after rebuilding; the script that reloads is cut off, so run checks in the next call.

## 5. SDK browser check

`web/src/ui/ui-check.ts` exercises the Osota UI SDK in a real DOM (Bun has no DOM). Bundle it and open it in a **visible** tab:

```bash
cd web && npx -y esbuild@0.25.0 src/ui/ui-check.ts --bundle --format=esm --loader:.css=css --outfile="${TMPDIR:-/tmp}/osota-check/ui-check.js"
```

Serve that folder (write an `index.html` beside it containing `<script type="module" src="./ui-check.js"></script>`, and add a second launch entry running `python3 -m http.server 4179 --directory` that folder), then read `window.uiCheck` — every value must be `true`. Add a check whenever you add or change an SDK component.

## 6. Report honestly and clean up

Say what you verified and that it ran against the mock, and list what the mock cannot cover: real data on the Linux host, Terminal over QUIC/WebTransport, Go handlers, and the performance gates (drag/resize frame times, cold load, keystroke echo). Stop the preview servers, reset the viewport, and don't commit scratch files or temporary launch entries you don't want to keep.
