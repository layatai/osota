/** The command menus share one open panel. Status panels use their own disclosure controls. */
export function bindMenuBar(bar: HTMLElement, onOpen: () => void) {
  const prepare = new WeakMap<HTMLDetailsElement, () => void>();
  let active: HTMLDetailsElement | undefined;
  let hovered = false;
  let titlePress: HTMLElement | undefined;
  let tracking: number | undefined;
  let serial = 0;

  const titleOf = (menu: HTMLDetailsElement) => menu.querySelector<HTMLElement>("summary")!;
  const panelOf = (menu: HTMLDetailsElement) => menu.querySelector<HTMLElement>(".menu-panel")!;
  const titles = () => [...bar.querySelectorAll<HTMLElement>("summary")];
  const visibleTitles = () => titles().filter(title => title.getClientRects().length > 0);
  const titleAt = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>("summary") : null;
  function focusTitle(title: HTMLElement) {
    for (const item of titles()) item.tabIndex = item === title ? 0 : -1;
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function close(restoreTitle = false) {
    if (!active) return;
    const previous = active;
    active = undefined;
    hovered = false;
    tracking = undefined;
    previous.open = false;
    const title = titleOf(previous);
    title.setAttribute("aria-expanded", "false");
    if (restoreTitle && title.isConnected) focusTitle(title);
  }

  function open(menu: HTMLDetailsElement, byHover = false) {
    if (active !== menu) {
      const pointer = tracking;
      close();
      tracking = pointer;
      onOpen();
      prepare.get(menu)?.();
      active = menu;
      menu.open = true;
      titleOf(menu).setAttribute("aria-expanded", "true");
    }
    hovered = byHover;
  }

  function register(menu: HTMLDetailsElement, populate?: () => void) {
    if (populate) prepare.set(menu, populate);
    const title = titleOf(menu), panel = panelOf(menu);
    menu.setAttribute("role", "presentation");
    panel.id ||= `desktop-menu-${++serial}`;
    title.id ||= `${panel.id}-title`;
    panel.setAttribute("role", "menu");
    panel.setAttribute("aria-labelledby", title.id);
    title.setAttribute("role", "menuitem");
    title.setAttribute("aria-haspopup", "menu");
    title.setAttribute("aria-controls", panel.id);
    title.setAttribute("aria-expanded", "false");
    title.tabIndex = -1;
  }

  function sync() {
    if (active && !bar.contains(active)) close();
    const visible = visibleTitles();
    if (!visible.some(title => title.tabIndex === 0) && visible[0]) {
      for (const title of titles()) title.tabIndex = title === visible[0] ? 0 : -1;
    }
  }

  bar.addEventListener("pointerover", event => {
    const title = titleAt(event.target);
    if (!active || event.pointerType !== "mouse" || !title || title === titleOf(active)) return;
    open(title.parentElement as HTMLDetailsElement, true);
    focusTitle(title);
  });
  bar.addEventListener("pointerdown", event => {
    const title = titleAt(event.target);
    titlePress = undefined;
    if (!title || event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    titlePress = title;
    focusTitle(title);
    const menu = title.parentElement as HTMLDetailsElement;
    if (active === menu && !hovered) close();
    else {
      open(menu);
      tracking = event.pointerId;
    }
  });
  document.addEventListener("pointerup", event => {
    if (tracking !== event.pointerId || !active) return;
    tracking = undefined;
    if (!(event.target instanceof Element)) return;
    const panel = panelOf(active);
    const item = event.target.closest<HTMLButtonElement>("button[role=menuitem]:enabled");
    if (item && panel.contains(item)) item.click();
    else if (!bar.contains(event.target)) close();
  });
  document.addEventListener("pointercancel", event => { if (tracking === event.pointerId) close(); });
  bar.addEventListener("click", event => {
    const title = titleAt(event.target);
    if (!title) return;
    event.preventDefault();
    if (event.detail && titlePress === title) { titlePress = undefined; return; }
    const menu = title.parentElement as HTMLDetailsElement;
    if (active === menu) close(true);
    else { open(menu); focusTitle(title); }
  });
  document.addEventListener("focusin", event => { if (event.target instanceof Node && !bar.contains(event.target)) close(); });

  bar.addEventListener("keydown", event => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const menu = target.closest<HTMLDetailsElement>(".desktop-menu");
    if (!menu) return;
    const title = titleOf(menu);
    const opened = active === menu;
    const items = () => [...panelOf(menu).querySelectorAll<HTMLButtonElement>("button[role=menuitem]:enabled")];
    const focusItem = (item?: HTMLButtonElement) => {
      item?.focus({ preventScroll: true });
      item?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        const list = visibleTitles();
        const next = list[(list.indexOf(title) + (event.key === "ArrowRight" ? 1 : list.length - 1)) % list.length];
        if (!next) return;
        if (opened) open(next.parentElement as HTMLDetailsElement);
        focusTitle(next);
        break;
      }
      case "ArrowDown":
      case "ArrowUp": {
        if (!opened) open(menu);
        const list = items(), index = list.indexOf(target as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? (index + 1) % list.length : index < 0 ? list.length - 1 : (index + list.length - 1) % list.length;
        focusItem(list[next]);
        break;
      }
      case "Home":
      case "End": {
        const last = event.key === "End";
        if (opened) { const list = items(); focusItem(last ? list.at(-1) : list[0]); }
        else { const list = visibleTitles(); const next = last ? list.at(-1) : list[0]; if (next) focusTitle(next); }
        break;
      }
      case "Enter":
      case " ":
        if (target !== title) return;
        open(menu);
        focusItem(items()[0]);
        break;
      case "Escape":
        if (!opened) return;
        close(true);
        break;
      case "Tab": close(true); return;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  });

  return { close, register, sync };
}