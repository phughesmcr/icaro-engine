// The connect lifecycle the browser net drivers share (connect.ts)
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";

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

  let message = null;
  let timedOut = false;
  try {
    await attempt.wait(new Promise(() => {}));
  } catch (error) {
    message = error.message;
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
