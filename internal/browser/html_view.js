(() => {
  const elements = new WeakMap();
  const imageIDs = new Map();
  let active = new Map();
  let images = new Map();
  let nextID = 1;
  let dirty = true;
  const changed = () => { dirty = true; };
  const observer = new MutationObserver(changed);
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  document.addEventListener("load", changed, true);
  window.addEventListener("resize", changed);
  const blocks = new Set("article section main header footer nav aside figure figcaption div p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code strong em b i small span table caption thead tbody tfoot tr th td br hr".split(" "));
  const excluded = new Set("script style template noscript iframe frame object embed canvas audio video dialog datalist".split(" "));
  const inputs = new Set("text search email url tel number password date time checkbox radio submit button".split(" "));
  const properties = ("display position top right bottom left z-index box-sizing width height min-width min-height max-width max-height " +
    "margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left " +
    "flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self align-content justify-content justify-items justify-self order gap row-gap column-gap " +
    "grid-template-columns grid-template-rows grid-column-start grid-column-end grid-row-start grid-row-end grid-auto-flow grid-auto-columns grid-auto-rows " +
    "float clear overflow-x overflow-y vertical-align white-space overflow-wrap word-break text-overflow " +
    "font-family font-size font-weight font-style line-height letter-spacing color text-align text-decoration-line text-transform direction " +
    "background-color border-top border-right border-bottom border-left border-radius border-collapse border-spacing box-shadow list-style-type " +
    "opacity object-fit object-position aspect-ratio").split(" ");
  const inline = new Set(["inline", "contents"]);

  function snapshot() {
    if (!dirty) return null;
    dirty = false;
    let partial = false;
    let truncated = false;
    let remaining = 3800;
    let visits = 12000;
    const visible = new Map();
    const resources = new Map();
    const styles = [];
    const styleIDs = new Map();
    function styleID(style, name) {
      const pairs = [];
      for (const property of properties) {
        if (inline.has(style.display) && ["width", "height", "min-width", "min-height", "max-width", "max-height"].includes(property)) continue;
        if (name === "body" && ["width", "height", "min-height", "overflow-x", "overflow-y"].includes(property)) continue;
        let value = style.getPropertyValue(property);
        if (property === "position" && value === "fixed") value = "absolute";
        if (value && value.length <= 240 && !/[;{}<>]/.test(value) && !/(url|image-set|expression|attr|var)\s*\(/i.test(value)) {
          pairs.push([property, value]);
        }
      }
      const key = JSON.stringify(pairs);
      if (!styleIDs.has(key)) {
        styleIDs.set(key, styles.length);
        styles.push(pairs);
      }
      return styleIDs.get(key);
    }
    function visit(node, level) {
      if (visits-- <= 0 || level > 64) { truncated = true; return []; }
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data.trim() && remaining-- <= 0) { truncated = true; return []; }
        return [{ text: node.data.slice(0, 4000) }];
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return [];
      if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") { partial = true; return []; }
      const name = node.localName;
      if (node.hidden || node.getAttribute("aria-hidden") === "true") return [];
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return [];
      if (excluded.has(name)) {
        if (["iframe", "frame", "canvas", "audio", "video", "object", "embed"].includes(name)) partial = true;
        return [];
      }
      if (name === "input" && node.type === "hidden") return [];
      if ((name === "input" && !inputs.has(node.type)) || (name === "select" && node.multiple)) {
        partial = true;
        return [];
      }
      if (remaining-- <= 0) { truncated = true; return []; }
      if (name === "img") {
        const source = node.currentSrc;
        const item = { tag: "img", alt: node.alt.slice(0, 240), style: styleID(style, name) };
        if (node.complete && node.naturalWidth && /^https?:\/\//i.test(source) && source.length <= 4096) {
          if (!imageIDs.has(source) && imageIDs.size < 1000) imageIDs.set(source, imageIDs.size + 1);
          if (imageIDs.has(source)) {
            item.asset = imageIDs.get(source);
            resources.set(item.asset, source);
          }
        }
        return [item];
      }

      const control = ["a", "button", "input", "textarea", "select", "form", "label"].includes(name);
      const childNodes = [];
      for (const child of node.childNodes) {
        if (truncated) break;
        childNodes.push(...visit(child, level + 1));
      }
      const tag = control || name === "option" || blocks.has(name) ? name : inline.has(style.display) ? "span" : "div";
      const item = { tag, children: childNodes, style: styleID(style, name) };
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
    active = visible;
    images = resources;
    return { nodes, styles, partial, truncated };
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

  globalThis.osotaHTMLView = {
    snapshot, action,
    image: (id) => images.get(id) ?? null,
    scroll: (top) => { window.scrollTo(0, top); dirty = true; },
    close: () => {
      observer.disconnect();
      document.removeEventListener("load", changed, true);
      window.removeEventListener("resize", changed);
      active.clear();
      images.clear();
    },
  };
})()
