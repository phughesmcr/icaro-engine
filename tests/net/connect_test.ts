// The connect lifecycle the browser net drivers share (connect.ts)

import { assert, assertEqual } from "../support/assert.ts";
import { assertEquals } from "@std/assert";
import type { JoinFailure } from "../../src/net/framing.ts";

const { ConnectTimeoutError, NetConnectAttempt } = await import(
  "../../src/net/connect.ts"
);

function fakePipe() {
  return {
    closed: 0,
    close() {
      this.closed++;
    },
  };
}

Deno.test("a connect's deadline closes the pipes it tracks and rejects its wait", async () => {
  const attempt = new NetConnectAttempt(10, false);
  const tracked = fakePipe();
  const handedOver = fakePipe();
  attempt.track(tracked);
  attempt.track(handedOver);
  attempt.untrack(handedOver);

  let message: string | null = null;
  let timedOut = false;
  try {
    await attempt.wait(new Promise(() => {}));
  } catch (error) {
    message = error instanceof Error ? error.message : null;
    timedOut = error instanceof ConnectTimeoutError;
  } finally {
    attempt.finish();
  }

  assertEqual(message, "Connection timed out", "wait rejected");
  assert(timedOut, "a ConnectTimeoutError, which the drivers test for");
  assert(attempt.aborted === true, "aborted");
  assertEqual(tracked.closed, 1, "tracked pipe closed");
  assertEqual(handedOver.closed, 0, "untracked pipe left open");
});

Deno.test("a finished connect's deadline closes nothing", async () => {
  const attempt = new NetConnectAttempt(10, false);
  const pipe = fakePipe();
  attempt.track(pipe);
  attempt.finish();

  await new Promise((resolve) => setTimeout(resolve, 30));

  assert(attempt.aborted === false, "not aborted");
  assertEqual(pipe.closed, 0, "pipe left open");
});

const { netErrorMessage, netFailConnect, netFailConnectToMainMenu } =
  await import(
    "../../src/net/connect.ts"
  );
const { netPort } = await import("../../src/net/framing.ts");

Deno.test("netErrorMessage gives a printable string for any caught value", () => {
  assertEqual(netErrorMessage(new Error("boom")), "boom");
  assertEqual(netErrorMessage({ message: "plain" }), "plain");
  assertEqual(netErrorMessage("thrown string"), "thrown string");
  assertEqual(netErrorMessage(undefined), "undefined");
  assertEqual(netErrorMessage(null), "null");
  assertEqual(netErrorMessage(42), "42");
  assertEqual(netErrorMessage(Object.create(null)), "unknown error");
});

function withFakePort(fn: (calls: unknown[]) => void): void {
  const saved = {
    setKeyDestMenu: netPort.setKeyDestMenu,
    connectionError: netPort.connectionError,
    openMainMenu: netPort.openMainMenu,
  };
  const calls: unknown[] = [];
  netPort.setKeyDestMenu = () => calls.push("keydest");
  netPort.connectionError = (msg, failure) =>
    calls.push(["error", msg, failure]);
  netPort.openMainMenu = () => calls.push("mainmenu");
  try {
    fn(calls);
  } finally {
    Object.assign(netPort, saved);
  }
}

Deno.test("netFailConnect reports to the Join Game menu unless quiet", () => {
  withFakePort((calls) => {
    const failure: JoinFailure = { host: "x", kind: "failed" };
    assertEqual(netFailConnect("down", false, false, failure), null);
    assertEquals(calls, ["keydest", ["error", "down", failure]]);
  });
  withFakePort((calls) => {
    assertEqual(netFailConnect("down", true, true), null);
    assertEquals(calls, []);
  });
});

Deno.test("netFailConnectToMainMenu opens the main menu unless quiet", () => {
  withFakePort((calls) => {
    assertEqual(netFailConnectToMainMenu(false), null);
    assertEquals(calls, ["mainmenu", "keydest"]);
  });
  withFakePort((calls) => {
    assertEqual(netFailConnectToMainMenu(true), null);
    assertEquals(calls, []);
  });
});
