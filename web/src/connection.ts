import { APIError, request } from "./shared";

export function connectionMessage(status?: number, online = true): string {
  if (status === 403) return "Osota access denied. Check your Tailscale account.";
  if (status === 421) return "Osota requires HTTP/3. Check your browser and QUIC connection.";
  if (status !== undefined) return "The Osota server is unavailable.";
  return online ? "Can’t reach Osota. Check Tailscale and the host." : "This device is offline.";
}

// A long suspend, restored page, or network change can leave a transport looking open.
export function onResume(callback: (transportMayBeStale: boolean) => void, signal?: AbortSignal) {
  let hiddenAt = document.hidden ? Date.now() : undefined;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    else {
      const elapsed = hiddenAt === undefined ? 0 : Date.now() - hiddenAt;
      hiddenAt = undefined;
      callback(elapsed >= 10_000);
    }
  }, { signal });
  window.addEventListener("online", () => callback(true), { signal });
  window.addEventListener("pageshow", (event) => { if (event.persisted) callback(true); }, { signal });
}

export function monitorConnection(notice: HTMLElement) {
  let checking = false;
  async function check() {
    if (document.hidden || checking) return;
    checking = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    try {
      await request<void>("/api/health", { signal: controller.signal });
      notice.textContent = "";
    } catch (error) {
      notice.textContent = connectionMessage(error instanceof APIError ? error.status : undefined, navigator.onLine);
    } finally {
      clearTimeout(timeout);
      checking = false;
    }
  }
  onResume(() => void check());
  window.addEventListener("offline", () => { notice.textContent = connectionMessage(undefined, false); });
  window.setInterval(check, 10_000);
  void check();
}
