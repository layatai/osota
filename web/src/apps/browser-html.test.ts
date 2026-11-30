import { expect, test } from "bun:test";
import { htmlFallbackMessage } from "./browser-html";

test("only substantial omissions trigger the Interactive fallback", () => {
  expect(htmlFallbackMessage({ nodes: [], partial: true })).toBeUndefined();
  expect(htmlFallbackMessage({ nodes: [], partial: true, fallback: "media" })).toContain("contains media");
  expect(htmlFallbackMessage({ nodes: [], partial: true, fallback: "complexity" })).toContain("too complex");
});
