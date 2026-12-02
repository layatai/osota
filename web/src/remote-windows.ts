import { previewTransportOptions, type AppInstance } from "./shared";
import { streamBytes } from "./stream-bytes";
import "./remote-windows.css";

const version = 1;
const maxPNG = 4 * 1024 * 1024;
type Size = { width: number; height: number };
type WindowInfo = {
  id: string;
  title: string;
  iconPng?: string;
  parentId?: string;
  modal?: boolean;
  content: Size & { revision: number };
  state: "ready" | "unavailable";
  can: { input: boolean; resize: boolean; requestClose: boolean };
};
type RemoteApp = { id: string; label: string; iconPng?: string };
type Snapshot = { id: string; generation: string; mode: "managed" | "shared"; apps: RemoteApp[]; windows: WindowInfo[]; resizeLimit?: Size };
type Message = { version?: number; snapshot?: Snapshot; event?: { upsert?: WindowInfo; remove?: string }; reply?: number; error?: string };
type Command = { kind: string; window: string; [key: string]: string | number };
type Attachment = {
  transport: WebTransport;
  send(body: { watch?: string; unwatch?: string; command?: Command }): number;
};
type Appearance = { title: string; iconPng?: string; modalFor?: string };
export type OpenRemoteWindow = (key: string, appearance: Appearance, size: Size, view: HTMLElement, app: AppInstance) => {
  update(appearance: Appearance): void;
  remove(): void;
};
type View = {
  info: WindowInfo;
  canvas: HTMLCanvasElement;
  refresh(): void;
  syncResize(): void;
  shell: ReturnType<OpenRemoteWindow>;
  watch?: number;
  streamFailed?: boolean;
  drawnRevision?: number;
};

export function remoteResizeTarget(box: Size, limit: Size = { width: 1440, height: 900 }): Size {
  const scale = Math.min(1, limit.width / box.width, limit.height / box.height);
  return { width: Math.max(120, Math.round(box.width * scale)), height: Math.max(80, Math.round(box.height * scale)) };
}

export function contentPoint(x: number, y: number, box: Size & { left: number; top: number }, pixels: Size, logical: Size) {
  const scale = Math.min(box.width / pixels.width, box.height / pixels.height);
  if (!Number.isFinite(scale) || scale <= 0) return;
  const width = pixels.width * scale;
  const height = pixels.height * scale;
  const u = (x - box.left - (box.width - width) / 2) / width;
  const v = (y - box.top - (box.height - height) / 2) / height;
  if (u >= 0 && u < 1 && v >= 0 && v < 1) return { x: u * logical.width, y: v * logical.height };
}

