import { monitorConnection } from "./connection";
import type { OpenRemoteWindow } from "./remote-windows";
import { bindContextMenu, type MenuItem } from "./context-menu";
import "./style.css";
import "./apps.css";
import "./ui/ui.css";
import "./desktop-themes.css";
import { appIcon, remoteAppIcon } from "./icons";
import { modalStack } from "./window-modal";
import { formatPattern, loadSettings } from "./calendar/format";
import { applyDesktopSettings, desktopSettingsEvent, loadDesktopSettings, loadWebApps, parseWebApp, webAppsEvent, webAppsKey } from "./desktop-settings";
import { bindDesktopShell, isMobileShell, isTaskbarShell, shellNames, type ShellApp } from "./desktop-shell";
import { ariaShortcut, formatShortcut } from "./keyboard-shortcut";
import { bindMenuBar } from "./menu-bar";
import { fitBounds, layoutBounds, snapTarget, windowLayouts, type Bounds, type WindowLayout } from "./window-layout";

applyDesktopSettings();
import { request, terminalFont, type AppContext, type AppInstance, type AppName, type Command, type CommandMenu, type Shortcut } from "./shared";

// Sizes from docs/ui-sizing-spacing.md. Terminal's default is replaced by terminalSize().
const apps = {
  files: { label: "Files", width: 680, height: 440, minWidth: 360, minHeight: 240, load: () => import("./apps/files") },
  browser: { label: "Browser", width: 960, height: 640, minWidth: 440, minHeight: 300, unifiedToolbar: true, load: () => import("./apps/browser") },
  terminal: { label: "Terminal", width: 640, height: 420, minWidth: 320, minHeight: 180, load: () => import("./apps/terminal") },
  editor: { label: "Text Editor", width: 720, height: 500, minWidth: 360, minHeight: 240, load: () => import("./apps/editor") },
  notes: { label: "Notes", width: 680, height: 440, minWidth: 360, minHeight: 240, load: () => import("./apps/notes") },
  pi: { label: "Pi", width: 720, height: 600, minWidth: 360, minHeight: 360, load: () => import("./apps/pi") },
  calculator: { label: "Calculator", width: 240, height: 360, minWidth: 220, minHeight: 340, load: () => import("./apps/calculator") },
  settings: { label: "Settings", width: 680, height: 480, minWidth: 480, minHeight: 340, load: () => import("./apps/settings") },
};
const GAP = 8; // --desk-gap
const CASCADE = 24;
let cascadeFrom: { x: number; y: number } | undefined;

type WindowSpec = { width: number; height: number; minWidth: number; minHeight: number; unifiedToolbar?: boolean };
type DesktopWindow = {
  key: string;
  label: string;
  modalFor?: string;
  spec: WindowSpec;
  title: HTMLElement;
  element: HTMLElement;
  host: HTMLElement;
  header: HTMLElement;
  resize: HTMLButtonElement;
  toolbar?: HTMLElement;
  bounds: Bounds;
  minimized: boolean;
  placement?: { layout: WindowLayout; restore: Bounds };
  move: HTMLButtonElement;
  minimize: HTMLButtonElement;
  maximize: HTMLButtonElement;
  close: HTMLButtonElement;
  z: number;
  instance?: AppInstance;
  ready?: Promise<AppInstance | undefined>;
};

const windows = new Map<string, DesktopWindow>();
let remoteWindowSerial = 0;
const names = Object.keys(apps) as AppName[];
const dock = document.querySelector<HTMLElement>("#dock")!;
const space = document.querySelector<HTMLElement>("#windows")!;
const snapPreview = document.createElement("div");
snapPreview.className = "window-snap-preview";
snapPreview.hidden = true;
snapPreview.setAttribute("aria-hidden", "true");
space.append(snapPreview);
const appLinks = document.querySelector<HTMLElement>("#app-links")!;
const windowLinks = document.querySelector<HTMLElement>("#window-links")!;
const appMenus = document.querySelector<HTMLElement>("#app-menus")!;
const commandBar = document.querySelector<HTMLElement>('[role="menubar"]')!;
const menuBar = bindMenuBar(commandBar, closeStatusMenus);
const dockButtons = new Map<string, HTMLButtonElement>();
const context: AppContext = {
  openApp: (name) => { void openApp(name); },
  openFile: (path, location) => { void openApp("editor").then((app) => app?.openFile?.(path, location)); },
};
let active: DesktopWindow | undefined;
const compact = matchMedia("(max-width: 600px), (max-width: 1000px) and (max-height: 500px) and (pointer: coarse)");
let view = { width: space.clientWidth, height: space.clientHeight };

function button(label: string, action?: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.setAttribute("aria-label", label);
  if (action) element.addEventListener("click", action);
  return element;
}

function closeStatusMenus(except?: HTMLDetailsElement) {
  document.querySelectorAll<HTMLDetailsElement>(".status-menu[open]").forEach(menu => {
    if (menu !== except) menu.open = false;
  });
}

function closeMenus() {
  menuBar.close();
  closeStatusMenus();
}

function logOut() {
  closeMenus();
  if (!window.confirm("Log out of Osota in this tab? The host, Terminal shells, and native apps will keep running.")) return;
  for (const win of windows.values()) {
    // Remote windows use canClose to request that the native app quit. Logging out only detaches.
    if (win.element.dataset.app !== "remote" && win.instance?.canClose?.() === false) return;
  }
  location.replace("/logged-out.html");
}

// ---- Global menu bar ----------------------------------------------------------------------
// macOS layout: Osota menu, the focused app's bold menu, its command menus, Edit, Window.

function matchesShortcut(event: KeyboardEvent, { key, modifiers }: Shortcut) {
  return event.key.toLowerCase() === key.toLowerCase() && event.metaKey === modifiers.includes("command") &&
    event.shiftKey === modifiers.includes("shift") && event.altKey === modifiers.includes("option") && event.ctrlKey === modifiers.includes("control");
}

