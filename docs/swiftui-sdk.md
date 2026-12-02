# Osota UI: a SwiftUI-style view SDK for the browser desktop

Status: implemented. The SDK is `web/src/ui/`. All five apps use it: Files, Text Editor, Notes and Calculator fully, and Terminal for its footer and menu (xterm.js keeps the screen). Apps publish their menus to the global menu bar through it.

## Why

Osota's apps build their DOM by hand: `document.createElement`, class names and manual updates on every change. That gives us three problems:
- Each app re-invents layout and state handling.
- Apps drift from the shared tokens in `docs/ui-sizing-spacing.md`.
- The code reads nothing like the macOS apps Osota imitates.

Osota UI gives app code SwiftUI's shape: declarative views, stacks, chained modifiers and state that updates the screen by itself. Someone who knows SwiftUI should be able to read and write an Osota app without learning a new model.

## Goals and non-goals

**Goals**
- **SwiftUI's vocabulary and semantics** where the web allows it. That covers view names, modifier names, the default stack alignment and spacing, the meaning of `frame(maxWidth: .infinity)`, and the fact that modifier order matters.
- **No dependencies and a small size.** The SDK script is a 16.6 KB minified chunk that loads with the first app, not in the initial bundle. Its stylesheet, about 2 KB gzipped, is loaded by `main.ts`, because Bun emits a colliding CSS chunk when several lazy apps import it.
- **Fast enough for the frame gate** (p95 ≤ 20 ms while dragging with all apps open). There is no virtual DOM: `mount()` builds the DOM once, and a `State` change touches only the attributes or text that read it.
- **Accessible by default.** Real `<button>`, `<input>` and `role="switch"` elements are used, and SwiftUI's accessibility modifiers map to ARIA.
- **Built on the tokens** in `style.css`: fonts, colours, spacing and radii.

**Non-goals**
- Running Swift code, or sharing source files with a native app. The API reads like SwiftUI, but it is TypeScript.
- Copying every SwiftUI API. The SDK covers the common views, controls and modifiers listed under Components. Not included: `NavigationStack`, `.popover`, `ViewThatFits`, `GeometryReader` and animations or transitions.
- Animations, navigation stacks and preference keys, until an app needs them.

## Mapping

| SwiftUI | Osota UI | DOM / CSS |
|---|---|---|
| `@State var n = 0` | `const n = state(0)`, read and write with `n.value` | Signal with automatic dependency tracking |
| `$n` (Binding) | `n.binding` | `{ get, set }` |
| `Text("Hi")`, `Text("\(n)")` | `Text("Hi")`, `Text(() => \`${n.value}\`)` | `<span>`. Passing a function makes it update when the state changes |
| `VStack(alignment: .leading, spacing: 4) { … }` | `VStack({ alignment: "leading", spacing: 4 }, …)` | flex column, centred by default, gap 8 by default |
| `HStack`, `ZStack` | `HStack(…)`, `ZStack(…)` | flex row, centred / grid overlay |
| `Spacer()`, `Divider()` | `Spacer()`, `Divider()` | `flex: 1` / `<hr>` |
| `Button("Save") { save() }` | `Button("Save", save)` | `<button>` |
| `TextField("Name", text: $name)` | `TextField("Name", name.binding)` | `<input>`, two-way binding |
| `Toggle("Wrap", isOn: $wrap)` | `Toggle("Wrap", wrap.binding)` | checkbox with `role="switch"` |
| `ForEach(items) { … }`, `List` | `ForEach(() => items.value, row)`, `List(…)` | rows rebuilt when the array changes |
| `TabView(selection:)` | `TabView(() => tabs.value, selected.binding)` | Dynamic tabs preserve mounted panels; keep the same `Tab` object to retain a panel. |
| `LazyVGrid(columns: …)` | `LazyVGrid({ columns: 4, spacing: 4 }, …)` | CSS grid that fills the offered width |
| `.padding()`, `.padding(.horizontal, 12)` | `.padding()`, `.padding(12, "horizontal")` | padding |
| `.frame(maxWidth: .infinity, alignment: .trailing)` | `.frame({ maxWidth: Infinity, alignment: "trailing" })` | grows along the parent stack's axis |
| `.font(.headline)`, `.monospaced()` | `.font("headline")`, `.monospaced()` | sizes from the type tokens |
| `.foregroundStyle(.secondary)`, `.background(.blue)`, `.tint` | same names, with `Color.secondary` etc. | `color` / `background` / `--ui-tint` |
| `.buttonStyle(.borderedProminent)` | `.buttonStyle("borderedProminent")` | `ui-button--borderedProminent` |
| `.disabled(x)`, `.opacity(x)`, `.hidden()` | same; each accepts a value or a function of state | updates when the state changes |
| `.onTapGesture`, `.onKeyPress` | same; `onKeyPress` returns `"handled"` or `"ignored"` | event listeners |
| `.accessibilityLabel`, `.accessibilityAddTraits(.updatesFrequently)` | same | `aria-label`, `role="status"` + `aria-live` |
| `.gridCellColumns(2)`, `.help("…")`, `.lineLimit(1)` | same | `grid-column: span 2`, `title`, ellipsis |
| `.toolbar { ToolbarItem(placement: .principal) { … } }` | `.toolbar(ToolbarItem("principal", …))` | The principal item is centered, with separate leading and trailing groups. |
| custom `ViewModifier` | `.modifier(el => …)` | direct DOM access |

