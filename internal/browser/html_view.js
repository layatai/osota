(() => {
  const elements = new WeakMap();
  let active = new Map();
  let nextID = 1;
  let dirty = true;
  const observer = new MutationObserver(() => { dirty = true; });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const blocks = new Set("article section main header footer div p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code strong em b i small span table caption thead tbody tfoot tr th td br hr".split(" "));
  const excluded = new Set("script style template noscript iframe frame object embed canvas audio video dialog datalist".split(" "));
  const media = new Set(["img", "iframe", "canvas", "audio", "video", "object", "embed"]);
  const inputs = new Set("text search email url tel number password date time checkbox radio submit button".split(" "));

  function snapshot() {
    if (!dirty) return null;
    dirty = false;
    let partial = false;
    let fallback = "";
    let remaining = 1800;
    const visible = new Map();
    function visit(node, level) {
      if (remaining-- <= 0 || level > 48) { fallback = "complexity"; return []; }
      if (node.nodeType === Node.TEXT_NODE) return [{ text: node.data.slice(0, 2000) }];
      if (node.nodeType !== Node.ELEMENT_NODE) return [];
      if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") { partial = true; return []; }
      const name = node.localName;
      if (node.hidden || node.getAttribute("aria-hidden") === "true") return [];
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return [];
      if (media.has(name)) {
        const bounds = node.getBoundingClientRect();
        if (bounds.width >= 240 && bounds.height >= 120) {
          fallback = "media";
          return [];
        }
      }
      if (excluded.has(name)) {
        if (media.has(name)) partial = true;
        return [];
      }
      if (name === "img") return node.alt ? [{ text: "[" + node.alt.slice(0, 240) + "]" }] : [];
      if (name === "input" && node.type === "hidden") return [];
      if ((name === "input" && !inputs.has(node.type)) || (name === "select" && node.multiple)) {
        partial = true;
        return [];
      }

      const control = ["a", "button", "input", "textarea", "select", "form", "label"].includes(name);
      const childNodes = [];
      for (const child of node.childNodes) {
        if (fallback) break;
        childNodes.push(...visit(child, level + 1));
      }
      if (!control && name !== "option" && !blocks.has(name)) return childNodes;
      const item = { tag: name, children: childNodes };
      if (control) {
        if (!elements.has(node)) elements.set(node, nextID++);
        item.id = elements.get(node);
        visible.set(item.id, node);
        item.disabled = node.matches(":disabled");
        item.label = (node.getAttribute("aria-label") || node.labels?.[0]?.textContent || node.getAttribute("placeholder") || "").trim().slice(0, 160);
      }
      if (name === "input") {
        item.kind = node.type;
        item.checked = node.checked;
      }
      if (["input", "textarea", "select", "option"].includes(name)) {
        if (node.type !== "password") item.value = node.value.slice(0, 2000);
        item.readOnly = !!node.readOnly;
      }
      return [item];
    }
    const nodes = document.body ? visit(document.body, 0) : [];
    if (fallback) {
      active.clear();
      return { nodes: [], partial: true, fallback };
    }
    active = visible;
    return { nodes, partial };
  }

  function action({ id, kind, value }) {
    const node = active.get(id);
    if (!node || !node.isConnected || node.matches(":disabled") || node.closest("[hidden]") ||
        (node.localName !== "form" && node.getClientRects().length === 0)) return;
    dirty = true;
    if (kind === "submit" && node instanceof HTMLFormElement) {
      HTMLFormElement.prototype.requestSubmit.call(node);
    } else if (kind === "click" && ["a", "button", "label"].includes(node.localName)) {
      HTMLElement.prototype.click.call(node);
    } else if (kind === "click" && node instanceof HTMLInputElement && ["checkbox", "radio", "submit", "button"].includes(node.type)) {
      HTMLElement.prototype.click.call(node);
    } else if (kind === "value" && typeof value === "string" && value.length <= 2000 && !node.readOnly) {
      let prototype;
      if (node instanceof HTMLInputElement && inputs.has(node.type) && !["checkbox", "radio", "submit", "button"].includes(node.type)) prototype = HTMLInputElement.prototype;
      if (node instanceof HTMLTextAreaElement) prototype = HTMLTextAreaElement.prototype;
      if (node instanceof HTMLSelectElement && !node.multiple) prototype = HTMLSelectElement.prototype;
      if (!prototype) return;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(node, value);
      node.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  globalThis.osotaHTMLView = { snapshot, action, close: () => { observer.disconnect(); active.clear(); } };
})()
