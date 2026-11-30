import { expect, test } from "bun:test";
import { parseWebApp } from "./desktop-settings";

test("normalizes absolute website shortcuts and preserves paths and fragments", () => {
  expect(parseWebApp("  Dashboard ", " https://DASHBOARD.example:443/app?view=mine#today ")).toEqual({
    label: "Dashboard",
    url: "https://dashboard.example/app?view=mine#today",
  });
  expect(parseWebApp("Local app", "http://localhost:4000")?.url).toBe("http://localhost:4000/");
});

test("rejects missing names, unsafe schemes, relative URLs and embedded credentials", () => {
  expect(parseWebApp(" ", "https://example.com")).toBeUndefined();
  expect(parseWebApp("x".repeat(61), "https://example.com")).toBeUndefined();
  for (const url of ["javascript:void(0)", "data:text/html,hello", "file:///home/a", "//example.com", "/app", "https:example.com", "https://user:password@example.com", "https://"]) {
    expect(parseWebApp("App", url)).toBeUndefined();
  }
});
