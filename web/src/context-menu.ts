import { element } from "./shared";

export type MenuItem = {
  label: string;
  action: () => void;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
} | null;

let dismiss: ((restoreFocus?: boolean) => void) | undefined;

export function showContextMenu(
  owner: HTMLElement,
  label: string,
  items: MenuItem[],
  point?: { x: number; y: number },
) {
  if (!items.some(Boolean)) return;
  dismiss?.();
  const menu = element("div", "menu-panel context-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", label);
  menu.tabIndex = -1;
  const listeners = new AbortController();
  const menuButton = owner.getAttribute("aria-haspopup") === "menu";
  if (menuButton) owner.setAttribute("aria-expanded", "true");
  const close = (restoreFocus = false) => {
    listeners.abort();
    if (menuButton) owner.setAttribute("aria-expanded", "false");
    menu.remove();
    if (dismiss === close) dismiss = undefined;
    if (restoreFocus && owner.isConnected) owner.focus({ preventScroll: true });
  };
  dismiss = close;

  const buttons: HTMLButtonElement[] = [];
  for (const item of items) {
    if (!item) {
      const separator = element("div", "context-menu-divider");
      separator.setAttribute("role", "separator");
      menu.append(separator);
      continue;
    }
    const command = element("button", item.danger ? "context-menu-danger" : undefined, item.label);
    command.type = "button";
    command.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemradio");
    if (item.checked !== undefined) command.setAttribute("aria-checked", String(item.checked));
    command.tabIndex = -1;
    command.disabled = Boolean(item.disabled);
    if (!command.disabled) buttons.push(command);
    command.addEventListener("click", () => {
      close(true);
      item.action();
    });
    menu.append(command);
  }
  document.body.append(menu);

  const anchor = owner.getBoundingClientRect();
  const size = menu.getBoundingClientRect();
  const x = point?.x ?? anchor.left;
  const y = point?.y ?? anchor.bottom;
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - size.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - size.height - 4))}px`;
  (buttons.find(button => button.getAttribute("aria-checked") === "true") ?? buttons[0] ?? menu).focus({ preventScroll: true });

  menu.addEventListener("keydown", (event) => {
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "Escape":
        close(true);
        break;
      case "Tab":
        close(true);
        return;
      case "ArrowDown":
        buttons[(index + 1) % buttons.length]?.focus();
        break;
      case "ArrowUp":
        buttons[(index + buttons.length - 1) % buttons.length]?.focus();
        break;
      case "Home":
        buttons[0]?.focus();
        break;
      case "End":
        buttons.at(-1)?.focus();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !menu.contains(event.target)) close();
  }, { capture: true, signal: listeners.signal });
  document.addEventListener("focusin", (event) => {
    if (event.target instanceof Node && !menu.contains(event.target)) close();
  }, { signal: listeners.signal });
  window.addEventListener("resize", () => close(true), { signal: listeners.signal });
}

export function bindContextMenu(
  target: HTMLElement,
  label: string,
  itemsFor: (element: Element) => MenuItem[],
) {
  const open = (event: MouseEvent | KeyboardEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const items = itemsFor(event.target);
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const focusTarget = event.target.closest<HTMLElement>("button, [tabindex]") ?? target;
    const point = event instanceof MouseEvent && (event.clientX || event.clientY)
      ? { x: event.clientX, y: event.clientY }
      : undefined;
    showContextMenu(focusTarget, label, items, point);
  };
  target.addEventListener("contextmenu", open);
  target.addEventListener("keydown", (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) open(event);
  });
}
