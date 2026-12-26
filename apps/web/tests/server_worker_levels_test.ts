// Level changes the game's QuakeC starts, with the server in a module Worker
// (apps/web/src/server_worker.ts): through the intermission and straight on,
// carrying serverflags and spawn parms. It needs LibreQuake's maps and
// program, which the base pak of server_worker_test.ts has no equal of, and
// hostInit runs once per process, so it is its own file.

import { assertEqual, assertExists } from "../../../tests/support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cl, cls } from "../../../src/client/session.ts";
import { SIGNONS } from "../../../src/host/client_port.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { localServer } from "../../../src/host/local_server.ts";
import { STAT_SHELLS } from "../../../src/sim/limits.ts";
import { GD_MAPS } from "../../../src/platform/deno/game_data.ts";
import { required } from "../../../tests/support/required.ts";
import { framesUntil } from "../../../tests/support/worker_frames.ts";

/** The level before the episode's end, with its rune and an exit */
const RUNE_MAP = "lq_e1m7";

/** An entity's keys and values, as the map's entity lump has them */
type EntityKeys = ReadonlyMap<string, string>;

/** The first entity of the client's map with the class (and map key) */
function mapEntity(classname: string, map: string | null = null): EntityKeys {
  const world = required(cl.worldmodel, "the client's map");
  for (const block of required(world.entities, "its entities").split("}")) {
    const keys = new Map<string, string>();
    for (const [, key, value] of block.matchAll(/"([^"]*)"\s+"([^"]*)"/g)) {
      keys.set(key, value);
    }
    if (
      keys.get("classname") === classname &&
      (map === null || keys.get("map") === map)
    ) return keys;
  }
  throw new Error("no " + classname + " on " + world.name);
}

/** setpos into a brush trigger ("*N"), or at a point entity */
function setposOn(entity: EntityKeys): void {
  let at = entity.get("origin");
  if (at === undefined) {
    const { submodels } = required(cl.worldmodel, "the client's map");
    const model = required(entity.get("model"), "a brush entity's model");
    const sub = required(submodels, "its submodels")[Number(model.slice(1))];
    at = [0, 1, 2].map((i) => (sub.mins[i] + sub.maxs[i]) / 2).join(" ");
  }
  cbufAddText("setpos " + at + "\n");
}

const onMap = (name: string): boolean =>
  localServer().name === name && cls.signon === SIGNONS &&
  cl.worldmodel !== null && cl.worldmodel.name === "maps/" + name + ".bsp";

/** The runes the player holds: svs.serverflags, in the items' top bits */
const runes = () => cl.items >>> 28;

/**
 * setpos into the exit to map, then on through any intermission; seen() runs
 * each frame.
 */
async function exitTo(map: string, seen: () => void): Promise<void> {
  cbufAddText("god\n");
  setposOn(mapEntity("trigger_changelevel", map));
  // IntermissionThink leaves on a button, once its delay has passed
  let frame = 0;
  await framesUntil(
    () => {
      seen();
      if (cl.intermission !== 0) {
        const phase = frame++ % 200;
        if (phase === 100) cbufAddText("+attack\n");
        if (phase === 110) cbufAddText("-attack\n");
      }
      return onMap(map) && cl.intermission === 0;
    },
    5000,
    "no change to " + map,
  );
  cbufAddText("-attack\n");
  await framesUntil(() => cl.stats[STAT_SHELLS] > 0, 500, "no stats");
}

Deno.test("QuakeC changes level with the server in a Worker", async () => {
  await headlessInit(contentGame, { serverWorker: true, menuPorts: null });
  const worker = headlessServerWorker();
  assertExists(worker, "no server Worker");
  try {
    await headlessMap(RUNE_MAP, 3000);
    assertEqual(runes(), 0, "a rune already");
    // setpos turns noclip on, which still touches triggers
    cbufAddText("god\n");
    setposOn(mapEntity("item_sigil"));
    await framesUntil(() => runes() !== 0, 500, "no rune");
    const held = runes();

    // the rune level ends in an intermission and leads to the hub
    let intermissions = 0;
    const count = () => {
      if (cl.intermission !== 0) intermissions = 1;
    };
    await exitTo(GD_MAPS.hub, count);
    assertEqual(intermissions, 1, "no intermission");
    assertEqual(runes(), held, "serverflags after the rune level");

    // the hub's exits go straight on: two changes in a row from QuakeC
    intermissions = 0;
    await exitTo(GD_MAPS.level, count);
    assertEqual(intermissions, 0, "an intermission on the hub");
    assertEqual(runes(), held, "serverflags from the hub");

    // spawn parms through an intermission (the hub resets them, as id1 does)
    cbufAddText("give s 77\n");
    await framesUntil(() => cl.stats[STAT_SHELLS] === 77, 500, "no shells");
    await exitTo(GD_MAPS.next, count);
    assertEqual(intermissions, 1, "no intermission");
    assertEqual(cl.stats[STAT_SHELLS], 77, "spawn parms after intermission");
    assertEqual(runes(), held, "serverflags after intermission");
  } finally {
    cbufAddText("disconnect\n");
    headlessFrame();
    worker.stop();
  }
});
