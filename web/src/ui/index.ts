// Osota UI: a SwiftUI-style view layer for the browser desktop. See docs/swiftui-sdk.md.
// Views are descriptions; mount() turns them into DOM once, and State changes update only
// the bound attributes (no virtual DOM, no re-render of the tree).
import "./ui.css";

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

export class View {
  #modifiers: Modifier[] = [];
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
  help(text: string): this { return this.modifier((e) => { e.title = text; return e; }); }
  accessibilityLabel(label: Value<string>): this { return this.modifier((e) => { bind(label, (l) => e.setAttribute("aria-label", l)); return e; }); }
  /** `.updatesFrequently` announces changes politely, like SwiftUI's trait of the same name. */
  accessibilityAddTraits(trait: "updatesFrequently" | "isHeader"): this {
    return this.modifier((e) => {
      if (trait === "isHeader") e.setAttribute("role", "heading");
      else { e.setAttribute("role", "status"); e.setAttribute("aria-live", "polite"); }
      return e;
    });
  }
  focusable(): this { return this.modifier((e) => { e.tabIndex = 0; return e; }); }
  onTapGesture(action: () => void): this { return this.modifier((e) => { e.addEventListener("click", action); return e; }); }
  /** Return "handled" to stop the key, as in SwiftUI's onKeyPress. */
  onKeyPress(handler: (press: KeyPress) => "handled" | "ignored"): this {
    return this.modifier((e) => {
      e.addEventListener("keydown", (event) => {
        if (handler({ key: event.key, event }) === "handled") { event.preventDefault(); event.stopPropagation(); }
      });
      return e;
    });
  }
  /** Escape hatch for app stylesheets during migration. */
  className(names: string): this { return this.modifier((e) => { e.classList.add(...names.split(" ")); return e; }); }
}

// ---- Built-in views --------------------------------------------------------------------------

type Child = View | string | false | null | undefined;
const toView = (child: View | string) => (typeof child === "string" ? Text(child) : child);
const children = (list: Child[]) => list.filter((c): c is View | string => Boolean(c)).map(toView);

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

export function Button(label: Value<string> | View, action: () => void): View {
  return new View(() => {
    const node = el("button", "ui-button ui-button--automatic");
    node.type = "button";
    if (label instanceof View) node.append(label.render());
    else bind(label, (text) => { node.textContent = text; });
    node.addEventListener("click", action);
    return node;
  });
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

// ---- Mounting --------------------------------------------------------------------------------

/** Render `view` into `host`. Call the returned dispose() when the window closes. */
export function mount(host: HTMLElement, view: View): { element: HTMLElement; dispose(): void } {
  const [element, dispose] = scoped(() => view.render());
  host.append(element);
  return { element, dispose() { dispose(); element.remove(); } };
}
