// The agent's server Worker (agent/server_worker_entry.ts) in lockstep:
// hostFrameStep runs one server tick inside each frame, and two runs in the
// Worker with the same seed and frames reach the same state.

import {
  assert,
  assertEqual,
  assertExists,
} from "../../../tests/support/assert.ts";
import {
  HEADLESS_FRAMETIME,
  headlessInit,
  headlessServerWorker,
} from "../host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cl, cls } from "../../../src/client/session.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { cvarSet } from "../../../src/console/cvar.ts";
import { SIGNONS } from "../../../src/host/client_port.ts";
import type { ServerWorker } from "../../../src/host/server_worker_link.ts";
import { hostFrameStep } from "../../../src/host/frame.ts";
import { GD_MAPS } from "../../../src/platform/deno/game_data.ts";

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Seeds the Worker, starts the map and walks; returns the state hash */
async function run(worker: ServerWorker): Promise<unknown> {
  const frame = async () => {
    await hostFrameStep(HEADLESS_FRAMETIME + 1e-6, worker.step);
    await nextTask();
  };
  await worker.probe("seed", 1);
  cbufAddText("map " + GD_MAPS.hub + "\n");
  for (let i = 0; cls.signon !== SIGNONS; i++) {
    assert(i < 3000, "no signon");
    await frame();
  }
  cbufAddText("+forward\n");
  for (let i = 0; i < 100; i++) await frame();
  // each frame reads its own tick's reply
  const before = cl.mtime[0];
  await frame();
  const time = await worker.probe("time") as number;
  assert(cl.mtime[0] > before, "the frame read nothing new");
  assert(Math.abs(cl.mtime[0] - time) < 1e-4, cl.mtime[0] + " != " + time);
  cbufAddText("-forward\n");
  await frame();
  const hash = await worker.probe("stateHash", [...cl.stats]);
  cbufAddText("disconnect\n");
  await frame();
  return hash;
}

Deno.test("two lockstep runs in the agent Worker reach one state", async () => {
  await headlessInit(contentGame, {
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../agent/server_worker_entry.ts",
      import.meta.url,
    ),
    menuPorts: null,
  });
  cvarSet("host_framerate", String(HEADLESS_FRAMETIME));
  try {
    const worker = headlessServerWorker();
    assertExists(worker, "no server Worker");
    const first = await run(worker);
    const second = await run(worker);
    assert(/^[0-9a-f]{8}$/.test(String(first)), "no hash: " + first);
    assertEqual(second, first, "the two runs");
    let refused = "";
    await headlessServerWorker()?.probe("nope").catch((e) =>
      refused = e.message
    );
    assertEqual(refused, "no server probe nope");
    // stopping ends what is waiting
    const probed = worker.probe("time").catch((e) => e.message);
    const stepped = worker.step(HEADLESS_FRAMETIME);
    worker.stop();
    assertEqual(await probed, "the server Worker stopped");
    await stepped;
  } finally {
    headlessServerWorker()?.stop();
  }
});
