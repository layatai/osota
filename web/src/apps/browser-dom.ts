import type { ReadStreamBytes } from "../stream-bytes";

const maxPacket = 8 * 1024 * 1024;
const svgNS = "http://www.w3.org/2000/svg";
const blocked = new Set(["animate", "animatemotion", "animatetransform", "base", "embed", "frame", "frameset", "iframe",
  "meta", "noscript", "object", "script", "set", "template", "title"]);
const blockedAttributes = new Set(["action", "autofocus", "background", "data", "download", "formaction", "href", "ping",
  "poster", "src", "srcdoc", "srcset", "target", "xlink:href"]);
const imageData = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,/i;

type NodeRecord = {
  id: number;
  text?: string;
  tag?: string;
  svg?: boolean;
  attrs?: Record<string, string>;
  asset?: string;
  children?: number[];
  state?: (string | boolean | number)[];
  scroll?: [number, number];
};
type DOMPacket = {
  update?: { root?: number; nodes: NodeRecord[]; view: [number, number, number, number]; focus: [number, number | null, number | null] };
  assets?: Record<string, string>;
};

export async function readDOMPacket(read: ReadStreamBytes, sequence: number): Promise<DOMPacket | undefined> {
  const header = await read(12);
  if (!header) return undefined;
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const size = fields.getUint32(0);
  const decodedSize = fields.getUint32(8);
  if (!size || size > maxPacket || decodedSize > maxPacket || fields.getUint32(4) !== sequence) {
    throw new Error("Invalid DOM packet");
  }
  const payload = await read(size);
  if (!payload) throw new Error("Incomplete DOM packet");
  let decoded = payload;
  if (decodedSize) {
    decoded = new Uint8Array(decodedSize);
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) { controller.enqueue(payload.slice()); controller.close(); },
    });
    const output = input.pipeThrough(new DecompressionStream("gzip")).getReader();
    let offset = 0;
    try {
      for (;;) {
        const { value, done } = await output.read();
        if (done) break;
        if (offset + value.byteLength > decodedSize) throw new Error("DOM packet expands past its declared size");
        decoded.set(value, offset);
        offset += value.byteLength;
      }
      if (offset !== decodedSize) throw new Error("Incomplete compressed DOM packet");
    } finally {
      await output.cancel().catch(() => {});
      output.releaseLock();
    }
  }
  return JSON.parse(new TextDecoder().decode(decoded)) as DOMPacket;
}

