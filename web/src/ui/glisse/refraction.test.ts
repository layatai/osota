import { expect, test } from "bun:test";
import { bezelMap } from "./refraction";

test("the bezel bends inward on all sides and leaves the middle flat", () => {
  const { columns, rows, pixels, strength } = bezelMap(120, 60, 20);
  const pixel = (x: number, y: number) => [...pixels.slice(4 * (y * columns + x), 4 * (y * columns + x) + 4)];
  expect(pixel(60, 30)).toEqual([128, 128, 0, 255]);
  expect(pixel(0, 0)).toEqual([128, 128, 0, 255]);
  expect(pixel(1, 30)[0]).toBeGreaterThan(128);
  expect(pixel(columns - 2, 30)[0]).toBeLessThan(128);
  expect(pixel(60, 1)[1]).toBeGreaterThan(128);
  expect(pixel(60, rows - 2)[1]).toBeLessThan(128);
  expect(strength).toBe(36);
});

test("large surfaces cap the displacement texture and bevel width", () => {
  const { columns, rows, strength } = bezelMap(2400, 1200, 20);
  expect([columns, rows, strength]).toEqual([768, 384, 72]);
});
