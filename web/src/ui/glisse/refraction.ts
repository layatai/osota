// Bezel refraction adapted from Glisse's lens.ts (91ea5e9), MIT, Kelvin Zhang.
// See LICENSE-GLISSE in this directory.
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// A ray through the rounded bezel bends at the glass/air boundary (index 1.5).
const bezel = Float32Array.from({ length: 256 }, (_, i) => {
  const t = Math.max(0.004, i / 255);
  const surface = (1 - (1 - t) ** 4) ** 0.25;
  const incident = Math.atan((1 - t) ** 3 / surface ** 3);
  return Math.tan(incident - Math.asin(Math.sin(incident) / 1.5)) * (0.6 + surface);
});
const peak = Math.max(...bezel);

/** A rounded rectangle's inward pull: red moves across, green moves down. */
export function bezelMap(width: number, height: number, radius: number) {
  const halfWidth = width / 2, halfHeight = height / 2;
  radius = clamp(radius, 0, Math.min(halfWidth, halfHeight));
  const depth = Math.min(36, 0.3 * Math.min(width, height));
  const turn = Math.min(Math.max(radius, depth), halfWidth, halfHeight);
  const density = Math.min(1, 768 / Math.max(width, height));
  const columns = Math.max(1, Math.round(width * density)), rows = Math.max(1, Math.round(height * density));
  const pixels = new Uint8ClampedArray(columns * rows * 4);
  for (let row = 0; row < rows; row++) {
    const y = (row + 0.5) * height / rows - halfHeight;
    for (let column = 0; column < columns; column++) {
      const x = (column + 0.5) * width / columns - halfWidth;
      const i = (row * columns + column) * 4;
      const u = Math.abs(x) - halfWidth, v = Math.abs(y) - halfHeight;
      const qx = u + radius, qy = v + radius;
      const edge = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      pixels[i] = pixels[i + 1] = 128;
      pixels[i + 3] = 255;
      if (edge >= 0 || edge <= -depth) continue;
      const a = u + turn, b = v + turn;
      const length = a > 0 && b > 0 ? Math.hypot(a, b) : 0;
      const across = length ? a / length : Number(a > b);
      const down = length ? b / length : Number(b >= a);
      const at = -edge / depth * 255, sample = Math.floor(at);
      const pull = (bezel[sample] + (bezel[Math.min(255, sample + 1)] - bezel[sample]) * (at - sample)) / peak;
      pixels[i] = 127.5 - Math.sign(x) * across * pull * 127.5;
      pixels[i + 1] = 127.5 - Math.sign(y) * down * pull * 127.5;
    }
  }
  return { columns, rows, pixels, strength: 2 * depth };
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

let nextFilter = 0;

/** Adds Glisse's rounded-bezel refraction; CSS frost is the fallback. */
export function attachRefraction(surface: HTMLElement): () => void {
  // shortcut: Glisse's DOM backdrop path is Chromium-only; port its drawn renderer for cross-browser refraction.
  if (!/Chrom(?:e|ium)\//.test(navigator.userAgent) || !CSS.supports("backdrop-filter", 'url("#glass")')) return () => {};
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const root = svg("svg", { width: 0, height: 0, "aria-hidden": "true", class: "glisse-filter" });
  const defs = svg("defs", {});
  const filter = svg("filter", { x: 0, y: 0, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
  const map = svg("feImage", { x: 0, y: 0, preserveAspectRatio: "none", result: "bezel" });
  const displacement = svg("feDisplacementMap", { x: 0, y: 0, in: "SourceGraphic", in2: "bezel", xChannelSelector: "R", yChannelSelector: "G" });
  filter.append(map, displacement);
  defs.append(filter);
  root.append(defs);

  let shape = "";
  let pending: ReturnType<typeof setTimeout> | undefined;
  const observer = new ResizeObserver(() => {
    clearTimeout(pending);
    const { offsetWidth: width, offsetHeight: height } = surface;
    if (!width || !height) return;
    const corner = getComputedStyle(surface).borderTopLeftRadius;
    const radius = (parseFloat(corner) || 0) * (corner.endsWith("%") ? Math.min(width, height) / 100 : 1);
    const key = `${width},${height},${radius}`;
    if (shape === key) {
      surface.style.setProperty("--glisse-refraction", `url("#${filter.id}")`);
      return;
    }
    const fit = () => {
      if (!root.isConnected) document.body.append(root);
      shape = key;
      const { columns, rows, pixels, strength } = bezelMap(width, height, radius);
      canvas.width = columns;
      canvas.height = rows;
      ctx.putImageData(new ImageData(pixels, columns, rows), 0, 0);
      for (const node of [filter, map, displacement]) {
        node.setAttribute("width", String(width));
        node.setAttribute("height", String(height));
      }
      map.setAttribute("href", canvas.toDataURL());
      displacement.setAttribute("scale", String(strength));
      // Chromium can keep the old SVG filter after a resize unless its URL changes.
      filter.id = `osota-glass-${++nextFilter}`;
      surface.style.setProperty("--glisse-refraction", `url("#${filter.id}")`);
    };
    if (!shape) fit();
    else {
      // Keep the frost while dragging instead of encoding a PNG per resize frame.
      surface.style.removeProperty("--glisse-refraction");
      pending = setTimeout(fit, 90);
    }
  });
  observer.observe(surface);
  return () => {
    observer.disconnect();
    clearTimeout(pending);
    root.remove();
    surface.style.removeProperty("--glisse-refraction");
  };
}
