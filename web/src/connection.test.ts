import { expect, test } from "bun:test";
import { connectionMessage } from "./connection";

test("connection notice distinguishes access, transport, and reachability failures", () => {
  expect(connectionMessage(403)).toContain("access denied");
  expect(connectionMessage(421)).toContain("requires HTTP/3");
  expect(connectionMessage(503)).toContain("server is unavailable");
  expect(connectionMessage()).toContain("Can’t reach Osota");
  expect(connectionMessage(undefined, false)).toBe("This device is offline.");
});
