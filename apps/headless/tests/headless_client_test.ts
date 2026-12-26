// apps/headless/host.ts: the whole engine (hostInit, a local server and a
// client over the loopback driver) runs under Deno on Icaro's base pak, with
// no browser and no WebGL, and the client's state advances frame by frame.

import { assert, assertExists } from "../../../tests/support/assert.ts";
import {
  HEADLESS_FRAMETIME,
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../host.ts";
import { fixedGame } from "../../../src/games/client_registry.ts";
import { cl, clEntities, cls } from "../../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../../src/host/client_port.ts";
import { localServer } from "../../../src/host/local_server.ts";
import { hostFrameStep } from "../../../src/host/frame.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { nextTask } from "../../../tests/support/worker_frames.ts";
import { cbufAddText, cmdExists } from "../../../src/console/cmd.ts";
import { key_game } from "../../../src/platform/key_codes.ts";
import { IT_QUAD, STAT_HEALTH } from "../../../src/games/quake/constants.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../../tests/support/test_data.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { cvarFindVar } from "../../../src/console/cvar.ts";
import { r_nolerp_list } from "../../../src/render/frontend/refdef.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import { createQuakeClient } from "../../../src/games/quake/client.ts";
import { quakeTempEntities } from "../../../src/games/shared/temp_entities.ts";
import { clState } from "../../../src/client/client_state.ts";
import {
  clClearState,
  clDisconnect,
  clSignonReply,
} from "../../../src/client/connection.ts";
import { sOutputDevice } from "../../../src/audio/output.ts";

// Counts every audio context made, under each name the browser code could
// reach: on globalThis, and on the window headlessInit fakes (planted as it is
// set, so the host's own window is kept)
const audioContextsMade: string[] = [];
function countingContext(name: string) {
  return class {
    constructor() {
      audioContextsMade.push(name);
    }
  };
}
for (
  const name of ["AudioContext", "webkitAudioContext", "OfflineAudioContext"]
) {
  Object.assign(globalThis, { [name]: countingContext(name) });
}
let fakeWindow: Record<string, unknown> | undefined;
Object.defineProperty(globalThis, "window", {
  configurable: true,
  get: () => fakeWindow,
  set: (w: Record<string, unknown>) => {
    w.AudioContext = countingContext("window.AudioContext");
    w.webkitAudioContext = countingContext("window.webkitAudioContext");
    fakeWindow = w;
  },
});

// hostInit runs once per process, so every test shares this host and they
// run in order
await TD_WithBasePak((pak) =>
  headlessInit(fixedGame("quake"), {
    pak,
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../agent/server_worker_entry.ts",
      import.meta.url,
    ),
    menuPorts: null,
  })
);
const started = headlessServerWorker();
assertExists(started, "the server runs in its Worker");
const serverWorker = started; // not null, in the functions below too
globalThis.addEventListener("unload", () => serverWorker.stop());

Deno.test("headless: a start makes no AudioContext and leaves sound off", async () => {
  // a map's sounds precache and play through the same calls as in a browser
  await headlessMap(GD_BASE_MAPS.next);
  await stepFrames(10);
  assert(fakeWindow !== undefined, "the host's window has the counters");
  assert(
    audioContextsMade.length === 0,
    `audio contexts made: ${audioContextsMade.join(", ")}`,
  );
  assert(sOutputDevice() === null, "no sound device");
});

async function stepFrames(count: number): Promise<number> {
  let ran = 0;
  for (let i = 0; i < count; i++) {
    if (headlessFrame() === true) ran++;
    await nextTask(); // the Worker's replies
  }

  return ran;
}

function playerOrigin(): number[] {
  const ent = clEntities[cl.viewentity];
  return [ent.origin[0], ent.origin[1], ent.origin[2]];
}

Deno.test("headless: CL_Host_Register installs Quake's GameClient", () => {
  // the game's client half: menus, HUD and
  // temp entities reach the engine only through these
  assert(
    gameClientState.client === createQuakeClient({}),
    "game_client_state.client is not Quake's GameClient",
  );
  assert(
    gameClientState.tempEntities === quakeTempEntities,
    "game_client_state.tempEntities is not cl_tent.ts's",
  );
  // CL_Init gave cl_state the cl_main.c calls the client's lower modules make
  assert(clState.clDisconnect === clDisconnect, "CL_Disconnect");
  assert(clState.clClearState === clClearState, "CL_ClearState");
  assert(clState.clSignonReply === clSignonReply, "CL_SignonReply");
  // initMenus, initScreen and initHud ran in hostInit
  for (const name of ["menu_main", "menu_quit", "+showscores"]) {
    assert(cmdExists(name), name + " not registered");
  }
  for (const name of ["hudstyle", "scr_sbaralpha", "scr_sbarscale"]) {
    assert(cvarFindVar(name) !== null, name + " not registered");
  }

  // view.ts's powerup colour shift comes from the game
  const cshift = { destcolor: [0, 0, 0], percent: 0 };
  const { client } = gameClientState;
  assertExists(client, "no game client");
  client.powerupCshift(IT_QUAD, cshift);
  assert(
    cshift.destcolor.join() === "0,0,255" && cshift.percent === 30,
    "quad cshift " + JSON.stringify(cshift),
  );
  client.powerupCshift(0, cshift);
  assert(cshift.percent === 0, "no powerup, no cshift");
});

