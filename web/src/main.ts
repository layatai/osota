import { bindContextMenu, type MenuItem } from "./context-menu";
import "./style.css";
import "./apps.css";
import { appIcon } from "./icons";
import type { AppContext, AppInstance, AppName } from "./shared";

const apps = {
  files: { label: "Files", width: 660, height: 470, load: () => import("./apps/files") },
  terminal: { label: "Terminal", width: 510, height: 333, load: () => import("./apps/terminal") },
  editor: { label: "Text Editor", width: 675, height: 490, load: () => import("./apps/editor") },
  notes: { label: "Notes", width: 685, height: 480, load: () => import("./apps/notes") },
  calculator: { label: "Calculator", width: 318, height: 442, load: () => import("./apps/calculator") },
};

type Bounds = { x: number; y: number; width: number; height: number };
type DesktopWindow = {
  name: AppName;
  element: HTMLElement;
  host: HTMLElement;
  bounds: Bounds;
  minimized: boolean;
  restore?: Bounds;
  minimize: HTMLButtonElement;
  maximize: HTMLButtonElement;
  close: HTMLButtonElement;
  z: number;
  instance?: AppInstance;
  ready?: Promise<AppInstance | undefined>;
};

const windows = new Map<AppName, DesktopWindow>();
const names = Object.keys(apps) as AppName[];
const dock = document.querySelector<HTMLElement>("#dock")!;
const space = document.querySelector<HTMLElement>("#windows")!;
const appLinks = document.querySelector<HTMLElement>("#app-links")!;
const windowLinks = document.querySelector<HTMLElement>("#window-links")!;
const dockButtons = new Map<AppName, HTMLButtonElement>();
const context: AppContext = {
  openApp: (name) => { void openApp(name); },
  openFile: (path, location) => { void openApp("editor").then((app) => app?.openFile?.(path, location)); },
};
let active: DesktopWindow | undefined;
let view = { width: space.clientWidth, height: space.clientHeight };

function button(label: string, action?: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.setAttribute("aria-label", label);
  if (action) element.addEventListener("click", action);
  return element;
}

function closeMenus() {
  document.querySelectorAll<HTMLDetailsElement>(".desktop-menu[open]").forEach((menu) => {
    menu.open = false;
  });
}

