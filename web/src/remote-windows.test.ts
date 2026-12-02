import { expect, test } from "bun:test";
import { contentPoint, remoteResizeTarget } from "./remote-windows";

test("native resize fills the shell or fits the same aspect inside the agent limits", () => {
  const wideWindow = { width: 2520, height: 1120 };
  expect(remoteResizeTarget(wideWindow, { width: 2560, height: 1440 })).toEqual(wideWindow);
  expect(remoteResizeTarget(wideWindow)).toEqual({ width: 1440, height: 640 });
  expect(remoteResizeTarget({ width: 768, height: 1600 }, { width: 1920, height: 1080 })).toEqual({ width: 518, height: 1080 });
  expect(remoteResizeTarget({ width: 80, height: 50 })).toEqual({ width: 120, height: 80 });
});

test("remote pointer maps through the displayed frame, not the letterbox", () => {
  const box = { left: 10, top: 20, width: 400, height: 400 };
  const pixels = { width: 640, height: 360 };
  const logical = { width: 320, height: 180 };
  expect(contentPoint(210, 220, box, pixels, logical)).toEqual({ x: 160, y: 90 });
  expect(contentPoint(210, 40, box, pixels, logical)).toBeUndefined();
  expect(contentPoint(410, 220, box, pixels, logical)).toBeUndefined();
  expect(contentPoint(210, 220, box, { width: 0, height: 0 }, logical)).toBeUndefined();
});
