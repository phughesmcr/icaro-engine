import { assert, assertEquals } from "@std/assert";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import {
  csqcViewBeginFrame,
  csqcViewEndFrame,
} from "../../src/client/csqc/view.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { hostMaxEdictsChanged } from "../../src/host/startup.ts";
import { setLocalServer } from "../../src/host/local_server.ts";
import { cl } from "../../src/client/session.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { GD_MAPS } from "../../src/platform/deno/game_data.ts";
import { keptAfterGc } from "../support/force_gc.ts";
import { frames } from "../support/worker_frames.ts";

await headlessInit(contentGame, { serverWorker: true, menuPorts: null });
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());

// In a function of its own, so that no local of the test holds the map
function watchMap(): Record<string, WeakRef<WeakKey>> {
  const world = cl.worldmodel!;
  return {
    world: new WeakRef(world),
    // its doors and lifts are Models of their own, which share these
    leafs: new WeakRef(world.leafs!),
    nodes: new WeakRef(world.nodes!),
  };
}

Deno.test("a new map lets go of the last one on the client", async () => {
  await headlessMap(GD_MAPS.level);
  await frames(72);
  // as a frame that a client program draws, which keeps a list of its own
  csqcViewBeginFrame();
  csqcViewEndFrame();
  const last = watchMap();
  await headlessMap(GD_MAPS.next);
  await frames(5);
  assertEquals(await keptAfterGc(last), [], "still reachable");
});

// Ironwail host.c Max_Edicts_f
Deno.test("max_edicts prints when it takes effect, only while a server runs", () => {
  const lines: string[] = [];
  conSetPrintFunctions((fmt: string) => lines.push(fmt), () => {});
  try {
    setLocalServer({ active: false } as never);
    hostMaxEdictsChanged();
    assertEquals(lines, [], "no server, no notice");

    setLocalServer({ active: true } as never);
    hostMaxEdictsChanged();
    assertEquals(lines.length, 1);
    assertEquals(lines[0].includes("next time a map is loaded"), true);
  } finally {
    setLocalServer(null);
    conSetPrintFunctions(null, null);
  }
});