// Menu clicks move focus to the menu, so commands run against the control that had focus before.
let lastFocus: HTMLElement | undefined;
document.addEventListener("focusin", (event) => {
  if (event.target instanceof HTMLElement && event.target.closest(".desktop-window")) lastFocus = event.target;
});
function run(command: NonNullable<Command>) {
  closeMenus();
  if (command.disabled?.()) return;
  if (lastFocus?.isConnected && lastFocus.closest(".desktop-window") === active?.element) lastFocus.focus({ preventScroll: true });
  command.action();
}

const editCommand = (label: string, key: string, exec: string, modifiers: Shortcut["modifiers"] = ["command"]): Command =>
  ({ label, shortcut: { key, modifiers }, native: true, action: () => { document.execCommand(exec); } });
const editMenu: CommandMenu = {
  title: "Edit",
  items: [
    editCommand("Undo", "z", "undo"),
    editCommand("Redo", "z", "redo", ["shift", "command"]),
    null,
    editCommand("Cut", "x", "cut"),
    editCommand("Copy", "c", "copy"),
    { label: "Paste", shortcut: { key: "v", modifiers: ["command"] }, native: true, action: () => {
      // execCommand("paste") is blocked in Chrome; read the clipboard and insert instead.
      const target = lastFocus;
      void navigator.clipboard.readText().then((text) => { target?.focus(); document.execCommand("insertText", false, text); }).catch(() => {});
    } },
    editCommand("Select All", "a", "selectAll"),
  ],
};

function menuItems(items: Command[]): HTMLElement[] {
  return items.map((command) => {
    if (!command) {
      const separator = document.createElement("div");
      separator.className = "context-menu-divider";
      separator.setAttribute("role", "separator");
      return separator;
    }
    const item = button(command.label, () => run(command));
    item.className = "menu-item";
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    item.disabled = Boolean(command.disabled?.());
    if (command.danger) item.classList.add("context-menu-danger");
    const label = document.createElement("span");
    label.textContent = command.label;
    item.append(label);
    if (command.shortcut) {
      const keys = document.createElement("kbd");
      keys.textContent = formatShortcut(command.shortcut);
      item.append(keys);
      item.setAttribute("aria-keyshortcuts", ariaShortcut(command.shortcut));
    }
    return item;
  });
}

function makeMenu(title: string, items: () => Command[], bold = false): HTMLDetailsElement {
  const menu = document.createElement("details");
  menu.className = "desktop-menu";
  const summary = document.createElement("summary");
  summary.textContent = title;
  if (bold) summary.classList.add("desktop-menu-app");
  const panel = document.createElement("div");
  panel.className = "menu-panel";
  menu.append(summary, panel);
  menuBar.register(menu, () => panel.replaceChildren(...menuItems(items())));
  return menu;
}

function activeMenus(): CommandMenu[] {
  if (!active) return [];
  const win = active;
  const label = win.label;
  const own = win.instance?.commands ?? [];
  return [
    { title: label, items: [
      ...(modalParent(win) ? [] : [{ label: `Hide ${label}`, action: () => win.minimize.click() }, null]),
      { label: `Close ${label}`, action: () => win.close.click() },
    ] },
    ...own.filter((menu) => menu.title !== "Edit"),
    own.find((menu) => menu.title === "Edit") ?? editMenu,
  ];
}

let renderedFor: DesktopWindow | undefined | null = null;
let renderedInstance: AppInstance | undefined;
function renderMenus() {
  if (renderedFor === active && renderedInstance === active?.instance) return;
  renderedFor = active;
  renderedInstance = active?.instance;
  appMenus.replaceChildren(...activeMenus().map((menu, i) => makeMenu(menu.title,
    () => activeMenus().find(current => current.title === menu.title)?.items ?? [], i === 0)));
  menuBar.sync();
}

function layoutCommands(win: DesktopWindow): Command[] {
  if (compact.matches || modalParent(win)) return [];
  return windowLayouts.flatMap(group => [null, ...group.map(({ action, label, shortcut }) => ({
    label, shortcut,
    disabled: action === "restore" ? () => !win.placement : undefined,
    action: () => { if (action === "restore") restoreWindow(win); else placeWindow(win, action); },
  }))]);
}

