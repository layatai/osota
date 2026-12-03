import { expect, test } from "bun:test";
import { isMobileShell, isTaskbarShell, readPins } from "./desktop-shell";
import type { AppName } from "./shared";

test("pins include only installed built-in app IDs, with a default on first use", () => {
  const apps: AppName[] = ["notes", "files", "settings"];
  expect(readPins(apps, null)).toEqual(["files", "settings"]);
  expect(readPins(apps, ["notes", "notes", "browser", "not-an-app", {}])).toEqual(["notes"]);
  expect(readPins(apps, [])).toEqual([]);
});

test("only the phone presets use Home and Recents navigation", () => {
  expect(isMobileShell("ios")).toBe(true);
  expect(isMobileShell("android")).toBe(true);
  expect(isMobileShell("gnome")).toBe(false);
  expect(isMobileShell("osota")).toBe(false);
  expect(isTaskbarShell("kde")).toBe(true);
  expect(isTaskbarShell("win2k")).toBe(true);
  expect(isTaskbarShell("android")).toBe(false);
});
