// apps/headless/agent/clock.ts: a call parked between two tics (agentPark) goes
// on as if it had not been, and a wait it is parked in doesn't count the time
// it spent parked against its timeout. This file's only engine.

import { assert } from "../../../../tests/support/assert.ts";
import { agentPark, agentUnpark, agentWaitFor } from "../../agent/clock.ts";
import { agent_mcp_parse_args } from "../../mcp/content.ts";
import {
  session_child_open,
  session_child_run,
} from "../../mcp/session_child.ts";

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

Deno.test("agentWaitFor: the time a wait is parked in isn't spent from its timeout", async () => {
  const e = await session_child_open({
    content: await agent_mcp_parse_args([]),
    profile: "play",
  });
  await session_child_run(e, "start", { seed: 1 });
  const tics = (n: number) => {
    let calls = 0;
    return { done: () => released && ++calls >= n, calls: () => calls };
  };
  let released = false;

  // not parked: runs 20 tics and is done, well inside its timeout
  released = true;
  const quick = tics(20);
  assert(await agentWaitFor(quick.done, 1000) === true, "a plain wait");

  // parked at its first tic for longer than its timeout, then let go: the
  // 20 tics are all that is left of it
  released = false;
  const slow = tics(20);
  const arrived = agentPark();
  const wait = agentWaitFor(slow.done, 1000);
  await arrived;
  await sleep(1500);
  released = true;
  agentUnpark();
  assert(
    await wait === true,
    "the wait gave up after " + slow.calls() + " checks of 20",
  );

  // a wait that never ends still does, at its timeout without the time parked
  released = false;
  const never = tics(Infinity);
  const arrived2 = agentPark();
  const start = performance.now();
  const forever = agentWaitFor(never.done, 400);
  await arrived2;
  await sleep(1000);
  agentUnpark();
  assert(await forever === false, "a wait that can't end");
  const spent = performance.now() - start;
  assert(spent >= 1000 + 300, "it ended at once: " + Math.round(spent) + " ms");
});
