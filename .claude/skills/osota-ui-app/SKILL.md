---
name: osota-ui-app
description: Build a new Osota desktop app, or add views, menus and shortcuts to an existing one, using the Osota UI SDK (web/src/ui, a SwiftUI-style TypeScript layer) and the global macOS-style menu bar. Use this whenever the task touches web/src/apps/*, web/src/ui/*, the menu bar or dock in web/src/main.ts, or asks for a new app, panel, popover, sheet, settings pane, toolbar, keyboard shortcut or menu command in Osota — even if the user just says "add an app", "port X to Osota", "make it look like macOS" or "add a menu item".
---

# Building apps on Osota UI

Osota is a browser desktop (`web/`, TypeScript, built with Bun) served by a Go service. Apps are lazily loaded modules that render with **Osota UI**, a dependency-free view layer whose API mirrors SwiftUI. Read `docs/swiftui-sdk.md` for the full mapping table and design notes; this skill is the working checklist plus the pitfalls that have actually bitten.

## Adding a new app

1. **Name it**: add the id to `AppName` in `web/src/shared.ts`.
2. **Register it** in the `apps` map at the top of `web/src/main.ts`: `label`, default `width`/`height`, `minWidth`/`minHeight`, and `load: () => import("./apps/<id>")`. The dock, the Osota menu, the ⌘K launcher and window placement all come from this map.
3. **Give it an icon**: in `web/src/style.css`, add `.app-icon--<id>` with `--tile-a`, `--tile-b`, `--symbol` and a `.app-symbol` drawing in CSS (see the existing icons). Original artwork only — never copy another product's icon.
4. **Write `web/src/apps/<id>.ts`** exporting `mount(host, context): AppInstance`:

```ts
import type { AppContext, AppInstance } from '../shared'
import { Button, CommandMenu, Divider, mount as mountView, state, Text, VStack } from '../ui'

export function mount(host: HTMLElement, context: AppContext): AppInstance {
  const count = state(0)
  const view = VStack({ spacing: 8 },
    Text(() => `Clicked ${count.value} times`).font('headline'),
    Button('Click', () => { count.value++ }).buttonStyle('borderedProminent'),
  ).padding(16).className('os-surface')

  const { element, dispose } = mountView(host, view)
  return {
    commands: [CommandMenu('Counter', Button('Reset', () => { count.value = 0 }).keyboardShortcut('r', ['option', 'command']))],
    activate() { if (!host.contains(document.activeElement)) element.focus() },
    dispose,
  }
}
```

`AppInstance` also supports `canClose()` (return false or `window.confirm(...)` for unsaved work; it must be synchronous) and `openFile(path, location)` (Text Editor uses it). The root view usually gets `.className('os-surface')` for the shared font and background.

5. **Verify** with the `osota-preview` skill: real Bun build, mock backend, browser pane.

## State and reactivity: how it really works

- `state(v)` gives a `State` with `.value` (read and write) and `.binding` (`{ get, set }`, SwiftUI's `$x`). You can also pass a hand-written `{ get, set }` binding to add side effects.
- **Pass a function to make something live**: `Text(() => count.value)` updates; `Text(count.value)` is a one-time snapshot. The same holds for `.disabled(() => …)`, `.hidden(…)`, `.foregroundStyle(…)` and so on.
- No virtual DOM: `mount()` builds once, and each live value is a small effect. This is what keeps window dragging inside the frame-time gate, so don't rebuild big trees on every change.
- **`ForEach`, `List` and `Table` rows build untracked.** Only the *items function* is tracked. If a row shows something that can change (events, today's date, a setting), read that state inside the items function (`void events.value`), or the rows will not rebuild. This caused a missing calendar event dot.
- **Setting the same object does nothing**: `State` skips `Object.is`-equal writes. Assign a fresh object (`selection.value = { start, end }`) when you need the binding to re-apply. This caused the editor caret to jump to the end.
- **Rebuilt rows lose focus.** If keyboard navigation happens inside a list that rebuilds, restore focus after the change. The calendar uses `.onChange(...)` plus `requestAnimationFrame(() => el.focus())`.
- `.onChange(of, action)`, `.task(signal => …)` and `.onDisappear` give you lifecycle hooks; everything created inside a view is disposed with it.

## Layout and modifiers

- Stacks follow SwiftUI: `VStack` centres children horizontally, the default spacing is 8, and `VStack({ alignment: 'leading', spacing: 4 }, …)` changes that. `Spacer()` pushes, and `.frame({ maxWidth: Infinity })` fills the parent stack's axis.
- **Modifier order matters**: `.background(c).padding(8)` pads outside the background (it wraps in a `.ui-box`); `.padding(8).background(c)` pads inside.
- Common containers: `NavigationSplitView({ sidebar, detail })` (the sidebar hides below 420 px, so give narrow windows another way in, such as a `Picker`), `Table`, `ScrollView`, `Form`/`Section`, `TabView`, `.toolbar(...)`, `.sheet(binding, () => view)`, `.alert`/`.confirmationDialog`, `.contextMenu(clicked => items)`.
- Icons: `Image({ systemName })` uses Osota's own drawings, keyed by SF Symbol-style names. See the `symbols` map in `web/src/ui/index.ts` and add new names there.
- Accessibility comes with real elements; add `.accessibilityLabel` to icon-only buttons, `.accessibilityAddTraits('isSelected', () => …)` for selected rows, and `'updatesFrequently'` for status lines.
- Osota extensions with no SwiftUI equivalent: `.readOnly`, `.attribute(name, value)` and `.className`. Use `className` for app styling, but prefer modifiers and tokens.

## Menus and shortcuts

- An app's menus are `AppInstance.commands`, built with `CommandMenu(title, Button(...).keyboardShortcut(key, modifiers).disabled(() => …), Divider(), …)`. The menu bar shows the bold app menu, then these, then Edit (replaced if you provide an `Edit` menu), then Window.
- Items are read each time a menu opens, so `disabled` functions are always current. The shortcut runs while focus is inside that app's window.
- **A disabled command swallows its key**, so Chrome doesn't act on it (⌘S would open Save Page As). The exceptions are text-editing keys (⌘X/C/V/A/Z, ⌘⌫), which pass through so fields keep working. If a command should step aside while the user types, include "focus is in a text field" in its `disabled`.
- **Chrome keeps ⌘N, ⌘T, ⌘W and ⌘1–9 for itself.** Don't bind them; use ⇧⌘N or no shortcut instead. Inside a popover that you control, such as the calendar, ⌘N is fine because it isn't a window-level shortcut.
- Keep `main.ts` free of SDK imports. Menu data travels as plain objects (`Command` / `CommandMenu` in `shared.ts`), so the initial bundle stays small for the 2-second cold-load gate.

## Styling

- Use the tokens in `style.css` (`--space-*`, `--text-*`, `--radius-*`, `--row-height`, `--accent`) and the sizing rules in `docs/ui-sizing-spacing.md`. The UI is compact and macOS-like.
- **Specificity trap**: `ui/ui.css` is imported after `apps.css`, so a single-class app rule loses to the SDK's own rule. Scope app rules as `.os-surface .ui-button.my-class` (or similar) when overriding SDK controls.
- **Bun CSS trap**: never import the same stylesheet from two lazy modules (the build fails with "Multiple files share the same output path"). Put shared app CSS in `apps.css`, or in a file imported by exactly one module (the calendar does `import './calendar.css'` from its popover).
- Settings that users change live go in `web/src/desktop-settings.ts` (CSS variables on `:root`, persisted in localStorage) and get a control in `web/src/apps/settings.ts`.

## Data

Apps talk to the Go API through `request`, `json` and `withQuery` in `shared.ts`. Existing endpoints: files (`/api/files`, `/api/file` with optimistic `version` → 409 on conflict, `/api/folder`, `/api/transfer`, `/api/upload`, `/api/download`), `/api/locations` and `/api/notes`. If an app needs persistence and you cannot build and test Go where you are, store a versioned JSON file in the workspace through the file API and retry on 409, as the calendar does with `.osota/calendar.json`. If you do add a Go endpoint, mirror `internal/workspace/notes.go` and register it in `cmd/osota/api.go`.

## Before you call it done

- `bun test` and the type check pass, the Bun build succeeds, and the entry chunk didn't grow by more than a little.
- Flows are exercised in the browser against the mock (`osota-preview`), including narrow windows and keyboard-only use.
- If you added or changed an SDK component, add a check to `web/src/ui/ui-check.ts` and update the component table in `docs/swiftui-sdk.md`.
- If you port behavior from another project, check its license, credit it in the code header and the PR, and don't copy its artwork or code you have no right to.