## Core design

**Views are descriptions.**
- A `View` stores a build function and a list of modifiers.
- `render()` builds the element and applies the modifiers in order.
- `mount(host, view)` renders once and returns `{ element, dispose }`. Apps return `dispose` through `AppInstance`, and the window manager calls it when the window closes.

**State is fine-grained.**
- Reading `state.value` inside a dynamic value (`() => …`) subscribes that value. Each binding is a small effect that writes one attribute or one text node.
- Writing `state.value` re-runs only the subscribers, and setting the same value again does nothing.
- This replaces SwiftUI's re-evaluation of `body` with direct updates. App code looks the same, and drag frames stay cheap because nothing rebuilds during a drag.

**Modifier order matters, as in SwiftUI.**
- `Text("A").background("red").padding(4)` puts the padding outside the red box.
- `Text("A").padding(4).background("red")` puts it inside.
- Modifiers apply to the same element until a box modifier (padding or frame) follows a paint modifier (background or border). Then the view is wrapped in a `.ui-box`. This keeps the DOM flat in the common case.

**Layout follows SwiftUI's defaults.**
- `VStack` centres its children horizontally and `HStack` centres them vertically. The default spacing is 8 px.
- `frame(maxWidth: Infinity)` grows a view along its parent stack's main axis and stretches it across the other. `ui.css` works out which rule applies from the parent.
- `LazyVGrid` with flexible columns takes the width it is offered.

**Cleanup is automatic.**
- Every effect belongs to the scope it was created in.
- `ForEach` gives each set of rows its own scope and disposes it when the list changes, so old rows stop reacting.
- `dispose()` releases everything the view created.

## Example

```ts
import { Button, Color, HStack, mount, Spacer, state, Text, TextField, Toggle, VStack } from "../ui";

const name = state("");
const wrap = state(true);

const view = VStack({ alignment: "leading", spacing: 8 },
  Text("Preferences").font("headline"),
  TextField("Project name", name.binding),
  Toggle("Wrap lines", wrap.binding),
  HStack(
    Text(() => (name.value ? `Saving “${name.value}”` : "No name")).foregroundStyle(Color.secondary).lineLimit(1),
    Spacer(),
    Button("Save", save).buttonStyle("borderedProminent").disabled(() => !name.value),
  ).frame({ maxWidth: Infinity }),
).padding(12);

const { element, dispose } = mount(host, view);
```

The ported Calculator in `web/src/apps/calculator.ts` is the full working example. Its calculation logic and tests are unchanged.

## Components

