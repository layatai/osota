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
  style?: number;
  asset?: number;
  alt?: string;
};
export type HTMLSnapshot = { nodes: HTMLNode[]; styles?: [string, string][][]; partial: boolean; truncated?: boolean };

const blocks = new Set("article section main header footer nav aside figure figcaption div p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code strong em b i small span table caption thead tbody tfoot tr th td br hr".split(" "));
const inputTypes = new Set("text search email url tel number password date time checkbox radio submit button".split(" "));
const mirroredStyles = new Set(("display position top right bottom left z-index box-sizing width height min-width min-height max-width max-height " +
  "margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left " +
  "flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self align-content justify-content justify-items justify-self order gap row-gap column-gap " +
  "grid-template-columns grid-template-rows grid-column-start grid-column-end grid-row-start grid-row-end grid-auto-flow grid-auto-columns grid-auto-rows " +
  "float clear overflow-x overflow-y vertical-align white-space overflow-wrap word-break text-overflow " +
  "font-family font-size font-weight font-style line-height letter-spacing color text-align text-decoration-line text-transform direction " +
  "background-color border-top border-right border-bottom border-left border-radius border-collapse border-spacing box-shadow list-style-type " +
  "opacity object-fit object-position aspect-ratio").split(" "));
const shadowStyles = `.document { display: flow-root; position: relative; min-height: 100%; }
  form { margin: 0; } a[role="button"] { cursor: pointer; }
  input, textarea, select, button { font: inherit; }
  :focus-visible { outline: 2px solid #387464; outline-offset: 2px; }`;

export function safeHTMLStyle(property: string, value: string): boolean {
  return mirroredStyles.has(property) && typeof value === "string" && value.length <= 240 &&
    !/[;{}<>\\]/.test(value) && !/(url|image-set|expression|attr|var)\s*\(/i.test(value);
}

export function renderBrowserHTML(host: HTMLElement, snapshot: HTMLSnapshot, send: (action: HTMLAction) => void, restoreFocus: boolean,
  image: (element: HTMLImageElement, id: number) => void) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const active = restoreFocus ? shadow.activeElement : null;
  const id = Number(active?.getAttribute("data-html-control"));
  const editing = active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement && !["checkbox", "radio", "button"].includes(active.type)) ? active : undefined;
  const value = editing?.value;
  const start = editing?.selectionStart;
  const end = editing?.selectionEnd;
  const controls = new Map<number, HTMLElement>();
  const scroll = host.scrollTop;
  const fragment = document.createElement("div");
  fragment.className = "document";
  let remaining = 8000;

  function append(parent: Node, item: HTMLNode, level: number) {
    if (remaining-- <= 0 || level > 64) return;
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
    if (tag === "a") {
      const link = document.createElement("a");
      link.setAttribute("role", "button");
      link.tabIndex = hasControl ? 0 : -1;
      link.addEventListener("click", () => action("click"));
      link.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          action("click");
        }
      });
      node = link;
    } else if (tag === "button") {
      const button = document.createElement("button");
      button.type = "button";
      button.disabled = !!item.disabled || !hasControl;
      button.addEventListener("click", () => action("click"));
      node = button;
    } else if (tag === "img") {
      const img = document.createElement("img");
      img.alt = item.alt ?? "";
      img.draggable = false;
      if (item.asset && Number.isSafeInteger(item.asset) && item.asset > 0) image(img, item.asset);
      node = img;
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
    if (item.style !== undefined) {
      for (const [property, value] of snapshot.styles?.[item.style] ?? []) {
        if (safeHTMLStyle(property, value)) node.style.setProperty(property, value);
      }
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
  const stylesheet = document.createElement("style");
  stylesheet.textContent = shadowStyles;
  shadow.replaceChildren(stylesheet, fragment);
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
