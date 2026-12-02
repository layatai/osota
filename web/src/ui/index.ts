// Osota UI: a SwiftUI-style view layer for the browser desktop. See docs/swiftui-sdk.md.
// Views are descriptions; mount() turns them into DOM once, and State changes update only
// the bound attributes (no virtual DOM, no re-render of the tree).
// ui.css is loaded once by main.ts: Bun emits a colliding CSS chunk when several lazy apps import it.
import { bindContextMenu, showContextMenu, type MenuItem } from "../context-menu";
import { describeShortcut, formatShortcut } from "../keyboard-shortcut";
import type { Command, CommandMenu as Menu, Shortcut } from "../shared";
import { attachRefraction } from "./glisse/refraction";

// ---- State (SwiftUI @State / Binding) ----------------------------------------------------

type Effect = { run: () => void; deps: Set<Set<() => void>>; disposed: boolean };
let current: Effect | undefined;
let scope: (() => void)[] | undefined;

export class State<T> {
  #value: T;
  #subscribers = new Set<() => void>();
  constructor(value: T) { this.#value = value; }
  get value(): T {
    if (current) {
      this.#subscribers.add(current.run);
      current.deps.add(this.#subscribers);
    }
    return this.#value;
  }
  set value(next: T) {
    if (Object.is(next, this.#value)) return;
    this.#value = next;
    for (const run of [...this.#subscribers]) run();
  }
  /** SwiftUI's `$value`. */
  get binding(): Binding<T> {
    return { get: () => this.value, set: (next) => { this.value = next; } };
  }
}

export type Binding<T> = { get(): T; set(value: T): void };
export const state = <T>(value: T) => new State(value);
/** A value or a function of State; functions re-run when the State they read changes. */
export type Value<T> = T | (() => T);

function effect(fn: () => void) {
  const self: Effect = {
    deps: new Set(),
    disposed: false,
    run: () => {
      // A State notifies from a snapshot, so a disposed effect can still be queued; never let it resubscribe.
      if (self.disposed) return;
      for (const dep of self.deps) dep.delete(self.run);
      self.deps.clear();
      const previous = current;
      current = self;
      try { fn(); } finally { current = previous; }
    },
  };
  self.run();
  scope?.push(() => {
    self.disposed = true;
    for (const dep of self.deps) dep.delete(self.run);
    self.deps.clear();
  });
}

function untracked<R>(fn: () => R): R {
  const previous = current;
  current = undefined;
  try { return fn(); } finally { current = previous; }
}

export function matchesShortcut(event: KeyboardEvent, { key, modifiers }: Shortcut) {
  return event.key.toLowerCase() === key.toLowerCase() &&
    event.metaKey === modifiers.includes("command") && event.shiftKey === modifiers.includes("shift") &&
    event.altKey === modifiers.includes("option") && event.ctrlKey === modifiers.includes("control");
}

function bind<T>(value: Value<T>, apply: (value: T) => void) {
  if (typeof value === "function") effect(() => apply((value as () => T)()));
  else apply(value);
}

/** Run `fn` untracked with its own disposal scope. */
function scoped<R>(fn: () => R): [R, () => void] {
  const previous = { current, scope };
  const own: (() => void)[] = [];
  current = undefined;
  scope = own;
  try { return [fn(), () => own.splice(0).forEach((dispose) => dispose())]; } finally { ({ current, scope } = previous); }
}

// ---- Views and modifiers -------------------------------------------------------------------

export type Font = "largeTitle" | "title" | "title2" | "headline" | "body" | "callout" | "subheadline" | "footnote" | "caption";
const fonts: Record<Font, [string, number]> = {
  largeTitle: ["26px", 700], title: ["var(--text-xl)", 700], title2: ["var(--text-lg)", 600],
  headline: ["var(--text-md)", 600], body: ["var(--text-md)", 400], callout: ["var(--text-sm)", 400],
  subheadline: ["var(--text-sm)", 400], footnote: ["var(--text-xs)", 400], caption: ["var(--text-xs)", 400],
};
export const Color = { primary: "var(--ink)", secondary: "var(--muted)", accent: "var(--accent)", clear: "transparent" };
export type Edge = "top" | "bottom" | "leading" | "trailing" | "horizontal" | "vertical" | "all";
export type Frame = {
  width?: number; height?: number; minWidth?: number; minHeight?: number;
  maxWidth?: number; maxHeight?: number; alignment?: "leading" | "center" | "trailing" | "top" | "bottom";
};
export type ButtonStyle = "automatic" | "bordered" | "borderedProminent" | "plain";
export type KeyPress = { key: string; event: KeyboardEvent };

type Modifier = (element: HTMLElement) => HTMLElement;
const px = (n: number) => `${n}px`;
const PAINTED = "uiPainted";
const CONTROLS = "button, input, select, textarea";

// SwiftUI modifiers wrap the view, so order matters: `.background().padding()` pads outside the
// background. We apply to the same element until a box modifier follows a paint modifier, then wrap.
function wrap(element: HTMLElement): HTMLElement {
  const box = document.createElement("div");
  box.className = "ui-box";
  box.append(element);
  return box;
}
const boxable = (element: HTMLElement) => (PAINTED in element.dataset ? wrap(element) : element);

type CommandMeta = { label: string; action: () => void; shortcut?: Shortcut; disabled?: Value<boolean>; danger?: boolean };
export type EventModifiers = Shortcut["modifiers"];

export class View {
  #modifiers: Modifier[] = [];
  /** Set by Button so CommandMenu can read label, action and shortcut, as SwiftUI does. */
  command?: CommandMeta;
  constructor(private readonly build: () => HTMLElement) {}

  /** Escape hatch, like a custom ViewModifier. */
  modifier(modifier: Modifier): this { this.#modifiers.push(modifier); return this; }
  render(): HTMLElement { return this.#modifiers.reduce((element, modifier) => modifier(element), this.build()); }

  padding(length = 8, edges: Edge = "all"): this {
    return this.modifier((element) => {
      const target = boxable(element);
      const sides = { top: ["Top"], bottom: ["Bottom"], leading: ["Left"], trailing: ["Right"],
        horizontal: ["Left", "Right"], vertical: ["Top", "Bottom"], all: ["Top", "Bottom", "Left", "Right"] }[edges];
      for (const side of sides) target.style.setProperty(`padding-${side.toLowerCase()}`, px(length));
      return target;
    });
  }
  frame(frame: Frame): this {
    return this.modifier((element) => {
      const target = boxable(element);
      const s = target.style;
      if (frame.width !== undefined) s.width = px(frame.width);
      if (frame.height !== undefined) s.height = px(frame.height);
      if (frame.minWidth !== undefined) s.minWidth = px(frame.minWidth);
      if (frame.minHeight !== undefined) s.minHeight = px(frame.minHeight);
      // .infinity means "take the space the parent stack offers"; ui.css resolves it per axis.
      if (frame.maxWidth === Infinity) target.dataset.uiGrowX = "";
      else if (frame.maxWidth !== undefined) s.maxWidth = px(frame.maxWidth);
      if (frame.maxHeight === Infinity) target.dataset.uiGrowY = "";
      else if (frame.maxHeight !== undefined) s.maxHeight = px(frame.maxHeight);
      if (frame.alignment) target.dataset.uiAlign = frame.alignment;
      return target;
    });
  }
  font(font: Font): this {
    return this.modifier((element) => {
      const [size, weight] = fonts[font];
      element.style.fontSize = size;
      element.style.fontWeight = String(weight);
      return element;
    });
  }
  fontWeight(weight: number): this { return this.modifier((e) => { e.style.fontWeight = String(weight); return e; }); }
  monospaced(): this { return this.modifier((e) => { e.style.fontFamily = "var(--font-mono)"; return e; }); }
  foregroundStyle(color: Value<string>): this { return this.modifier((e) => { bind(color, (c) => { e.style.color = c; }); return e; }); }
  tint(color: string): this { return this.modifier((e) => { e.style.setProperty("--ui-tint", color); return e; }); }
  background(color: Value<string>): this {
    return this.modifier((e) => { bind(color, (c) => { e.style.background = c; }); e.dataset[PAINTED] = ""; return e; });
  }
  border(color: string, width = 1): this {
    return this.modifier((e) => { e.style.border = `${px(width)} solid ${color}`; e.dataset[PAINTED] = ""; return e; });
  }
  cornerRadius(radius: number): this { return this.modifier((e) => { e.style.borderRadius = px(radius); e.style.overflow = "hidden"; return e; }); }
  opacity(value: Value<number>): this { return this.modifier((e) => { bind(value, (v) => { e.style.opacity = String(v); }); return e; }); }
  lineLimit(lines: 1): this { return this.modifier((e) => { e.classList.add(`ui-line-limit-${lines}`); return e; }); }
  multilineTextAlignment(alignment: "leading" | "center" | "trailing"): this {
    return this.modifier((e) => { e.style.textAlign = { leading: "start", center: "center", trailing: "end" }[alignment]; return e; });
  }
  disabled(value: Value<boolean>): this {
    if (this.command) this.command.disabled = value;
    return this.modifier((e) => {
      // Like SwiftUI, .disabled applies to every control inside the view, including wrapped ones
      // (a Toggle renders a <label> around its <input>).
      // ponytail: controls added later by ForEach are not covered; use .disabled on the row view.
      bind(value, (v) => {
        const controls = e.matches(CONTROLS) ? [e] : [...e.querySelectorAll<HTMLElement>(CONTROLS)];
        for (const control of controls) (control as HTMLButtonElement).disabled = v;
        e.toggleAttribute("aria-disabled", v);
      });
      return e;
    });
  }
  hidden(value: Value<boolean> = true): this { return this.modifier((e) => { bind(value, (v) => { e.hidden = v; }); return e; }); }
  gridCellColumns(count: number): this { return this.modifier((e) => { e.style.gridColumn = `span ${count}`; return e; }); }
  buttonStyle(style: ButtonStyle): this {
    return this.modifier((e) => { e.className = e.className.replace(/ui-button--\w+/, `ui-button--${style}`); return e; });
  }
  help(text: Value<string>): this { return this.modifier((e) => { bind(text, (t) => { e.title = t; }); return e; }); }
  accessibilityLabel(label: Value<string>): this { return this.modifier((e) => { bind(label, (l) => e.setAttribute("aria-label", l)); return e; }); }
  /** `.updatesFrequently` announces changes politely, like SwiftUI's trait of the same name. */
  accessibilityAddTraits(trait: "updatesFrequently" | "isHeader" | "isSelected", active: Value<boolean> = true): this {
    return this.modifier((e) => {
      if (trait === "isHeader") e.setAttribute("role", "heading");
      else if (trait === "updatesFrequently") { e.setAttribute("role", "status"); e.setAttribute("aria-live", "polite"); }
      else bind(active, (on) => e.setAttribute(e instanceof HTMLButtonElement ? "aria-pressed" : "aria-selected", String(on)));
      return e;
    });
  }
  /** Osota extension (SwiftUI has none): text stays selectable but not editable. */
  readOnly(value: Value<boolean>): this {
    return this.modifier((e) => {
      bind(value, (v) => { for (const field of e.matches("input, textarea") ? [e] : e.querySelectorAll("input, textarea")) (field as HTMLInputElement).readOnly = v; });
      return e;
    });
  }
  focusable(): this { return this.modifier((e) => { e.tabIndex = 0; return e; }); }
  onTapGesture(action: () => void, count: 1 | 2 = 1): this {
    return this.modifier((e) => { e.addEventListener(count === 2 ? "dblclick" : "click", action); return e; });
  }
  /** Return "handled" to stop the key, as in SwiftUI's onKeyPress. */
  onKeyPress(handler: (press: KeyPress) => "handled" | "ignored"): this {
    return this.modifier((e) => {
      e.addEventListener("keydown", (event) => {
        if (handler({ key: event.key, event }) === "handled") { event.preventDefault(); event.stopPropagation(); }
      });
      return e;
    });
  }
  /** Fires `action` for this key while focus is inside the same window, like SwiftUI on macOS. */
  keyboardShortcut(key: string, modifiers: EventModifiers = ["command"]): this {
    if (this.command) this.command.shortcut = { key, modifiers };
    return this.modifier((e) => {
      const listener = (event: KeyboardEvent) => {
        const scopeRoot = e.closest(".desktop-window") ?? document.body;
        if (!matchesShortcut(event, { key, modifiers }) || !(event.target instanceof Node) || !scopeRoot.contains(event.target)) return;
        if (!e.isConnected || (e as HTMLButtonElement).disabled || e.closest("[hidden]")) return;
        event.preventDefault();
        e.click();
      };
      document.addEventListener("keydown", listener);
      scope?.push(() => document.removeEventListener("keydown", listener));
      return e;
    });
  }
  /** Right-click / Shift+F10 menu. `clicked` is the element under the pointer, for per-row menus. */
  contextMenu(items: (clicked: Element) => MenuItem[], label = "Context menu"): this {
    return this.modifier((e) => {
      const dispose = bindContextMenu(e, label, items);
      scope?.push(dispose);
      return e;
    });
  }
  /** Osota extension for migration styling: a reactive attribute (null removes it). */
  attribute(name: string, value: Value<string | null>): this {
    return this.modifier((e) => { bind(value, (v) => { if (v === null) e.removeAttribute(name); else e.setAttribute(name, v); }); return e; });
  }
  /** Starts a drag; return undefined to refuse. The payload is stored under `type`. */
  onDrag(type: string, start: () => string | undefined, end?: () => void): this {
    return this.modifier((e) => {
      e.draggable = true;
      e.addEventListener("dragstart", (event) => {
        const payload = start();
        if (payload === undefined || !event.dataTransfer) { event.preventDefault(); return; }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(type, payload);
      });
      if (end) e.addEventListener("dragend", end);
      return e;
    });
  }
  /** SwiftUI dropDestination: highlights while a valid item hovers, then calls perform. */
  dropDestination(type: string, accept: () => boolean, perform: () => void): this {
    return this.modifier((e) => {
      const valid = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes(type)) && accept();
      e.addEventListener("dragover", (event) => {
        if (!valid(event)) return;
        event.preventDefault();
        event.dataTransfer!.dropEffect = "move";
        e.classList.add("ui-drop-target");
      });
      e.addEventListener("dragleave", (event) => {
        if (!(event.relatedTarget instanceof Node && e.contains(event.relatedTarget))) e.classList.remove("ui-drop-target");
      });
      e.addEventListener("drop", (event) => {
        e.classList.remove("ui-drop-target");
        if (!valid(event)) return;
        event.preventDefault();
        perform();
      });
      return e;
    });
  }
  onChange<T>(of: () => T, action: (value: T, previous: T) => void): this {
    return this.modifier((e) => {
      let first = true;
      let previous: T;
      effect(() => {
        const value = of();
        if (!first && !Object.is(value, previous)) { const old = previous; previous = value; untracked(() => action(value, old)); }
        else previous = value;
        first = false;
      });
      return e;
    });
  }
  onAppear(action: () => void): this { return this.modifier((e) => { queueMicrotask(action); return e; }); }
  onDisappear(action: () => void): this { return this.modifier((e) => { scope?.push(action); return e; }); }
  /** Runs once on appear; the signal aborts when the view goes away. */
  task(action: (signal: AbortSignal) => Promise<unknown> | void): this {
    return this.modifier((e) => {
      const controller = new AbortController();
      scope?.push(() => controller.abort());
      queueMicrotask(() => { void action(controller.signal); });
      return e;
    });
  }
  onSubmit(action: () => void): this {
    return this.modifier((e) => {
      e.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) { event.preventDefault(); action(); }
      });
      return e;
    });
  }
  /** Two-way focus binding, like @FocusState. */
  focused(isFocused: Binding<boolean>): this {
    return this.modifier((e) => {
      const target = () => (e.matches(CONTROLS) ? e : e.querySelector<HTMLElement>(CONTROLS) ?? e);
      bind(() => isFocused.get(), (focus) => { if (focus && document.activeElement !== target()) queueMicrotask(() => target().focus()); });
      e.addEventListener("focusin", () => { if (!isFocused.get()) isFocused.set(true); });
      e.addEventListener("focusout", (event) => {
        if (!(event.relatedTarget instanceof Node && e.contains(event.relatedTarget)) && isFocused.get()) isFocused.set(false);
      });
      return e;
    });
  }
  /** Modal sheet. Closing it (Escape or code) sets isPresented to false. */
  sheet(isPresented: Binding<boolean>, content: () => View, options: { interactiveDismissDisabled?: Value<boolean> } = {}): this {
    return this.modifier((e) => {
      const dialog = el("dialog", "os-dialog ui-sheet");
      const disposeGlass = attachRefraction(dialog);
      const [body, dispose] = scoped(() => content().render());
      dialog.append(body);
      let blockDismiss = false;
      if (options.interactiveDismissDisabled !== undefined) bind(options.interactiveDismissDisabled, (v) => { blockDismiss = v; });
      dialog.addEventListener("cancel", (event) => { if (blockDismiss) event.preventDefault(); });
      dialog.addEventListener("close", () => { if (isPresented.get()) isPresented.set(false); });
      bind(() => isPresented.get(), (open) => {
        if (open && !dialog.open && e.isConnected) {
          dialog.showModal();
          dialog.querySelector<HTMLElement>("[autofocus], input, textarea, select")?.focus();
        } else if (!open && dialog.open) dialog.close();
      });
      // A sheet requested before the view was attached opens on the next frame.
      queueMicrotask(() => { if (isPresented.get() && !dialog.open && e.isConnected) dialog.showModal(); });
      scope?.push(() => { disposeGlass(); dispose(); if (dialog.open) dialog.close(); });
      e.append(dialog);
      return e;
    });
  }
  /** Alert with action buttons; any action dismisses it. Use Button(..., { role }) for cancel/destructive. */
  alert(title: Value<string>, isPresented: Binding<boolean>, actions: () => View[], message?: Value<string>): this {
    return this.sheet(isPresented, () => VStack({ alignment: "leading", spacing: 12 },
      Text(title).font("title2").accessibilityAddTraits("isHeader"),
      message !== undefined ? Text(message).hidden(() => !(typeof message === "function" ? message() : message)) : null,
      HStack({ spacing: 8 }, Spacer(), ...actions().map((action) => action.modifier((b) => {
        b.addEventListener("click", () => isPresented.set(false));
        return b;
      }))).frame({ maxWidth: Infinity }),
    ).padding(16).className("ui-alert"));
  }
  confirmationDialog(title: Value<string>, isPresented: Binding<boolean>, actions: () => View[], message?: Value<string>): this {
    return this.alert(title, isPresented, actions, message);
  }
  /** Adds a toolbar. Use ToolbarItem or ToolbarItemGroup to assign SwiftUI-style placements. */
  toolbar(...items: ToolbarChild[]): this {
    const bar = Toolbar(...items);
    return this.modifier((e) => {
      const host = el("div", "ui-toolbar-host");
      e.classList.add("ui-toolbar-content");
      host.append(bar.render(), e);
      return host;
    });
  }
  overlay(view: View, alignment: "center" | "top" | "bottom" | "leading" | "trailing" = "center"): this {
    return this.modifier((e) => {
      const host = el("div", "ui-overlay-host");
      const layer = view.render();
      layer.classList.add("ui-overlay");
      layer.dataset.uiAlign = alignment;
      host.append(e, layer);
      return host;
    });
  }
  shadow(radius = 8): this { return this.modifier((e) => { e.style.boxShadow = `0 ${radius / 2}px ${radius * 2}px #0d1d1940`; return e; }); }
  /** Escape hatch for app stylesheets during migration. */
  className(names: string): this { return this.modifier((e) => { e.classList.add(...names.split(" ")); return e; }); }
}

// ---- Built-in views --------------------------------------------------------------------------

type Child = View | string | false | null | undefined;
const toView = (child: View | string) => (typeof child === "string" ? Text(child) : child);
const children = (list: Child[]) => list.filter((c): c is View | string => Boolean(c)).map(toView);

export type ToolbarItemPlacement = "automatic" | "navigation" | "principal" | "primaryAction" | "secondaryAction";
type ToolbarContent = { placement: ToolbarItemPlacement; items: Child[] };
type ToolbarChild = Child | ToolbarContent;
export const ToolbarItemGroup = (placement: ToolbarItemPlacement, ...items: Child[]): ToolbarContent => ({ placement, items });
export const ToolbarItem = (placement: ToolbarItemPlacement, content: View): ToolbarContent => ToolbarItemGroup(placement, content);

/** Osota extension: render toolbar content directly into a window’s title bar. */
export function Toolbar(...items: ToolbarChild[]): View {
  const regions = { leading: [] as View[], principal: [] as View[], trailing: [] as View[] };
  let placed = false;
  for (const item of items) {
    if (item && typeof item === "object" && "placement" in item) {
      placed = true;
      const { placement } = item;
      const region = placement === "principal" ? "principal"
        : placement === "navigation" || placement === "primaryAction" ? "leading" : "trailing";
      regions[region].push(...children(item.items));
    } else regions.trailing.push(...children([item]));
  }
  return new View(() => {
    const bar = el("div", placed ? "ui-toolbar ui-toolbar--placed" : "ui-toolbar");
    bar.setAttribute("role", "toolbar");
    if (placed) {
      for (const [region, views] of Object.entries(regions)) {
        const group = el("div", "ui-toolbar-group");
        group.dataset.placement = region;
        group.append(...views.map(view => view.render()));
        bar.append(group);
      }
    } else bar.append(...regions.trailing.map(view => view.render()));
    return bar;
  });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

type StackOptions = { spacing?: number; alignment?: string };
function stack(kind: "vstack" | "hstack" | "zstack", args: (StackOptions | Child)[]): View {
  const options = args[0] && !(args[0] instanceof View) && typeof args[0] === "object" ? (args.shift() as StackOptions) : {};
  const items = children(args as Child[]);
  return new View(() => {
    const node = el("div", `ui-${kind}`);
    if (kind !== "zstack") node.style.gap = px(options.spacing ?? 8);
    if (options.alignment) node.dataset.uiAlign = options.alignment;
    node.append(...items.map((item) => item.render()));
    return node;
  });
}

/** VStack({ alignment: "leading", spacing: 4 }, ...) or VStack(...children). Default spacing 8, centered. */
export const VStack = (...args: (StackOptions | Child)[]) => stack("vstack", args);
export const HStack = (...args: (StackOptions | Child)[]) => stack("hstack", args);
export const ZStack = (...args: (StackOptions | Child)[]) => stack("zstack", args);
export const Spacer = (minLength = 0) => new View(() => { const s = el("div", "ui-spacer"); s.style.flexBasis = px(minLength); return s; });
export const Divider = () => new View(() => el("hr", "ui-divider"));

export function Text(content: Value<string>): View {
  return new View(() => {
    const node = el("span", "ui-text");
    bind(content, (text) => { node.textContent = text; });
    return node;
  });
}

export type ButtonRole = "cancel" | "destructive";
export function Button(label: Value<string> | View, action: () => void, options: { role?: ButtonRole } = {}): View {
  const view = new View(() => {
    const node = el("button", "ui-button ui-button--automatic");
    if (options.role) node.dataset.role = options.role;
    node.type = "button";
    if (label instanceof View) node.append(label.render());
    else bind(label, (text) => { node.textContent = text; });
    node.addEventListener("click", action);
    return node;
  });
  if (typeof label === "string") view.command = { label, action, danger: options.role === "destructive" };
  return view;
}

export function TextField(placeholder: string, text: Binding<string>): View {
  return new View(() => {
    const node = el("input", "ui-text-field");
    node.placeholder = placeholder;
    node.setAttribute("aria-label", placeholder);
    bind(() => text.get(), (value) => { if (node.value !== value) node.value = value; });
    node.addEventListener("input", () => text.set(node.value));
    return node;
  });
}

export function Toggle(label: string, isOn: Binding<boolean>): View {
  return new View(() => {
    const node = el("label", "ui-toggle");
    const input = el("input", "ui-toggle-switch");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    bind(() => isOn.get(), (on) => { input.checked = on; });
    input.addEventListener("change", () => isOn.set(input.checked));
    node.append(Text(label).render(), input);
    return node;
  });
}

/** Rows re-render when `items` changes. ponytail: whole-list re-render; add keyed diffing when a list gets long. */
export function ForEach<T>(items: Value<T[]>, row: (item: T, index: number) => View): View {
  return new View(() => {
    const node = el("div", "ui-for-each");
    let dispose = () => {};
    bind(items, (list) => {
      dispose();
      const [rows, cleanup] = scoped(() => list.map((item, i) => row(item, i).render()));
      dispose = cleanup;
      node.replaceChildren(...rows);
    });
    scope?.push(() => dispose());
    return node;
  });
}

export function List<T>(items: Value<T[]>, row: (item: T, index: number) => View): View {
  return ForEach(items, row).modifier((e) => { e.className = "ui-list"; e.setAttribute("role", "list"); return e; });
}

export function LazyVGrid(options: { columns: number; spacing?: number }, ...items: Child[]): View {
  const views = children(items);
  return new View(() => {
    const node = el("div", "ui-grid");
    node.style.gridTemplateColumns = `repeat(${options.columns}, minmax(0, 1fr))`;
    node.style.gap = px(options.spacing ?? 8);
    node.append(...views.map((view) => view.render()));
    return node;
  });
}

// ---- More views --------------------------------------------------------------------------

const read = <T>(value: Value<T>): T => (typeof value === "function" ? (value as () => T)() : value);

/** Not lazy: the DOM is small enough here. */
export const LazyVStack = VStack;
export const LazyHStack = HStack;
export const Group = (...items: Child[]) => {
  const views = children(items);
  return new View(() => { const node = el("div", "ui-group"); node.append(...views.map((v) => v.render())); return node; });
};

export function ScrollView(axis: "vertical" | "horizontal" | "both", ...items: Child[]): View {
  return stack(axis === "horizontal" ? "hstack" : "vstack", [{ spacing: 0, alignment: "leading" }, ...items])
    .modifier((e) => { e.classList.add("ui-scroll"); e.dataset.uiAxis = axis; return e; });
}

export function Grid(options: { horizontalSpacing?: number; verticalSpacing?: number }, ...rows: View[]): View {
  return new View(() => {
    const node = el("div", "ui-grid ui-grid-rows");
    const rendered = rows.map((row) => row.render());
    const columns = Math.max(1, ...rendered.map((row) => row.childElementCount));
    node.style.gridTemplateColumns = `repeat(${columns}, auto)`;
    node.style.columnGap = px(options.horizontalSpacing ?? 8);
    node.style.rowGap = px(options.verticalSpacing ?? 8);
    node.append(...rendered);
    return node;
  });
}
export const GridRow = (...cells: Child[]) => {
  const views = children(cells);
  return new View(() => { const node = el("div", "ui-grid-row"); node.append(...views.map((v) => v.render())); return node; });
};
export function LazyHGrid(options: { rows: number; spacing?: number }, ...items: Child[]): View {
  return LazyVGrid({ columns: 1, spacing: options.spacing }, ...items).modifier((e) => {
    e.style.gridTemplateColumns = "";
    e.style.gridTemplateRows = `repeat(${options.rows}, auto)`;
    e.style.gridAutoFlow = "column";
    return e;
  });
}

// Icons are Osota's own 16 px line drawings, named after the SF Symbols they stand in for.
const symbols: Record<string, string> = {
  folder: "M2 4.5h4l1.5 1.5H14v6.5H2z",
  doc: "M4 2h5l3 3v9H4zM9 2v3h3",
  "doc.text": "M4 2h5l3 3v9H4zM9 2v3h3M6 8h4M6 10.5h4",
  "note.text": "M3 3h10v10H3zM5.5 6h5M5.5 8.5h5M5.5 11h3",
  "arrow.up": "M8 13V3M4 7l4-4 4 4",
  "arrow.clockwise": "M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 3v2.5H10",
  "chevron.left": "M10 3.5 5.5 8l4.5 4.5",
  "chevron.right": "M6 3.5 10.5 8 6 12.5",
  "chevron.down": "M4 6l4 4 4-4",
  "arrow.right": "M2.5 8h10m-4-4 4 4-4 4",
  "arrow.up.right": "M4 12 12 4M6 4h6v6",
  "rectangle": "M2.5 3.5h11v9h-11z",
  "desktopcomputer": "M2.5 3h11v7.5h-11zM8 10.5V13m-3 0h6",
  "play.rectangle": "M2.5 3.5h11v9h-11zM6.5 6l3.5 2-3.5 2z",
  "chevron.left.forwardslash.chevron.right": "M5 5 2 8l3 3m6-6 3 3-3 3m-2-8L7 13",
  plus: "M8 3v10M3 8h10",
  trash: "M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 9h5.6l.7-9",
  "square.and.arrow.down": "M8 2v8M5 7l3 3 3-3M3 10v3.5h10V10",
  "square.and.arrow.up": "M8 10V2M5 5l3-3 3 3M3 8v5.5h10V8",
  terminal: "M2.5 3h11v10h-11zM5 6.5l2 1.5-2 1.5M8.5 10h2.5",
  magnifyingglass: "M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.5 10.5 14 14",
  "ellipsis.circle": "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM5.5 8h.01M8 8h.01M10.5 8h.01",
  xmark: "M4 4l8 8M12 4l-8 8",
  checkmark: "M3.5 8.5l3 3 6-7",
  "exclamationmark.triangle": "M8 2.5 14 13H2zM8 6.5v3M8 11.2v.01",
  "square.on.square": "M5 5h8v8H5zM3 11V3h8",
  gear: "M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4",
  network: "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM2 8h12M8 2c-3.6 3.3-3.6 8.7 0 12 3.6-3.3 3.6-8.7 0-12z",
  clock: "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM8 4.5V8l2.5 1.5",
  keyboard: "M2.5 4.5h11v7h-11zM5 7h.1M8 7h.1M11 7h.1M5.5 9.5h5",
};
export function Image(options: { systemName: Value<string> }): View {
  return new View(() => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "ui-image");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    bind(options.systemName, name => path.setAttribute("d", symbols[name] ?? ""));
    svg.append(path);
    const holder = el("span", "ui-image-holder");
    holder.append(svg);
    return holder;
  });
}
export const Label = (title: Value<string>, options: { systemImage: string }) =>
  HStack({ spacing: 6 }, Image({ systemName: options.systemImage }), Text(title)).modifier((e) => { e.classList.add("ui-label"); return e; });

export function ContentUnavailableView(title: string, options: { systemImage?: string; description?: Value<string> } = {}): View {
  return VStack({ spacing: 8 },
    options.systemImage ? Image({ systemName: options.systemImage }).className("ui-unavailable-image") : null,
    Text(title).font("headline"),
    options.description !== undefined ? Text(options.description).foregroundStyle(Color.secondary) : null,
  ).frame({ maxWidth: Infinity, maxHeight: Infinity }).className("ui-unavailable");
}

export function ProgressView(value?: Value<number>, total = 1): View {
  return new View(() => {
    const node = el("progress", "ui-progress");
    node.max = total;
    if (value !== undefined) bind(value, (v) => { node.value = v; });
    return node;
  });
}
export function Gauge(value: Value<number>, range: [number, number] = [0, 1]): View {
  return new View(() => {
    const node = el("meter", "ui-gauge");
    [node.min, node.max] = range;
    bind(value, (v) => { node.value = v; });
    return node;
  });
}
export function Link(title: Value<string>, url: Value<string | undefined>, options: { download?: boolean } = {}): View {
  return new View(() => {
    const node = el("a", "ui-link ui-button ui-button--automatic");
    if (options.download) node.download = "";
    bind(title, (t) => { node.textContent = t; });
    bind(url, (href) => { if (href) node.href = href; else node.removeAttribute("href"); });
    return node;
  });
}

function input(type: string, className: string, label: string): HTMLInputElement {
  const node = el("input", className);
  node.type = type;
  node.setAttribute("aria-label", label);
  return node;
}
function twoWay<T>(node: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, binding: Binding<T>, toDom: (v: T) => string, fromDom: (s: string) => T, event = "input") {
  bind(() => binding.get(), (value) => { const text = toDom(value); if (node.value !== text) node.value = text; });
  node.addEventListener(event, () => binding.set(fromDom(node.value)));
}

export function SecureField(placeholder: string, text: Binding<string>): View {
  return new View(() => {
    const node = input("password", "ui-text-field", placeholder);
    node.placeholder = placeholder;
    twoWay(node, text, String, String);
    return node;
  });
}

export type TextSelection = { start: number; end: number };
/** Multi-line text. The optional selection binding is two-way, like TextEditor(text:selection:). */
export function TextEditor(text: Binding<string>, options: { selection?: Binding<TextSelection>; label?: string } = {}): View {
  return new View(() => {
    const node = el("textarea", "ui-text-editor");
    node.spellcheck = false;
    node.autocapitalize = "off";
    if (options.label) node.setAttribute("aria-label", options.label);
    twoWay(node, text, String, String);
    const selection = options.selection;
    if (selection) {
      const report = () => {
        const now = selection.get();
        if (now.start !== node.selectionStart || now.end !== node.selectionEnd) selection.set({ start: node.selectionStart, end: node.selectionEnd });
      };
      for (const type of ["select", "keyup", "click", "input"]) node.addEventListener(type, report);
      bind(() => selection.get(), ({ start, end }) => {
        if (node.selectionStart !== start || node.selectionEnd !== end) node.setSelectionRange(start, end);
      });
    }
    return node;
  });
}

export type Option = { value: string; label: string };
export function Picker(label: string, selection: Binding<string>, options: Value<(Option | string)[]>): View {
  return new View(() => {
    const node = el("select", "ui-picker");
    node.setAttribute("aria-label", label);
    bind(options, (list) => {
      node.replaceChildren(...list.map((o) => (typeof o === "string" ? new Option(o, o) : new Option(o.label, o.value))));
      node.value = untracked(() => selection.get());
    });
    twoWay(node, selection, String, String, "change");
    return node;
  });
}

/** A pull-down button. Items are read when it opens, so disabled states stay current. */
export function Menu(label: Value<string> | View, items: () => MenuItem[]): View {
  return new View(() => {
    const node = el("button", "ui-button ui-button--automatic ui-menu-button");
    node.type = "button";
    node.setAttribute("aria-haspopup", "menu");
    node.setAttribute("aria-expanded", "false");
    if (label instanceof View) node.append(label.render());
    else bind(label, (t) => { node.textContent = t; });
    let close: ReturnType<typeof showContextMenu>;
    node.addEventListener("click", () => {
      close = showContextMenu(node, node.getAttribute("aria-label") ?? node.textContent ?? "Menu", items());
    });
    scope?.push(() => close?.());
    return node;
  });
}

export function Slider(value: Binding<number>, range: [number, number] = [0, 1], step?: number): View {
  return new View(() => {
    const node = input("range", "ui-slider", "Value");
    [node.min, node.max] = range.map(String);
    node.step = step === undefined ? "any" : String(step);
    twoWay(node, value, String, Number);
    return node;
  });
}

export function Stepper(label: Value<string>, value: Binding<number>, range: [number, number] = [-Infinity, Infinity], step = 1): View {
  const clamp = (n: number) => Math.min(range[1], Math.max(range[0], n));
  return HStack({ spacing: 8 },
    Text(label),
    Spacer(),
    HStack({ spacing: 0 },
      Button("−", () => value.set(clamp(value.get() - step))).accessibilityLabel("Decrement").disabled(() => value.get() <= range[0]),
      Button("+", () => value.set(clamp(value.get() + step))).accessibilityLabel("Increment").disabled(() => value.get() >= range[1]),
    ).className("ui-stepper"),
  ).frame({ maxWidth: Infinity });
}

/** Value is "YYYY-MM-DD", or "HH:MM" with displayedComponents "hourAndMinute". */
export function DatePicker(label: string, date: Binding<string>, options: { displayedComponents?: "date" | "hourAndMinute" } = {}): View {
  return new View(() => {
    const node = input(options.displayedComponents === "hourAndMinute" ? "time" : "date", "ui-text-field", label);
    twoWay(node, date, String, String, "change");
    return node;
  });
}
export function ColorPicker(label: string, color: Binding<string>): View {
  return new View(() => { const node = input("color", "ui-color", label); twoWay(node, color, String, String); return node; });
}

export function Form(...sections: Child[]): View {
  return stack("vstack", [{ spacing: 16, alignment: "leading" }, ...sections]).modifier((e) => { e.classList.add("ui-form"); return e; });
}
export function Section(header: string | null, ...items: Child[]): View {
  const views = children(items);
  return new View(() => {
    const node = el("fieldset", "ui-section");
    if (header) { const legend = el("legend", "ui-section-header"); legend.textContent = header; node.append(legend); }
    node.append(...views.map((v) => v.render()));
    return node;
  });
}
export function GroupBox(label: string | null, ...items: Child[]): View {
  return Section(label, ...items).modifier((e) => { e.classList.add("ui-group-box"); return e; });
}
export const LabeledContent = (label: string, content: View | string) =>
  HStack(Text(label).foregroundStyle(Color.secondary), Spacer(), content).frame({ maxWidth: Infinity });

export function DisclosureGroup(label: string, isExpanded: Binding<boolean> | null, ...items: Child[]): View {
  const views = children(items);
  return new View(() => {
    const node = el("details", "ui-disclosure");
    const summary = el("summary", "ui-disclosure-label");
    summary.textContent = label;
    node.append(summary, ...views.map((v) => v.render()));
    if (isExpanded) {
      bind(() => isExpanded.get(), (open) => { node.open = open; });
      node.addEventListener("toggle", () => isExpanded.set(node.open));
    }
    return node;
  });
}

export function NavigationSplitView(options: { sidebar: View; detail: View; sidebarWidth?: string }): View {
  return new View(() => {
    const node = el("div", "ui-split");
    if (options.sidebarWidth) node.style.gridTemplateColumns = `${options.sidebarWidth} minmax(0, 1fr)`;
    const sidebar = options.sidebar.render();
    sidebar.classList.add("ui-sidebar");
    const detail = options.detail.render();
    detail.classList.add("ui-detail");
    node.append(sidebar, detail);
    return node;
  });
}

export type Tab = { label: Value<string>; systemImage?: string; content: View; close?: () => void };
let tabID = 0;
export function TabView(tabs: Value<Tab[]>, selection?: Binding<number>, options: { label?: string; accessory?: View } = {}): View {
  return new View(() => {
    const selected = selection ?? state(0).binding;
    const node = el("div", "ui-tabs");
    const strip = el("div", "ui-tab-strip");
    const bar = el("div", "ui-tab-bar");
    bar.setAttribute("role", "tablist");
    if (options.label) bar.setAttribute("aria-label", options.label);
    strip.append(bar);
    if (options.accessory) strip.append(options.accessory.render());
    node.append(strip);
    const rendered = new Map<Tab, { row: HTMLElement; button: HTMLButtonElement; panel: HTMLElement; dispose: () => void }>();
    const activate = (index: number) => {
      selected.set(index);
      const tab = read(tabs)[index];
      const button = tab && rendered.get(tab)?.button;
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const close = (tab: Tab) => {
      tab.close?.();
      activate(selected.get());
    };
    effect(() => {
      const list = read(tabs), active = selected.get();
      untracked(() => {
        for (const [tab, entry] of rendered) if (!list.includes(tab)) {
          entry.dispose();
          entry.row.remove();
          entry.panel.remove();
          rendered.delete(tab);
        }
        list.forEach((tab, index) => {
          let entry = rendered.get(tab);
          if (!entry) {
            const id = `ui-tab-${++tabID}`;
            const [view, dispose] = scoped(() => {
              const row = el("div", "ui-tab-item");
              row.setAttribute("role", "presentation");
              const button = el("button", "ui-tab");
              button.type = "button";
              button.id = id;
              button.setAttribute("role", "tab");
              button.setAttribute("aria-controls", `${id}-panel`);
              bind(tab.label, label => { button.textContent = label; button.title = label; });
              button.addEventListener("click", () => activate(read(tabs).indexOf(tab)));
              row.append(button);
              if (tab.close) {
                row.append(Button(Image({ systemName: "xmark" }), () => close(tab)).buttonStyle("plain")
                  .accessibilityLabel(() => `Close ${read(tab.label)} tab`).attribute("tabindex", "-1")
                  .hidden(() => read(tabs).length < 2).className("ui-tab-close").render());
              }
              const panel = tab.content.render();
              panel.id = `${id}-panel`;
              panel.setAttribute("role", "tabpanel");
              panel.setAttribute("aria-labelledby", id);
              return { row, button, panel };
            });
            entry = { ...view, dispose };
            rendered.set(tab, entry);
            node.append(entry.panel);
          }
          if (bar.children[index] !== entry.row) bar.insertBefore(entry.row, bar.children[index] ?? null);
          entry.button.setAttribute("aria-selected", String(active === index));
          entry.button.tabIndex = active === index ? 0 : -1;
          entry.panel.hidden = active !== index;
        });
      });
    });
    bar.addEventListener("keydown", event => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches('[role="tab"]')) return;
      const list = read(tabs), index = selected.get();
      if (!list.length) return;
      switch (event.key) {
        case "ArrowLeft": activate((index + list.length - 1) % list.length); break;
        case "ArrowRight": activate((index + 1) % list.length); break;
        case "Home": activate(0); break;
        case "End": activate(list.length - 1); break;
        case "Delete": if (list.length > 1 && list[index]?.close) close(list[index]); else return; break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    });
    scope?.push(() => { for (const entry of rendered.values()) entry.dispose(); });
    return node;
  });
}

export type TableColumn<T> = { title: string; width?: string; alignment?: "leading" | "trailing"; content: (row: T) => View | string };
export const TableColumn = <T>(title: string, content: (row: T) => View | string, options: { width?: string; alignment?: "leading" | "trailing" } = {}): TableColumn<T> =>
  ({ title, content, ...options });

/** Table with single selection. Rows re-render when `rows` changes (ponytail: no keyed diffing; fine for folder-sized lists). */
export function Table<T>(rows: Value<T[]>, options: {
  id: (row: T) => string;
  columns: TableColumn<T>[];
  selection?: Binding<string | undefined>;
  onOpen?: (row: T) => void;
  row?: (view: View, row: T) => View;
  empty?: string;
  label?: Value<string>;
}): View {
  return new View(() => {
    const table = el("table", "ui-table");
    if (options.label !== undefined) bind(options.label, (l) => table.setAttribute("aria-label", l));
    const head = table.createTHead().insertRow();
    for (const column of options.columns) {
      const cell = el("th", "");
      cell.scope = "col";
      cell.textContent = column.title;
      if (column.width) cell.style.width = column.width;
      if (column.alignment === "trailing") cell.style.textAlign = "end";
      head.append(cell);
    }
    const body = table.createTBody();
    let dispose = () => {};
    bind(rows, (list) => {
      dispose();
      const [rendered, cleanup] = scoped(() => list.map((item) => {
        const id = options.id(item);
        let view = new View(() => {
          const tr = el("tr", "ui-table-row");
          tr.dataset.id = id;
          for (const column of options.columns) {
            const td = tr.insertCell();
            if (column.alignment === "trailing") td.style.textAlign = "end";
            const content = column.content(item);
            td.append(typeof content === "string" ? document.createTextNode(content) : content.render());
          }
          if (options.selection) {
            const selection = options.selection;
            tr.tabIndex = 0;
            tr.addEventListener("click", () => selection.set(id));
            tr.addEventListener("focus", () => { if (selection.get() !== id) selection.set(id); });
            tr.addEventListener("keydown", (event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              const next = (event.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling) as HTMLElement | null;
              if (!next?.dataset.id) return;
              event.preventDefault();
              next.focus();
            });
            bind(() => selection.get() === id, (active) => tr.setAttribute("aria-selected", String(active)));
          }
          if (options.onOpen) {
            const open = options.onOpen;
            tr.addEventListener("dblclick", () => open(item));
            tr.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); open(item); } });
          }
          return tr;
        });
        if (options.row) view = options.row(view, item);
        return view.render();
      }));
      dispose = cleanup;
      if (!rendered.length && options.empty) {
        const cell = body.ownerDocument.createElement("td");
        cell.colSpan = options.columns.length;
        cell.className = "ui-table-empty";
        cell.textContent = options.empty;
        const tr = el("tr", "");
        tr.append(cell);
        rendered.push(tr);
      }
      body.replaceChildren(...rendered);
    });
    scope?.push(() => dispose());
    const scroll = el("div", "ui-table-scroll");
    scroll.append(table);
    return scroll;
  });
}

