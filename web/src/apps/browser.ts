import { element, json, previewTransportOptions, request, type AppInstance } from "../shared";
import { Button, HStack, mount as mountView, state, Text, TextField, VStack } from "../ui";

type Route = { address: string; url: string };
type RenderMessage =
  | { type: "ready" }
  | { type: "error" | "location"; text: string }
  | { type: "frame"; data: string; width: number; height: number };

export function mount(host: HTMLElement): AppInstance {
  const app = element("div", "os-surface browser-app");
  const viewport = element("div", "browser-viewport");
  const iframe = element("iframe");
  iframe.title = "Website";
  iframe.sandbox.add("allow-same-origin", "allow-scripts", "allow-forms");
  iframe.referrerPolicy = "no-referrer";
  iframe.hidden = true;
  const image = element("img", "browser-frame");
  image.alt = "Browser page rendered on Dellom";
  image.draggable = false;
  image.tabIndex = 0;
  image.hidden = true;
  viewport.append(iframe, image);
  const address = state("");
  const status = state("Enter a site or a server address such as localhost:3000.");
  const activeRoute = state<Route | undefined>(undefined);
  const rendering = state(false);
  const history: string[] = [];
  const index = state(-1);
  const length = state(0);
  let disposed = false;
  let navigation: AbortController | undefined;
  let renderConnection: WebTransport | undefined;
  let renderAttempt = 0;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let pendingAddress = "";
  let frameWidth = 0;
  let frameHeight = 0;
  let resizeTimer = 0;
  let pointerFrame = 0;
  let addressField: HTMLElement | undefined;
  const encoder = new TextEncoder();

  function send(command: object) {
    if (!writer || writer.desiredSize === null) return;
    void writer.write(encoder.encode(JSON.stringify(command) + "\n")).catch(() => renderConnection?.close());
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = viewport;
    if (width && height) send({ type: "resize", width, height });
  }

  const observer = new ResizeObserver(() => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 120);
  });
  observer.observe(viewport);

  function stopRenderer() {
    renderAttempt++;
    rendering.value = false;
    writer = undefined;
    renderConnection?.close();
    renderConnection = undefined;
    image.hidden = true;
    image.removeAttribute("src");
    frameWidth = 0;
    frameHeight = 0;
  }

  async function navigate(value: string, addToHistory = true) {
    if (!value.trim()) return;
    if (rendering.value) {
      pendingAddress = value;
      send({ type: "navigate", address: value });
      if (addToHistory) remember(value);
      return;
    }
    navigation?.abort();
    const current = new AbortController();
    navigation = current;
    status.value = "Opening through the server…";
    try {
      const route = await request<Route>("/api/browser/open", { ...json("POST", { address: value }), signal: current.signal });
      if (current.signal.aborted) return;
      activeRoute.value = route;
      address.value = route.address;
      iframe.hidden = false;
      iframe.src = route.url;
      if (addToHistory) remember(route.address);
      status.value = "If the website blocks embedding, open it in Chrome or render it on Dellom.";
    } catch (error) {
      if (!current.signal.aborted) status.value = error instanceof Error ? error.message : "Could not open the website.";
    }
  }

  function remember(value: string) {
    if (history[index.value] === value) return;
    history.splice(index.value + 1, history.length, value);
    length.value = history.length;
    index.value = history.length - 1;
  }

  function step(offset: number) {
    const next = index.value + offset;
    const destination = history[next];
    if (destination === undefined) return;
    index.value = next;
    address.value = destination;
    void navigate(destination, false);
  }

  async function renderOnServer() {
    const value = address.value.trim();
    if (!value || rendering.value || disposed) return;
    if (!("WebTransport" in window)) {
      status.value = "Server rendering requires WebTransport.";
      return;
    }
    navigation?.abort();
    rendering.value = true;
    const attempt = ++renderAttempt;
    pendingAddress = value;
    status.value = "Starting Chromium on Dellom…";
    let connection: WebTransport | undefined;
    let timeout = 0;
    let reportedError = false;
    try {
      const url = new URL("/browser-render", location.origin);
      const options = await previewTransportOptions(url.hostname);
      if (disposed || attempt !== renderAttempt) return;
      connection = new WebTransport(url.href, options);
      renderConnection = connection;
      void connection.closed.catch(() => {});
      timeout = window.setTimeout(() => connection?.close(), 20000);
      await connection.ready;
      if (disposed || attempt !== renderAttempt) return;
      const stream = await connection.createBidirectionalStream();
      writer = stream.writable.getWriter();
      const reader = stream.readable.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      try {
        for (;;) {
          const result = await reader.read();
          if (result.done || connection !== renderConnection) break;
          buffer += result.value;
          if (buffer.length > 8 * 1024 * 1024) throw new Error("Browser frame too large");
          let newline: number;
          while ((newline = buffer.indexOf("\n")) >= 0) {
            const message = JSON.parse(buffer.slice(0, newline)) as RenderMessage;
            buffer = buffer.slice(newline + 1);
            switch (message.type) {
              case "ready":
                clearTimeout(timeout);
                status.value = "Rendering on Dellom.";
                iframe.hidden = true;
                iframe.removeAttribute("src");
                image.hidden = false;
                resize();
                send({ type: "navigate", address: pendingAddress });
                remember(pendingAddress);
                break;
              case "frame":
                frameWidth = message.width;
                frameHeight = message.height;
                image.src = "data:image/jpeg;base64," + message.data;
                break;
              case "error":
                reportedError = true;
                status.value = message.text;
                break;
              case "location":
                address.value = message.text;
                status.value = "Rendering on Dellom.";
                break;
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      if (!reportedError && !disposed && attempt === renderAttempt) status.value = "Could not connect to the Dellom renderer.";
    } finally {
      clearTimeout(timeout);
      if (!disposed && attempt === renderAttempt && rendering.value) {
        stopRenderer();
        const route = activeRoute.value;
        if (route) {
          iframe.src = route.url;
          iframe.hidden = false;
        }
        if (!reportedError) status.value = "Dellom renderer disconnected.";
      }
    }
  }

  function pointer(event: MouseEvent, type: string, add: object = {}) {
    if (!frameWidth || !frameHeight) return;
    const bounds = image.getBoundingClientRect();
    const scale = Math.min(bounds.width / frameWidth, bounds.height / frameHeight);
    if (!scale) return;
    const x = (event.clientX - bounds.left - (bounds.width - frameWidth * scale) / 2) / scale;
    const y = (event.clientY - bounds.top - (bounds.height - frameHeight * scale) / 2) / scale;
    const button = event.button === 1 ? "middle" : event.button === 2 ? "right" : "left";
    send({ type: "mouse", event: type, x, y, button: type === "mouseMoved" || type === "mouseWheel" ? "none" : button,
      buttons: event.buttons, clickCount: event.detail, modifiers: modifiers(event), ...add });
  }

  image.addEventListener("pointerdown", (event) => {
    image.focus();
    image.setPointerCapture(event.pointerId);
    pointer(event, "mousePressed", { clickCount: Math.max(1, event.detail) });
  });
  image.addEventListener("pointerup", (event) => pointer(event, "mouseReleased", { clickCount: Math.max(1, event.detail) }));
  image.addEventListener("pointermove", (event) => {
    window.cancelAnimationFrame(pointerFrame);
    pointerFrame = window.requestAnimationFrame(() => {
      if ((writer?.desiredSize ?? 0) > 0) pointer(event, "mouseMoved");
    });
  });
  image.addEventListener("wheel", (event) => {
    event.preventDefault();
    const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? image.clientHeight : 1;
    pointer(event, "mouseWheel", { deltaX: event.deltaX * scale, deltaY: event.deltaY * scale });
  }, { passive: false });
  image.addEventListener("contextmenu", (event) => event.preventDefault());
  for (const type of ["keydown", "keyup"] as const) {
    image.addEventListener(type, (event) => {
      if (event.key === "F6") {
        event.preventDefault();
        addressField?.focus();
        return;
      }
      event.preventDefault();
      const text = type === "keydown" && event.key.length === 1 && !event.metaKey && !event.ctrlKey ? event.key : "";
      send({ type: "key", event: type === "keyup" ? "keyUp" : text ? "keyDown" : "rawKeyDown", text,
        key: event.key, code: event.code, keyCode: event.keyCode, modifiers: modifiers(event) });
    });
  }

  const controls = VStack({ alignment: "leading", spacing: 4 },
    HStack({ spacing: 5 },
      Button("Back", () => step(-1)).disabled(() => index.value <= 0),
      Button("Forward", () => step(1)).disabled(() => index.value + 1 >= length.value),
      TextField("Website address", address.binding).attribute("inputmode", "url").attribute("spellcheck", "false")
        .modifier((node) => { addressField = node; return node; })
        .onKeyPress(({ key, event }) => {
          if (key !== "Enter" || event.isComposing) return "ignored";
          void navigate(address.value);
          return "handled";
        }).frame({ maxWidth: Infinity }),
      Button("Go", () => { void navigate(address.value); }),
    ).frame({ maxWidth: Infinity }).className("browser-toolbar"),
    HStack({ spacing: 6 },
      Button("Open in Chrome", () => {
        const route = activeRoute.value;
        if (route) window.open(route.url, "_blank", "noopener,noreferrer");
      }).disabled(() => !activeRoute.value),
      Button("Render on Dellom", () => { void renderOnServer(); }).hidden(() => rendering.value)
        .disabled(() => !address.value.trim()),
      Button("Use Chrome", () => {
        stopRenderer();
        void navigate(address.value, false);
      }).hidden(() => !rendering.value),
      Button("Reload", () => {
        if (rendering.value) send({ type: "reload" });
        else if (activeRoute.value) iframe.src = activeRoute.value.url;
      }),
    ).className("browser-actions"),
    Text(() => status.value).accessibilityAddTraits("updatesFrequently").font("caption").className("browser-status"),
  ).frame({ maxWidth: Infinity });
  const { dispose } = mountView(app, controls);
  app.append(viewport);
  host.append(app);
  return {
    activate() { addressField?.focus(); },
    dispose() {
      disposed = true;
      navigation?.abort();
      stopRenderer();
      observer.disconnect();
      window.clearTimeout(resizeTimer);
      window.cancelAnimationFrame(pointerFrame);
      dispose();
    },
  };
}

function modifiers(event: MouseEvent | KeyboardEvent): number {
  return Number(event.altKey) | (Number(event.ctrlKey) << 1) | (Number(event.metaKey) << 2) | (Number(event.shiftKey) << 3);
}
