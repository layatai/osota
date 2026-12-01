import { expect, test } from "bun:test";
import { contentPoint } from "./remote-windows";

test("remote pointer maps through the displayed frame, not the letterbox", () => {
  const box = { left: 10, top: 20, width: 400, height: 400 };
  const pixels = { width: 640, height: 360 };
  const logical = { width: 320, height: 180 };
  expect(contentPoint(210, 220, box, pixels, logical)).toEqual({ x: 160, y: 90 });
  expect(contentPoint(210, 40, box, pixels, logical)).toBeUndefined();
  expect(contentPoint(410, 220, box, pixels, logical)).toBeUndefined();
  expect(contentPoint(210, 220, box, { width: 0, height: 0 }, logical)).toBeUndefined();
});