function syncWindowState() {
  const linked = [...windows.values()].sort((a, b) => b.z - a.z);
  windowLinks.replaceChildren(...linked.map((win) => {
    const name = apps[win.name].label;
    const item = button(name, () => { closeMenus(); void openApp(win.name, true); });
    item.textContent = name;
    if (win === active) item.setAttribute("aria-current", "true");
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
    element.dataset.open = String(Boolean(win));
    element.dataset.active = String(win === active && Boolean(win));
    element.setAttribute("aria-expanded", String(Boolean(win && !win.minimized)));
    if (win) element.setAttribute("aria-controls", win.element.id);
    else element.removeAttribute("aria-controls");
  }
}

function focusWindow(win: DesktopWindow, focusContent = false) {
  if (win.minimized) {
    win.minimized = false;
    win.element.hidden = false;
  }
  if (active !== win) {
    const stacked = [...windows.values()].filter((item) => item !== win).sort((a, b) => a.z - b.z);
    stacked.push(win);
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
  const next = [...windows.values()].filter((win) => !win.minimized).sort((a, b) => b.z - a.z)[0];
  if (next) focusWindow(next, true);
  else {
    syncWindowState();
    dockButtons.get(previous.name)?.focus();
  }
}

function fit(bounds: Bounds): Bounds {
  const width = Math.trunc(Math.max(0, Math.min(Math.max(265, bounds.width), view.width - 12)));
  const height = Math.trunc(Math.max(0, Math.min(Math.max(200, bounds.height), view.height - 12)));
  return {
    width,
    height,
    x: Math.trunc(Math.max(6, Math.min(bounds.x, view.width - width - 6))),
    y: Math.trunc(Math.max(6, Math.min(bounds.y, view.height - height - 6))),
  };
}

function applyBounds(win: DesktopWindow, bounds: Bounds) {
  const next = fit(bounds);
  if (win.bounds.width !== next.width) win.element.style.width = `${next.width}px`;
  if (win.bounds.height !== next.height) win.element.style.height = `${next.height}px`;
  win.element.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
  win.bounds = next;
}

function bestBounds(name: AppName): Bounds {
  const { width, height } = apps[name];
  const positions: Record<AppName, [number, number]> = {
    files: [view.width * 0.073, view.height * 0.124],
    terminal: [view.width * 0.498, view.height * 0.385],
    editor: [view.width * 0.124, view.height * 0.188],
    notes: [view.width * 0.317, view.height * 0.125],
    calculator: [view.width * 0.706, view.height * 0.173],
  };
  const [x, y] = positions[name];
  return { x, y, width, height };
}

function maximizeWindow(win: DesktopWindow) {
  if (win.restore) {
    const bounds = win.restore;
    win.restore = undefined;
    applyBounds(win, bounds);
  } else {
    win.restore = win.bounds;
    applyBounds(win, { x: 6, y: 6, width: view.width - 12, height: view.height - 12 });
  }
  const label = `${win.restore ? "Restore" : "Maximize"} ${apps[win.name].label}`;
  win.maximize.setAttribute("aria-label", label);
  win.maximize.title = label;
  win.element.toggleAttribute("data-maximized", Boolean(win.restore));
}

function bindGeometry(win: DesktopWindow, handle: HTMLElement, keyboard: HTMLButtonElement, resize: boolean) {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || win.restore) return;
    const control = event.target instanceof Element ? event.target.closest("button") : null;
    if (control && control !== keyboard) return;
    event.preventDefault();
    focusWindow(win, true);
    handle.setPointerCapture(event.pointerId);
    const pointerId = event.pointerId;
    const initial = win.bounds;
    const startX = event.clientX;
    const startY = event.clientY;
    let point = event;
    let frame = 0;

    const position = () => {
      frame = 0;
      const dx = point.clientX - startX;
      const dy = point.clientY - startY;
      applyBounds(win, resize ? { ...initial, width: initial.width + dx, height: initial.height + dy }
        : { ...initial, x: initial.x + dx, y: initial.y + dy });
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
    if (win.restore) return;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (!(event.key in directions)) return;
    event.preventDefault();
    const step = event.shiftKey ? 32 : 12;
    const [x, y] = directions[event.key];
    const bounds = win.bounds;
    applyBounds(win, resize ? { ...bounds, width: bounds.width + x * step, height: bounds.height + y * step }
      : { ...bounds, x: bounds.x + x * step, y: bounds.y + y * step });
  });
}

function makeWindow(name: AppName): DesktopWindow {
  const label = apps[name].label;
  const element = document.createElement("section");
  element.id = `osota-${name}`;
  element.className = "desktop-window";
  element.dataset.app = name;
  element.setAttribute("aria-label", label);
  element.tabIndex = -1;

  const header = document.createElement("header");
  header.className = "window-header";
  const move = button(`Move ${label}`);
  move.className = "window-title";
  move.title = "Drag or use arrow keys to move";
  const title = document.createElement("span");
  title.textContent = label;
  move.append(appIcon(name), title);
  const controls = document.createElement("div");
  controls.className = "window-controls";
  const minimize = button(`Minimize ${label}`, () => {
    win.minimized = true;
    win.element.hidden = true;
    focusNext(win);
  });
  const maximize = button(`Maximize ${label}`, () => maximizeWindow(win));
  const close = button(`Close ${label}`, () => {
    if (win.instance?.canClose?.() === false) return;
    win.instance?.dispose?.();
    windows.delete(name);
    win.element.remove();
    focusNext(win);
  });
  for (const [control, kind] of [[minimize, "minimize"], [maximize, "maximize"], [close, "close"]] as const) {
    control.className = `window-control window-control--${kind}`;
    control.title = control.getAttribute("aria-label")!;
    controls.append(control);
  }
  header.append(move, controls);

  const host = document.createElement("div");
  host.className = "app-content";
  host.dataset.app = name;
  host.textContent = `Opening ${label}…`;
  host.dataset.loading = "true";
  const resize = button(`Resize ${label}`);
  resize.className = "window-resize";
  resize.title = "Drag or use arrow keys to resize";
  element.append(header, host, resize);
  space.append(element);
  const win: DesktopWindow = {
    name, element, host, minimize, maximize, close, minimized: false,
    z: 0, bounds: { x: 0, y: 0, width: -1, height: -1 },
  };
  applyBounds(win, bestBounds(name));
  element.addEventListener("pointerdown", () => focusWindow(win), { capture: true });
  element.addEventListener("focusin", () => focusWindow(win));
  header.addEventListener("dblclick", (event) => {
    if (!(event.target instanceof Element && event.target.closest(".window-controls"))) maximizeWindow(win);
  });
  bindContextMenu(header, `${label} window`, () => windowActions(win));
  bindGeometry(win, header, move, false);
  bindGeometry(win, resize, resize, true);
  return win;
}

function mountWindow(win: DesktopWindow): Promise<AppInstance | undefined> {
  const { name, host } = win;
  const { label, load } = apps[name];
  win.ready = load().then(({ mount }) => {
    if (windows.get(name) !== win) return undefined;
    host.replaceChildren();
    delete host.dataset.loading;
    const instance = mount(host, context);
    win.instance = instance;
    if (document.activeElement === win.element) instance.activate?.();
    return instance;
  }).catch(() => {
    if (windows.get(name) !== win) return undefined;
    host.dataset.loading = "true";
    const retry = button(`Retry opening ${label}`, () => {
      host.textContent = `Opening ${label}…`;
      void mountWindow(win);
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
  const win = makeWindow(name);
  windows.set(name, win);
  focusWindow(win, focusContent);
  return mountWindow(win);
}

function windowActions(win: DesktopWindow): MenuItem[] {
  if (win.minimized) return [{ label: "Close", action: () => win.close.click() }];
  return [
    { label: "Minimize", action: () => win.minimize.click() },
    { label: win.restore ? "Restore" : "Maximize", action: () => win.maximize.click() },
    null,
    { label: "Close", action: () => win.close.click() },
  ];
}

for (const name of names) {
  const label = apps[name].label;
  const shortcut = button(label, () => { closeMenus(); void openApp(name); });
  shortcut.className = "dock-item";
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
  appLinks.append(item);
}

for (const menu of document.querySelectorAll<HTMLDetailsElement>(".desktop-menu")) {
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    document.querySelectorAll<HTMLDetailsElement>(".desktop-menu[open]").forEach((other) => {
      if (other !== menu) other.open = false;
    });
  });
}
document.addEventListener("pointerdown", (event) => {
  if (event.target instanceof Element && !event.target.closest(".desktop-menu")) closeMenus();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const open = document.querySelector<HTMLDetailsElement>(".desktop-menu[open]");
  if (!open) return;
  open.open = false;
  open.querySelector("summary")?.focus();
});
const workspaceShortcut = document.querySelector<HTMLButtonElement>("#workspace-shortcut")!;
workspaceShortcut.addEventListener("click", () => { void openApp("files"); });
bindContextMenu(workspaceShortcut, "Workspace", () => [
  { label: "Open Files", action: () => void openApp("files") },
]);
const desktop = document.querySelector<HTMLElement>(".desktop")!;
desktop.tabIndex = 0;
bindContextMenu(desktop, "Desktop", (clicked) =>
  clicked.closest(".desktop-window, .dock, .workspace-shortcut") ? [] :
    names.map((app) => ({ label: `Open ${apps[app].label}`, action: () => void openApp(app) })),
);

const clock = document.querySelector<HTMLTimeElement>("#desktop-clock")!;
const clockFormat = new Intl.DateTimeFormat("en", {
  weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
function updateClock() {
  const now = new Date();
  clock.dateTime = now.toISOString();
  clock.textContent = clockFormat.format(now).replace(/, /g, "  ");
}
updateClock();
setInterval(updateClock, 15_000);

new ResizeObserver(([entry]) => {
  view = { width: entry.contentRect.width, height: entry.contentRect.height };
  for (const win of windows.values()) {
    applyBounds(win, win.restore ? { x: 6, y: 6, width: view.width - 12, height: view.height - 12 } : win.bounds);
  }
}).observe(space);

syncWindowState();
performance.mark("osota-interactive");
void openApp("files", false);
void openApp("terminal", false);
