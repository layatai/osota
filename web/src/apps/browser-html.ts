export type HTMLAction = { id: number; kind: "click" | "submit" | "value"; value?: string };
type HTMLNode = {
  tag?: string;
  text?: string;
  children?: HTMLNode[];
  id?: number;
  label?: string;
  kind?: string;
  value?: string;
  disabled?: boolean;
  checked?: boolean;
  readOnly?: boolean;
};
export type HTMLSnapshot = { nodes: HTMLNode[]; partial: boolean; fallback?: "media" | "complexity" };

export function htmlFallbackMessage(snapshot: HTMLSnapshot): string | undefined {
  if (snapshot.fallback === "media") return "Showing the full page in Interactive because it contains media.";
  if (snapshot.fallback === "complexity") return "Showing the full page in Interactive because it is too complex for HTML mode.";
}

const blocks = new Set("article section main header footer div p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code strong em b i small span table caption thead tbody tfoot tr th td br hr".split(" "));
const inputTypes = new Set("text search email url tel number password date time checkbox radio submit button".split(" "));

export function renderBrowserHTML(host: HTMLElement, snapshot: HTMLSnapshot, send: (action: HTMLAction) => void, restoreFocus: boolean) {
  const active = restoreFocus && host.contains(document.activeElement) ? document.activeElement : null;
  const id = Number(active?.getAttribute("data-html-control"));
  const editing = active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement && !["checkbox", "radio", "button"].includes(active.type)) ? active : undefined;
  const value = editing?.value;
  const start = editing?.selectionStart;
  const end = editing?.selectionEnd;
  const controls = new Map<number, HTMLElement>();
  const scroll = host.scrollTop;
  const fragment = document.createDocumentFragment();
  let remaining = 1800;

  function append(parent: Node, item: HTMLNode, level: number) {
    if (remaining-- <= 0 || level > 48) return;
    if (typeof item.text === "string") {
      parent.appendChild(document.createTextNode(item.text));
      return;
    }
    const tag = item.tag ?? "";
    const id = item.id;
    const hasControl = id !== undefined && Number.isSafeInteger(id) && id > 0;
    const action = (kind: HTMLAction["kind"], value?: string) => {
      if (hasControl) send({ id, kind, value });
    };
    let node: HTMLElement;
    if (tag === "a" || tag === "button") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = tag === "a" ? "browser-html-link" : "browser-html-button";
      button.disabled = !!item.disabled || !hasControl;
      button.addEventListener("click", () => action("click"));
      node = button;
    } else if (tag === "input" && item.kind && inputTypes.has(item.kind)) {
      const input = document.createElement("input");
      input.type = item.kind === "submit" ? "button" : item.kind;
      input.maxLength = 2000;
      input.value = input.type === "password" ? "" : item.value ?? "";
      input.checked = !!item.checked;
      input.disabled = !!item.disabled || !hasControl;
      input.readOnly = !!item.readOnly;
      if (["checkbox", "radio", "button"].includes(input.type)) input.addEventListener("click", () => action("click"));
      else input.addEventListener("input", () => action("value", input.value));
      node = input;
    } else if (tag === "textarea") {
      const input = document.createElement("textarea");
      input.maxLength = 2000;
      input.value = item.value ?? "";
      input.disabled = !!item.disabled || !hasControl;
      input.readOnly = !!item.readOnly;
      input.addEventListener("input", () => action("value", input.value));
      node = input;
    } else if (tag === "select") {
      const select = document.createElement("select");
      select.disabled = !!item.disabled || !hasControl;
      select.addEventListener("change", () => action("value", select.value));
      node = select;
    } else if (tag === "option") {
      const option = document.createElement("option");
      option.value = item.value ?? "";
      node = option;
    } else if (tag === "form") {
      const form = document.createElement("form");
      form.addEventListener("submit", (event) => { event.preventDefault(); action("submit"); });
      form.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement &&
            !["checkbox", "radio", "button"].includes(event.target.type)) {
          event.preventDefault();
          action("submit");
        }
      });
      node = form;
    } else if (tag === "label") {
      node = document.createElement("span");
      node.addEventListener("click", (event) => {
        if (event.target instanceof Element && !event.target.closest("button, input, textarea, select")) action("click");
      });
    } else if (blocks.has(tag)) {
      node = document.createElement(tag);
    } else {
      return;
    }
    if (hasControl) {
      node.dataset.htmlControl = String(id);
      controls.set(id, node);
    }
    if (item.label && ["input", "textarea", "select", "button", "a"].includes(tag)) node.setAttribute("aria-label", item.label);
    for (const child of item.children ?? []) {
      if (remaining <= 0) break;
      append(node, child, level + 1);
    }
    if (node instanceof HTMLSelectElement) node.value = item.value ?? "";
    parent.appendChild(node);
  }

  for (const item of snapshot.nodes) {
    if (remaining <= 0) break;
    append(fragment, item, 0);
  }
  host.replaceChildren(fragment);
  const replacement = controls.get(id);
  if (replacement) {
    if (value !== undefined && ((replacement instanceof HTMLInputElement && editing instanceof HTMLInputElement && replacement.type === editing.type) ||
        (replacement instanceof HTMLTextAreaElement && editing instanceof HTMLTextAreaElement))) {
      replacement.value = value;
      if (start != null && end != null) replacement.setSelectionRange(start, end);
    }
    replacement.focus({ preventScroll: true });
  }
  host.scrollTop = restoreFocus ? scroll : 0;
}