export function startRemoteWindows(openWindow: OpenRemoteWindow, {
  path = "/remote-desktop", label = "Remote windows", publishApps,
}: { path?: string; label?: string; publishApps?: (apps: RemoteApp[], launch?: (id: string) => void) => void } = {}) {
  const desktop = document.querySelector(".desktop")!;
  let notices = desktop.querySelector(".remote-notices");
  if (!notices) {
    notices = document.createElement("div");
    notices.className = "remote-notices";
    desktop.append(notices);
  }
  if (typeof WebTransport === "undefined" && notices.childElementCount) return;
  const notice = document.createElement("div");
  notice.className = "remote-notice";
  notice.setAttribute("role", "status");
  notices.append(notice);
  if (typeof WebTransport === "undefined") {
    notice.textContent = "Remote windows require WebTransport.";
    return;
  }
  const views = new Map<string, View>();
  const dismissed = new Set<string>();
  const pending = new Map<number, string>();
  let snapshot: Snapshot | undefined;
  let attached: Attachment | undefined;
  let retry = 0;
  let stopped = false;

  const command = (window: string, kind: string, data?: Record<string, string | number>) => attached?.send({ command: { window, kind, ...data } });
  const resetFrame = (view: View, keepPixels = false) => {
    if (view.drawnRevision !== undefined) command(view.info.id, "releaseInput");
    view.drawnRevision = undefined;
    if (!keepPixels && (view.canvas.width || view.canvas.height)) view.canvas.width = view.canvas.height = 0;
  };
  function stopWatch(view: View, keepPixels = false) {
    if (view.watch !== undefined) attached?.send({ unwatch: view.info.id });
    view.watch = undefined;
    resetFrame(view, keepPixels);
  }
  function syncWatch(view: View) {
    const id = view.info.id;
    const visible = !document.hidden && view.canvas.getClientRects().length > 0;
    if (!visible || !attached || view.info.state !== "ready") {
      stopWatch(view);
    } else if (view.watch === undefined) {
      view.streamFailed = false;
      view.watch = attached.send({ watch: id });
    }
    view.refresh();
  }
  function windowKey(id: string) { return JSON.stringify([path, snapshot!.id, snapshot!.generation, id]); }
  function upsert(info: WindowInfo) {
    const appearance = { title: info.title, iconPng: info.iconPng, modalFor: info.modal && info.parentId ? windowKey(info.parentId) : undefined };
    const existing = views.get(info.id);
    if (existing) {
      // Get a fresh first frame for the revision; keep the old pixels visible, but not interactive.
      if (existing.info.content.revision !== info.content.revision) stopWatch(existing, info.state === "ready");
      if (existing.info.can.input && !info.can.input) command(info.id, "releaseInput");
      existing.info = info;
      existing.shell.update(appearance);
      syncWatch(existing);
      existing.syncResize();
      return;
    }
    if (dismissed.has(info.id)) return;
    const panel = document.createElement("div");
    panel.className = "remote-content";
    panel.dataset.remoteWindow = info.id;
    if (info.parentId) panel.dataset.remoteParent = info.parentId;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    canvas.tabIndex = 0;
    const status = document.createElement("div");
    status.className = "remote-status";
    status.setAttribute("role", "status");
    panel.append(canvas, status);
    const refresh = () => {
      const label = view.info.title;
      if (canvas.getAttribute("aria-label") !== label) canvas.setAttribute("aria-label", label);
      const text = !attached ? "Reconnecting…" : view.info.state !== "ready" ? "Window unavailable" :
        view.streamFailed ? "Window stream unavailable" : view.drawnRevision === undefined ? (canvas.width ? "Resizing…" : "Waiting for window…") :
        view.info.can.input ? "" : "View only";
      if (status.textContent !== text) status.textContent = text;
    };
    const liveInput = () => attached && !document.hidden && view.info.can.input && view.info.state === "ready" && view.drawnRevision === view.info.content.revision;
    const release = () => { command(info.id, "releaseInput"); };
    canvas.addEventListener("focus", () => { if (liveInput()) command(info.id, "focus"); });
    canvas.addEventListener("blur", release);
    for (const phase of ["down", "up"] as const) {
      canvas.addEventListener(`key${phase}` as "keydown" | "keyup", (event) => {
        if (!liveInput() || event.key === "Tab" || event.isComposing) return;
        event.preventDefault();
        if (phase === "down") command(info.id, "focus");
        command(info.id, "key", { code: event.code, phase });
      });
      canvas.addEventListener(`pointer${phase}` as "pointerdown" | "pointerup", (event) => {
        if (!liveInput() || !event.isPrimary || event.button < 0 || event.button > 2) return;
        const point = contentPoint(event.clientX, event.clientY, canvas.getBoundingClientRect(), canvas, view.info.content);
        if (!point) {
          if (phase === "up") release();
          return;
        }
        event.preventDefault();
        if (phase === "down") {
          canvas.focus({ preventScroll: true });
          command(info.id, "focus");
          canvas.setPointerCapture(event.pointerId);
        }
        command(info.id, "pointer", { ...point, button: event.button, phase, revision: view.info.content.revision });
      });
    }
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("contextmenu", (event) => { if (liveInput()) event.preventDefault(); });
    let pointerFrame = 0;
    canvas.addEventListener("pointermove", (event) => {
      if (snapshot?.mode !== "managed" || !event.isPrimary || !liveInput() || document.activeElement !== canvas) return;
      cancelAnimationFrame(pointerFrame);
      pointerFrame = requestAnimationFrame(() => {
        if (!liveInput() || document.activeElement !== canvas) return;
        const point = contentPoint(event.clientX, event.clientY, canvas.getBoundingClientRect(), canvas, view.info.content);
        if (point) command(info.id, "pointer", { ...point, phase: "move", revision: view.info.content.revision });
      });
    });
    canvas.addEventListener("wheel", (event) => {
      if (snapshot?.mode !== "managed" || !liveInput()) return;
      const point = contentPoint(event.clientX, event.clientY, canvas.getBoundingClientRect(), canvas, view.info.content);
      if (!point) return;
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      command(info.id, "focus");
      command(info.id, "scroll", { ...point, deltaY: event.deltaY, revision: view.info.content.revision });
    }, { passive: false });
    let resizeTimer = 0;
    let lastSize = "";
    let sizedConnection: Attachment | undefined;
    function syncResize() {
      const connection = attached;
      const { clientWidth: width, clientHeight: height } = canvas;
      if (!connection || !view.info.can.resize || view.info.modal || document.hidden || !width || !height) {
        clearTimeout(resizeTimer);
        sizedConnection = undefined;
        return;
      }
      const target = remoteResizeTarget({ width, height }, snapshot?.resizeLimit);
      const size = `${target.width}x${target.height}`;
      if (sizedConnection === connection && lastSize === size) return;
      sizedConnection = connection;
      lastSize = size;
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (attached === connection && !document.hidden && canvas.clientWidth && canvas.clientHeight && view.info.can.resize && !view.info.modal &&
            (view.info.content.width !== target.width || view.info.content.height !== target.height)) {
          command(info.id, "resize", target);
        }
      }, 120);
    }
    const observer = new ResizeObserver(() => {
      syncWatch(view);
      syncResize();
    });
    const shell = openWindow(windowKey(info.id), appearance, info.content, panel, {
      activate: () => queueMicrotask(() => {
        if (canvas.closest(".desktop-window[data-focused]")) canvas.focus({ preventScroll: true });
      }),
      canClose() {
        if (snapshot?.mode === "managed" && view.info.can.requestClose) {
          const id = command(info.id, "requestClose");
          if (id !== undefined) pending.set(id, `${label}: could not close the app.`);
          return false;
        }
        dismissed.add(info.id);
        return true;
      },
      dispose() {
        release();
        views.delete(info.id);
        stopWatch(view);
        clearTimeout(resizeTimer);
        cancelAnimationFrame(pointerFrame);
        observer.disconnect();
      },
    });
    const view: View = { info, canvas, refresh, syncResize, shell };
    views.set(info.id, view);
    observer.observe(canvas);
    syncWatch(view);
  }
  function reconcile(next: Snapshot, connection: Attachment) {
    const replace = snapshot?.id !== next.id || snapshot.generation !== next.generation;
    if (replace) dismissed.clear();
    const present = new Set(next.windows.map((win) => win.id));
    for (const [id, view] of views) if (replace || !present.has(id)) view.shell.remove();
    snapshot = next;
    attached = connection;
    publishApps?.(next.apps, (app) => {
      const request = attached?.send({ command: { kind: "launch", window: "", app } });
      if (request !== undefined) pending.set(request, `${label}: could not launch the app.`);
    });
    for (const window of next.windows) upsert(window);
  }

  async function play(connection: Attachment, stream: ReadableStream<Uint8Array>) {
    const reader = stream.getReader();
    const read = streamBytes(reader);
    let ended: (() => void) | undefined;
    try {
      const prefix = await read(4);
      if (!prefix || attached !== connection) return;
      const watch = new DataView(prefix.buffer).getUint32(0);
      const view = [...views.values()].find((candidate) => candidate.watch === watch);
      if (!view) return;
      const current = () => attached === connection && view.watch === watch && views.get(view.info.id) === view;
      ended = () => {
        if (!current()) return;
        view.streamFailed = true;
        resetFrame(view);
        view.refresh();
      };
      while (current()) {
        const header = await read(16);
        if (!header || !current()) break;
        const fields = new DataView(header.buffer);
        const revision = fields.getUint32(0), width = fields.getUint32(4), height = fields.getUint32(8), length = fields.getUint32(12);
        if (!width || width > 4096 || !height || height > 4096 || length < 24 || length > maxPNG) return;
        const bytes = await read(length);
        if (!bytes || !current()) return;
        if (revision !== view.info.content.revision) continue;
        const png = new DataView(bytes.buffer);
        // Check IHDR before decoding so the PNG cannot claim a larger canvas than its frame header.
        if (png.getUint32(12) !== 0x49484452 || png.getUint32(16) !== width || png.getUint32(20) !== height) return;
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        try {
          if (!current() || revision !== view.info.content.revision || bitmap.width !== width || bitmap.height !== height) continue;
          view.canvas.width = width;
          view.canvas.height = height;
          view.canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
          view.drawnRevision = revision;
          view.refresh();
        } finally { bitmap.close(); }
      }
    } finally {
      ended?.();
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async function connect() {
    if (stopped) return;
    notice.textContent = `${label}: connecting…`;
    let transport: WebTransport | undefined;
    let timeout = 0;
    try {
      const url = new URL(path, location.origin);
      const options = await previewTransportOptions(url.hostname);
      if (stopped) return;
      const current = transport = new WebTransport(url, options);
      void current.closed.catch(() => {});
      timeout = window.setTimeout(() => current.close(), 8000);
      await current.ready;
      const control = await current.createBidirectionalStream();
      const writer = control.writable.getWriter();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let sequence = 0;
      const write = (data: object) => writer.write(encoder.encode(JSON.stringify(data) + "\n"));
      const connection: Attachment = { transport: current, send(body) {
        const id = ++sequence;
        void write({ id, ...body }).catch(() => current.close());
        return id;
      } };
      const media = current.incomingUnidirectionalStreams.getReader();
      void (async () => {
        try {
          for (;;) {
            const next = await media.read();
            if (next.done) return;
            void play(connection, next.value).catch(() => {});
          }
        } finally { media.releaseLock(); }
      })().catch(() => current.close());
      await write({ version });
      const reader = control.readable.getReader();
      let buffered = "";
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffered += decoder.decode(chunk.value, { stream: true });
          let end: number;
          while ((end = buffered.indexOf("\n")) >= 0) {
            if (end > 256 * 1024) throw new Error("Oversized remote desktop event");
            const msg = JSON.parse(buffered.slice(0, end)) as Message;
            buffered = buffered.slice(end + 1);
            if (!attached) {
              if (!msg.snapshot || msg.version !== version) throw new Error("Unsupported remote desktop protocol");
              clearTimeout(timeout);
              retry = 0;
              notice.textContent = "";
              reconcile(msg.snapshot, connection);
            } else if (msg.event?.upsert) upsert(msg.event.upsert);
            else if (msg.event?.remove) views.get(msg.event.remove)?.shell.remove();
            else if (msg.reply !== undefined) {
              const error = pending.get(msg.reply);
              pending.delete(msg.reply);
              if (error) notice.textContent = msg.error ? error : "";
              const failed = msg.error && [...views.values()].find((view) => view.watch === msg.reply);
              if (failed) {
                failed.streamFailed = true;
                resetFrame(failed);
                failed.refresh();
              }
            }
          }
          if (buffered.length > 256 * 1024) throw new Error("Oversized remote desktop event");
        }
      } finally { reader.releaseLock(); }
    } catch {
      // Reattach without replaying commands or holding old frame subscriptions.
    } finally {
      clearTimeout(timeout);
      attached = undefined;
      pending.clear();
      publishApps?.(snapshot?.apps ?? []);
      transport?.close();
      for (const view of views.values()) syncWatch(view);
      if (!stopped) {
        notice.textContent = `${label}: disconnected. Retrying…`;
        window.setTimeout(connect, Math.min(5000, 500 * 2 ** Math.min(retry++, 4)));
      }
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) command("", "releaseInput");
    for (const view of views.values()) {
      syncWatch(view);
      view.syncResize();
    }
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) stopped = true;
    attached?.transport.close();
  });
  void connect();
}
