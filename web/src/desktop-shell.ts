import { desktopSettingsEvent, loadDesktopSettings, saveDesktopSettings, type DesktopStyle } from "./desktop-settings";
import { element, type AppName } from "./shared";

export const shellNames = {
  osota: { launcher: "Search Apps", caption: "Apps" },
  gnome: { launcher: "Show Apps", caption: "Show Apps", status: "Quick Settings" },
  kde: { launcher: "Application Launcher", caption: "Applications", status: "System Tray" },
  win2k: { launcher: "Start menu", caption: "Start" },
  ios: { launcher: "App Library", caption: "App Library", status: "Control Center" },
  android: { launcher: "App drawer", caption: "All apps", status: "Quick Settings" },
} as const satisfies Record<DesktopStyle, { launcher: string; caption: string; status?: string }>;

export const isMobileShell = (style: DesktopStyle) => style === "ios" || style === "android";
const defaultPins: AppName[] = ["files", "terminal", "browser", "settings"];
const pinKey = "osota.desktop-pins";

export function readPins(names: readonly AppName[], value: unknown): AppName[] {
  if (!Array.isArray(value)) return defaultPins.filter(id => names.includes(id));
  return names.filter(id => value.includes(id));
}

function loadPins(names: readonly AppName[]) {
  try { return readPins(names, JSON.parse(localStorage.getItem(pinKey) ?? "null")); }
  catch { return readPins(names, null); }
}

export type ShellApp = { id: AppName; label: string; icon(): HTMLElement; open(): void };
export type ShellWindow = { label: string; icon(): HTMLElement; minimized: boolean; open(): void; close(): void };

type Hooks = {
  apps: readonly ShellApp[];
  windows(): ShellWindow[];
  launchApps(): void;
  closeMenus(): void;
};

