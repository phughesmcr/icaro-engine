// QuakeC's localcmd of a client command with the server in a module Worker
// (apps/web/src/server_worker.ts): the rerelease's endings run "menu_credits"
// and "disconnect", which only the page has. The server program is synthetic
// (synthetic_progs.ts), and hostInit runs once per process, so this is its
// own file.

import { assert, assertEquals } from "@std/assert";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cls } from "../../../src/client/session.ts";
import { cbufAddText, cmdAddCommand } from "../../../src/console/cmd.ts";
import { ca_connected } from "../../../src/host/client_port.ts";
import { localServer } from "../../../src/host/local_server.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { m_credits, menuState } from "../../../src/ui/menu/menu_state.ts";
import {
  ev_string,
  OP_ADDRESS,
  OP_CALL1,
  OP_DONE,
  OP_STORE_F,
  OP_STOREP_F,
} from "../../../src/vm/opcodes.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { parm, ProgsWriter } from "../../../tests/support/synthetic_progs.ts";
import { TD_BasePakBytes } from "../../../tests/support/test_data.ts";
import { frames, framesUntil } from "../../../tests/support/worker_frames.ts";

// progdefs.h globalvars_t and entvars_t offsets
const SELF = 28;
const FIRST_SYSTEM_FUNC = 82; // main .. SetChangeParms, the last at 91
const SYSTEM_FUNCS = 10;
const CLIENT_KILL = 86;
const PUT_CLIENT_IN_SERVER = 88;
const CLASSNAME = 28;
const HEALTH = 48;

/** A server program whose ClientKill ends the game as finale_6 does. */
function serverProgs() {
  const p = new ProgsWriter();
  p.field("classname", ev_string, CLASSNAME);
  const localcmd = p.builtin("localcmd", 46);
  const precacheModel = p.builtin("precache_model", 20);
  // the engine sends each player this model
  const player = p.stringConstant("progs/player.mdl");
  const lines = [
    "menu_credits\n",
    "zz_player\n",
    "disconnect\n",
    "wait;wait;wait;disconnect\n", // one held back for later frames
  ].map((line) => p.stringConstant(line));
  const pointer = p.global();
  const healthField = p.int(HEALTH);
  const hundred = p.float(100);

  const empty = p.function("empty", {}, () => [[OP_DONE]]);
  // kill refuses a dead player
  const putClient = p.function("PutClientInServer", {}, () => [
    [OP_ADDRESS, SELF, healthField, pointer],
    [OP_STOREP_F, hundred, pointer],
    [OP_DONE],
  ]);
  const clientKill = p.function("ClientKill", {}, () => [
    ...lines.flatMap((line) => [
      [OP_STORE_F, line, parm(0)],
      [OP_CALL1, localcmd],
    ]),
    [OP_DONE],
  ]);
  p.function("worldspawn", {}, () => [
    [OP_STORE_F, player, parm(0)],
    [OP_CALL1, precacheModel],
    [OP_DONE],
  ]);
  const system = new Map([
    [PUT_CLIENT_IN_SERVER, putClient],
    [CLIENT_KILL, clientKill],
  ]);
  for (let i = 0; i < SYSTEM_FUNCS; i++) {
    const ofs = FIRST_SYSTEM_FUNC + i;
    p.globals.push({ ofs, int: (system.get(ofs) ?? empty).number });
  }
  return p.build({ crc: PROGHEADER_CRC });
}

Deno.test("localcmd's credits and disconnect reach the page", async () => {
  const gameDir = await Deno.makeTempDir({ prefix: "icaro-worker-localcmd-" });
  globalThis.addEventListener(
    "unload",
    () => Deno.removeSync(gameDir, { recursive: true }),
  );
  await Deno.writeFile(gameDir + "/progs.dat", new Uint8Array(serverProgs()));
  const pak = gameDir + "/pak0.pak";
  await Deno.writeFile(pak, TD_BasePakBytes());

  await headlessInit(contentGame, {
    pak,
    gameDirs: [gameDir],
    serverWorker: true,
    menuPorts: null,
  });
  const worker = headlessServerWorker();
  assert(worker !== null, "no server Worker");
  try {
    let playerOnly = 0;
    cmdAddCommand("zz_player", () => playerOnly++); // no SERVER_OK
    await headlessMap(GD_BASE_MAPS.hub, 3000);
    cbufAddText("kill\n");
    await framesUntil(
      () => localServer().active === false && cls.state !== ca_connected,
      500,
      "still in the game",
    );
    assertEquals(menuState.mState, m_credits, "the credits stay up");
    assertEquals(playerOnly, 0, "a command only the player may run");

    // The old game's lines never end the next one, however many of them have
    // run when the player starts it
    await headlessMap(GD_BASE_MAPS.hub, 3000);
    for (let k = 0; k < 8; k++) {
      cbufAddText("kill\n");
      await frames(k);
      try {
        await headlessMap(GD_BASE_MAPS.hub, 500);
      } catch (cause) {
        throw new Error("map " + k + " frames after kill", { cause });
      }
      await frames(10);
      assert(
        localServer().active && cls.state === ca_connected,
        "the game started " + k + " frames after kill ended",
      );
    }
  } finally {
    worker.stop();
  }
});
