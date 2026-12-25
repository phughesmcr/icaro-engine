// icaro.cmd with the server in its Worker: each call returns what its own
// command printed, though the Worker runs the command on a later frame.

import {
  assert,
  assertEqual,
  assertExists,
} from "../../../tests/support/assert.ts";
import { headlessFrame, headlessInit, headlessServerWorker } from "../host.ts";
import * as agent from "../agent/api.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cls } from "../../../src/client/session.ts";
import type { ServerWorker } from "../../../src/host/server_worker_link.ts";
import { localServerLink } from "../../../src/host/local_server.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { GD_MAPS } from "../../../src/platform/deno/game_data.ts";

/** Keeps the Worker from reading what is posted after this */
const stall = (worker: ServerWorker, ms = 200): Promise<unknown> =>
  worker.probe("eval", [
    `() => { const end = Date.now() + ${ms}; while (Date.now() < end); }`,
  ]);

Deno.test("cmd returns its own reply from a server Worker", async () => {
  await headlessInit(contentGame, {
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../../headless/dev/server_worker_entry.ts",
      import.meta.url,
    ),
    menuPorts: null,
  });
  let frames: ReturnType<typeof setInterval> | undefined;
  const worker = headlessServerWorker();
  assertExists(worker, "no server Worker");
  try {
    agent.agentServerLink(worker);
    // quake.rc runs on the first frames; the first cmd reads what they printed
    for (let i = 0; i < 10; i++) {
      headlessFrame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    agent.agentAttach("lockstep");
    await agent.agentCommand("echo boot");
    // the Worker is slow to read a command that only it runs
    const link = localServerLink();
    assertExists(link, "no link to the server");
    const command = link.command;
    let stalled: Promise<unknown> = Promise.resolve();
    const slow = () => stalled = stall(worker).catch(() => {}); // stop() ends it
    link.command = (text) => {
      slow();
      command(text);
    };

    // lockstep with no map: no tic would run the Worker's frame
    const answer = await agent.agentCommand("sv_protocol");
    assert(answer.startsWith('msg: "sv_protocol" is'), "answer: " + answer);
    assertEqual(await agent.agentCommand("echo next"), "msg: next");

    // realtime: the page's frames go on while the Worker is busy
    agent.agentAttach("realtime");
    // it is slow to read what the client sends it, too (god)
    frames = setInterval(() => {
      if (cls.message.cursize > 0) slow();
      headlessFrame();
    }, 16);
    await agent.agentCommand("map " + GD_MAPS.hub);
    const count = await agent.agentCommand("edictcount");
    assert(count.includes("num_edicts"), "edictcount: " + count);
    assertEqual(await agent.agentCommand("echo after"), "msg: after");
    assertEqual(await agent.agentCommand("god"), "msg: godmode ON");
    assertEqual(await agent.agentCommand("echo last"), "msg: last");
    await stalled;

    // a Worker busy for over a second keeps its reply in its own call
    link.command = (text) => {
      stalled = stall(worker, 1500).catch(() => {});
      command(text);
    };
    const first = await agent.agentCommand("edict 1");
    assert(first.startsWith("msg: EDICT 1:"), "edict 1: " + first);
    link.command = command;
    const second = await agent.agentCommand("edict 0");
    assert(second.startsWith("msg: EDICT 0:"), "edict 0: " + second);
    await stalled;

    // in a game the wait for the Worker adds no tic to lockstep's one
    clearInterval(frames);
    agent.agentAttach("lockstep");
    const frame = hostTiming.hostFramecount;
    await agent.agentCommand("echo one");
    assertEqual(hostTiming.hostFramecount - frame, 1, "tics");
  } finally {
    clearInterval(frames);
    agent.agentDetach();
    worker.stop();
  }
});
