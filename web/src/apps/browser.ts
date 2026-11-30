import { element, json, previewTransportOptions, request, type AppInstance } from "../shared";
import { Button, HStack, Image, mount as mountView, state, Text, TextField, VStack } from "../ui";
import { browserDOM } from "./browser-dom";
import { receiveBrowserMedia } from "./browser-video";

type Route = { address: string; url: string };
type FrameHandoff = { address: string; interactive?: boolean };
type RenderMode = "dom" | "stream" | "read";
type RenderMessage =
  | { type: "ready" }
  | { type: "error" | "location"; text: string }
  | { type: "snapshot" | "snapshot-error"; text: string; requestID: number }
  | { type: "video-unavailable" | "dom-error"; text: string; version: number }
  | { type: "frame"; data: string; width: number; height: number; version?: number };

const readerDocument = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Read-only page</title>
  <style>
    :root { color-scheme: light dark; }
    body { box-sizing: border-box; max-width: 72ch; margin: 0 auto; padding: 24px; font: 16px/1.65 system-ui, sans-serif; overflow-wrap: anywhere; }
    h1, h2, h3 { line-height: 1.25; }
    pre { overflow-x: auto; padding: 12px; background: color-mix(in srgb, CanvasText 7%, Canvas); }
    blockquote { margin-inline: 0; padding-inline-start: 16px; border-inline-start: 3px solid GrayText; }
    table { border-collapse: collapse; }
    th, td { padding: 4px 8px; border: 1px solid GrayText; text-align: start; }
  </style><body>`;

export function mount(host: HTMLElement): AppInstance {
  const app = element("div", "os-surface browser-app");
  const viewport = element("div", "browser-viewport");
  const iframe = element("iframe");
  iframe.title = "Website";
  iframe.sandbox.add("allow-same-origin", "allow-scripts", "allow-forms");
  iframe.referrerPolicy = "no-referrer";
  iframe.hidden = true;
  const pixels = element("div", "browser-pixels");
  pixels.tabIndex = 0;
  pixels.setAttribute("aria-label", "Interactive browser surface");
  pixels.hidden = true;
  const image = element("img", "browser-frame");
  image.alt = "Browser page rendered on the server";
  image.draggable = false;
  image.hidden = true;
  const canvas = element("canvas", "browser-frame browser-video");
  canvas.hidden = true;
  const paint = canvas.getContext("2d");
  pixels.append(image, canvas);
  const readerFrame = element("iframe");
  readerFrame.title = "Read-only website";
  readerFrame.setAttribute("sandbox", "");
  readerFrame.referrerPolicy = "no-referrer";
  readerFrame.hidden = true;
  viewport.append(iframe, pixels, readerFrame);
  const address = state("");
  const status = state("Enter a site or a server address such as localhost:3000.");
  const activeRoute = state<Route | undefined>(undefined);
  const rendering = state<RenderMode | undefined>(undefined);
  const htmlIframe = state(false);
  const history: string[] = [];
  const index = state(-1);
  const length = state(0);
  let disposed = false;
  let navigation: AbortController | undefined;
  let openingFrame = false;
  let redirectHops = 0;
  let renderConnection: WebTransport | undefined;
  let renderAttempt = 0;
  let ready = false;
  let snapshotRequest = 0;
  let streamVersion = 0;
  let domFailures = 0;
  let domFailed = false;
  let videoEnabled = false;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let pendingAddress = "";
  let frameWidth = 0;
  let frameHeight = 0;
  let resizeTimer = 0;
  let pointerFrame = 0;
  let addressField: HTMLElement | undefined;
  const encoder = new TextEncoder();
  const dom = browserDOM({
    accepts: (version) => rendering.value === "dom" && version === streamVersion,
    draw(width, height) {
      frameWidth = width;
      frameHeight = height;
      layoutDOM();
      dom.frame.hidden = false;
      domFailed = false;
      domFailures = 0;
      if (status.value === "Opening interactive view…" || status.value.startsWith("Could not stream this page")) status.value = "";
    },
    failed(version, generation) {
      if (domFailed) return;
      if (++domFailures > 2) {
        status.value = "The DOM stream disconnected. Reload or switch to Video.";
        return;
      }
      send({ type: "dom-resync", version, generation });
    },
    ownsFocus: () => document.activeElement === pixels || document.activeElement === dom.frame,
    key: renderKey,
  });
  pixels.append(dom.frame);

  function send(command: object) {
    if (!writer || writer.desiredSize === null) return;
    const connection = renderConnection;
    void writer.write(encoder.encode(JSON.stringify(command) + "\n")).catch(() => connection?.close());
  }
  function resize() {
    const { clientWidth: width, clientHeight: height } = viewport;
    if (width && height) send({ type: "resize", width, height });
    if (rendering.value === "dom") layoutDOM();
  }

  function layoutDOM() {
    if (!frameWidth || !frameHeight) return;
    const scale = Math.min(pixels.clientWidth / frameWidth, pixels.clientHeight / frameHeight);
    dom.frame.style.width = `${frameWidth}px`;
    dom.frame.style.height = `${frameHeight}px`;
    dom.frame.style.scale = String(scale);
  }

  const observer = new ResizeObserver(() => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 120);
  });
  observer.observe(viewport);

  function stopRenderer() {
    renderAttempt++;
    rendering.value = undefined;
    ready = false;
    writer = undefined;
    renderConnection?.close();
    renderConnection = undefined;
    pixels.hidden = true;
    clearVideo();
    dom.clear();
    clearReader();
  }

  async function navigate(value: string, historyMode: "push" | "traverse" | "redirect" = "push") {
    if (!value.trim()) return;
    if (historyMode !== "redirect") redirectHops = 0;
    if (rendering.value) {
      pendingAddress = value;
      domFailed = false;
      if (ready) {
        if (rendering.value === "read") readSnapshot(value);
        else send({ type: "navigate", address: value });
      }
      if (historyMode === "push") remember(value);
      return;
    }
    navigation?.abort();
    const current = new AbortController();
    navigation = current;
    openingFrame = true;
    status.value = "Opening through the server…";
    try {
      const intercept = htmlIframe.value;
      const route = await request<Route>("/api/browser/open", { ...json("POST", { address: value, intercept }), signal: current.signal });
      if (current.signal.aborted) return;
      activeRoute.value = route;
      address.value = route.address;
      iframe.title = intercept ? "HTML website" : "Website";
      iframe.hidden = false;
      iframe.src = route.url;
      if (historyMode === "push") remember(route.address);
      if (historyMode === "redirect") history[index.value] = route.address;
      status.value = "";
    } catch (error) {
      if (!current.signal.aborted) status.value = error instanceof Error ? error.message : "Could not open the website.";
    } finally {
      if (navigation === current) openingFrame = false;
    }
  }

  function remember(value: string) {
    if (history[index.value] === value) return;
    history.splice(index.value + 1, history.length, value);
    length.value = history.length;
    index.value = history.length - 1;
  }

  async function followFrameHandoff(source: string, ticket: string) {
    const current = navigation;
    try {
      const handoff = await request<FrameHandoff>("/api/browser/handoff", json("POST", {
        source, ticket, activated: navigator.userActivation.isActive,
      }));
      if (disposed || navigation !== current || !htmlIframe.value || rendering.value) return;
      if (handoff.interactive) {
        address.value = handoff.address;
        void renderOnServer("stream");
      } else if (redirectHops >= 10) {
        status.value = "Too many redirects.";
      } else {
        redirectHops++;
        void navigate(handoff.address, "redirect");
      }
    } catch {
      // Only relay-issued handoffs can navigate without the normal link confirmation.
    }
  }

  function receiveFrameNavigation(event: MessageEvent) {
    const route = activeRoute.value;
    if (!htmlIframe.value || rendering.value || openingFrame || !route || iframe.hidden ||
        event.source !== iframe.contentWindow || event.origin !== new URL(route.url).origin) return;
    if (event.data?.type === "osota-html-handoff" && typeof event.data.ticket === "string") {
      void followFrameHandoff(event.origin, event.data.ticket);
      return;
    }
    if (typeof event.data?.url !== "string" || !URL.canParse(event.data.url)) return;
    const url = new URL(event.data.url);
    if (event.data.type === "osota-html-location" && url.origin === event.origin) {
      const upstream = new URL(route.address);
      upstream.pathname = url.pathname;
      upstream.search = url.search;
      upstream.hash = url.hash;
      activeRoute.value = { address: upstream.href, url: url.href };
      if (upstream.href !== route.address) address.value = upstream.href;
      redirectHops = 0;
      remember(upstream.href);
    } else if (event.data.type === "osota-html-link" && navigator.userActivation.isActive &&
        (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password &&
        window.confirm(`Open this link through the Osota server?\n\n${url.href}`)) {
      void navigate(url.href);
    }
  }
  window.addEventListener("message", receiveFrameNavigation);

  function step(offset: number) {
    const next = index.value + offset;
    const destination = history[next];
    if (destination === undefined) return;
    index.value = next;
    address.value = destination;
    void navigate(destination, "traverse");
  }

  function clearReader() {
    readerFrame.hidden = true;
    readerFrame.removeAttribute("srcdoc");
  }

  function clearVideo() {
    streamVersion++;
    canvas.hidden = true;
    canvas.width = 0;
    canvas.height = 0;
    image.hidden = true;
    image.removeAttribute("src");
    frameWidth = 0;
    frameHeight = 0;
  }

  function readSnapshot(destination?: string) {
    clearReader();
    status.value = "Preparing the read-only view…";
    send({ type: "read", address: destination, requestID: ++snapshotRequest });
  }

  function displayRenderMode(mode: RenderMode, destination?: string) {
    pixels.hidden = mode === "read";
    clearVideo();
    dom.clear();
    domFailed = false;
    domFailures = 0;
    if (mode === "read") {
      readSnapshot(destination);
    } else {
      clearReader();
      status.value = "Opening interactive view…";
      send({ type: mode, address: destination, version: streamVersion });
    }
  }

  async function renderOnServer(mode: RenderMode) {
    const value = address.value.trim();
    if (!value || rendering.value === mode || disposed) return;
    if (rendering.value) {
      rendering.value = mode;
      if (ready) displayRenderMode(mode);
      return;
    }
    if (!("WebTransport" in window)) {
      status.value = "Server rendering requires WebTransport.";
      return;
    }
    navigation?.abort();
    rendering.value = mode;
    const attempt = ++renderAttempt;
    pendingAddress = value;
    status.value = "Starting Chromium on Dellom…";
    let connection: WebTransport | undefined;
    let timeout = 0;
    let reportedError = false;
    try {
      const url = new URL("/browser-render", location.origin);
      const options = await previewTransportOptions(url.hostname);
      const videoSupported = !!paint && typeof VideoDecoder !== "undefined" &&
        !!(await VideoDecoder.isConfigSupported({ codec: "vp8", optimizeForLatency: true }).catch(() => undefined))?.supported;
      if (disposed || attempt !== renderAttempt) return;
      videoEnabled = videoSupported;
      if (videoEnabled) url.searchParams.set("video", "vp8");
      const current = new WebTransport(url.href, options);
      connection = current;
      renderConnection = connection;
      void connection.closed.catch(() => {});
      timeout = window.setTimeout(() => connection?.close(), 20000);
      await connection.ready;
      if (disposed || attempt !== renderAttempt) return;
      const stream = await connection.createBidirectionalStream();
      if (disposed || attempt !== renderAttempt) return;
      writer = stream.writable.getWriter();
      {
        const accepts = (version: number) => renderConnection === current && rendering.value === "stream" &&
          videoEnabled && !!paint && version === streamVersion;
        void receiveBrowserMedia(current, {
          accepts,
          draw(frame, size) {
            if (!paint) return;
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth;
              canvas.height = frame.displayHeight;
            }
            paint.drawImage(frame, 0, 0);
            frameWidth = size.width;
            frameHeight = size.height;
            image.hidden = true;
            canvas.hidden = false;
            if (status.value === "Opening interactive view…") status.value = "";
          },
          failed(version) {
            if (accepts(version)) {
              videoEnabled = false;
              send({ type: "video-fallback", version });
            }
          },
        }, (read, reader) => renderConnection === current ? dom.receive(read, reader) : Promise.resolve()).catch(() => {});
      }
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
                ready = true;
                iframe.hidden = true;
                iframe.removeAttribute("src");
                resize();
                displayRenderMode(rendering.value!, pendingAddress);
                remember(pendingAddress);
                break;
              case "frame":
                if (rendering.value !== "stream" || (message.version !== undefined && message.version !== streamVersion)) break;
                frameWidth = message.width;
                frameHeight = message.height;
                image.src = "data:image/jpeg;base64," + message.data;
                canvas.hidden = true;
                image.hidden = false;
                if (status.value === "Opening interactive view…") status.value = "";
                break;
              case "video-unavailable":
                videoEnabled = false;
                if (rendering.value === "stream" && message.version === streamVersion) status.value = message.text;
                break;
              case "dom-error":
                if (rendering.value === "dom" && message.version === streamVersion) {
                  domFailed = true;
                  status.value = message.text;
                }
                break;
              case "snapshot":
                if (rendering.value !== "read" || message.requestID !== snapshotRequest) break;
                readerFrame.srcdoc = readerDocument + message.text + "</body></html>";
                readerFrame.hidden = false;
                status.value = "";
                break;
              case "snapshot-error":
                if (rendering.value === "read" && message.requestID === snapshotRequest) status.value = message.text;
                break;
              case "error":
                reportedError = true;
                status.value = message.text;
                break;
              case "location":
                address.value = message.text;
                if (status.value === "Opening interactive view…") status.value = "";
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
    const bounds = pixels.getBoundingClientRect();
    const scale = Math.min(bounds.width / frameWidth, bounds.height / frameHeight);
    if (!scale) return;
    const x = (event.clientX - bounds.left - (bounds.width - frameWidth * scale) / 2) / scale;
    const y = (event.clientY - bounds.top - (bounds.height - frameHeight * scale) / 2) / scale;
    const button = event.button === 1 ? "middle" : event.button === 2 ? "right" : "left";
    send({ type: "mouse", event: type, x, y, button: type === "mouseMoved" || type === "mouseWheel" ? "none" : button,
      buttons: event.buttons, clickCount: event.detail, modifiers: modifiers(event), ...add });
  }

  pixels.addEventListener("pointerdown", (event) => {
    pixels.focus();
    pixels.setPointerCapture(event.pointerId);
    pointer(event, "mousePressed", { clickCount: Math.max(1, event.detail) });
  });
  pixels.addEventListener("pointerup", (event) => pointer(event, "mouseReleased", { clickCount: Math.max(1, event.detail) }));
  pixels.addEventListener("pointermove", (event) => {
    window.cancelAnimationFrame(pointerFrame);
    pointerFrame = window.requestAnimationFrame(() => {
      if ((writer?.desiredSize ?? 0) > 0) pointer(event, "mouseMoved");
    });
  });
  pixels.addEventListener("wheel", (event) => {
    event.preventDefault();
    const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? pixels.clientHeight : 1;
    pointer(event, "mouseWheel", { deltaX: event.deltaX * scale, deltaY: event.deltaY * scale });
  }, { passive: false });
  pixels.addEventListener("contextmenu", (event) => event.preventDefault());
  function renderKey(event: KeyboardEvent) {
    if (event.key === "F6") {
      event.preventDefault();
      addressField?.focus();
      return;
    }
    event.preventDefault();
    let text = "";
    if (event.type === "keydown" && !event.metaKey && !event.ctrlKey) {
      if (event.key === "Enter") text = "\r";
      else if ([...event.key].length === 1) text = event.key;
    }
    send({ type: "key", event: event.type === "keyup" ? "keyUp" : text ? "keyDown" : "rawKeyDown", text,
      key: event.key, code: event.code, keyCode: event.keyCode, modifiers: modifiers(event) });
  }
  pixels.addEventListener("keydown", renderKey);
  pixels.addEventListener("keyup", renderKey);

  function reload() {
    if (rendering.value === "read") {
      if (ready) readSnapshot();
      return;
    }
    if (rendering.value) {
      domFailed = false;
      if (rendering.value === "dom") {
        domFailures = 0;
        status.value = "Opening interactive view…";
      }
      send({ type: "reload" });
    }
    else if (activeRoute.value) {
      redirectHops = 0;
      iframe.src = activeRoute.value.url;
    }
  }

  const tool = (label: string, systemName: string, action: () => void) =>
    Button(Image({ systemName }), action).buttonStyle("plain").className("browser-tool")
      .accessibilityLabel(label).help(label);
  function selectFrameMode(intercept: boolean) {
    if (!rendering.value && htmlIframe.value === intercept) return;
    stopRenderer();
    htmlIframe.value = intercept;
    void navigate(address.value, "traverse");
  }

  const modeButton = (mode: RenderMode | "page" | "html", title: string, label: string, systemName: string, action: () => void) =>
    Button(HStack({ spacing: 4 }, Image({ systemName }), Text(title).className("browser-mode-text")), action)
      .buttonStyle("plain").className("browser-mode").accessibilityLabel(label).help(label)
      .accessibilityAddTraits("isSelected", () => (rendering.value ?? (htmlIframe.value ? "html" : "page")) === mode);

  const controls = VStack({ alignment: "leading", spacing: 0 },
    HStack({ spacing: 10 },
      HStack({ spacing: 2 },
        tool("Back", "chevron.left", () => step(-1)).disabled(() => index.value <= 0),
        tool("Forward", "chevron.right", () => step(1)).disabled(() => index.value + 1 >= length.value),
      ),
      HStack({ spacing: 2 },
        TextField("Website address", address.binding).attribute("inputmode", "url").attribute("spellcheck", "false")
          .modifier((node) => { addressField = node; return node; })
          .onKeyPress(({ key, event }) => {
            if (key !== "Enter" || event.isComposing) return "ignored";
            void navigate(address.value);
            return "handled";
          }).frame({ maxWidth: Infinity }),
        tool("Go", "arrow.right", () => { void navigate(address.value); }).disabled(() => !address.value.trim()),
        tool("Reload", "arrow.clockwise", reload)
          .accessibilityLabel(() => rendering.value === "read" ? "Refresh snapshot" : "Reload")
          .attribute("title", () => rendering.value === "read" ? "Refresh snapshot" : "Reload")
          .disabled(() => !rendering.value && !activeRoute.value),
      ).frame({ maxWidth: Infinity }).className("browser-address"),
      HStack({ spacing: 6 },
        HStack({ spacing: 2 },
          modeButton("page", "Page", "Use Chrome", "rectangle", () => selectFrameMode(false)),
          modeButton("read", "Reader", "Read-only view", "doc.text", () => { void renderOnServer("read"); })
            .disabled(() => !address.value.trim()),
          modeButton("html", "HTML", "HTML view", "chevron.left.forwardslash.chevron.right", () => selectFrameMode(true))
            .disabled(() => !address.value.trim()),
          modeButton("dom", "Interactive", "Interactive DOM streaming", "desktopcomputer", () => { void renderOnServer("dom"); })
            .disabled(() => !address.value.trim()),
          modeButton("stream", "Video", "Video streaming", "play.rectangle", () => { void renderOnServer("stream"); })
            .disabled(() => !address.value.trim()),
        ).className("browser-mode-group").attribute("role", "group").accessibilityLabel("Page display"),
        tool("Open in Chrome", "arrow.up.right", () => {
          const route = activeRoute.value;
          if (route) window.open(route.url, "_blank", "noopener,noreferrer");
        }).disabled(() => !activeRoute.value),
      ),
    ).frame({ maxWidth: Infinity }).className("browser-toolbar"),
    Text(() => status.value).accessibilityAddTraits("updatesFrequently").font("caption")
      .className("browser-status").hidden(() => !status.value),
  ).frame({ maxWidth: Infinity }).className("browser-chrome");
  const { dispose } = mountView(app, controls);
  app.append(viewport);
  host.append(app);
  return {
    activate() { addressField?.focus(); },
    dispose() {
      disposed = true;
      navigation?.abort();
      window.removeEventListener("message", receiveFrameNavigation);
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
