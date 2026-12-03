// Desktop-wide appearance settings, applied at startup and live from the Settings app.
// Stored per browser (localStorage), like the calendar settings.

export type Wallpaper = "atlantic" | "slate" | "moss" | "dusk";
export const desktopStyles = { osota: "Osota", gnome: "GNOME", kde: "KDE Plasma", win2k: "Windows 2000", ios: "iOS", android: "Android" } as const;
export const shellColors = { auto: "Automatic", light: "Light", dark: "Dark" } as const;
export type DesktopStyle = keyof typeof desktopStyles;
export type ShellColor = keyof typeof shellColors;
export type DesktopSettings = {
  accent: string; wallpaper: Wallpaper; dockIconSize: number; reduceTransparency: boolean; snapWindows: boolean;
  desktopStyle: DesktopStyle; shellColor: ShellColor;
};
export const defaultDesktopSettings: DesktopSettings = {
  accent: "#375d4d", wallpaper: "atlantic", dockIconSize: 44, reduceTransparency: false, snapWindows: true,
  desktopStyle: "osota", shellColor: "light",
};
export const wallpapers: Record<Wallpaper, { label: string; css: string }> = {
  atlantic: { label: "Atlantic", css: "url('/atlantic.webp')" },
  slate: { label: "Slate", css: "linear-gradient(160deg, #3b4a55, #1d262b 70%)" },
  moss: { label: "Moss", css: "linear-gradient(160deg, #6f8a5e, #2f4032 75%)" },
  dusk: { label: "Dusk", css: "linear-gradient(165deg, #c08a6a, #5b4a6b 55%, #1f2333)" },
};
const key = "osota.desktop";
export const desktopSettingsEvent = "osota-desktop-settings";

export function loadDesktopSettings(): DesktopSettings {
  try {
    const saved = { ...defaultDesktopSettings, ...JSON.parse(localStorage.getItem(key) ?? "{}") } as DesktopSettings;
    if (!Object.hasOwn(wallpapers, saved.wallpaper)) saved.wallpaper = defaultDesktopSettings.wallpaper;
    if (!Object.hasOwn(desktopStyles, saved.desktopStyle)) saved.desktopStyle = defaultDesktopSettings.desktopStyle;
    if (!Object.hasOwn(shellColors, saved.shellColor)) saved.shellColor = defaultDesktopSettings.shellColor;
    saved.dockIconSize = Math.min(64, Math.max(32, Number(saved.dockIconSize) || 44));
    saved.snapWindows = saved.snapWindows !== false;
    return saved;
  } catch {
    return { ...defaultDesktopSettings };
  }
}

export function saveDesktopSettings(settings: DesktopSettings) {
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch { /* private window: applies for this session only */ }
  applyDesktopSettings(settings);
  window.dispatchEvent(new CustomEvent(desktopSettingsEvent));
}

export function applyDesktopSettings(settings = loadDesktopSettings()) {
  const root = document.documentElement;
  root.dataset.desktop = settings.desktopStyle;
  root.dataset.shellColor = settings.shellColor;
  root.style.setProperty("--accent", settings.accent);
  root.style.setProperty("--dock-icon", `${settings.dockIconSize}px`);
  document.body.style.setProperty("--desktop-wallpaper", wallpapers[settings.wallpaper].css);
  root.toggleAttribute("data-reduce-transparency", settings.reduceTransparency);
  root.toggleAttribute("data-disable-window-snap", !settings.snapWindows);
}

export type WebApp = { label: string; url: string };
export const webAppsKey = "osota.web-apps";
export const webAppsEvent = "osota-web-apps";

export function parseWebApp(label: unknown, address: unknown): WebApp | undefined {
  if (typeof label !== "string" || typeof address !== "string") return;
  const name = label.trim();
  const value = address.trim();
  if (!name || name.length > 60 || !/^https?:\/\//i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  return { label: name, url: url.href };
}

export function loadWebApps(): WebApp[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(webAppsKey) ?? "[]");
    if (!Array.isArray(saved)) return [];
    const apps = new Map<string, WebApp>();
    for (const entry of saved) {
      const app = parseWebApp(entry?.label, entry?.url);
      if (app && !apps.has(app.url)) apps.set(app.url, app);
    }
    return [...apps.values()];
  } catch {
    return [];
  }
}

export function saveWebApps(apps: WebApp[]): boolean {
  try { localStorage.setItem(webAppsKey, JSON.stringify(apps)); } catch { return false; }
  window.dispatchEvent(new Event(webAppsEvent));
  return true;
}
