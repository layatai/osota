import { expect, test } from "bun:test";
import { modalStack } from "./window-modal";

const parent = { key: "editor", z: 1 };
const first = { key: "save", modalFor: "editor", z: 2 };
const other = { key: "terminal", z: 3 };
const second = { key: "save-as", modalFor: "editor", z: 4 };
const overwrite = { key: "overwrite", modalFor: "save-as", z: 5 };
const windows = new Map([parent, first, other, second, overwrite].map(w => [w.key, w]));

test("a modal stack routes focus to the topmost nested dialog without including unrelated apps", () => {
  expect(modalStack(windows, parent)).toEqual([parent, second, overwrite]);
  expect(modalStack(windows, second)).toEqual([parent, second, overwrite]);
  expect(modalStack(windows, other)).toEqual([other]);
  const closed = new Map(windows);
  closed.delete(overwrite.key);
  closed.delete(second.key);
  expect(modalStack(closed, parent)).toEqual([parent, first]);
});

test("ignores missing relations and does not loop on a malformed cycle", () => {
  const a = { key: "a", z: 1, modalFor: "b" };
  const b = { key: "b", z: 2, modalFor: "a" };
  expect(modalStack(new Map([[a.key, a]]), a)).toEqual([a]);
  expect(modalStack(new Map([[a.key, a], [b.key, b]]), a)).toEqual([b, a]);
});