Deno.test("headless: map start signs a loopback client on", async () => {
  // waits for the signon, with frames to spare for the Worker's replies (each
  // takes a task); it throws if the client isn't signed on by then
  await headlessMap(GD_BASE_MAPS.next, 500);

  assert(cls.signon === SIGNONS, "cls.signon " + cls.signon);
  assert(cls.state === ca_connected, "cls.state " + cls.state);
  assert(cls.demoplayback === false, "a demo is playing");
  assert(
    cls.netcon !== null && cls.netcon.address === "localhost",
    "not on the loopback driver",
  );
  const server = localServer();
  assert(
    server.active === true && server.name === GD_BASE_MAPS.next,
    "server map " + server.name,
  );
  assert(server.maxClients === 1, "maxclients " + server.maxClients);
  assert(
    cl.worldmodel !== null &&
      cl.worldmodel.name === "maps/" + GD_BASE_MAPS.next + ".bsp",
    "client world model",
  );
  assert(
    keyState.keyDest === key_game,
    "key_dest " + keyState.keyDest + ": the server would not run physics",
  );
});

/**
 * Runs count lockstep frames (hostFrameStep): each runs the Worker's tick and
 * reads its reply, so the server's clock keeps step with the frames. Returns
 * how many frames ran.
 */
async function lockstepFrames(count: number): Promise<number> {
  let ran = 0;
  for (let i = 0; i < count; i++) {
    const before = hostTiming.hostFramecount;
    await hostFrameStep(HEADLESS_FRAMETIME, serverWorker.step);
    if (hostTiming.hostFramecount !== before) ran++;
    await nextTask();
  }
  return ran;
}

Deno.test("headless: frames advance client time, stats and entities", async () => {
  // the free-running frames before may leave a tick or its reply in flight
  await lockstepFrames(1);
  const cltime = cl.time;
  const svtime = await serverWorker.probe("time") as number;

  const ran = await lockstepFrames(720);

  assert(ran === 720, ran + " of 720 frames ran");
  const expected = 720 * HEADLESS_FRAMETIME;
  const svadvanced = (await serverWorker.probe("time") as number) - svtime;
  assert(
    Math.abs(svadvanced - expected) < 0.01,
    "sv.time advanced " + svadvanced,
  );
  assert(
    Math.abs(cl.time - cltime - expected) < 0.05,
    "cl.time advanced " + (cl.time - cltime),
  );
  assert(cl.stats[STAT_HEALTH] === 100, "health " + cl.stats[STAT_HEALTH]);

  // The signon sends a baseline for each entity with a model. In the base's
  // rooms that is the player alone (the exit trigger has none)
  let baselines = 0;
  let seen = 0;
  for (let i = 1; i < cl.numEntities; i++) {
    if (clEntities[i].baseline.modelindex !== 0) baselines++;
    if (clEntities[i].model !== null) seen++;
  }

  const player = clEntities[cl.viewentity];
  assert(baselines === 1, baselines + " entity baselines with a model");
  assert(seen === 1, seen + " entities with a model");
  assert(
    player.model !== null && player.model.name === "progs/player.mdl",
    "player model",
  );
  // clHostRegister gives the cvar the game's list before it registers
  assert(
    r_nolerp_list.string.startsWith("progs/flame.mdl,progs/flame2.mdl,"),
    "r_nolerp_list: " + r_nolerp_list.string,
  );
  assert(player.msgtime === cl.mtime[0], "player not in the latest update");
});

Deno.test("headless: console commands move the player", async () => {
  const start = playerOrigin();
  try {
    cbufAddText("+forward\n");
    await stepFrames(72);
  } finally {
    cbufAddText("-forward\n");
    await stepFrames(2);
  }

  const end = playerOrigin();
  const moved = Math.hypot(end[0] - start[0], end[1] - start[1]);
  assert(
    moved > 50,
    "player moved " + moved + " units in a second of +forward",
  );
});

Deno.test("headless: a second map waits for the new level", async () => {
  await headlessMap(GD_BASE_MAPS.hub);

  assert(cls.signon === SIGNONS, "cls.signon " + cls.signon);
  assert(
    localServer().name === GD_BASE_MAPS.hub,
    "server map " + localServer().name,
  );
  assert(
    cl.worldmodel !== null &&
      cl.worldmodel.name === "maps/" + GD_BASE_MAPS.hub + ".bsp",
    "client world model",
  );

  // the server's Worker may lag behind frames that don't wait for it
  await lockstepFrames(1);
  const cltime = cl.time;
  await lockstepFrames(72);
  assert(cl.time > cltime + 0.9, "cl.time advanced " + (cl.time - cltime));
});

Deno.test("headless: a missing map rejects instead of hanging", async () => {
  let error: unknown = null;
  try {
    await headlessMap("nosuchmap", 30);
  } catch (e) {
    error = e;
  }

  assert(
    error instanceof Error && /did not start/.test(error.message),
    "expected a rejection, got " + error,
  );
  // The old level keeps running
  assert(
    cls.signon === SIGNONS && localServer().name === GD_BASE_MAPS.hub,
    "the old level is no longer running",
  );
});