/** Home, window overview and status controls share the existing application and window managers. */
export function bindDesktopShell(desktop: HTMLElement, space: HTMLElement, hooks: Hooks) {
  const root = document.documentElement;
  const names = hooks.apps.map(app => app.id);
  let pins = loadPins(names);
  let style = loadDesktopSettings().desktopStyle;
  const button = (text: string, action: () => void) => {
    const node = element("button", "shell-button", text);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  };
  const home = element("section", "shell-home");
  home.setAttribute("aria-label", "Home screen");
  home.hidden = true;
  const grid = element("div", "shell-home-grid");
  const appsButton = button("Search apps", hooks.launchApps);
  const pinned = element("div", "shell-home-pins");
  pinned.setAttribute("aria-label", "Pinned apps");
  home.append(grid, appsButton, pinned);
  desktop.prepend(home);

  function showHome() {
    if (!isMobileShell(style)) return;
    hooks.closeMenus();
    overlay.close();
    refreshHome();
    root.toggleAttribute("data-shell-home", true);
    home.hidden = false;
    space.inert = true;
    appsButton.focus({ preventScroll: true });
  }
  function exitHome() {
    if (home.hidden) return;
    root.removeAttribute("data-shell-home");
    home.hidden = true;
    space.inert = false;
  }
  function refreshHome() {
    const tile = (app: ShellApp) => {
      const node = button(app.label, app.open);
      node.prepend(app.icon());
      return node;
    };
    grid.replaceChildren(...hooks.apps.filter(app => !pins.includes(app.id)).map(tile));
    pinned.replaceChildren(...hooks.apps.filter(app => pins.includes(app.id)).map(tile));
    appsButton.textContent = style === "ios" ? "App Library" : "All apps";
  }

  const nav = element("nav", "shell-mobile-nav");
  nav.setAttribute("aria-label", "Phone navigation");
  const homeButton = button("Home", showHome);
  const recents = button("Recent apps", showWindows);
  nav.append(homeButton, recents, button("Apps", hooks.launchApps));
  desktop.append(nav);

  // The home handle supports a swipe without taking over scrolling in app content.
  let start: { id: number; x: number; y: number; time: number } | undefined;
  let usedGesture = false;
  homeButton.addEventListener("pointerdown", event => {
    usedGesture = false;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
    homeButton.setPointerCapture(event.pointerId);
  });
  homeButton.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    const { x, y, time } = start;
    start = undefined;
    const dx = event.clientX - x, dy = event.clientY - y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
      usedGesture = true;
      hooks.windows()[home.hidden ? 1 : 0]?.open();
    } else if (dy < -40) {
      usedGesture = true;
      if (!home.hidden) hooks.launchApps();
      else if (event.timeStamp - time >= 300) showWindows();
      else showHome();
    }
  });
  homeButton.addEventListener("pointercancel", () => { start = undefined; });
  homeButton.addEventListener("click", event => {
    if (event.detail && usedGesture) { event.stopImmediatePropagation(); usedGesture = false; }
  }, { capture: true });

  const overlay = element("dialog", "shell-overlay");
  const heading = element("h2");
  heading.id = "shell-overlay-title";
  overlay.setAttribute("aria-labelledby", heading.id);
  const actions = element("div", "shell-overlay-actions");
  const body = element("div", "shell-overlay-content");
  overlay.append(heading, actions, body);
  document.body.append(overlay);
  overlay.addEventListener("click", event => {
    if (event.target !== overlay) return;
    const r = overlay.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX >= r.right || event.clientY < r.top || event.clientY >= r.bottom) overlay.close();
  });

  const activities = button("Activities", showWindows);
  activities.classList.add("shell-activities");
  document.querySelector(".menubar-main")!.prepend(activities);
  const status = button("Quick Settings", showStatus);
  status.classList.add("shell-status");
  document.querySelector(".menubar-status")!.append(status);
  for (const node of [activities, recents, status]) node.setAttribute("aria-haspopup", "dialog");

  function open(mode: "windows" | "status", title: string, ...controls: HTMLButtonElement[]) {
    hooks.closeMenus();
    overlay.dataset.mode = mode;
    heading.textContent = title;
    actions.replaceChildren(...controls, button("Done", () => overlay.close()));
    if (!overlay.open) overlay.showModal();
  }
  function showWindows() {
    renderWindows();
    open("windows", style === "gnome" ? "Activities" : style === "ios" ? "App Switcher" : "Recent apps",
      button(shellNames[style].caption, () => { overlay.close(); hooks.launchApps(); }));
  }
  function renderWindows() {
    const items = hooks.windows();
    body.replaceChildren(...items.map(win => {
      const card = element("div", "shell-window-card");
      const show = button(win.label, () => { overlay.close(); win.open(); });
      show.prepend(win.icon());
      if (win.minimized) show.append(element("small", undefined, "Minimized"));
      const close = button("Close", () => {
        // A native app may show a save dialog. Let the existing window manager handle it.
        overlay.close();
        win.close();
      });
      close.setAttribute("aria-label", `Close ${win.label}`);
      card.append(show, close);
      return card;
    }));
    if (!items.length) body.append(element("p", "shell-empty", "No open windows"));
  }
  function showStatus() {
    const prefs = loadDesktopSettings();
    const night = button("Dark chrome", () => {
      const value = loadDesktopSettings();
      saveDesktopSettings({ ...value, shellColor: value.shellColor === "dark" ? "light" : "dark" });
      night.setAttribute("aria-pressed", String(value.shellColor !== "dark"));
    });
    night.setAttribute("aria-pressed", String(prefs.shellColor === "dark"));
    const solid = button("Reduce transparency", () => {
      const value = loadDesktopSettings();
      saveDesktopSettings({ ...value, reduceTransparency: !value.reduceTransparency });
      solid.setAttribute("aria-pressed", String(!value.reduceTransparency));
    });
    solid.setAttribute("aria-pressed", String(prefs.reduceTransparency));
    const link = (label: string, id: string) => button(label, () => {
      overlay.close();
      document.querySelector<HTMLElement>(`#${id} summary`)?.click();
    });
    body.replaceChildren(night, solid, link("Tailscale", "tailscale-menu"), link("Agents", "agents-menu"),
      button("Settings", () => { overlay.close(); hooks.apps.find(app => app.id === "settings")?.open(); }));
    const theme = shellNames[style];
    open("status", "status" in theme ? theme.status : "Quick Settings");
  }
  function syncPins() {
    for (const item of desktop.querySelectorAll<HTMLElement>("[data-shell-app]")) {
      item.toggleAttribute("data-pinned", pins.some(pin => pin === item.dataset.shellApp));
    }
  }
  function syncTheme() {
    const current = loadDesktopSettings().desktopStyle;
    if (style !== current) { exitHome(); overlay.close(); }
    style = current;
    root.toggleAttribute("data-mobile-shell", isMobileShell(style));
    const theme = shellNames[style];
    status.hidden = !("status" in theme);
    status.textContent = "status" in theme ? theme.status : "";
    activities.hidden = style !== "gnome";
    recents.textContent = style === "ios" ? "App Switcher" : "Recent apps";
  }
  window.addEventListener(desktopSettingsEvent, syncTheme);
  syncPins();
  syncTheme();
  return {
    get pins(): readonly AppName[] { return pins; },
    togglePin(id: AppName) {
      pins = pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id];
      try { localStorage.setItem(pinKey, JSON.stringify(pins)); } catch { /* remains applied for this page */ }
      syncPins();
      if (!home.hidden) refreshHome();
    },
    showHome, exitHome,
    refreshWindows() { if (overlay.open && overlay.dataset.mode === "windows") renderWindows(); },
  };
}
