(() => {
  const data = document.currentScript.dataset;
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
})();
