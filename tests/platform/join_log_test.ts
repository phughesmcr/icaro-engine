// src/platform/join_log.ts: the servers' lines about connections and refused
// joins.

import { assertEquals } from "@std/assert";
import {
  JOIN_LOG_CONNECTIONS,
  JOIN_LOG_REFUSALS,
  joinLog,
  joinLogClean,
  joinLogConnection,
} from "../../src/platform/join_log.ts";

/** The lines fn writes with the room server's quiet filter on. */
function quietLines(fn: () => void): string[] {
  const global = globalThis as { __ICARO_QUIET_LOGS?: boolean };
  const previous = global.__ICARO_QUIET_LOGS;
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => lines.push(args.join(" "));
  global.__ICARO_QUIET_LOGS = true;
  try {
    fn();
  } finally {
    console.log = original;
    global.__ICARO_QUIET_LOGS = previous;
  }
  return lines;
}

Deno.test("joinLog writes one line past the quiet filter, with the address only when given", () => {
  assertEquals(
    quietLines(() => {
      joinLog("Join refused", "10.0.0.1:5", "test reason");
      joinLog("Join refused", "", "test reason", "8 open");
    }),
    [
      "Join refused: 10.0.0.1:5: test reason",
      "Join refused: test reason (8 open)",
    ],
  );
});

Deno.test("outside text can't end a line, hold control characters or run long", () => {
  const forged = "a\r\nConnection from 6.6.6.6:1\x1b[2J\x85\x9b\u2028\u202e%s";
  assertEquals(
    quietLines(() => joinLog("Join dropped", "x\ny", "forged", forged)),
    ["Join dropped: x?y: forged (a??Connection from 6.6.6.6:1?[2J????%s)"],
  );
  assertEquals(joinLogClean("z".repeat(1_000_000)), "z".repeat(120) + "...");
});

Deno.test("a flood of one reason is cut off and counted, and hides no other", () => {
  const realNow = performance.now;
  const start = performance.now();
  const flood = () => {
    for (let i = 0; i < 500; i++) joinLog("Join refused", "", "flood", "n" + i);
  };
  try {
    performance.now = () => start;
    assertEquals(quietLines(flood).length, JOIN_LOG_REFUSALS);
    assertEquals(
      quietLines(() => joinLog("Join refused", "", "server is full")),
      ["Join refused: server is full"],
    );

    performance.now = () => start + 60_000;
    const lines = quietLines(flood);
    assertEquals(lines.length, JOIN_LOG_REFUSALS);
    assertEquals(lines[0], "Join refused (490 more not logged): flood (n0)");
    assertEquals(lines[1], "Join refused: flood (n1)");
  } finally {
    performance.now = realNow;
  }
});

Deno.test("connections opened and closed have a budget each", () => {
  const lines = quietLines(() => {
    for (let i = 0; i < 500; i++) {
      joinLogConnection("Connection from", "10.0.0.1:" + i);
      joinLogConnection("Connection closed:", "10.0.0.1:" + i);
    }
  });
  assertEquals(lines.length, 2 * JOIN_LOG_CONNECTIONS);
  assertEquals(lines[0], "Connection from 10.0.0.1:0");
  assertEquals(lines[1], "Connection closed: 10.0.0.1:0");
});
