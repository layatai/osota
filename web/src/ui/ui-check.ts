// Browser check for the SDK core (Bun has no DOM). Run it with:
//   npx esbuild src/ui/ui-check.ts --bundle --format=esm --loader:.css=css --outfile=/tmp/ui-check.js
// then import that file from any page and read `window.uiCheck`: every value should be true.
import {
  ColorPicker, ContentUnavailableView, DatePicker, Form, Gauge, Grid, GridRow, Group, GroupBox, Image, Label, LabeledContent,
  LazyHGrid, Link, Menu, ProgressView, ScrollView, SecureField, Section,
  Button, CommandMenu, Divider, DisclosureGroup, ForEach, KeyboardShortcutLabel, mount, Picker, Slider, state, Stepper, Table, TableColumn, TabView,
  Text, TextEditor, TextField, Toggle, ToolbarItem, ToolbarItemGroup, VStack, type Tab,
} from "./index";
import { appIcon } from "../icons";
import * as Glisse from "./glisse";
import { mount as mountSettings } from "../apps/settings";

const results: Record<string, boolean> = {};
{
  const icon = appIcon("web", "Example", "https://example.com:8443/app?q=private#view");
  const image = icon.querySelector("img")!;
  results.webAppFavicon = image.src === "https://example.com:8443/favicon.ico" && image.alt === "" && image.referrerPolicy === "no-referrer";
  image.removeAttribute("src");
  image.dispatchEvent(new Event("error"));
  results.webAppFaviconFallback = icon.textContent === "E" && !icon.querySelector("img");
  results.builtInIconUnchanged = appIcon("terminal").textContent === "›_";
}
const host = document.createElement("div");
document.body.append(host);

// Text follows State.
const count = state(0);
let rowRenders = 0;
const items = state(["a", "b"]);
const name = state("x");
const on = state(false);
const view = VStack(
  Text(() => `n=${count.value}`),
  Text("inner").background("red").padding(4),        // padding after background: wraps
  Text("same").padding(4).background("blue"),        // background after padding: same element
  ForEach(() => items.value, (item) => { rowRenders++; return Text(() => `${item}${count.value}`); }),
  TextField("Name", name.binding),
  Toggle("On", on.binding),
  Button("inc", () => { count.value++; }),
);
const { element, dispose } = mount(host, view);
const kids = [...element.children] as HTMLElement[];

count.value = 2;
results.textBinding = kids[0].textContent === "n=2";
results.orderWraps = kids[1].className === "ui-box" && kids[1].style.paddingTop === "4px" && (kids[1].firstElementChild as HTMLElement).style.background === "red";
results.orderSameElement = kids[2].className === "ui-text" && kids[2].style.paddingTop === "4px" && kids[2].style.background === "blue";
results.rowsTrackState = element.textContent!.includes("a2") && element.textContent!.includes("b2");

const oldRow = [...element.querySelectorAll(".ui-text")].find((n) => n.textContent === "a2")!;
const before = rowRenders;
items.value = ["c"];
results.listReplaced = element.textContent!.includes("c2") && !element.textContent!.includes("a2") && rowRenders === before + 1;
// Old rows must not keep reacting: changing count re-renders no list rows, only updates "c".
count.value = 3;
results.oldRowsDisposed = oldRow.textContent === "a2" && element.textContent!.includes("c3");

const input = element.querySelector("input.ui-text-field") as HTMLInputElement;
input.value = "typed";
input.dispatchEvent(new Event("input"));
results.textFieldWritesBinding = name.value === "typed";
name.value = "from state";
results.textFieldReadsBinding = input.value === "from state";

const toggle = element.querySelector("input[role=switch]") as HTMLInputElement;
toggle.click();
results.toggleBinding = on.value === true;

(element.querySelector("button") as HTMLButtonElement).click();
results.buttonAction = count.value === 4;

const detached = kids[0];
dispose();
count.value = 99;
results.disposeStopsUpdates = detached.textContent === "n=4" && !host.contains(element);