const textEditingKeys = new Set(["x", "c", "v", "a", "z", "backspace"]);
// Shortcuts from the focused app's menus. Capture phase so they work inside Terminal and editors too.
document.addEventListener("keydown", (event) => {
  if (!active || event.defaultPrevented || document.querySelector("dialog[open]")) return;
  if (!(event.target instanceof Node) || !(active.element.contains(event.target) || commandBar.contains(event.target) || event.target === document.body)) return;
  const menus = activeMenus();
  if (event.ctrlKey && event.altKey) menus.push({ title: "Window", items: layoutCommands(active) });
  for (const menu of menus) {
    for (const command of menu.items) {
      if (!command?.shortcut || command.native || !matchesShortcut(event, command.shortcut)) continue;
      if (command.disabled?.()) {
        // Text-editing keys go back to the browser so they still work in fields (⌘C, ⌘⌫…);
        // anything else is swallowed so Chrome doesn't act on it (⌘S would open Save Page As).
        if (!textEditingKeys.has(command.shortcut.key.toLowerCase())) event.preventDefault();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      run(command);
      return;
    }
  }
}, { capture: true });

function modalParent(win: DesktopWindow) {
  const owner = win.modalFor ? windows.get(win.modalFor) : undefined;
  return owner !== win ? owner : undefined;
}

function syncWindowState() {
  const linked = [...windows.values()].sort((a, b) => b.z - a.z);
  const activeGroup = new Set(active ? modalStack(windows, active) : []);
  const blocked = new Set(linked.map(modalParent).filter(Boolean));
  for (const win of linked) {
    const modal = Boolean(modalParent(win));
    win.element.toggleAttribute("data-modal", modal);
    win.element.toggleAttribute("data-modal-blocked", blocked.has(win));
    if (modal) win.element.setAttribute("role", "dialog");
    else win.element.removeAttribute("role");
    win.header.inert = win.host.inert = win.resize.inert = blocked.has(win);
    win.minimize.hidden = win.maximize.hidden = win.resize.hidden = modal;
  }
  renderMenus();
  desktopShell.refreshWindows();
  windowLinks.replaceChildren(...(active && !modalParent(active) ? menuItems([
    { label: "Minimize", action: () => active?.minimize.click() },
    ...layoutCommands(active),
    null,
  ]) : []), ...linked.filter(win => !modalParent(win)).map((win) => {
    const name = win.label;
    const item = button(name, () => { closeMenus(); focusWindow(win, true); });
    item.textContent = name;
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    if (activeGroup.has(win)) item.setAttribute("aria-current", "true");
    return item;
  }));
  if (!linked.length) {
    const empty = document.createElement("span");
    empty.className = "menu-empty";
    empty.textContent = "No open windows";
    windowLinks.append(empty);
  }
  for (const [name, element] of dockButtons) {
    const win = windows.get(name);
    const isActive = Boolean(win && activeGroup.has(win));
    element.hidden = Boolean(win && modalParent(win));
    element.dataset.open = String(Boolean(win));
    element.dataset.active = String(isActive);
    element.setAttribute("aria-expanded", String(Boolean(win && !win.minimized && (!compact.matches || isActive))));
    if (win) element.setAttribute("aria-controls", (isActive && active ? active : win).element.id);
    else element.removeAttribute("aria-controls");
  }
}

function focusWindow(win: DesktopWindow, focusContent = false) {
  desktopShell.exitHome();
  const group = modalStack(windows, win);
  const top = group.at(-1)!;
  focusContent ||= top !== win;
  win = top;
  for (const item of group) {
    item.minimized = false;
    item.element.hidden = false;
  }
  if (active !== win) {
    const stacked = [...windows.values()].filter((item) => !group.includes(item)).sort((a, b) => a.z - b.z);
    stacked.push(...group);
    stacked.forEach((item, i) => {
      item.z = i + 1;
      item.element.style.zIndex = String(item.z);
      item.element.toggleAttribute("data-focused", item === win);
    });
    active = win;
    syncWindowState();
  }
  if (focusContent) {
    win.element.focus({ preventScroll: true });
    win.instance?.activate?.();
  }
}

function focusNext(previous: DesktopWindow) {
  if (active !== previous) {
    syncWindowState();
    return;
  }
  active = undefined;
  previous.element.removeAttribute("data-focused");
  const next = modalParent(previous) ?? [...windows.values()].filter((win) => !win.minimized).sort((a, b) => b.z - a.z)[0];
  if (next) focusWindow(next, true);
  else {
    syncWindowState();
    if (isMobileShell(loadDesktopSettings().desktopStyle)) desktopShell.showHome();
    else (dockButtons.get(previous.key) ?? dockButtons.get("files"))?.focus();
  }
}

// The work area is #windows (menu bar and dock already excluded) inset by GAP.
function workArea(): Bounds {
  return { x: GAP, y: GAP, width: Math.max(0, view.width - GAP * 2), height: Math.max(0, view.height - GAP * 2) };
}

function fit(win: DesktopWindow, bounds: Bounds, mode?: Parameters<typeof fitBounds>[4]): Bounds {
  const { minWidth, minHeight } = win.spec;
  return fitBounds(workArea(), bounds, minWidth, minHeight, mode);
}

function placedBounds(win: DesktopWindow, layout: WindowLayout): Bounds {
  const { minWidth, minHeight } = win.spec;
  return layoutBounds(layout, workArea(), win.bounds, minWidth, minHeight);
}

let cell: { width: number; height: number } | undefined;
function terminalSize(): { width: number; height: number } {
  if (!cell) {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = `${terminalFont.size}px ${terminalFont.family}`;
    const m = ctx.measureText("W");
    const glyph = Math.ceil(m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) || Math.ceil(terminalFont.size * 1.2);
    cell = { width: m.width, height: Math.ceil(glyph * terminalFont.lineHeight) };
  }
  // 80×24 cells + screen margins, scrollbar, window header, tab bar, footer and border.
  return {
    width: Math.ceil(80 * cell.width) + 16 + 16 + 2,
    height: 24 * cell.height + 8 + 29 + 28 + 24 + 2,
  };
}

function applyBounds(win: DesktopWindow, bounds: Bounds) {
  const floating = win.bounds.width >= 0 && !win.placement && !modalParent(win);
  const next = fit(win, bounds, floating ? "floating" : "contained");
  if (win.bounds.width !== next.width) win.element.style.width = `${next.width}px`;
  if (win.bounds.height !== next.height) win.element.style.height = `${next.height}px`;
  if (win.bounds.x !== next.x || win.bounds.y !== next.y) win.element.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
  win.bounds = next;
}

// First window centred in the work area; each later one cascades 24 px from the last, wrapping to the top-left.
// ponytail: windows within 24 px of the work area size can wrap onto the same spot; fine until screens get that small.
function bestBounds(spec: WindowSpec): Bounds {
  const area = workArea();
  const width = Math.max(spec.minWidth, Math.min(spec.width, area.width * 0.9));
  const height = Math.max(spec.minHeight, Math.min(spec.height, area.height * 0.9));
  let x = area.x + (area.width - width) / 2;
  let y = area.y + (area.height - height) / 2;
  if (windows.size && cascadeFrom) {
    x = cascadeFrom.x + CASCADE;
    y = cascadeFrom.y + CASCADE;
    if (x + width > area.x + area.width || y + height > area.y + area.height) ({ x, y } = area);
  }
  cascadeFrom = { x, y };
  return { x, y, width, height };
}

function syncPlacement(win: DesktopWindow) {
  const maximized = win.placement?.layout === "maximize";
  const label = `${maximized ? "Restore" : "Maximize"} ${win.label}`;
  win.maximize.setAttribute("aria-label", label);
  win.maximize.title = label;
  win.element.toggleAttribute("data-maximized", maximized);
  syncWindowState();
}

function placeWindow(win: DesktopWindow, layout: WindowLayout, restore = win.placement?.restore ?? win.bounds) {
  win.placement = { layout, restore };
  applyBounds(win, placedBounds(win, layout));
  syncPlacement(win);
}

function restoreWindow(win: DesktopWindow) {
  if (!win.placement) return;
  const bounds = win.placement.restore;
  win.placement = undefined;
  applyBounds(win, bounds);
  syncPlacement(win);
}

function maximizeWindow(win: DesktopWindow) {
  if (compact.matches || modalParent(win) || win.element.hasAttribute("data-modal-blocked")) return;
  if (win.placement?.layout === "maximize") restoreWindow(win);
  else placeWindow(win, "maximize");
}

function bindGeometry(win: DesktopWindow, handle: HTMLElement, keyboard: HTMLButtonElement, resize: boolean) {
  handle.addEventListener("pointerdown", (event) => {
    if (compact.matches || modalParent(win) || event.button !== 0 || !event.isPrimary) return;
    const control = event.target instanceof Element ? event.target.closest("button, input, textarea, select, a") : null;
    if (control && control !== keyboard) return;
    event.preventDefault();
    focusWindow(win, true);
    handle.setPointerCapture(event.pointerId);
    const pointerId = event.pointerId;
    let initial = win.bounds;
    const restore = win.placement?.restore ?? initial;
    const startX = event.clientX;
    const startY = event.clientY;
    const { left, top } = space.getBoundingClientRect();
    let point = event;
    let frame = 0;
    let moved = false;
    let snap: WindowLayout | undefined;

    const position = () => {
      frame = 0;
      const dx = point.clientX - startX;
      const dy = point.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved && win.placement) {
        if (!resize) {
          const original = fit(win, restore);
          const grab = (startX - left - initial.x) / initial.width;
          initial = { ...original, x: initial.x + (initial.width - original.width) * grab, y: initial.y };
        }
        win.placement = undefined;
        syncPlacement(win);
      }
      moved = true;
      applyBounds(win, resize ? { ...initial, width: initial.width + dx, height: initial.height + dy }
        : { ...initial, x: initial.x + dx, y: initial.y + dy });
      if (resize) return;
      const target = document.documentElement.hasAttribute("data-disable-window-snap") ? undefined
        : snapTarget(point.clientX - left, point.clientY - top, view.width, view.height);
      if (target === snap) return;
      snap = target;
      snapPreview.hidden = !snap;
      if (snap) {
        const { x, y, width, height } = placedBounds(win, snap);
        snapPreview.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        snapPreview.style.width = `${width}px`;
        snapPreview.style.height = `${height}px`;
        snapPreview.style.zIndex = String(win.z + 1);
      }
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      point = next;
      if (!frame) frame = requestAnimationFrame(position);
    };
    const finish = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (next.type === "pointerup") point = next;
      cancelAnimationFrame(frame);
      position();
      if (next.type === "pointerup" && snap) placeWindow(win, snap, restore);
      if (!resize) snapPreview.hidden = true;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      handle.removeEventListener("lostpointercapture", finish);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
  });

  keyboard.addEventListener("keydown", (event) => {
    if (compact.matches || modalParent(win) || win.placement?.layout === "maximize") return;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (!(event.key in directions)) return;
    event.preventDefault();
    const step = event.shiftKey ? 32 : 12;
    const [x, y] = directions[event.key];
    const bounds = win.bounds;
    if (win.placement) {
      win.placement = undefined;
      syncPlacement(win);
    }
    applyBounds(win, resize ? { ...bounds, width: bounds.width + x * step, height: bounds.height + y * step }
      : { ...bounds, x: bounds.x + x * step, y: bounds.y + y * step });
  });
}

