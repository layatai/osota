import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { element, request, terminalFont, type AppInstance } from "../shared";
import { Button, CommandMenu, Divider, HStack, mount as mountView, Spacer, state, Text } from "../ui";
import "./terminal.css";

export function mount(host: HTMLElement): AppInstance {
  // xterm.js owns the screen; the footer and menus use Osota UI.
  const app = element("div", "terminal-app");
  const body = element("div", "terminal-screen");
  app.append(body);
  host.append(app);
  const connection = state<{ message: string; state: "connecting" | "connected" | "offline" }>({ message: "Connecting to workspace", state: "connecting" });
  const footer = HStack({ spacing: 8 },
    Text("●").font("caption").foregroundStyle(() => connection.value.state === "connected" ? "#a6d5ad" : "#d29b5e"),
    Text(() => connection.value.message).accessibilityAddTraits("updatesFrequently"),
    Spacer(),
    Button("Reconnect", () => reconnect()).buttonStyle("plain")
      .className("terminal-retry")
      .hidden(() => connection.value.state === "connected")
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
  let disposed = false;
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
    if (disposed || transport) return;
    if (!("WebTransport" in window)) {
      status("This browser does not support WebTransport", "offline");
      return;
    }
    status(backoff ? "Reconnecting to workspace" : "Connecting to workspace", "connecting");
    let connecting: WebTransport | undefined;
    let connectTimeout = 0;
    try {
      const url = new URL("/terminal", location.origin);
      let options: WebTransportOptions | undefined;
      if (url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "localhost") {
        // Chrome requires a leaf pin for the short-lived local QUIC certificate.
        const pin = await request<string>("/api/preview-certificate");
        const value = Uint8Array.from(atob(pin), (byte) => byte.charCodeAt(0));
        options = { serverCertificateHashes: [{ algorithm: "sha-256", value }] };
      }
      if (disposed) return;
      connecting = new WebTransport(url.href, options);
      transport = connecting;
      const connection = connecting;
      void connection.closed.catch(() => {});
      connectTimeout = window.setTimeout(() => connection.close(), 10000);
      await connection.ready;
      if (disposed) return;
      const stream = await connection.createBidirectionalStream();
      writer = stream.writable.getWriter();
      lastSize = "";
      term.reset();
      // A minimized window still needs to send its existing terminal size.
      fit.fit();
      const greeting = new Uint8Array(4);
      const size = new DataView(greeting.buffer);
      size.setUint16(0, Math.max(2, Math.min(600, term.cols)));
      size.setUint16(2, Math.max(2, Math.min(300, term.rows)));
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
      if (!disposed) {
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
  void connect();
  return {
    commands: [
      CommandMenu("Shell",
        Button("Reconnect", reconnect).disabled(() => connection.value.state !== "offline"),
        Divider(),
        Button("Clear Scrollback", () => term.clear()),
        Button("Reset Terminal", () => term.reset()),
      ),
    ],
    activate() {
      scheduleResize();
      term.focus();
    },
    dispose() {
      disposed = true;
      clearTimeout(retryTimer);
      cancelAnimationFrame(layoutFrame);
      observer.disconnect();
      transport?.close();
      term.dispose();
      disposeFooter();
    },
  };
}
