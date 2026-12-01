import type { AppName } from "./shared";

export function appIcon(app: AppName | "web" | "launcher", label = "", url = ""): HTMLSpanElement {
  const tile = document.createElement("span");
  tile.className = `app-icon app-icon--${app}`;
  tile.setAttribute("aria-hidden", "true");
  const symbol = document.createElement("span");
  symbol.className = "app-symbol";
  if (app === "terminal") symbol.textContent = "›_";
  if (app === "web") symbol.textContent = [...label][0]?.toLocaleUpperCase() ?? "";
  if (app === "web" && url) {
    const image = document.createElement("img");
    image.className = "app-favicon";
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => { symbol.textContent = [...label][0]?.toLocaleUpperCase() ?? ""; }, { once: true });
    // shortcut: uses the conventional favicon path; add discovery if sites need custom icon URLs.
    image.src = new URL("/favicon.ico", url).href;
    symbol.replaceChildren(image);
  }
  tile.append(symbol);
  return tile;
}
