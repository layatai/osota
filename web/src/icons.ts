import type { AppName } from "./shared";

export function appIcon(app: AppName): HTMLSpanElement {
  const tile = document.createElement("span");
  tile.className = `app-icon app-icon--${app}`;
  tile.setAttribute("aria-hidden", "true");
  const symbol = document.createElement("span");
  symbol.className = "app-symbol";
  if (app === "terminal") symbol.textContent = "›_";
  tile.append(symbol);
  return tile;
}
