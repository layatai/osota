// Window layouts and snap zones inspired by Rectangle (https://github.com/rxhanson/Rectangle).
// Geometry is implemented independently for Osota’s desktop work area.
import type { Shortcut } from "./shared";

export type Bounds = { x: number; y: number; width: number; height: number };
type Tile = readonly [left: number, top: number, right: number, bottom: number];
const tiles = {
  left: [0, 0, 1 / 2, 1], right: [1 / 2, 0, 1, 1], top: [0, 0, 1, 1 / 2], bottom: [0, 1 / 2, 1, 1],
  topLeft: [0, 0, 1 / 2, 1 / 2], topRight: [1 / 2, 0, 1, 1 / 2],
  bottomLeft: [0, 1 / 2, 1 / 2, 1], bottomRight: [1 / 2, 1 / 2, 1, 1],
  firstThird: [0, 0, 1 / 3, 1], centerThird: [1 / 3, 0, 2 / 3, 1], lastThird: [2 / 3, 0, 1, 1],
  firstTwoThirds: [0, 0, 2 / 3, 1], lastTwoThirds: [1 / 3, 0, 1, 1], maximize: [0, 0, 1, 1],
} as const satisfies Record<string, Tile>;
export type WindowLayout = keyof typeof tiles | "center";
type LayoutAction = { action: WindowLayout | "restore"; label: string; shortcut?: Shortcut };
const chord = (key: string): Shortcut => ({ key, modifiers: ["control", "option"] });
export const windowLayouts: readonly (readonly LayoutAction[])[] = [
  [
    { action: "left", label: "Left Half", shortcut: chord("ArrowLeft") },
    { action: "right", label: "Right Half", shortcut: chord("ArrowRight") },
    { action: "top", label: "Top Half", shortcut: chord("ArrowUp") },
    { action: "bottom", label: "Bottom Half", shortcut: chord("ArrowDown") },
  ], [
    { action: "topLeft", label: "Top Left" }, { action: "topRight", label: "Top Right" },
    { action: "bottomLeft", label: "Bottom Left" }, { action: "bottomRight", label: "Bottom Right" },
  ], [
    { action: "firstThird", label: "First Third" }, { action: "centerThird", label: "Center Third" }, { action: "lastThird", label: "Last Third" },
    { action: "firstTwoThirds", label: "First Two Thirds" }, { action: "lastTwoThirds", label: "Last Two Thirds" },
  ], [
    { action: "center", label: "Center" },
    { action: "maximize", label: "Maximize", shortcut: chord("Enter") },
    { action: "restore", label: "Restore Previous Size", shortcut: chord("Backspace") },
  ],
];

export function fitBounds(area: Bounds, bounds: Bounds, minWidth: number, minHeight: number, mode: "contained" | "floating" = "contained"): Bounds {
  // Fit the app minimum unless the work area itself is smaller.
  const width = Math.trunc(Math.min(area.width, Math.max(minWidth, bounds.width)));
  const height = Math.trunc(Math.min(area.height, Math.max(minHeight, bounds.height)));
  // Keep a draggable strip above the Dock, even for the taller unified title bars.
  const visibleWidth = mode === "floating" ? Math.min(width, 128) : width;
  const visibleHeight = mode === "floating" ? Math.min(height, 52) : height;
  return {
    width, height,
    x: Math.trunc(Math.max(area.x + visibleWidth - width, Math.min(bounds.x, area.x + area.width - visibleWidth))),
    y: Math.trunc(Math.max(area.y, Math.min(bounds.y, area.y + area.height - visibleHeight))),
  };
}

export function layoutBounds(layout: WindowLayout, area: Bounds, original: Bounds, minWidth: number, minHeight: number): Bounds {
  if (layout === "center") {
    const { width, height } = fitBounds(area, original, minWidth, minHeight);
    return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
  }
  const [left, top, right, bottom] = tiles[layout];
  const x = Math.round(left * area.width), y = Math.round(top * area.height);
  const width = Math.round(right * area.width) - x, height = Math.round(bottom * area.height) - y;
  const w = Math.max(width, minWidth), h = Math.max(height, minHeight);
  return fitBounds(area, {
    x: area.x + x - Math.round((w - width) * (left + right) / 2),
    y: area.y + y - Math.round((h - height) * (top + bottom) / 2),
    width: w, height: h,
  }, minWidth, minHeight);
}

export function snapTarget(x: number, y: number, width: number, height: number): WindowLayout | undefined {
  if (x < 0 || y < 0 || x > width || y > height) return;
  const edge = Math.min(18, width / 6, height / 6);
  const side = x <= edge ? "left" : x >= width - edge ? "right" : undefined;
  if (y <= edge) return side === "left" ? "topLeft" : side === "right" ? "topRight" : "maximize";
  if (y >= height - edge) {
    if (side) return side === "left" ? "bottomLeft" : "bottomRight";
    return x < width / 3 ? "firstThird" : x >= width * 2 / 3 ? "lastThird" : "centerThird";
  }
  return side;
}