| Group | Osota UI |
|---|---|
| Layout | `VStack`, `HStack`, `ZStack`, `LazyVStack`, `LazyHStack`, `Grid` + `GridRow`, `LazyVGrid`, `LazyHGrid`, `ScrollView`, `Spacer`, `Divider`, `Group` |
| Containers | `NavigationSplitView`, `TabView`, `Form`, `Section`, `GroupBox`, `DisclosureGroup`, `LabeledContent` |
| Content | `Text`, `Label`, `Image(systemName:)`, `ContentUnavailableView`, `ProgressView`, `Gauge`, `Link` |
| Controls | `Button` (with `role`), `Toggle`, `TextField`, `SecureField`, `TextEditor` (with selection binding), `Picker`, `Menu`, `Slider`, `Stepper`, `DatePicker`, `ColorPicker` |
| Collections | `ForEach`, `List`, `Table` + `TableColumn` (single selection, keyboard row navigation, double-click or Enter to open) |
| Presentation | `.sheet`, `.alert`, `.confirmationDialog`, `.contextMenu`, `.toolbar` with `ToolbarItem` / `ToolbarItemGroup`, `.overlay` |
| Events | `.onTapGesture(count:)`, `.onKeyPress`, `.onSubmit`, `.onChange(of:)`, `.onAppear`, `.onDisappear`, `.task`, `.keyboardShortcut`, `.focused`, `.onDrag`, `.dropDestination` |
| Commands | `CommandMenu` reads `Button`s with `.keyboardShortcut` and `.disabled`, and `Divider()`s. `KeyboardShortcutLabel` displays a shortcut without registering it. |

`Image(systemName:)` draws Osota's own 16 px icons under SF Symbol names, with no Apple assets. Unknown names render empty. Three modifiers are Osota extensions with no SwiftUI equivalent: `.readOnly`, `.attribute` and `.className`. The last two exist for migration styling.

## Glisse components (web extension)

Liquid Glass is the default material for Osota’s menu bar, Dock, window headers, menus, launcher, calendar, and dialogs. Shared controls and sidebars use the same highlights without running a filter on each control. Documents, browser pages, and Terminal content stay opaque. **Settings → Appearance → Reduce transparency** switches to solid chrome; the system’s reduced-transparency preference is also honored when available.

Import from `web/src/ui/glisse` for the extra controls and surfaces. They return ordinary `View`s and accept Osota `Binding`s. The **Components** app in the Apps launcher demonstrates all 23 families.

| Group | Views |
|---|---|
| Surfaces and actions | `Glass`, `Button`, `Menu`, `ContextMenu` |
| Controls | `Switch`, `Checkbox`, `SegmentedControl`, `RadioGroup`, `Select`, `Combobox`, `Slider`, `Stepper`, `Input`, `SearchField` |
| Layout | `TabBar`, `Sidebar`, `Toolbar`, `ScrollArea` |
| Presentation and feedback | `Dialog`, `Modal`, `Sheet`, `Progress`, `Spinner` |

