import { element, json, previewTransportOptions, request, type AppContext, type AppInstance } from "../shared";
import { Button, HStack, Image, Menu, mount as mountView, state, Text, TextField, Toolbar, ToolbarItem, ToolbarItemGroup, type Value } from "../ui";
import { mountAppTabs } from "../ui/app-tabs";
import { browserDOM } from "./browser-dom";
import { receiveBrowserMedia } from "./browser-video";

type Route = { address: string; url: string };
type FrameHandoff = { address: string };
type RenderMode = "dom" | "stream";
const modes = {
  frame: { label: "Frame", icon: "rectangle" },
  dom: { label: "HTML", icon: "chevron.left.forwardslash.chevron.right" },
  stream: { label: "Video", icon: "play.rectangle" },
};
type RenderMessage =
  | { type: "ready" }
  | { type: "error" | "location"; text: string }
  | { type: "video-unavailable" | "dom-error"; text: string; version: number }
  | { type: "frame"; data: string; width: number; height: number; version?: number };

export function mount(host: HTMLElement, context: AppContext): AppInstance {
  return mountAppTabs(host, "Browser", (panel, tab) => mountPage(panel, tab.setTitle, tab.windowToolbar),
    { title: () => "New Tab", windowToolbar: context.windowToolbar });
}

