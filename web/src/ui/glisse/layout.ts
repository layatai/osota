import { element } from "../../shared";
import * as UI from "../index";
import { Button, refract } from "./controls";

export const TabBar = (...args: Parameters<typeof UI.TabView>) => UI.TabView(...args).className("glisse-tabs");
export const Toolbar = (...args: Parameters<typeof UI.Toolbar>) => UI.Toolbar(...args).className("glisse-toolbar");
export const ToolbarTitle = (title: UI.Value<string>) => UI.Text(title).font("headline");
export { ToolbarItem, ToolbarItemGroup } from "../index";

export function ScrollArea(content: UI.View, options: { bar?: number; foot?: number } = {}) {
  return UI.ScrollView("vertical", content).className("glisse-scroll").modifier(node => {
    node.style.setProperty("--glisse-scroll-start", `${options.bar ?? 0}px`);
    node.style.setProperty("--glisse-scroll-end", `${options.foot ?? 0}px`);
    if (options.bar) node.dataset.fadeTop = "";
    if (options.foot) node.dataset.fadeBottom = "";
    return node;
  });
}

export function Sidebar(label: string, panel: UI.View, detail: UI.View, open: UI.Binding<boolean>) {
  return new UI.View(() => {
    const layout = element("div", "glisse-sidebar-layout");
    const aside = refract(element("aside", "glisse-glass glisse-sidebar"));
    aside.setAttribute("aria-label", label);
    aside.id = `glisse-sidebar-${++nextSidebar}`;
    const trigger = Button(label, () => open.set(!open.get()), { variant: "glass" })
      .attribute("aria-controls", aside.id).attribute("aria-expanded", () => String(open.get())).render();
    aside.append(panel.render());
    const region = element("div", "glisse-sidebar-inset");
    region.append(trigger, detail.render());
    layout.append(new UI.View(() => aside).hidden(() => !open.get()).render(), region);
    return layout;
  });
}
let nextSidebar = 0;

export const SidebarHeader = (...items: UI.View[]) => UI.VStack(...items).className("glisse-sidebar-header");
export const SidebarContent = (...items: UI.View[]) => UI.VStack(...items).className("glisse-sidebar-content");
export const SidebarFooter = (...items: UI.View[]) => UI.VStack(...items).className("glisse-sidebar-footer");
export const SidebarGroup = (...items: UI.View[]) => UI.VStack(...items).className("glisse-sidebar-group");
export const SidebarGroupLabel = (label: string) => UI.Text(label).font("footnote").foregroundStyle(UI.Color.secondary);
export const SidebarGroupAction = (label: string, action: () => void) => Button(label, action, { variant: "plain" });
export const SidebarGroupContent = SidebarContent;
export const SidebarMenu = (...items: UI.View[]) => UI.VStack({ spacing: 2 }, ...items).className("glisse-sidebar-menu");
export const SidebarMenuItem = (...items: UI.View[]) => UI.HStack({ spacing: 4 }, ...items).className("glisse-sidebar-item");
export const SidebarMenuButton = (label: string, value: string, selection: UI.Binding<string>) => Button(label, () => selection.set(value), { variant: "plain" })
  .attribute("aria-current", () => selection.get() === value ? "true" : "false").className("glisse-sidebar-choice");
export const SidebarMenuBadge = (text: UI.Value<string>) => UI.Text(text).font("caption");
export const SidebarMenuAction = SidebarGroupAction;
export const SidebarMenuSub = (...items: UI.View[]) => SidebarMenu(...items).className("glisse-sidebar-sub");
export const SidebarMenuSubItem = SidebarMenuItem;
export const SidebarMenuSubButton = SidebarMenuButton;
export const SidebarSeparator = UI.Divider;