Desktop surfaces and `Glass` use the rounded-bezel refraction adapted from [Glisse](https://github.com/0kzh/glisse/tree/91ea5e93786588b57c952ba28add1a4192caecc0) (MIT). Chromium uses an SVG backdrop displacement map; other engines use CSS frost. No React or new packages. The port uses native radio, select, datalist and dialog behavior, not Glisse's React props, WebGL renderer, or spring animations. The native combobox accepts free text alongside suggestions.

```ts
import { Text, state } from "../ui";
import { Glass, SearchField } from "../ui/glisse";

const query = state("");
const filter = Glass(SearchField("Search documents", query.binding).padding(8), { variant: "clear" });
```

## Tabs

`TabView` accepts a static list or a function returning the current tabs, plus an optional selection binding. It links each tab to its panel and supports arrow keys, Home, and End. Osota’s optional `close` action and toolbar accessory add window-style tabs; Files, Terminal, and Browser use `mountAppTabs` to manage each panel’s app lifecycle. Switching only hides panels, so an iframe or shell is not rebuilt.

## Toolbar placements

The TypeScript API maps SwiftUI’s placement names to a macOS-style toolbar: `navigation` and `primaryAction` lead, `principal` centers, and `secondaryAction` and `automatic` trail. Items within a placement keep their declaration order. Existing calls with plain views still create a toolbar row in declaration order.

```ts
content.toolbar(
  ToolbarItemGroup("navigation", back, forward),
  ToolbarItem("principal", addressField),
  ToolbarItem("secondaryAction", displayMenu),
)
```

The same placement structure in native SwiftUI:

```swift
content.toolbar {
    ToolbarItemGroup(placement: .navigation) { back; forward }
    ToolbarItem(placement: .principal) { addressField }
    ToolbarItem(placement: .secondaryAction) { displayMenu }
}
```

For a unified window title bar, Osota’s `Toolbar(...)` view lets an app mount the same items into `AppContext.windowToolbar` and dispose of them when its window closes. `Toolbar` and that host are web-specific; on native macOS apply `.windowToolbarStyle(.unifiedCompact)` to the scene.

## Global menu bar

The menu bar follows macOS: the **Osota** menu (Search Apps… and the app list), then the focused app's **bold name** menu (Hide, Close), then the app's own menus, then **Edit** and **Window**.
- **How apps declare menus:** with SwiftUI's `CommandMenu`. The commands go on `AppInstance.commands` as plain data (`Command` / `CommandMenu` in `shared.ts`), so `main.ts` renders them without importing the SDK.
- **When items are read:** each time a menu opens, so disabled states are always current.
- **Shortcuts:** they run while focus is in that app's window. A disabled command leaves the key to the browser, so ⌘⌫ still deletes text in a field.
- **Default Edit menu:** Undo, Redo, Cut, Copy, Paste and Select All, left to the browser's native keys. An app can replace it: Files uses the Edit menu for file copy and paste, and Calculator for copying the result.
- **Shortcut labels:** `KeyboardShortcutLabel({ key: 'ArrowLeft', modifiers: ['control', 'option'] })` uses the same symbols as the menu bar. Pass a function to update it from state, or use it as the value in `LabeledContent`.
- **Hovering:** once one menu is open, moving the pointer to another title switches to it.
- **Shortcuts Chrome won't hand to the page:** ⌘N, ⌘T and ⌘W are reserved, so menus avoid them. Examples: New Note has no shortcut, and New Folder is ⇧⌘N.

## Migration status

| App | State |
|---|---|
| Calculator | Fully on Osota UI. Edit menu: Copy Result, Paste, Clear. |
| Notes | `NavigationSplitView` with `List` and a detail view. `.confirmationDialog` for delete. File menu with ⌘S. |
| Text Editor | Toolbar, conflict banner, `TextEditor` with selection binding, `.sheet` for Save a Copy. File menu: ⌘S, ⇧⌘S, Reload. |
| Files | `NavigationSplitView` (picker on narrow windows), `Table`, drag-and-drop moves, `.contextMenu` and a `.sheet` for New/Rename/Delete. File and Edit menus (⇧⌘N, ⌘O, F2, ⌘⌫, ⌘X/⌘C/⌘V). |
| Terminal | xterm.js stays imperative. Its footer and Shell menu (Reconnect, Clear Scrollback, Reset) use Osota UI. |

App stylesheets still provide some looks through `.className()`: the conflict banner, status bar, Notes fields and Calculator keys. Moving those into modifiers and tokens is the remaining clean-up.

## Testing

- **Calculator logic:** `bun test` covers it, unchanged.
- **SDK core:** `web/src/ui/ui-check.ts` checks in a real browser that:
  - Text follows state.
  - Modifier order wraps and doesn't wrap where expected.
  - List rows track state, and replaced rows stop updating.
  - TextField and Toggle bindings work in both directions.
  - Button actions run.
  - `dispose()` stops all updates.
  - Rows replaced by a list stay disposed, even when they read the same state as the list.
  - `.disabled()` reaches the input inside a Toggle.

  - The newer components: Table selection and open, Picker, Stepper clamping, Slider, `onChange`, DisclosureGroup, TabView, TextEditor selection, sheet open and close, and CommandMenu reading Buttons.

  - A render smoke for the 19 components and modifiers no app uses yet, such as Form, Grid, SecureField, DatePicker, Gauge, `.toolbar`, `.overlay` and `.alert`.

  Run it per the header comment, in a visible tab, because background tabs delay dialog events. All 26 checks pass. When a DOM test runner is added, the check becomes a regular test.

## Open questions

- **Long lists:** whether `ForEach` needs keyed diffing before Files moves over, or only `Table` does.
- **SF Symbols:** whether to add `Image(systemName:)` backed by our own icon set (no Apple assets), or keep the CSS app icons.
- **Dark mode:** it would come through tokens, not through a SwiftUI-style `.preferredColorScheme`.
