import { expect, test } from "bun:test";
import { safeHTMLStyle } from "./browser-html";

test("preserves layout styles without permitting page CSS to fetch resources", () => {
  expect(safeHTMLStyle("display", "flex")).toBe(true);
  expect(safeHTMLStyle("grid-template-columns", "300px 500px")).toBe(true);
  expect(safeHTMLStyle("color", "rgb(0, 0, 0)")).toBe(true);
  expect(safeHTMLStyle("background-image", "url(https://example.com/pixel)")).toBe(false);
  expect(safeHTMLStyle("color", "url(https://example.com/pixel)")).toBe(false);
  expect(safeHTMLStyle("color", "red; background: url(https://example.com)")).toBe(false);
  expect(safeHTMLStyle("color", "u\\72l(https://example.com)")).toBe(false);
});
