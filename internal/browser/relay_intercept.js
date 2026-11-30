(() => {
  const data = document.currentScript.dataset;
  if (data.navigation) {
    const handoff = () => parent.postMessage({ type: "osota-html-handoff", ticket: data.navigation }, data.parent);
    const button = document.querySelector("button");
    if (button) button.addEventListener("click", handoff);
    else handoff();
    return;
  }
  const upstream = new URL(data.upstream).origin;
  const routes = new Map(Object.entries(JSON.parse(data.dependencies || "{}") || {})
    .map(([origin, relayOrigin]) => [new URL(origin).origin, relayOrigin]));
  routes.set(upstream, location.origin);

  function relay(input, websocket = false) {
    try {
      const url = new URL(input, document.baseURI);
      if (url.username || url.password) return input;
      const origin = websocket ? url.origin.replace(/^ws(s?):/, "http$1:") : url.origin;
      const target = routes.get(origin);
      if (target) {
        const relayOrigin = websocket ? target.replace(/^https:/, "wss:") : target;
        return relayOrigin + url.pathname + url.search + url.hash;
      }
    } catch {
      // The native API handles invalid inputs.
    }
    return input;
  }

  if (window.parent !== window) {
    const reportLocation = () => parent.postMessage({ type: "osota-html-location", url: location.href }, data.parent);
    reportLocation();
    addEventListener("hashchange", reportLocation);
    addEventListener("click", event => {
      if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.altKey ||
          event.ctrlKey || event.metaKey || event.shiftKey) return;
      const link = event.composedPath().find(node => node instanceof HTMLAnchorElement && node.hasAttribute("href"));
      if (!link || link.hasAttribute("download") || !URL.canParse(link.href)) return;
      const url = new URL(link.href);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
      const target = link.target || document.querySelector("base[target]")?.target;
      if (url.origin === location.origin && (!target || target.toLowerCase() === "_self")) return;
      event.preventDefault();
      if (url.origin === location.origin || url.origin === upstream) {
        location.assign(relay(url.href));
      } else {
        parent.postMessage({ type: "osota-html-link", url: url.href }, data.parent);
      }
    });
  }

  const fetch = window.fetch;
  window.fetch = function(input, init) {
    if (input instanceof Request) {
      const mapped = relay(input.url);
      if (mapped !== input.url) input = new Request(mapped, input);
    } else {
      input = relay(input);
    }
    return fetch.call(this, input, init);
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...options) {
    return open.call(this, method, relay(url), ...options);
  };
  window.WebSocket = class extends window.WebSocket {
    constructor(url, ...protocols) { super(relay(url, true), ...protocols); }
  };
  window.EventSource = class extends window.EventSource {
    constructor(url, options) { super(relay(url), options); }
  };
  const sendBeacon = navigator.sendBeacon;
  navigator.sendBeacon = function(url, body) {
    return sendBeacon.call(this, relay(url), body);
  };

  const assetAttributes = [
    [HTMLImageElement, ["src", "srcset"]],
    [HTMLScriptElement, ["src"]],
    [HTMLLinkElement, ["href"]],
    [HTMLMediaElement, ["src"]],
    [HTMLVideoElement, ["poster"]],
    [HTMLSourceElement, ["src", "srcset"]],
    [HTMLTrackElement, ["src"]],
  ];
  function assetURL(name, value) {
    if (name !== "srcset") return relay(value);
    const list = String(value);
    return /data:/i.test(list) ? list : list.replace(/(^|,\s*)((?:https?:)?\/\/[^\s,]+)/g,
      (_, prefix, url) => prefix + relay(url));
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    const attribute = String(name).toLowerCase();
    if (assetAttributes.some(([element, names]) => names.includes(attribute) && this instanceof element)) {
      value = assetURL(attribute, value);
    }
    return setAttribute.call(this, name, value);
  };
  for (const [element, attributes] of assetAttributes) {
    for (const name of attributes) {
      const property = Object.getOwnPropertyDescriptor(element.prototype, name);
      Object.defineProperty(element.prototype, name, {
        ...property,
        set(value) { property.set.call(this, assetURL(name, value)); },
      });
    }
  }
})();