// Codex review: rows reading the same State as the list must not resurrect after replacement.
{
  const list = state([1, 2]);
  const { element: el, dispose: done } = mount(document.createElement("div"), ForEach(() => list.value, (n) => Text(() => `${n}/${list.value.length}`)));
  const stale = el.firstElementChild as HTMLElement;
  list.value = [1, 2, 3];
  list.value = [4];
  done();
  list.value = [5, 6];
  results.replacedRowsStayDisposed = stale.textContent === "1/2" && el.textContent === "4/1";
}
// Codex review: .disabled reaches the input inside a Toggle.
{
  const flag = state(false);
  const off = state(true);
  const { element: el, dispose: done } = mount(host, Toggle("Off", flag.binding).disabled(() => off.value));
  const box = el.querySelector("input") as HTMLInputElement;
  box.click();
  results.disabledToggleInert = box.disabled && flag.value === false;
  off.value = false;
  box.click();
  results.reenabledToggleWorks = !box.disabled && flag.value === true;
  done();
}

// Newer components.
{
  const rows = state([{ id: "a" }, { id: "b" }]);
  const picked = state<string | undefined>(undefined);
  const opened: string[] = [];
  const choice = state("two");
  const level = state(1);
  const expanded = state(false);
  const tab = state(0);
  const presented = state(false);
  const changes: number[] = [];
  const doc = state("hello");
  const caret = state({ start: 0, end: 0 });
  const { element: el, dispose: done } = mount(host, VStack(
    Table(() => rows.value, { id: (r) => r.id, selection: picked.binding, onOpen: (r) => opened.push(r.id), columns: [TableColumn("Id", (r: { id: string }) => r.id)] }),
    Picker("Pick", choice.binding, ["one", "two"]),
    Stepper("Level", level.binding, [0, 2]),
    Slider(level.binding, [0, 2], 1),
    DisclosureGroup("More", expanded.binding, Text("hidden")),
    TabView([{ label: "A", content: Text("tab a") }, { label: "B", content: Text("tab b") }], tab.binding),
    TextEditor(doc.binding, { selection: caret.binding }),
    Text("x").onChange(() => level.value, (v) => changes.push(v)),
  ).sheet(presented.binding, () => Text("in sheet")));
  const rowsEl = [...el.querySelectorAll("tr[data-id]")] as HTMLElement[];
  rowsEl[1].click();
  rowsEl[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  results.tableSelectAndOpen = picked.value === "b" && rowsEl[1].getAttribute("aria-selected") === "true" && opened[0] === "b";
  const select = el.querySelector("select") as HTMLSelectElement;
  select.value = "one";
  select.dispatchEvent(new Event("change"));
  results.pickerBinding = choice.value === "one";
  (el.querySelector("[aria-label=Increment]") as HTMLButtonElement).click();
  results.stepperClampsAndDisables = level.value === 2 && (el.querySelector("[aria-label=Increment]") as HTMLButtonElement).disabled;
  results.sliderFollows = (el.querySelector("input[type=range]") as HTMLInputElement).value === "2";
  results.onChangeFires = changes.join() === "2";
  expanded.value = true;
  results.disclosureBinding = (el.querySelector("details") as HTMLDetailsElement).open;
  tab.value = 1;
  const panels = [...el.querySelectorAll("[role=tabpanel]")] as HTMLElement[];
  results.tabsSwitch = panels[0].hidden && !panels[1].hidden;
  caret.value = { start: 2, end: 4 };
  const area = el.querySelector("textarea") as HTMLTextAreaElement;
  results.textEditorSelection = area.selectionStart === 2 && area.selectionEnd === 4;
  presented.value = true;
  const dialog = el.querySelector("dialog") as HTMLDialogElement;
  results.sheetOpens = dialog.open;
  const closed = new Promise<void>((resolve) => dialog.addEventListener("close", () => resolve(), { once: true }));
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const filter = dialog.style.getPropertyValue("--glisse-refraction");
  results.sheetUsesGlass = !/Chrom(?:e|ium)\//.test(navigator.userAgent) || !CSS.supports("backdrop-filter", 'url("#glass")') || Boolean(filter);
  dialog.close();
  await closed;
  results.sheetCloseUpdatesBinding = !presented.binding.get();
  const menu = CommandMenu("File", Button("Save", () => {}).keyboardShortcut("s").disabled(() => level.value > 1), Divider());
  results.commandMenuReadsButtons = menu.items[0]?.label === "Save" && menu.items[0]?.shortcut?.key === "s" && menu.items[0]?.disabled?.() === true && menu.items[1] === null;
  done();
  results.sheetDisposesGlass = !dialog.style.getPropertyValue("--glisse-refraction");
}

{
  const key = state("ArrowLeft");
  const { element, dispose } = mount(host, KeyboardShortcutLabel(() => ({ key: key.value, modifiers: ["option", "control"] })));
  const initial = element.textContent === "⌃⌥←" && element.getAttribute("aria-label") === "control + option + Left Arrow";
  key.value = "Enter";
  results.keyboardShortcutLabel = initial && element.textContent === "⌃⌥↩";
  dispose();
}

{
  const icon = state("arrow.right");
  const { element, dispose } = mount(host, Text("Page").toolbar(
    ToolbarItem("principal", TextField("Address", state("").binding)),
    ToolbarItemGroup("navigation", Button("Back", () => {}), Button("Forward", () => {})),
    ToolbarItem("secondaryAction", Image({ systemName: () => icon.value })),
  ));
  const bar = element.querySelector('[role="toolbar"]')!;
  results.toolbarPlacements = [...bar.children].map(node => node.getAttribute("data-placement")).join() === "leading,principal,trailing" &&
    bar.children[0]?.querySelectorAll("button").length === 2 && Boolean(bar.children[1]?.querySelector("input"));
  const path = bar.querySelector("svg path")!;
  const original = path.getAttribute("d");
  icon.value = "arrow.clockwise";
  results.toolbarIconUpdates = Boolean(original && path.getAttribute("d") && path.getAttribute("d") !== original);
  dispose();
}

{
  const first: Tab = { label: "First", content: TextField("Address", state("unchanged").binding) };
  const second: Tab = { label: "Second", content: Text("Second panel") };
  const items = state([first]);
  const { element, dispose } = mount(host, TabView(() => items.value));
  const panel = element.querySelector('[role="tabpanel"]');
  items.value = [first, second];
  const tabs = [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  const selected = tabs[1].getAttribute("aria-selected") === "true" && tabs[1] === document.activeElement;
  tabs[0].click();
  items.value = [first];
  results.dynamicTabViewPreservesPanels = selected && element.querySelector('[role="tabpanel"]') === panel &&
    !tabs[1].isConnected && tabs[0].getAttribute("aria-controls") === panel?.id;
  dispose();
}

// Render smoke for components no app uses yet: each must build without throwing and keep its role.
{
  const secret = state("");
  const day = state("2026-11-30");
  const tint = state("#375d4d");
  const alerting = state(false);
  const smoke: [string, () => import("./index").View, string][] = [
    ["Form/Section", () => Form(Section("General", Text("a"))), "fieldset"],
    ["GroupBox", () => GroupBox("Box", Text("a")), ".ui-group-box"],
    ["Grid", () => Grid({}, GridRow(Text("a"), Text("b")), GridRow(Text("c"))), ".ui-grid-row"],
    ["LazyHGrid", () => LazyHGrid({ rows: 2 }, Text("a"), Text("b")), ".ui-grid"],
    ["ScrollView", () => ScrollView("vertical", Text("a")), ".ui-scroll"],
    ["SecureField", () => SecureField("Password", secret.binding), "input[type=password]"],
    ["DatePicker", () => DatePicker("Day", day.binding), "input[type=date]"],
    ["ColorPicker", () => ColorPicker("Tint", tint.binding), "input[type=color]"],
    ["Gauge", () => Gauge(0.5), "meter"],
    ["ProgressView", () => ProgressView(0.3), "progress"],
    ["LabeledContent", () => LabeledContent("Name", "value"), ".ui-hstack"],
    ["Label/Image", () => Label("Docs", { systemImage: "folder" }), "svg path[d]"],
    ["Menu", () => Menu("More", () => []), "[aria-haspopup=menu]"],
    ["Link", () => Link("Site", "https://example.com"), "a[href]"],
    ["ContentUnavailableView", () => ContentUnavailableView("Empty", { systemImage: "doc" }), ".ui-unavailable"],
    ["Group", () => Group(Text("a")), ".ui-group"],
    [".toolbar", () => Text("body").toolbar(Button("Go", () => {})), "[role=toolbar]"],
    [".overlay", () => Text("base").overlay(Image({ systemName: "checkmark" })), ".ui-overlay"],
    [".alert", () => Text("x").alert("Sure?", alerting.binding, () => [Button("OK", () => {})], "Details"), "dialog"],
  ];
  const failed: string[] = [];
  for (const [label, build, selector] of smoke) {
    try {
      const { element: el, dispose: done } = mount(host, VStack(build()));
      if (!el.querySelector(selector)) failed.push(label);
      if (label === ".alert") {
        alerting.value = true;
        const dialog = el.querySelector("dialog") as HTMLDialogElement;
        (dialog.querySelector("button") as HTMLButtonElement).click();
        if (alerting.value) failed.push(".alert dismiss");
      }
      done();
    } catch {
      failed.push(label);
    }
  }
  results.unusedComponentsRender = failed.length === 0;
  if (failed.length) console.warn("render smoke failed:", failed);
}

// Glisse shares the SDK's bindings and cleans up top-layer elements with their owner.
{
  const choice = state("one");
  const open = state(false);
  const text = state("");
  const items = [{ value: "one", label: "One" }, { value: "two", label: "Two" }];
  let picked = false;
  const originalFilters = document.querySelectorAll(".glisse-filter").length;
  const { element, dispose } = mount(host, VStack(
    Glisse.Glass(Text("Sample")),
    Glisse.Select("Choose", choice.binding, items),
    Glisse.SegmentedControl("Segments", items, choice.binding),
    Glisse.Combobox("City", text.binding, ["Lisbon", "Tokyo"]),
    Glisse.Menu("Sample actions", () => [{ label: "Archive", action: () => { picked = true; } }]),
    Glisse.Modal("Edit", open.binding, Glisse.Modal.Body(
      Menu("Edit actions", () => [{ label: "Save", action: () => { open.value = false; } }]),
    )),
  ));
  const picker = element.querySelector("select")!;
  picker.value = "two";
  picker.dispatchEvent(new Event("change"));
  const segments = element.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  const combo = element.querySelector<HTMLInputElement>("input[list]")!;
  text.value = "Tokyo";
  results.glisseBindings = segments[1].checked && choice.value === "two" && combo.value === "Tokyo" && combo.list?.options.length === 2;

  const trigger = element.querySelector<HTMLButtonElement>("[aria-haspopup=menu]")!;
  trigger.click();
  document.querySelector<HTMLButtonElement>(".context-menu button")!.click();
  results.glisseMenuFocus = picked && document.activeElement === trigger && trigger.getAttribute("aria-expanded") === "false";
  open.value = true;
  const modal = element.querySelector("dialog")!;
  modal.querySelector("button")!.click();
  modal.querySelector<HTMLButtonElement>(".context-menu button")!.click();
  results.glisseMenuInsideModal = !modal.open && !open.value;
  trigger.click();
  dispose();
  results.glisseDisposesOverlays = !document.querySelector(".context-menu") && document.querySelectorAll(".glisse-filter").length === originalFilters;
  const ordinary = mount(host, Menu("Ordinary menu", () => [{ label: "Cut", action: () => {} }]));
  ordinary.element.click();
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const visible = document.querySelector(".context-menu");
  ordinary.dispose();
  results.menuDisposesGlass = Boolean(visible && !visible.isConnected) && document.querySelectorAll(".glisse-filter").length === originalFilters;
}

// Settings uses the same pane state for its glass sidebar and the desktop View menu.
{
  const settings = mountSettings(host, { openApp() {}, openFile() {} });
  const root = host.querySelector(".settings-app")!;
  const appearance = [...root.querySelectorAll<HTMLButtonElement>(".settings-pane")].find(button => button.textContent === "Appearance")!;
  appearance.click();
  const title = root.querySelector(".settings-title")!;
  const split = root.querySelector(".settings-split")!;
  results.settingsSidebarOpensDetail = title.textContent === "Appearance" && split.hasAttribute("data-show-detail") && appearance.getAttribute("aria-current") === "page";
  root.querySelector<HTMLButtonElement>(".settings-back")!.click();
  results.settingsBackToSections = !split.hasAttribute("data-show-detail") && appearance.getAttribute("aria-current") === "page";
  settings.commands?.[0].items.find(item => item?.label === "Date & Time")?.action();
  results.settingsMenuOpensDetail = String(title.textContent) === "Date & Time" && split.hasAttribute("data-show-detail");
  settings.dispose?.();
  results.settingsDisposesView = !root.isConnected;
}

(window as unknown as { uiCheck: unknown }).uiCheck = results;
console.table(results);