function makeWindow(key: string, label: string, spec: WindowSpec, name?: AppName, icon = appIcon(name ?? "web", label)): DesktopWindow {
  const element = document.createElement("section");
  element.id = name ? `osota-${name}` : `osota-remote-${++remoteWindowSerial}`;
  element.className = "desktop-window";
  element.dataset.app = name ?? "remote";
  element.setAttribute("aria-label", label);
  element.tabIndex = -1;

  const header = document.createElement("header");
  header.className = "window-header";
  const move = button(`Move ${label}`);
  move.className = "window-title";
  move.disabled = compact.matches;
  move.title = "Drag or use arrow keys to move";
  const title = document.createElement("span");
  title.textContent = label;
  move.append(icon, title);
  const controls = document.createElement("div");
  controls.className = "window-controls";
  const minimize = button(`Minimize ${label}`, () => {
    if (modalParent(win) || win.element.hasAttribute("data-modal-blocked")) return;
    win.minimized = true;
    win.element.hidden = true;
    focusNext(win);
  });
  const maximize = button(`Maximize ${label}`, () => maximizeWindow(win));
  const close = button(`Close ${label}`, () => {
    if (win.element.hasAttribute("data-modal-blocked")) { focusWindow(win, true); return; }
    if (win.instance?.canClose?.() === false) return;
    removeWindow(win);
  });
  for (const [control, kind] of [[minimize, "minimize"], [maximize, "maximize"], [close, "close"]] as const) {
    control.className = `window-control window-control--${kind}`;
    control.title = control.getAttribute("aria-label")!;
    controls.append(control);
  }
  header.append(move);
  let toolbar: HTMLElement | undefined;
  if (spec.unifiedToolbar) {
    header.classList.add("window-header--unified");
    toolbar = document.createElement("div");
    toolbar.className = "window-toolbar";
    header.append(toolbar);
  }
  header.append(controls);

  const host = document.createElement("div");
  host.className = "app-content";
  host.dataset.app = name ?? "remote";
  if (name) {
    host.textContent = `Opening ${label}…`;
    host.dataset.loading = "true";
  }
  const resize = button(`Resize ${label}`);
  resize.className = "window-resize";
  resize.title = "Drag or use arrow keys to resize";
  element.append(header, host, resize);
  space.append(element);
  const win: DesktopWindow = {
    key, label, spec, title, element, host, header, resize, toolbar, move, minimize, maximize, close, minimized: false,
    z: 0, bounds: { x: 0, y: 0, width: -1, height: -1 },
  };
  if (!compact.matches) applyBounds(win, bestBounds(spec));
  element.addEventListener("pointerdown", () => focusWindow(win), { capture: true });
  element.addEventListener("focusin", () => focusWindow(win));
  header.addEventListener("dblclick", (event) => {
    if (!(event.target instanceof Element && event.target.closest(".window-controls, .window-toolbar button, .window-toolbar input"))) maximizeWindow(win);
  });
  bindContextMenu(header, `${label} window`, (clicked) => clicked.closest("input, textarea") ? [] : windowActions(win));
  bindGeometry(win, header, move, false);
  bindGeometry(win, resize, resize, true);
  return win;
}

