# Osota UI: a SwiftUI-style view SDK for the browser desktop

Status: design plus prototype. The prototype is `web/src/ui/`, and Calculator (`web/src/apps/calculator.ts`) is ported to it.

## Why

Osota's apps build their DOM by hand: `document.createElement`, class names and manual updates on every change. That gives us three problems:
- Each app re-invents layout and state handling.
- Apps drift from the shared tokens in `docs/ui-sizing-spacing.md`.
- The code reads nothing like the macOS apps Osota imitates.

Osota UI gives app code SwiftUI's shape: declarative views, stacks, chained modifiers and state that updates the screen by itself. Someone who knows SwiftUI should be able to read and write an Osota app without learning a new model.

## Goals and non-goals

**Goals**
- **SwiftUI's vocabulary and semantics** where the web allows it. That covers view names, modifier names, the default stack alignment and spacing, the meaning of `frame(maxWidth: .infinity)`, and the fact that modifier order matters.
- **No dependencies and a small size.** The prototype is about 300 lines of TypeScript plus 70 lines of CSS, and it loads with the app that uses it, not in the initial bundle.
- **Fast enough for the frame gate** (p95 ≤ 20 ms while dragging with all apps open). There is no virtual DOM: `mount()` builds the DOM once, and a `State` change touches only the attributes or text that read it.
- **Accessible by default.** Real `<button>`, `<input>` and `role="switch"` elements are used, and SwiftUI's accessibility modifiers map to ARIA.
- **Built on the tokens** in `style.css`: fonts, colours, spacing and radii.

**Non-goals**
- Running Swift code, or sharing source files with a native app. The API reads like SwiftUI, but it is TypeScript.
- Copying the full SwiftUI surface. Views are added only when an Osota app needs them.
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

## Migration plan

1. **Prototype (this PR).** The core, stacks, Text, Button, TextField, Toggle, ForEach/List and LazyVGrid, with Calculator ported. App stylesheets stay in use through `.className()` during migration.
2. **Notes.** List plus a detail view, which exercises `List` selection and two-way text binding. Add `.onChange(of:)` and `@FocusState`-style focus.
3. **Text Editor toolbar and status bar.** Add `Menu`, `Picker` and `.keyboardShortcut`.
4. **Files.** This is the large one. Add `Table` with keyed row diffing, replacing `ForEach`'s whole-list re-render, plus drag and drop modifiers.
5. **Terminal stays imperative.** xterm.js owns its DOM. Only its footer moves to Osota UI.
6. **Drop `.className()`** once each app's styles come from modifiers and tokens.

Each step re-runs the frame gate and the cold-load gate. Osota UI must stay out of the initial bundle: it is imported by apps, which load lazily, not by `main.ts`.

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

  Run it per the header comment. All 14 checks pass. When a DOM test runner is added, the check becomes a regular test.

## Open questions

- **Long lists:** whether `ForEach` needs keyed diffing before Files moves over, or only `Table` does.
- **SF Symbols:** whether to add `Image(systemName:)` backed by our own icon set (no Apple assets), or keep the CSS app icons.
- **Dark mode:** it would come through tokens, not through a SwiftUI-style `.preferredColorScheme`.
