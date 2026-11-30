const rasterTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

export function browserHTMLImages(root: HTMLElement, request: (id: number) => void) {
  const cached = new Map<number, string>();
  const elements = new Map<number, HTMLImageElement[]>();
  let ids = new WeakMap<Element, number>();
  const inFlight = new Set<number>();
  const waiting = new Set<number>();
  const missing = new Set<number>();
  function pump() {
    for (const id of waiting) {
      if (inFlight.size >= 3) break;
      waiting.delete(id);
      inFlight.add(id);
      request(id);
    }
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const id = ids.get(entry.target);
      if (entry.isIntersecting && id !== undefined && !cached.has(id) && !missing.has(id) && !inFlight.has(id)) waiting.add(id);
    }
    pump();
  }, { root, rootMargin: "160px" });
  function begin() {
    observer.disconnect();
    elements.clear();
    ids = new WeakMap();
    waiting.clear();
  }
  return {
    begin,
    observe(element: HTMLImageElement, id: number) {
      const list = elements.get(id) ?? [];
      list.push(element);
      elements.set(id, list);
      const source = cached.get(id);
      if (source) element.src = source;
      else if (!inFlight.has(id) && !missing.has(id)) {
        ids.set(element, id);
        observer.observe(element);
      }
    },
    receive(id: number, mime?: string, data?: string) {
      if (!inFlight.delete(id)) return;
      if (mime && rasterTypes.has(mime) && data && data.length <= 1400000) {
        const source = `data:` + mime + ";base64," + data;
        cached.set(id, source);
        if (cached.size > 32) cached.delete(cached.keys().next().value!);
        for (const element of elements.get(id) ?? []) element.src = source;
      } else {
        missing.add(id);
      }
      pump();
    },
    reset() {
      begin();
      cached.clear();
      inFlight.clear();
      missing.clear();
    },
  };
}