function removeWindow(win: DesktopWindow) {
  if (windows.get(win.key) !== win) return;
  windows.delete(win.key);
  win.instance?.dispose?.();
  win.element.remove();
  focusNext(win);
}

function mountWindow(win: DesktopWindow, name: AppName): Promise<AppInstance | undefined> {
  const { host } = win;
  const { label, load } = apps[name];
  win.ready = load().then(({ mount }) => {
    if (windows.get(name) !== win) return undefined;
    host.replaceChildren();
    delete host.dataset.loading;
    const instance = mount(host, { ...context, windowToolbar: win.toolbar });
    win.instance = instance;
    if (win === active) renderMenus();
    if (document.activeElement === win.element) instance.activate?.();
    return instance;
  }).catch(() => {
    if (windows.get(name) !== win) return undefined;
    host.dataset.loading = "true";
    const retry = button(`Retry opening ${label}`, () => {
      host.textContent = `Opening ${label}…`;
      void mountWindow(win, name);
    });
    retry.textContent = "Retry";
    host.replaceChildren(`Couldn’t open ${label}.`, retry);
    return undefined;
  });
  return win.ready;
}

async function openApp(name: AppName, focusContent = true) {
  const existing = windows.get(name);
  if (existing) {
    focusWindow(existing, focusContent);
    return existing.ready;
  }
  const spec = name === "terminal" ? { ...apps[name], ...terminalSize() } : apps[name];
  const win = makeWindow(name, apps[name].label, spec, name);
  windows.set(name, win);
  focusWindow(win, focusContent);
  return mountWindow(win, name);
}

const openRemoteWindow: OpenRemoteWindow = (key, appearance, size, content, instance) => {
  const { title: label, modalFor } = appearance;
  let iconPng = appearance.iconPng;
  const win = makeWindow(key, label, { width: size.width, height: size.height + 28, minWidth: 220, minHeight: 120 }, undefined, remoteAppIcon(label, iconPng));
  win.modalFor = modalFor;
  function centerOnOwner() {
    const owner = modalParent(win);
    if (!owner || compact.matches) return;
    applyBounds(win, { ...win.bounds,
      x: owner.bounds.x + (owner.bounds.width - win.bounds.width) / 2,
      y: owner.bounds.y + (owner.bounds.height - win.bounds.height) / 2,
    });
  }
  win.host.append(content);
  const shortcut = button(label, () => { if (!minimizeFromTaskbar(win)) focusWindow(win, true); });
  shortcut.className = "dock-item";
  shortcut.setAttribute("data-remote-dock", "");
  shortcut.title = label;
  const caption = document.createElement("span");
  caption.className = "dock-label";
  caption.textContent = label;
  shortcut.append(remoteAppIcon(label, iconPng), caption);
  dock.append(shortcut);
  dockButtons.set(key, shortcut);
  win.instance = { ...instance, dispose: () => {
    shortcut.remove();
    dockButtons.delete(key);
    instance.dispose?.();
  } };
  windows.set(key, win);
  const owner = modalParent(win);
  centerOnOwner();
  if (owner && active && !modalStack(windows, active).includes(owner)) {
    win.z = owner.z + 0.5;
    // A dialog opened in a background app should not take focus from the current app.
    win.element.style.zIndex = String(owner.z);
    syncWindowState();
  } else focusWindow(win, Boolean(owner));
  return {
    update(next) {
      const { title, modalFor } = next;
      if (next.iconPng !== iconPng) {
        iconPng = next.iconPng;
        win.move.firstElementChild!.replaceWith(remoteAppIcon(title, iconPng));
        shortcut.firstElementChild!.replaceWith(remoteAppIcon(title, iconPng));
      }
      if (win.modalFor !== modalFor) {
        win.modalFor = modalFor;
        centerOnOwner();
        renderedFor = null;
        if (active) focusWindow(active);
        syncWindowState();
      }
      if (title === win.label) return;
      win.label = win.title.textContent = caption.textContent = title;
      win.element.setAttribute("aria-label", title);
      shortcut.setAttribute("aria-label", title);
      shortcut.title = title;
      for (const [control, verb] of [[win.move, "Move"], [win.minimize, "Minimize"], [win.close, "Close"]] as const) {
        control.setAttribute("aria-label", `${verb} ${title}`);
        if (control !== win.move) control.title = `${verb} ${title}`;
      }
      renderedFor = null;
      syncPlacement(win);
    },
    remove: () => removeWindow(win),
  };
};

function windowActions(win: DesktopWindow): MenuItem[] {
  if (win.minimized || modalParent(win)) return [{ label: "Close", action: () => win.close.click() }];
  return [
    { label: "Minimize", action: () => win.minimize.click() },
    ...(compact.matches ? [] : [{ label: win.placement?.layout === "maximize" ? "Restore" : "Maximize", action: () => win.maximize.click() }]),
    null,
    { label: "Close", action: () => win.close.click() },
  ];
}

