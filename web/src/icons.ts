import type { AppName } from "./shared";

export function appIcon(app: AppName | "web", label = ""): HTMLSpanElement {
  const tile = document.createElement("span");
  tile.className = `app-icon app-icon--${app}`;
  tile.setAttribute("aria-hidden", "true");
  const symbol = document.createElement("span");
  symbol.className = "app-symbol";
  if (app === "terminal") symbol.textContent = "›_";
  if (app === "web") symbol.textContent = [...label][0]?.toLocaleUpperCase() ?? "";
  tile.append(symbol);
  return tile;
}
