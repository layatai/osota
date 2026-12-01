import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { onResume } from "../connection";
import { element, previewTransportOptions, terminalFont, type AppInstance } from "../shared";
import { Button, CommandMenu, Divider, HStack, mount as mountView, Spacer, state, Text } from "../ui";
import { mountAppTabs } from "../ui/app-tabs";
import "./terminal.css";

export function mount(host: HTMLElement): AppInstance {
  return mountAppTabs(host, "Terminal", (panel, tab) => mountShell(panel, tab.slot), { title: slot => `Shell ${slot}` });
}

function mountShell(host: HTMLElement, slot: number): AppInstance {
  // xterm.js owns the screen; the footer and menus use Osota UI.
  const app = element("div", "terminal-app");
  const body = element("div", "terminal-screen");
  app.append(body);
  host.append(app);
  const supportsTransport = typeof WebTransport !== "undefined";
  const connection = state<{ message: string; state: "connecting" | "connected" | "offline" }>({ message: "Connecting to workspace", state: "connecting" });
  const footer = HStack({ spacing: 8 },
    Text("●").font("caption").foregroundStyle(() => connection.value.state === "connected" ? "#a6d5ad" : "#d29b5e"),
    Text(() => connection.value.message).accessibilityAddTraits("updatesFrequently"),
    Spacer(),
    Button("Reconnect", () => reconnect()).buttonStyle("plain")
      .className("terminal-retry")
      .hidden(() => !supportsTransport || connection.value.state === "connected")
      .disabled(() => connection.value.state === "connecting"),
  ).className("terminal-footer");
  const { dispose: disposeFooter } = mountView(app, footer);

  const term = new Terminal({
    allowProposedApi: false,
    cursorBlink: true,
    disableStdin: true,
    fontFamily: terminalFont.family,
    fontSize: terminalFont.size,
    lineHeight: terminalFont.lineHeight,
    scrollback: 3500,
    theme: {
      background: "#111719",
      foreground: "#dae6dd",
      cursor: "#a6d5ad",
      selectionBackground: "#385749",
      green: "#a6d5ad",
      brightGreen: "#b9ebbe",
      blue: "#99b5dc",
      red: "#ef9e91",
      yellow: "#e9cb8a",
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(body);

  let transport: WebTransport | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  const lifetime = new AbortController();
  let running = false;
  let backoff = 0;
  let retryTimer = 0;
  let layoutFrame = 0;
  let lastSize = "";

  function status(message: string, state: "connecting" | "connected" | "offline") {
    connection.value = { message, state };
  }

  function send(kind: number, bytes: Uint8Array) {
    if (!writer) return;
    const frame = new Uint8Array(5 + bytes.length);
    frame[0] = kind;
    new DataView(frame.buffer).setUint32(1, bytes.length);
    frame.set(bytes, 5);
    void writer.write(frame).catch(() => transport?.close());
  }

  function resize() {
    if (!body.clientWidth || !body.clientHeight) return;
    fit.fit();
    const cols = Math.max(2, Math.min(600, term.cols));
    const rows = Math.max(2, Math.min(300, term.rows));
    const size = cols + "×" + rows;
    if (size === lastSize || !writer) return;
    lastSize = size;
    const data = new Uint8Array(4);
    const view = new DataView(data.buffer);
    view.setUint16(0, cols);
    view.setUint16(2, rows);
    send(2, data);
  }

  function scheduleResize() {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      resize();
    });
  }

  const observer = new ResizeObserver(scheduleResize);
  observer.observe(body);
  const encoder = new TextEncoder();
  term.onData((input) => {
    const encoded = encoder.encode(input);
    for (let i = 0; i < encoded.length; i += 16 * 1024) {
      send(1, encoded.subarray(i, i + 16 * 1024));
    }
  });

  async function connect() {
    if (lifetime.signal.aborted || running) return;
    if (!supportsTransport) {
      status("This browser does not support WebTransport", "offline");
      return;
    }
    running = true;
    status(backoff ? "Reconnecting to workspace" : "Connecting to workspace", "connecting");
    let connecting: WebTransport | undefined;
    let connectTimeout = 0;
    try {
      const url = new URL("/terminal", location.origin);
      const options = await previewTransportOptions(url.hostname);
      if (lifetime.signal.aborted) return;
      connecting = new WebTransport(url.href, options);
      transport = connecting;
      const connection = connecting;
      void connection.closed.catch(() => {});
      connectTimeout = window.setTimeout(() => connection.close(), 10000);
      await connection.ready;
      const stream = await connection.createBidirectionalStream();
      if (lifetime.signal.aborted) return;
      writer = stream.writable.getWriter();
      lastSize = "";
      term.reset();
      // A minimized window still needs to send its existing terminal size.
      fit.fit();
      const greeting = new Uint8Array(slot === 1 ? 4 : 5);
      const size = new DataView(greeting.buffer);
      size.setUint16(0, Math.max(2, Math.min(600, term.cols)));
      size.setUint16(2, Math.max(2, Math.min(300, term.rows)));
      if (slot !== 1) greeting[4] = slot;
      lastSize = term.cols + "×" + term.rows;
      send(2, greeting);
      const reader = stream.readable.getReader();
      let ready = false;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (!ready) {
            ready = true;
            backoff = 0;
            clearTimeout(connectTimeout);
            status("Connected over QUIC", "connected");
            term.options.disableStdin = false;
          }
          term.write(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // Reconnection keeps the same workspace shell.
    } finally {
      clearTimeout(connectTimeout);
      writer = undefined;
      connecting?.close();
      if (transport === connecting) transport = undefined;
      running = false;
      if (!lifetime.signal.aborted) {
        term.options.disableStdin = true;
        status("Workspace disconnected", "offline");
        retryTimer = window.setTimeout(connect, Math.min(10000, 500 * 2 ** Math.min(backoff++, 5)));
      }
    }
  }

  function reconnect() {
    clearTimeout(retryTimer);
    void connect();
  }
  onResume((transportMayBeStale) => {
    if (transportMayBeStale && connection.value.state === "connected") transport?.close();
    else if (!running && supportsTransport) reconnect();
  }, lifetime.signal);
  void connect();
  return {
    commands: [
      CommandMenu("Shell",
        Button("Reconnect", reconnect).disabled(() => !supportsTransport || connection.value.state !== "offline"),
        Divider(),
        Button("Clear Scrollback", () => term.clear()),
        Button("Reset Terminal", () => term.reset()),
      ),
    ],
    activate() {
      scheduleResize();
      // Switching apps by touch shouldn't open the keyboard until the terminal is tapped.
      if (!matchMedia("(pointer: coarse)").matches) term.focus();
    },
    dispose() {
      lifetime.abort();
      clearTimeout(retryTimer);
      cancelAnimationFrame(layoutFrame);
      observer.disconnect();
      transport?.close();
      term.dispose();
      disposeFooter();
    },
  };
}
