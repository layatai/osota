// Desktop-wide appearance settings, applied at startup and live from the Settings app.
// Stored per browser (localStorage), like the calendar settings.

export type Wallpaper = "atlantic" | "slate" | "moss" | "dusk";
export type DesktopSettings = { accent: string; wallpaper: Wallpaper; dockIconSize: number; reduceTransparency: boolean };
export const defaultDesktopSettings: DesktopSettings = { accent: "#375d4d", wallpaper: "atlantic", dockIconSize: 44, reduceTransparency: false };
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
    if (!(saved.wallpaper in wallpapers)) saved.wallpaper = defaultDesktopSettings.wallpaper;
    saved.dockIconSize = Math.min(64, Math.max(32, Number(saved.dockIconSize) || 44));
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
  const root = document.documentElement.style;
  root.setProperty("--accent", settings.accent);
  root.setProperty("--dock-icon", `${settings.dockIconSize}px`);
  document.body.style.setProperty("--desktop-wallpaper", wallpapers[settings.wallpaper].css);
  document.documentElement.toggleAttribute("data-reduce-transparency", settings.reduceTransparency);
}
