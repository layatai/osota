export type AppName = "files" | "terminal" | "editor" | "notes" | "calculator" | "settings" | "browser" | "components";

// Shared so the window manager can size Terminal to 80×24 before xterm loads.
export const terminalFont = { family: 'Menlo, "DejaVu Sans Mono", monospace', size: 13, lineHeight: 1.24 };

export type AppContext = {
  /** Optional title-bar host for apps with a unified toolbar. */
  windowToolbar?: HTMLElement;
  openApp(name: AppName): void;
  openFile(path: string, location?: string): void;
};

// Global menu bar data. Apps build these with the SDK (CommandMenu / Button.keyboardShortcut);
// main.ts renders them without importing the SDK, keeping the initial bundle small.
export type Shortcut = { key: string; modifiers: ("command" | "shift" | "option" | "control")[] };
export type Command = {
  label: string;
  action(): void;
  shortcut?: Shortcut;
  disabled?(): boolean;
  danger?: boolean;
  /** Shown in the menu, but the key is left to the browser (Cut, Copy, Paste…). */
  native?: boolean;
} | null;
export type CommandMenu = { title: string; items: Command[] };

export type AppInstance = {
  commands?: CommandMenu[];
  dispose?(): void;
  canClose?(): boolean;
  activate?(): void;
  openFile?(path: string, location?: string): void;
};

export class APIError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(path, init);
    // Chrome first learns the private HTTP/3 endpoint from the HTTPS response.
    if (response.status === 421 && attempt < 7) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 100 + attempt * 120));
      init?.signal?.throwIfAborted();
      continue;
    }
    if (!response.ok) {
      const message = response.status === 421
        ? "Could not establish the private HTTP/3 connection"
        : (await response.text()).trim();
      throw new APIError(response.status, message || response.statusText);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }
}

// Status panels read on open or refresh; hidden menus don't keep a request alive.
export type MenuReadStatus = "loading" | "ready" | "error";
export function readMenuSnapshot<T>(menu: HTMLDetailsElement, path: string, update: (status: MenuReadStatus, value?: T) => void) {
  let inFlight: AbortController | undefined;
  async function refresh() {
    if (!menu.open || inFlight) return;
    const current = inFlight = new AbortController();
    update("loading");
    try {
      const result = await request<T | undefined>(path, { signal: current.signal });
      if (!current.signal.aborted) update("ready", result);
    } catch {
      if (!current.signal.aborted) update("error");
    } finally {
      if (inFlight === current) inFlight = undefined;
    }
  }
  menu.addEventListener("toggle", () => {
    if (menu.open) void refresh();
    else {
      inFlight?.abort();
      inFlight = undefined;
    }
  });
  if (menu.open) void refresh();
  return refresh;
}

export function withQuery(path: string, params: Record<string, string>): string {
  return path + "?" + new URLSearchParams(params);
}

export function json(method: string, value: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

export async function previewTransportOptions(hostname: string): Promise<WebTransportOptions | undefined> {
  if (hostname !== "127.0.0.1" && hostname !== "[::1]" && hostname !== "localhost") return;
  const pin = await request<string>("/api/preview-certificate");
  const value = Uint8Array.from(atob(pin), (byte) => byte.charCodeAt(0));
  return { serverCertificateHashes: [{ algorithm: "sha-256", value }] };
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