export function browserDOM(callbacks: {
  accepts(version: number): boolean;
  draw(width: number, height: number): void;
  failed(version: number, generation: number): void;
  ownsFocus(): boolean;
  key(event: KeyboardEvent): void;
}) {
  const frame = document.createElement("iframe");
  frame.className = "browser-dom";
  frame.title = "Interactive website";
  frame.tabIndex = -1;
  frame.sandbox.add("allow-same-origin");
  frame.referrerPolicy = "no-referrer";
  frame.hidden = true;
  const loaded = new Promise<Document>((resolve) => {
    frame.addEventListener("load", () => {
      const document = frame.contentDocument!;
      document.addEventListener("keydown", callbacks.key, true);
      document.addEventListener("keyup", callbacks.key, true);
      resolve(document);
    }, { once: true });
  });
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1"><!--osota--></head><body></body></html>`;

  const nodes = new Map<number, Node>();
  const ids = new WeakMap<Node, number>();
  const assets = new Map<string, string>();
  const assetUsers = new Map<string, Set<Element>>();
  const elementAssets = new WeakMap<Element, string>();
  const scrolled = new WeakSet<Node>();
  let generation = 0;
  let attached: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let pageScroll: [number, number] | undefined;

  function applyAsset(element: Element, asset?: string) {
    const content = asset ? assets.get(asset) ?? asset : "";
    if (element.localName === "style") {
      const css = asset ? assets.get(asset) ?? "" : "";
      if (element.textContent !== css) element.textContent = css;
    } else if (imageData.test(content)) {
      if (element.getAttribute("src") !== content) element.setAttribute("src", content);
    } else element.removeAttribute("src");
  }

  function trackAsset(element: Element, asset?: string) {
    const previous = elementAssets.get(element);
    if (previous === asset) return;
    if (previous) {
      const users = assetUsers.get(previous);
      users?.delete(element);
      if (users?.size === 0) assetUsers.delete(previous);
      elementAssets.delete(element);
    }
    if (!asset || assets.has(asset) || imageData.test(asset)) return;
    let users = assetUsers.get(asset);
    if (!users) assetUsers.set(asset, users = new Set());
    users.add(element);
    elementAssets.set(element, asset);
  }

  function forget(root: Node) {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      const id = ids.get(node);
      if (id !== undefined) nodes.delete(id);
      if (node.nodeType === Node.ELEMENT_NODE) trackAsset(node as Element);
      for (const child of node.childNodes) pending.push(child);
    }
  }

  function apply(document: Document, packet: DOMPacket) {
    const { update } = packet;
    for (const [url, content] of Object.entries(packet.assets ?? {})) {
      assets.set(url, content);
      for (const element of assetUsers.get(url) ?? []) {
        applyAsset(element, url);
        elementAssets.delete(element);
      }
      assetUsers.delete(url);
    }
    if (!update) return;
    if (update.root !== undefined) {
      nodes.clear();
      assetUsers.clear();
      pageScroll = undefined;
      document.body.replaceChildren();
      const anchor = Array.from(document.head.childNodes).find(node => node.nodeType === Node.COMMENT_NODE)!;
      while (anchor.nextSibling) anchor.nextSibling.remove();
      const root = update.nodes.find(node => node.id === update.root);
      if (root?.tag !== "html") throw new Error("Missing DOM root");
      nodes.set(root.id, document.documentElement);
      for (const child of update.nodes) {
        if (!root.children?.includes(child.id)) continue;
        if (child.tag === "head") nodes.set(child.id, document.head);
        if (child.tag === "body") nodes.set(child.id, document.body);
      }
    }

    for (const entry of update.nodes) {
      let node = nodes.get(entry.id);
      if (!node) {
        const tag = entry.tag?.toLowerCase();
        if (!tag) node = document.createTextNode("");
        else if (!/^[a-z][\w.-]*$/i.test(tag) || blocked.has(tag) || ["html", "head", "body"].includes(tag)) {
          node = document.createComment("");
        } else if (entry.svg) node = document.createElementNS(svgNS, entry.tag!);
        else node = document.createElement(tag === "link" ? "style" : tag);
        nodes.set(entry.id, node);
        ids.set(node, entry.id);
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue !== entry.text) node.nodeValue = entry.text ?? "";
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const element = node as Element;
      const attrs = entry.attrs ?? {};
      const icon = entry.svg && element.localName === "use" ? attrs.href ?? attrs["xlink:href"] : undefined;
      const iconHref = icon && /^#[\w.-]+$/.test(icon) ? icon : undefined;
      for (const { name } of Array.from(element.attributes)) {
        if (name === "href" ? !iconHref : !Object.hasOwn(attrs, name) && (entry.tag !== "img" || name !== "src")) {
          element.removeAttribute(name);
        }
      }
      for (const [name, value] of Object.entries(attrs)) {
        if (!/^[a-z_][\w.:-]*$/i.test(name) || /^on/i.test(name) || blockedAttributes.has(name.toLowerCase())) continue;
        if (element.getAttribute(name) !== value) element.setAttribute(name, value);
      }
      if (iconHref && element.getAttribute("href") !== iconHref) element.setAttribute("href", iconHref);
      if (entry.tag === "link" || entry.tag === "img") {
        trackAsset(element, entry.asset);
        applyAsset(element, entry.asset);
      }
    }

    const removed: Node[] = [];
    for (const entry of update.nodes) {
      const node = nodes.get(entry.id)!;
      if (entry.children && node.nodeType === Node.ELEMENT_NODE && node !== document.documentElement && entry.tag !== "link") {
        let next = node === document.head ? Array.from(node.childNodes).find(child => child.nodeType === Node.COMMENT_NODE)?.nextSibling ?? null : node.firstChild;
        for (const id of entry.children) {
          const child = nodes.get(id);
          if (!child) throw new Error("Missing DOM node");
          if (next === child) next = child.nextSibling;
          else node.insertBefore(child, next);
        }
        while (next) {
          const child = next;
          next = child.nextSibling;
          node.removeChild(child);
          removed.push(child);
        }
      }
    }
    for (const child of removed) if (!child.isConnected) forget(child);
    if (nodes.size > 24000) throw new Error("DOM node limit exceeded");

    for (const entry of update.nodes) {
      const node = nodes.get(entry.id) as HTMLElement | undefined;
      if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
      const state = entry.state;
      if (state && (entry.tag === "input" || entry.tag === "textarea")) {
        const control = node as HTMLInputElement;
        if (control.value !== state[0]) control.value = String(state[0]);
        if (entry.tag === "input") control.checked = Boolean(state[1]);
      } else if (state && entry.tag === "select") {
        const selected = new Set(state);
        for (const option of (node as HTMLSelectElement).options) option.selected = selected.has(option.index);
      } else if (state && entry.tag === "option") {
        (node as HTMLOptionElement).selected = Boolean(state[0]);
      }
      if (entry.scroll || scrolled.has(node)) {
        node.scrollTo({ left: entry.scroll?.[0] ?? 0, top: entry.scroll?.[1] ?? 0, behavior: "instant" });
        if (entry.scroll) scrolled.add(node);
        else scrolled.delete(node);
      }
    }
    const [width, height, x, y] = update.view;
    callbacks.draw(width, height);
    if (!pageScroll || pageScroll[0] !== x || pageScroll[1] !== y) {
      document.defaultView?.scrollTo({ left: x, top: y, behavior: "instant" });
      pageScroll = [x, y];
    }
    const [focused, start, end] = update.focus;
    const control = nodes.get(focused) as HTMLInputElement | undefined;
    if (control?.focus && callbacks.ownsFocus()) {
      if (document.activeElement !== control) control.focus({ preventScroll: true });
      if (start !== null && end !== null && control.selectionStart !== null) control.setSelectionRange(start, end);
    }
  }

  return {
    frame,
    clear() {
      frame.hidden = true;
      const previous = attached;
      attached = undefined;
      generation = 0;
      void previous?.cancel().catch(() => {});
      nodes.clear();
      assets.clear();
      assetUsers.clear();
      const document = frame.contentDocument;
      document?.body?.replaceChildren();
    },
    async receive(read: ReadStreamBytes, reader: ReadableStreamDefaultReader<Uint8Array>) {
      const header = await read(8);
      if (!header) return;
      const metadata = new DataView(header.buffer, header.byteOffset, header.byteLength);
      const version = metadata.getUint32(0);
      const incoming = metadata.getUint32(4);
      if (!callbacks.accepts(version) || incoming <= generation) return;
      const before = attached;
      attached = reader;
      generation = incoming;
      void before?.cancel().catch(() => {});
      const current = () => attached === reader && callbacks.accepts(version);
      try {
        const document = await loaded;
        for (let sequence = 1; current(); sequence++) {
          const packet = await readDOMPacket(read, sequence);
          if (!packet || !current()) break;
          if (sequence === 1) {
            if (!packet.update?.root) throw new Error("Missing DOM snapshot");
            assets.clear();
            assetUsers.clear();
          }
          apply(document, packet);
        }
      } catch {
        // A fresh stream starts with a snapshot after a missing or invalid batch.
      } finally {
        if (current()) {
          attached = undefined;
          callbacks.failed(version, incoming);
        }
      }
    },
  };
}
