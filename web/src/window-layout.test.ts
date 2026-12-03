import { expect, test } from "bun:test";
import { fitBounds, layoutBounds, snapTarget } from "./window-layout";

const area = { x: 8, y: 8, width: 1001, height: 701 };
const original = { x: 41, y: 63, width: 420, height: 280 };

test("halves and thirds share an edge on odd-sized desktops", () => {
  const place = (layout: Parameters<typeof layoutBounds>[0]) => layoutBounds(layout, area, original, 0, 0);
  const left = place("left"), right = place("right");
  expect(left.x + left.width).toBe(right.x);
  expect(right.x + right.width).toBe(area.x + area.width);
  const topRight = place("topRight"), bottomRight = place("bottomRight");
  expect(topRight.y + topRight.height).toBe(bottomRight.y);
  expect(bottomRight.y + bottomRight.height).toBe(area.y + area.height);
  const first = place("firstThird"), middle = place("centerThird"), last = place("lastThird");
  expect(first.x + first.width).toBe(middle.x);
  expect(middle.x + middle.width).toBe(last.x);
  expect(last.x + last.width).toBe(area.x + area.width);
});

test("anchoring respects window minimums and keeps windows on screen", () => {
  expect(layoutBounds("right", area, original, 600, 240)).toEqual({ x: 409, y: 8, width: 600, height: 701 });
  expect(layoutBounds("topLeft", area, original, 1100, 900)).toEqual(area);
  expect(layoutBounds("center", area, original, 400, 200)).toEqual({ x: 299, y: 219, width: 420, height: 280 });
});

test("floating windows can overflow both sides and the bottom without losing the title bar", () => {
  const move = (x: number, y: number) => fitBounds(area, { ...original, x, y }, 360, 240, "floating");
  expect(move(-100, 600)).toEqual({ ...original, x: -100, y: 600 });
  expect(move(-2000, -2000)).toEqual({ ...original, x: area.x + 128 - original.width, y: area.y });
  expect(move(2000, 2000)).toEqual({ ...original, x: area.x + area.width - 128, y: area.y + area.height - 52 });
  const tiny = { x: 8, y: 8, width: 60, height: 40 };
  expect(fitBounds(tiny, original, 360, 240, "floating")).toEqual(tiny);
});

test("drag targets prefer corners, leave the interior alone, and follow the bottom thirds", () => {
  expect(snapTarget(4, 4, 1000, 700)).toBe("topLeft");
  expect(snapTarget(990, 690, 1000, 700)).toBe("bottomRight");
  expect(snapTarget(12, 350, 1000, 700)).toBe("left");
  expect(snapTarget(500, 12, 1000, 700)).toBe("maximize");
  expect(snapTarget(200, 694, 1000, 700)).toBe("firstThird");
  expect(snapTarget(500, 694, 1000, 700)).toBe("centerThird");
  expect(snapTarget(800, 694, 1000, 700)).toBe("lastThird");
  expect(snapTarget(500, 350, 1000, 700)).toBeUndefined();
  expect(snapTarget(500, -1, 1000, 700)).toBeUndefined();
});
