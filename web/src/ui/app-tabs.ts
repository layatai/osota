import { element, type AppInstance } from "../shared";
import { Button, CommandMenu, Image, mount, state, TabView, View, type Tab } from "./index";

const maxTabs = 8;
type TabContext = { slot: number; windowToolbar?: HTMLElement; setTitle(title: string): void };
type AppTab = Tab & { slot: number; toolbar?: HTMLElement; app?: AppInstance };

/** Keeps app panels and their toolbars mounted so switching tabs preserves their contents. */
export function mountAppTabs(host: HTMLElement, label: string, open: (panel: HTMLElement, tab: TabContext) => AppInstance,
  options: { windowToolbar?: HTMLElement; title(slot: number): string }): AppInstance {
  const tabs = state<AppTab[]>([]);
  const selection = state(0);
  const active = () => tabs.value[selection.value];
  function select(index: number) {
    selection.value = index;
    for (const tab of tabs.value) if (tab.toolbar) tab.toolbar.hidden = tab !== active();
  }
  function close(tab: AppTab) {
    const list = tabs.value;
    if (list.length < 2 || tab.app?.canClose?.() === false) return;
    const index = list.indexOf(tab);
    const current = active();
    const next = list.filter(item => item !== tab);
    tab.app?.dispose?.();
    tab.toolbar?.remove();
    tabs.value = next;
    select(current === tab ? Math.min(index, next.length - 1) : next.indexOf(current!));
  }
  function add(focus: boolean) {
    const list = tabs.value;
    if (list.length >= maxTabs) return;
    let slot = 1;
    while (list.some(tab => tab.slot === slot)) slot++;
    const panel = element("div", "app-tab-panel");
    const toolbar = options.windowToolbar ? element("div") : undefined;
    if (toolbar) options.windowToolbar!.append(toolbar);
    const title = state(options.title(slot));
    const tab: AppTab = { slot, toolbar, label: () => title.value, content: new View(() => panel), close: () => close(tab) };
    tabs.value = [...list, tab];
    select(list.length);
    tab.app = open(panel, { slot, windowToolbar: toolbar, setTitle: name => { title.value = name || options.title(slot); } });
    if (focus) tab.app.activate?.();
  }

  const { dispose } = mount(host, TabView(() => tabs.value, { get: () => selection.value, set: select }, {
    label: `${label} tabs`,
    accessory: Button(Image({ systemName: "plus" }), () => add(true)).buttonStyle("plain")
      .accessibilityLabel("New Tab").help("New Tab").className("app-tab-new").disabled(() => tabs.value.length >= maxTabs),
  }).className("app-tabs"));
  const tabMenu = CommandMenu("Tab",
    Button("New Tab", () => add(true)).disabled(() => tabs.value.length >= maxTabs),
    Button("Close Tab", () => { const tab = active(); if (tab) close(tab); active()?.app?.activate?.(); })
      .disabled(() => tabs.value.length < 2),
  );
  add(false);
  return {
    get commands() { return [...(active()?.app?.commands ?? []), tabMenu]; },
    activate() { active()?.app?.activate?.(); },
    canClose() { return tabs.value.every(tab => tab.app?.canClose?.() !== false); },
    dispose() {
      for (const tab of tabs.value) {
        tab.app?.dispose?.();
        tab.toolbar?.remove();
      }
      dispose();
    },
  };
}