function minimizeFromTaskbar(win?: DesktopWindow): boolean {
  closeMenus();
  const style = document.documentElement.dataset.desktop;
  if (!win || win !== active || !isTaskbarShell(style) || modalParent(win)) return false;
  win.minimize.click();
  return true;
}

for (const name of names) {
  const label = apps[name].label;
  const shortcut = button(label, () => { if (!minimizeFromTaskbar(windows.get(name))) void openApp(name); });
  shortcut.className = "dock-item";
  shortcut.dataset.shellApp = name;
  const caption = document.createElement("span");
  caption.className = "dock-label";
  caption.textContent = label;
  shortcut.append(appIcon(name), caption);
  dock.append(shortcut);
  dockButtons.set(name, shortcut);
  bindContextMenu(shortcut, `${label} dock menu`, () => {
    const win = windows.get(name);
    const actions: MenuItem[] = [{ label: win ? "Show" : "Open", action: () => void openApp(name) }];
    if (win) actions.push(null, ...windowActions(win));
    return actions;
  });

  const item = button(label, () => { closeMenus(); void openApp(name); });
  item.textContent = label;
  item.setAttribute("role", "menuitem");
  item.tabIndex = -1;
  appLinks.append(item);
}

appLinks.prepend(...menuItems([{ label: "Search Apps…", shortcut: { key: "k", modifiers: ["command"] }, native: true, action: () => openLauncher() }, null]));
appLinks.append(...menuItems([null, { label: "Log Out…", action: logOut }]));
for (const menu of commandBar.querySelectorAll<HTMLDetailsElement>(".desktop-menu")) menuBar.register(menu);
menuBar.sync();
for (const menu of document.querySelectorAll<HTMLDetailsElement>(".status-menu")) menu.addEventListener("toggle", () => {
  if (!menu.open) return;
  menuBar.close();
  closeStatusMenus(menu);
});
function loadStatusMenu(id: string, load: (menu: HTMLDetailsElement) => Promise<void>) {
  const menu = document.querySelector<HTMLDetailsElement>(id)!;
  menu.addEventListener("toggle", () => {
    void load(menu).catch(() => {
      const message = menu.querySelector('[role="status"]');
      if (message) message.textContent = "Couldn’t load this menu.";
    });
  }, { once: true });
}
loadStatusMenu("#agents-menu", (menu) => import("./agent-usage").then(({ bindAgentUsage }) => bindAgentUsage(menu)));
loadStatusMenu("#tailscale-menu", (menu) => import("./tailscale-menu").then(({ bindTailscale }) => bindTailscale(menu)));
document.addEventListener("pointerdown", (event) => {
  if (event.target instanceof Element && !event.target.closest(".desktop-menu")) closeMenus();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const open = document.querySelector<HTMLDetailsElement>(".status-menu[open]");
  if (!open) return;
  open.open = false;
  open.querySelector("summary")?.focus();
});
// App launcher: ⌘K or the menu bar button opens a Spotlight-style search over the apps.
const launcher = document.querySelector<HTMLDialogElement>("#launcher")!;
const launcherInput = document.querySelector<HTMLInputElement>("#launcher-input")!;
const launcherResults = document.querySelector<HTMLUListElement>("#launcher-results")!;
type LauncherApp = { id?: AppName; label: string; icon: () => HTMLElement; open?: () => void; isOpen?: () => boolean; hint?: string };
type LauncherGroup = "apps" | "favorites" | "places";
type CatalogApp = { label: string; url?: string; native?: boolean };
const builtInApps: (LauncherApp & ShellApp)[] = names.map((name) => ({
  id: name,
  label: apps[name].label,
  icon: () => appIcon(name),
  open: () => { void openApp(name); },
  isOpen: () => windows.has(name),
}));
const webAppDock = document.createElement("div");
webAppDock.className = "dock-web-apps";
dock.append(webAppDock);
let webApps: LauncherApp[] = [];
const remoteApps = new Map<string, LauncherApp[]>();
let installedApps: LauncherApp[] = [];
let loadingCatalog: Promise<void> | undefined;
let matches: LauncherApp[] = [];
let selected = 0;
let launcherGroup: LauncherGroup = "apps";
const launcherGroups = document.createElement("div");
launcherGroups.className = "launcher-groups";
launcherGroups.setAttribute("role", "group");
launcherGroups.setAttribute("aria-label", "Launcher sections");
launcherInput.before(launcherGroups);
const pinAction = button("Pin app", () => {
  const id = matches[selected]?.id;
  if (!id) return;
  desktopShell.togglePin(id);
  renderLauncher();
  if (pinAction.hidden) launcherInput.focus();
});
pinAction.className = "launcher-pin";
launcher.append(pinAction);
const places: LauncherApp[] = ["files", "settings"].map(id => {
  const app = builtInApps.find(app => app.id === id)!;
  return { label: app.label, icon: app.icon, open: app.open };
});
places.push({ label: "Tailscale status", icon: () => appIcon("settings"), open: () => document.querySelector<HTMLElement>("#tailscale-menu summary")?.click() });

