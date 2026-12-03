import { desktopSettingsEvent, loadDesktopSettings, saveDesktopSettings, type DesktopStyle } from "./desktop-settings";
import { element, type AppName } from "./shared";
import { bindContextMenu } from "./context-menu";

export const shellNames = {
  osota: { launcher: "Search Apps", caption: "Apps" },
  gnome: { launcher: "Show Apps", caption: "Show Apps", status: "Quick Settings" },
  kde: { launcher: "Application Launcher", caption: "Applications", status: "System Tray" },
  win2k: { launcher: "Start menu", caption: "Start" },
  ios: { launcher: "App Library", caption: "App Library", status: "Control Center" },
  android: { launcher: "App drawer", caption: "All apps", status: "Quick Settings" },
} as const satisfies Record<DesktopStyle, { launcher: string; caption: string; status?: string }>;

export const isMobileShell = (style: DesktopStyle) => style === "ios" || style === "android";
export const isTaskbarShell = (style: string | undefined) => style === "kde" || style === "win2k";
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
  logOut(): void;
  commandBar: HTMLElement;
  syncCommands(): void;
  dock: HTMLElement;
};

/** Home, window overview and status controls share the existing application and window managers. */
export function bindDesktopShell(desktop: HTMLElement, space: HTMLElement, hooks: Hooks) {
  const root = document.documentElement;
  const names = hooks.apps.map(app => app.id);
  let pins = loadPins(names);
  let style = loadDesktopSettings().desktopStyle;
  const menubar = document.querySelector<HTMLElement>(".menubar")!;
  const barMain = menubar.querySelector<HTMLElement>(".menubar-main")!;
  const barStatus = menubar.querySelector<HTMLElement>(".menubar-status")!;
  const clock = document.querySelector<HTMLElement>("#calendar-button")!;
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
  function tile(app: ShellApp, action = app.open) {
    const node = button(app.label, action);
    node.dataset.homeApp = app.id;
    node.prepend(app.icon());
    return node;
  }
  function refreshHome() {
    const loose = hooks.apps.filter(app => !pins.includes(app.id));
    const tools = loose.filter(app => ["calculator", "editor", "pi"].includes(app.id));
    grid.replaceChildren(...loose.filter(app => !tools.includes(app)).map(app => tile(app)));
    if (tools.length === 1) grid.append(tile(tools[0]));
    if (tools.length > 1) {
      const folder = button("Tools", () => {
        body.replaceChildren(...tools.map(app => tile(app, () => { overlay.close(); app.open(); })));
        open("folder", "Tools");
      });
      folder.classList.add("shell-folder");
      const icons = element("span", "shell-folder-icons");
      icons.append(...tools.map(app => app.icon()));
      folder.prepend(icons);
      grid.append(folder);
    }
    pinned.replaceChildren(...hooks.apps.filter(app => pins.includes(app.id)).map(app => tile(app)));
    pinned.hidden = !pinned.childElementCount;
    appsButton.textContent = style === "ios" ? "App Library" : "All apps";
  }
  bindContextMenu(home, "Home screen", target => {
    const app = hooks.apps.find(item => item.id === target.closest<HTMLElement>("[data-home-app]")?.dataset.homeApp);
    if (!app) return [];
    return [{ label: pins.includes(app.id) ? `Unpin ${app.label}` : `Pin ${app.label}`, action: () => togglePin(app.id) }];
  });

  const nav = element("nav", "shell-mobile-nav");
  nav.setAttribute("aria-label", "Phone navigation");
  const homeButton = button("Home", showHome);
  homeButton.classList.add("shell-home-handle");
  const recents = button("Recent apps", showWindows);
  recents.classList.add("shell-recents-button");
  const library = button("Apps", hooks.launchApps);
  library.classList.add("shell-library-button");
  nav.append(library, homeButton, recents);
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
  barMain.prepend(activities);
  const clockSlot = element("div", "shell-clock-slot");
  menubar.insertBefore(clockSlot, barStatus);
  const status = button("Quick Settings", showStatus);
  status.classList.add("shell-status");
  barStatus.append(status);
  for (const node of [activities, recents, library, status]) node.setAttribute("aria-haspopup", "dialog");

  const drawer = element("div", "shell-command-drawer");
  drawer.id = "shell-command-drawer";
  drawer.hidden = true;
  menubar.append(drawer);
  const commands = button("Commands", () => {
    if (!drawer.hidden) { closeDrawer(); return; }
    hooks.closeMenus();
    drawer.hidden = false;
    commands.setAttribute("aria-expanded", "true");
    hooks.syncCommands();
    drawer.querySelector<HTMLElement>('summary[tabindex="0"]')?.focus({ preventScroll: true });
  });
  commands.classList.add("shell-commands");
  commands.setAttribute("aria-label", "App commands");
  commands.setAttribute("aria-controls", drawer.id);
  commands.setAttribute("aria-expanded", "false");
  barMain.append(commands);
  function closeDrawer() {
    if (drawer.hidden) return;
    hooks.closeMenus();
    drawer.hidden = true;
    commands.setAttribute("aria-expanded", "false");
  }
  const outsideDrawer = (event: Event) => {
    if (event.target instanceof Node && !drawer.contains(event.target) && !commands.contains(event.target)) closeDrawer();
  };
  document.addEventListener("pointerdown", outsideDrawer);
  document.addEventListener("focusin", outsideDrawer);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || drawer.hidden) return;
    closeDrawer();
    commands.focus({ preventScroll: true });
  });

  function open(mode: "windows" | "status" | "folder", title: string, ...controls: HTMLButtonElement[]) {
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
      button("Settings", () => { overlay.close(); hooks.apps.find(app => app.id === "settings")?.open(); }),
      button("Log Out…", () => { overlay.close(); hooks.logOut(); }));
    const theme = shellNames[style];
    open("status", "status" in theme ? theme.status : "Quick Settings");
  }
  function syncPins() {
    for (const item of hooks.dock.querySelectorAll<HTMLElement>("[data-shell-app]")) {
      item.toggleAttribute("data-pinned", pins.some(pin => pin === item.dataset.shellApp));
    }
  }
  function syncTheme() {
    const current = loadDesktopSettings().desktopStyle;
    if (style !== current) { exitHome(); overlay.close(); closeDrawer(); }
    style = current;
    const mobile = isMobileShell(style);
    const taskbar = isTaskbarShell(style);
    const alternate = style !== "osota";
    root.toggleAttribute("data-mobile-shell", mobile);
    root.toggleAttribute("data-shell-taskbar", taskbar);
    // Move controls, never recreate them: command listeners and live windows keep their identity.
    if (taskbar && hooks.dock.parentElement !== menubar) menubar.insertBefore(hooks.dock, barStatus);
    else if (!taskbar && hooks.dock.parentElement !== desktop) desktop.append(hooks.dock);
    const commandSlot = alternate ? drawer : barMain;
    if (hooks.commandBar.parentElement !== commandSlot) commandSlot.append(hooks.commandBar);
    const toggleSlot = mobile ? barStatus : barMain;
    if (commands.parentElement !== toggleSlot) toggleSlot.prepend(commands);
    commands.hidden = !alternate;
    clockSlot.hidden = !(mobile || style === "gnome");
    const timeSlot = clockSlot.hidden ? barStatus : clockSlot;
    if (clock.parentElement !== timeSlot) timeSlot.append(clock);
    hooks.syncCommands();
    const theme = shellNames[style];
    status.hidden = !("status" in theme);
    const statusLabel = "status" in theme ? theme.status : "";
    status.textContent = statusLabel;
    status.setAttribute("aria-label", statusLabel);
    activities.hidden = style !== "gnome";
    recents.textContent = style === "ios" ? "App Switcher" : "Recent apps";
  }
  window.addEventListener(desktopSettingsEvent, syncTheme);
  syncPins();
  syncTheme();
  function togglePin(id: AppName) {
    pins = pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id];
    try { localStorage.setItem(pinKey, JSON.stringify(pins)); } catch { /* remains applied for this page */ }
    syncPins();
    if (!home.hidden) {
      const restoreFocus = home.contains(document.activeElement);
      refreshHome();
      if (restoreFocus) (home.querySelector<HTMLElement>(`[data-home-app="${id}"]`) ?? home.querySelector<HTMLElement>(".shell-folder") ?? appsButton)
        .focus({ preventScroll: true });
    }
  }
  return {
    get pins(): readonly AppName[] { return pins; },
    togglePin,
    showHome, exitHome,
    refreshWindows() { if (overlay.open && overlay.dataset.mode === "windows") renderWindows(); },
  };
}
