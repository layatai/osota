# UI sizing and spacing spec

Goal: make the Osota desktop compact, close to macOS density, and comfortable for real work in Terminal, Files and Text Editor. This doc proposes the target metrics. It does not change code.

Audited at commit `f4080d7` against the live desktop in Chrome: 1010×1266 CSS px viewport, DPR 2.

## Problems found

| # | Where | Today | Effect |
|---|-------|-------|--------|
| 1 | Window spawn (`web/src/main.ts`, `bestBounds`) | Fixed px sizes (Terminal 510×333) placed at viewport percentages (Terminal x = 49.8%, y = 38.5%) | On narrow or tall viewports the window overflows, gets clamped, and lands in odd spots. Terminal was seen at about 25 columns, which wraps every shell line. |
| 2 | Min size clamp (`fit`) | 265×200 | Too small for any app: Files at 265×200 shows no usable list. |
| 3 | Edge gap | 6 px from edges and menu bar | Windows touch the menu bar and screen edges. Maximize leaves a 6 px rim that reads as a mistake. |
| 4 | Dock labels (`.dock-label`) | 10 px, 9 px in the narrow media query | Below a readable size at normal viewing distance. |
| 5 | Ad-hoc values | `apps.css` and `style.css` use 2–19 px paddings and gaps with no scale (e.g. 3, 5, 7, 9, 11, 15, 17) | Spacing looks inconsistent between apps, and every new rule invents a number. |
| 6 | Type sizes | 9, 10, 11, 12, 13, 16, 19 px | Too many steps. 9–11 px is hard to read. |
| 7 | Menu bar height | 41 px (`--menubar-height`) | Taller than needed and off any scale. The dock reserves 110 px (`--dock-space`). |

## Tokens

Add these to `:root` in `web/src/style.css` and use them everywhere instead of literals.

```css
:root {
  /* 4 px spacing scale */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;

  /* type */
  --text-xs: 11px;   /* captions, status bars only */
  --text-sm: 12px;   /* dock labels, secondary UI */
  --text-md: 13px;   /* default UI and app body */
  --text-lg: 15px;   /* section titles */
  --text-xl: 20px;   /* app headings */
  --text-mono: 13px; /* terminal and editor */

  /* radius */
  --radius-sm: 6px;  /* buttons, inputs, list rows */
  --radius-md: 8px;  /* menus, popovers, maximized window */
  --radius-lg: 10px; /* windows */
  --radius-xl: 16px; /* dock */

  /* chrome */
  --menubar-height: 24px;
  --window-header: 28px;
  --control-size: 20px;
  --row-height: 22px;  /* list rows: Files, Notes */
  --desk-gap: 8px;     /* min gap from windows to edges, menu bar and dock */
}
```

Rules:
- Use only scale values for padding, gap and margin. Exceptions: 1 px borders, and 2 px vertical padding inside compact controls (buttons, inputs, menu items, tooltips).
- Use 11 px only in status bars and captions. Never go below 11 px.
- Clickable targets are at least 20×20 px. Buttons and inputs are 24 px tall. List rows are 22 px.

## Desktop chrome

| Element | Spec |
|---------|------|
| Menu bar | 24 px tall, `--text-md`, horizontal padding `--space-3`, menu items padded 2 px `--space-2` |
| Dock | Padding `--space-1`, gap `--space-1`, radius `--radius-xl`, bottom offset `--space-2` |
| Dock tile | Icon 44 px, tile 56 px wide, running dot 4 px. No label under the icon: the name shows as a tooltip above the tile on hover or keyboard focus, and stays the button's accessible name. |
| Dock reserve | Set `--dock-space` to the measured dock height plus `--desk-gap`. Windows never spawn under the dock. |
| Desktop icons | 64 px icon, label `--text-sm`, grid spacing `--space-5`, inset `--space-4` from the top-right |

## Windows

**Header:** 28 px tall, padding `--space-2` left and `--space-1` right. Title is `--text-md` at weight 600 with a 16 px app icon. Controls are 20 px with gap `--space-1`.

**Body:** app content uses `--space-2` padding by default. Toolbars are 40 px, status bars 22 px. Terminal content uses `--space-1` `--space-2` and a 24 px footer, so text gets the room.

**Resize handle:** keep 19 px or make it 20 px. Hit area at least 16 px.

**Minimum size, per app** (replaces the global 265×200):

| App | Min | Default |
|-----|-----|---------|
| Terminal | 320×180 | 80×24 cells at `--text-mono` (about 660×520 including chrome) |
| Files | 360×240 | 680×440 |
| Text Editor | 360×240 | 720×500 |
| Notes | 360×240 | 680×440 |
| Calculator | 220×340 | 240×360 (fits five 44 px key rows) |

**Placement:**
- The work area is the viewport minus the menu bar, minus the dock reserve, inset by `--desk-gap`.
- Clamp the default size to 90% of the work area, never below the app's minimum. On a work area smaller than the minimum (phones), the work area wins so windows stay on screen.
- Place the first window centred in the work area. Offset each later window by `+24px, +24px` (cascade) and wrap to the top-left of the work area when it would overflow.
- Maximize fills the work area exactly: inset `--desk-gap`, no dock overlap, radius `--radius-md`.
- Floating windows may extend past the sides or bottom of the work area. Keep at least 128 px of the title bar visible when space permits, and keep it clear of the menu bar and Dock. Browser resize keeps the title bar reachable.

**Terminal sizing:** compute the default from cell metrics (xterm.js `cols`/`rows` × cell size, plus header and padding) so it is always 80×24. When the work area is smaller, fit as many full cells as possible and never fewer than 40 columns.

## Apps

| App | Change |
|-----|--------|
| Files | Sidebar 180 px (min 140), rows `--row-height`, path bar 40 px with a `--text-lg` title, toolbar `--space-1` gap, file icons 16 px in list view |
| Text Editor | Gutter `--space-2`, line height 1.5, tab bar 32 px, status bar 24 px at `--text-xs` |
| Notes | List column 220 px, rows show a title (`--text-md`) and a date (`--text-xs`), note title `--text-lg`, editor padding `--space-2` |
| Calculator | Keys 44 px minimum, gap `--space-1`, readout 44 px, display `--text-xl` up to 36 px |
| Context menus | Width 200 px, item height 28 px, padding `--space-1`, radius `--radius-md` |

## Acceptance checks

Run in Chrome at three viewports: 1280×800, 1512×982 (MacBook Air default) and 1010×1266 (the audited size).

1. Every app opens fully inside the work area with at least 8 px to every edge, the menu bar and the dock.
2. A newly opened Terminal shows 80 columns at 1280×800 and above, and `tput cols` agrees.
3. Opening all five apps cascades them with no window starting exactly on top of another.
4. Maximize leaves the dock visible and the window aligned to the 8 px gap.
5. `grep -E '(padding|gap|margin):' web/src/*.css web/src/apps/*.css` finds no literal value outside the scale, apart from 0, 1 px borders and 2 px control padding.
6. No computed `font-size` below 11 px.
7. The existing drag/resize frame gate (p95 ≤ 20 ms with all five apps open) still passes. Token changes must not add layout work during drag.

## Out of scope

Colours, icons, wallpaper, motion and dark mode are left for a later pass.