function openWebsite(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

function renderWebApps() {
  webApps = loadWebApps().map(({ label, url }) => ({
    label,
    icon: () => appIcon("web", label, url),
    open: () => openWebsite(url),
  }));
  webAppDock.replaceChildren(...webApps.map((app) => {
    const shortcut = button(app.label, () => { closeMenus(); app.open?.(); });
    shortcut.className = "dock-item";
    shortcut.title = app.label;
    shortcut.append(app.icon());
    return shortcut;
  }));
  if (launcher.open) renderLauncher();
}

renderWebApps();
window.addEventListener(webAppsEvent, renderWebApps);
window.addEventListener("storage", (event) => {
  if (event.key === webAppsKey || event.key === null) window.dispatchEvent(new Event(webAppsEvent));
});

function renderLauncher() {
  const query = launcherInput.value.trim().toLowerCase();
  const score = (app: LauncherApp) => {
    const label = app.label.toLowerCase();
    if (label.startsWith(query)) return 0;
    if (label.split(" ").some((word) => word.startsWith(query))) return 1;
    return label.includes(query) ? 2 : -1;
  };
  const remote = Array.from(remoteApps.values()).flat();
  const approvedLabels = new Set(remote.map((app) => app.label.toLowerCase()));
  const catalog = installedApps.filter((app) => !approvedLabels.has(app.label.toLowerCase()));
  const apps = launcherGroup === "places" ? places : launcherGroup === "favorites" && !query
    ? builtInApps.filter(app => desktopShell.pins.includes(app.id))
    : [...builtInApps, ...remote, ...webApps, ...catalog];
  matches = apps.filter((app) => score(app) >= 0)
    .sort((a, b) => Number(!a.open) - Number(!b.open) || score(a) - score(b));
  selected = Math.min(selected, Math.max(0, matches.length - 1));
  launcherResults.replaceChildren(...matches.map((app, i) => {
    const option = document.createElement("li");
    option.id = `launcher-option-${i}`;
    option.className = "launcher-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(i === selected));
    if (!app.open) option.setAttribute("aria-disabled", "true");
    const label = document.createElement("span");
    label.className = "launcher-label";
    label.textContent = app.label;
    const hint = document.createElement("span");
    hint.className = "launcher-hint";
    hint.textContent = app.isOpen?.() ? "Open" : app.hint ?? "";
    option.append(app.icon(), label, hint);
    option.addEventListener("pointermove", (event) => { if (event.pointerType === "mouse" && selected !== i) { selected = i; renderLauncher(); } });
    option.addEventListener("click", () => launch(app));
    return option;
  }));
  if (!matches.length) {
    const empty = document.createElement("li");
    empty.className = "launcher-empty";
    empty.textContent = launcherGroup === "favorites" && !query ? "No pinned apps" : "No matching apps";
    launcherResults.append(empty);
  }
  if (matches.length) launcherInput.setAttribute("aria-activedescendant", `launcher-option-${selected}`);
  else launcherInput.removeAttribute("aria-activedescendant");
  const id = matches[selected]?.id;
  pinAction.hidden = !id || !["kde", "ios", "android"].includes(document.documentElement.dataset.desktop ?? "");
  if (id) {
    const label = `${desktopShell.pins.includes(id) ? "Unpin" : "Pin"} ${matches[selected].label}`;
    pinAction.textContent = label;
    pinAction.setAttribute("aria-label", label);
  }
}

function selectLauncherGroup(group: LauncherGroup) {
  launcherGroup = group;
  launcherInput.value = "";
  selected = 0;
  for (const item of launcherGroups.querySelectorAll<HTMLButtonElement>("button[data-group]")) {
    item.setAttribute("aria-pressed", String(item.dataset.group === group));
  }
  renderLauncher();
}

function prepareLauncher() {
  const style = loadDesktopSettings().desktopStyle;
  const groups = style === "kde" ? [["favorites", "Favorites"], ["apps", "Applications"], ["places", "Places"]] as const
    : style === "win2k" ? [["apps", "Programs"], ["places", "Places"]] as const : [];
  launcherGroups.replaceChildren(...groups.map(([id, label]) => {
    const item = button(label, () => selectLauncherGroup(id));
    item.textContent = label;
    item.dataset.group = id;
    if (style === "win2k") item.addEventListener("pointerenter", event => {
      if (event.pointerType === "mouse" && launcherGroup !== id) selectLauncherGroup(id);
    });
    return item;
  }));
  if (style === "win2k") {
    const search = button("Search", () => { selectLauncherGroup("apps"); launcherInput.focus(); });
    search.textContent = "Search";
    const settings = button("Settings", () => { launcher.close(); void openApp("settings"); });
    settings.textContent = "Settings";
    const logout = button("Log Out…", () => { launcher.close(); logOut(); });
    logout.textContent = "Log Out…";
    launcherGroups.append(settings, search, logout);
  }
  launcherGroups.hidden = !launcherGroups.childElementCount;
  selectLauncherGroup(style === "kde" ? "favorites" : "apps");
}

function openLauncher() {
  if (launcher.open) return;
  closeMenus();
  prepareLauncher();
  launcher.showModal();
  launcherInput.focus();
  loadingCatalog ??= request<CatalogApp[] | undefined>("/api/linux-apps").then((apps) => {
    installedApps = (apps ?? []).map(({ label, url, native }) => {
      const website = url?.startsWith("https://") && parseWebApp(label, url);
      if (website) return { label, icon: () => remoteAppIcon(label), open: () => openWebsite(website.url), hint: "Website" };
      return { label, icon: () => remoteAppIcon(label), hint: native ? "Native app offline" : "Not enabled" };
    });
    if (launcher.open) renderLauncher();
  }).catch(() => { loadingCatalog = undefined; });
}

function launch(app: LauncherApp) {
  if (!app.open) return;
  launcher.close();
  app.open();
}

const topLauncher = document.querySelector<HTMLButtonElement>("#launcher-button")!;
topLauncher.addEventListener("click", openLauncher);
const dockLauncher = button("Search Apps", openLauncher);
dockLauncher.className = "dock-item";
dockLauncher.setAttribute("aria-haspopup", "dialog");
dockLauncher.setAttribute("aria-controls", launcher.id);
const launcherCaption = document.createElement("span");
launcherCaption.className = "dock-label";
launcherCaption.textContent = "Apps";
dockLauncher.append(appIcon("launcher"), launcherCaption);
dock.prepend(dockLauncher);
function labelLauncher() {
  const theme = shellNames[loadDesktopSettings().desktopStyle];
  dockLauncher.setAttribute("aria-label", theme.launcher);
  topLauncher.setAttribute("aria-label", theme.launcher);
  launcherCaption.textContent = theme.caption;
  launcher.setAttribute("aria-label", theme.launcher === "Search Apps" ? "App launcher" : theme.launcher);
}
window.addEventListener(desktopSettingsEvent, labelLauncher);
labelLauncher();
// Capture phase so ⌘K works while Terminal or the editor has focus. Ctrl+K is left alone: it is kill-line in the shell.
document.addEventListener("keydown", (event) => {
  if (event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    event.stopPropagation();
    if (launcher.open) launcher.close();
    else openLauncher();
  }
}, { capture: true });
launcherInput.addEventListener("input", () => { selected = 0; renderLauncher(); });
launcherInput.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!matches.length) return;
    selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
    renderLauncher();
    document.getElementById(`launcher-option-${selected}`)?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && matches.length) {
    event.preventDefault();
    launch(matches[selected]!);
  } else if (event.key === "Escape") {
    // A search input would otherwise spend the first Escape clearing itself.
    event.preventDefault();
    launcher.close();
  }
});
// A click on the backdrop lands on the dialog element itself.
launcher.addEventListener("click", (event) => { if (event.target === launcher) launcher.close(); });