function mountPage(host: HTMLElement, setTitle: (title: string) => void, windowToolbar?: HTMLElement): AppInstance {
  const app = element("div", "os-surface browser-app");
  const viewport = element("div", "browser-viewport");
  const iframe = element("iframe");
  iframe.title = "Framed website";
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
  viewport.append(iframe, pixels);
  const address = state("");
  const status = state("Enter a site or a server address such as localhost:3000.");
  const activeRoute = state<Route | undefined>(undefined);
  const rendering = state<RenderMode | undefined>(undefined);
  const renderedAddress = state("");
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
  let wheelFrame = 0;
  let pendingWheel: { event: WheelEvent; deltaX: number; deltaY: number } | undefined;
  let addressField: HTMLElement | undefined;
  const encoder = new TextEncoder();
  const dom = browserDOM({
    accepts: (version) => rendering.value === "dom" && version === streamVersion,
    draw(width, height) {
      if (frameWidth !== width || frameHeight !== height || dom.frame.hidden) {
        frameWidth = width;
        frameHeight = height;
        layoutDOM();
        dom.frame.hidden = false;
      }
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
  }

  async function navigate(value: string, historyMode: "push" | "traverse" | "redirect" = "push") {
    if (!value.trim()) return;
    if (historyMode !== "redirect") redirectHops = 0;
    if (rendering.value) {
      pendingAddress = value;
      domFailed = false;
      if (ready) send({ type: "navigate", address: value });
      if (historyMode === "push") remember(value);
      return;
    }
    navigation?.abort();
    const current = new AbortController();
    navigation = current;
    openingFrame = true;
    status.value = "Opening through the server…";
    try {
      const route = await request<Route>("/api/browser/open", { ...json("POST", { address: value, intercept: true }), signal: current.signal });
      if (current.signal.aborted) return;
      activeRoute.value = route;
      address.value = route.address;
      setTitle(URL.parse(route.address)?.host ?? "");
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
      if (disposed || navigation !== current || rendering.value) return;
      if (redirectHops >= 10) {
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
    if (rendering.value || openingFrame || !route || iframe.hidden ||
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
      setTitle(upstream.host);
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

  function clearVideo() {
    window.cancelAnimationFrame(wheelFrame);
    pendingWheel = undefined;
    streamVersion++;
    canvas.hidden = true;
    canvas.width = 0;
    canvas.height = 0;
    image.hidden = true;
    image.removeAttribute("src");
    frameWidth = 0;
    frameHeight = 0;
  }

  function displayRenderMode(mode: RenderMode, destination?: string) {
    pixels.hidden = false;
    clearVideo();
    dom.clear();
    domFailed = false;
    domFailures = 0;
    status.value = "Opening interactive view…";
    send({ type: mode, address: destination, version: streamVersion });
  }

  async function renderOnServer(mode: RenderMode) {
    const value = address.value.trim();
    if (!value || rendering.value === mode || disposed) return;
    if (rendering.value) {
      rendering.value = mode;
      if (ready) displayRenderMode(mode);
      return;
    }
    if (typeof WebTransport === "undefined") {
      status.value = "HTML and Video require a browser with WebTransport. Frame is still available.";
      return;
    }
    navigation?.abort();
    renderedAddress.value = "";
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
              case "error":
                reportedError = true;
                status.value = message.text;
                break;
              case "location":
                renderedAddress.value = message.text;
                address.value = message.text;
                setTitle(URL.parse(message.text)?.host ?? "");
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
    if (!pendingWheel) {
      pendingWheel = { event, deltaX: 0, deltaY: 0 };
      wheelFrame = window.requestAnimationFrame(() => {
        const wheel = pendingWheel;
        pendingWheel = undefined;
        if (wheel) pointer(wheel.event, "mouseWheel", { deltaX: wheel.deltaX, deltaY: wheel.deltaY });
      });
    }
    pendingWheel.event = event;
    pendingWheel.deltaX += event.deltaX * scale;
    pendingWheel.deltaY += event.deltaY * scale;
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

  const tool = (label: Value<string>, systemName: Value<string>, action: () => void) =>
    Button(Image({ systemName }), action).buttonStyle("plain").className("browser-tool")
      .accessibilityLabel(label).help(label);
  function selectFrameMode() {
    if (!rendering.value) return;
    stopRenderer();
    void navigate(address.value, "traverse");
  }

  const displayMode = () => rendering.value ?? "frame";
  const canReload = () => {
    const loaded = rendering.value ? renderedAddress.value : activeRoute.value?.address;
    return Boolean(loaded && loaded === address.value.trim());
  };
  const submit = () => { void navigate(address.value); };
  const openInChrome = () => {
    const route = activeRoute.value;
    if (route) window.open(route.url, "_blank", "noopener,noreferrer");
  };
  const modeMenu = Menu(HStack({ spacing: 0 },
    Image({ systemName: () => modes[displayMode()].icon }),
    Image({ systemName: "chevron.down" }).className("browser-menu-chevron"),
  ), () => [
    ...(Object.keys(modes) as (keyof typeof modes)[]).map(mode => ({
      label: modes[mode].label,
      checked: displayMode() === mode,
      disabled: mode !== "frame" && !address.value.trim(),
      action: mode === "frame" ? selectFrameMode : () => { void renderOnServer(mode); },
    })),
    null,
    { label: "Open in Chrome", action: openInChrome, disabled: !activeRoute.value },
  ]).buttonStyle("plain").className("browser-tool browser-mode-menu")
    .accessibilityLabel(() => `Page display: ${modes[displayMode()].label}`).help("Page display");

  const toolbar = Toolbar(
    ToolbarItemGroup("navigation", HStack({ spacing: 0 },
      tool("Back", "chevron.left", () => step(-1)).disabled(() => index.value <= 0),
      tool("Forward", "chevron.right", () => step(1)).disabled(() => index.value + 1 >= length.value),
    )),
    ToolbarItem("principal", HStack({ spacing: 0 },
      TextField("Website address", address.binding).attribute("inputmode", "url").attribute("spellcheck", "false")
        .modifier((node) => { addressField = node; return node; })
        .onSubmit(submit).frame({ maxWidth: Infinity }),
      tool(() => canReload() ? "Reload" : "Go", () => canReload() ? "arrow.clockwise" : "arrow.right", () => {
        if (canReload()) reload();
        else submit();
      }).disabled(() => !address.value.trim()),
    ).className("browser-address")),
    ToolbarItemGroup("secondaryAction",
      modeMenu,
      tool("Open in Chrome", "arrow.up.right", openInChrome).className("browser-open").disabled(() => !activeRoute.value),
    ),
  ).className("browser-toolbar").accessibilityLabel("Browser navigation");
  const { dispose: disposeToolbar } = mountView(windowToolbar ?? app, toolbar);
  const { dispose: disposeStatus } = mountView(app, Text(() => status.value).accessibilityAddTraits("updatesFrequently").font("caption")
    .className("browser-status").hidden(() => !status.value));
  app.append(viewport);
  host.append(app);
  return {
    activate() { if (!matchMedia("(pointer: coarse)").matches) addressField?.focus(); },
    dispose() {
      disposed = true;
      navigation?.abort();
      window.removeEventListener("message", receiveFrameNavigation);
      stopRenderer();
      observer.disconnect();
      window.clearTimeout(resizeTimer);
      window.cancelAnimationFrame(pointerFrame);
      disposeStatus();
      disposeToolbar();
    },
  };
}

function modifiers(event: MouseEvent | KeyboardEvent): number {
  return Number(event.altKey) | (Number(event.ctrlKey) << 1) | (Number(event.metaKey) << 2) | (Number(event.shiftKey) << 3);
}
