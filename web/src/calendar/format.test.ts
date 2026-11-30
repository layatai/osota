import { expect, test } from "bun:test";
import { addMonths, dayKey, formatPattern, isoWeek, monthGrid } from "./format";

const friday = new Date(2017, 0, 13, 21, 54); // Itsycal's own examples use this moment

test("formats Itsycal-style clock patterns", () => {
  expect(formatPattern("h:mm", friday)).toBe("9:54");
  expect(formatPattern("H:mm", friday)).toBe("21:54");
  expect(formatPattern("yyyy-MM-dd", friday)).toBe("2017-01-13");
  expect(formatPattern("'Week' w, 'day' D", friday)).toBe("Week 2, day 13");
  expect(formatPattern("h 'o''clock' a", friday)).toBe("9 o'clock PM");
});

test("ISO week numbers cross year boundaries", () => {
  expect(isoWeek(new Date(2021, 0, 3))).toBe(53); // Sunday belongs to 2020's last week
  expect(isoWeek(new Date(2021, 0, 4))).toBe(1);
  expect(isoWeek(new Date(2026, 10, 30))).toBe(49);
});

test("month grid honors the first day of week", () => {
  const sunday = monthGrid(new Date(2026, 10, 15), 0);
  const monday = monthGrid(new Date(2026, 10, 15), 1);
  expect(sunday).toHaveLength(42);
  expect(dayKey(sunday[0]!)).toBe("2026-11-01"); // Nov 1 2026 is a Sunday
  expect(dayKey(monday[0]!)).toBe("2026-10-26");
});

test("adding months clamps to the month's last day", () => {
  expect(dayKey(addMonths(new Date(2026, 0, 31), 1))).toBe("2026-02-28");
  expect(dayKey(addMonths(new Date(2026, 2, 15), -12))).toBe("2025-03-15");
});