const workspaceShortcut = document.querySelector<HTMLButtonElement>("#workspace-shortcut")!;
workspaceShortcut.addEventListener("click", () => { void openApp("files"); });
bindContextMenu(workspaceShortcut, "Workspace", () => [
  { label: "Open Files", action: () => void openApp("files") },
]);
const desktop = document.querySelector<HTMLElement>(".desktop")!;
const desktopShell = bindDesktopShell(desktop, space, {
  apps: builtInApps, closeMenus, launchApps: openLauncher, logOut,
  dock, commandBar, syncCommands: menuBar.sync,
  windows: () => [...windows.values()].filter(win => !modalParent(win)).sort((a, b) => b.z - a.z).map(win => ({
    label: win.label, minimized: win.minimized,
    icon: () => win.move.firstElementChild!.cloneNode(true) as HTMLElement,
    open: () => focusWindow(win, true),
    close: () => { focusWindow(win, true); win.close.click(); },
  })),
});
desktop.tabIndex = 0;
bindContextMenu(desktop, "Desktop", (clicked) =>
  clicked.closest(".desktop-window, .dock, .workspace-shortcut, .shell-home, .shell-mobile-nav") ? [] :
    names.map((app) => ({ label: `Open ${apps[app].label}`, action: () => void openApp(app) })),
);

// Menu bar date tile and clock (Itsycal-style pattern); the calendar itself loads on first click.
const clock = document.querySelector<HTMLTimeElement>("#desktop-clock")!;
const calendarDay = document.querySelector<HTMLElement>("#calendar-day")!;
const calendarButton = document.querySelector<HTMLButtonElement>("#calendar-button")!;
let clockPattern = loadSettings().clockPattern;
function updateClock() {
  const now = new Date();
  clock.dateTime = now.toISOString();
  clock.textContent = formatPattern(clockPattern, now);
  calendarDay.textContent = String(now.getDate());
  calendarButton.setAttribute("aria-label", `Calendar, ${now.toLocaleDateString(undefined, { dateStyle: "full" })}`);
}
updateClock();
// Tick on the minute boundary so the clock never lags.
setTimeout(() => { updateClock(); setInterval(updateClock, 60_000); }, 60_000 - (Date.now() % 60_000) + 50);
window.addEventListener("osota-calendar-settings", () => { clockPattern = loadSettings().clockPattern; updateClock(); });
calendarButton.addEventListener("click", () => {
  closeMenus();
  void import("./calendar/popover").then(({ toggleCalendar }) => toggleCalendar(calendarButton));
});

const root = document.documentElement;
function sizeForKeyboard() {
  const viewport = window.visualViewport;
  // Pinch-zoom also shrinks the visual viewport; only account for the software keyboard.
  const keyboard = compact.matches && viewport?.scale === 1 && window.innerHeight - viewport.height > 100;
  root.toggleAttribute("data-keyboard", keyboard);
  if (keyboard) root.style.setProperty("--keyboard-height", `${viewport.height}px`);
  else root.style.removeProperty("--keyboard-height");
}
function syncCompactLayout() {
  root.toggleAttribute("data-compact", compact.matches);
  for (const win of windows.values()) win.move.disabled = compact.matches;
  sizeForKeyboard();
  closeMenus();
  syncWindowState();
  menuBar.sync();
}
compact.addEventListener("change", syncCompactLayout);
window.visualViewport?.addEventListener("resize", sizeForKeyboard);
new ResizeObserver(([entry]) => {
  if (compact.matches) return;
  view = { width: entry.contentRect.width, height: entry.contentRect.height };
  for (const win of windows.values()) {
    applyBounds(win, win.placement ? placedBounds(win, win.placement.layout) : win.bounds.width < 0 ? bestBounds(win.spec) : win.bounds);
  }
}).observe(space);

syncCompactLayout();
view = { width: space.clientWidth, height: space.clientHeight };
monitorConnection(document.querySelector("#connection-status")!);
performance.mark("osota-interactive");
if (isMobileShell(loadDesktopSettings().desktopStyle)) desktopShell.showHome();
else {
  void openApp("files", false);
  if (!compact.matches) void openApp("terminal", false);
}
if (["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) && new URLSearchParams(location.search).has("remote-windows-demo")) {
  void import("./remote-windows").then(({ startRemoteWindows }) => startRemoteWindows(openRemoteWindow));
} else {
  for (const [path, label] of [["/remote-desktop", "Linux apps"], ["/remote-desktop/wayland", "Wayland preview"]] as const) {
    void fetch(path, { cache: "no-store" }).then(async (response) => {
      if (response.status !== 204) return;
      const { startRemoteWindows } = await import("./remote-windows");
      startRemoteWindows(openRemoteWindow, { path, label, publishApps(apps, launch) {
        remoteApps.set(path, apps.map((app) => ({
          label: app.label,
          icon: () => remoteAppIcon(app.label, app.iconPng),
          open: launch && (() => launch(app.id)),
          hint: launch ? label : "Native app offline",
        })));
        if (launcher.open) renderLauncher();
      } });
    }).catch(() => {});
  }
}