// ---- Commands (the global menu bar) -------------------------------------------------------------

/** Show a shortcut using the same symbols as the global menu. Does not register the shortcut. */
export function KeyboardShortcutLabel(shortcut: Value<Shortcut>): View {
  return new View(() => {
    const label = el("kbd", "ui-keyboard-shortcut");
    effect(() => {
      const value = read(shortcut);
      label.textContent = formatShortcut(value);
      label.setAttribute("aria-label", describeShortcut(value));
    });
    return label;
  });
}

/** SwiftUI CommandMenu: Buttons (with .keyboardShortcut / .disabled) and Divider()s become menu items. */
export function CommandMenu(title: string, ...items: (View | null)[]): Menu {
  return {
    title,
    items: items.map((item): Command => {
      const meta = item?.command;
      if (!meta) return null;
      const disabled = meta.disabled;
      return {
        label: meta.label,
        action: meta.action,
        shortcut: meta.shortcut,
        danger: meta.danger,
        disabled: disabled === undefined ? undefined : () => untracked(() => read(disabled)),
      };
    }),
  };
}

// ---- Mounting --------------------------------------------------------------------------------

/** Render `view` into `host`. Call the returned dispose() when the window closes. */
export function mount(host: HTMLElement, view: View): { element: HTMLElement; dispose(): void } {
  const [element, dispose] = scoped(() => view.render());
  host.append(element);
  return { element, dispose() { dispose(); element.remove(); } };
}
