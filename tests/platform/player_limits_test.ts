// player_limits.ts: every limit on players follows it, so a change is one line.

import { assertEqual } from "../support/assert.ts";
import {
  BROWSER_HOST_MAX_PLAYERS,
  ROOM_MAX_PLAYERS,
} from "../../src/platform/player_limits.ts";
import {
  MAX_BROWSER_HOST_CLIENTS,
  MAX_SCOREBOARD,
  MAX_SERVER_CLIENTS,
} from "../../src/sim/limits.ts";
import { GAME_SETTINGS_MAX_PLAYERS } from "../../src/platform/game_settings.ts";
import {
  MAX_PLAYERS_LIMIT,
  Room_ClampMaxPlayers,
} from "../../src/games/shared/room_config.ts";
import { LERP_PLAYERS } from "../../src/client/lerp.ts";
import { MAX_CLIENTS } from "../../src/client/predict/prediction.ts";
import { REC_MAX_CLIENTS } from "../../src/client/net/record.ts";
import { svAllocClients } from "../../src/server/host.ts";
import { svs } from "../../src/server/state.ts";

Deno.test("a room's player limits are the constants of player_limits.ts", () => {
  assertEqual(MAX_SERVER_CLIENTS, ROOM_MAX_PLAYERS, "MAX_SERVER_CLIENTS");
  assertEqual(
    MAX_BROWSER_HOST_CLIENTS,
    BROWSER_HOST_MAX_PLAYERS,
    "MAX_BROWSER_HOST_CLIENTS",
  );
  assertEqual(MAX_PLAYERS_LIMIT, ROOM_MAX_PLAYERS, "MAX_PLAYERS_LIMIT");
  assertEqual(
    GAME_SETTINGS_MAX_PLAYERS,
    ROOM_MAX_PLAYERS,
    "GAME_SETTINGS_MAX_PLAYERS",
  );
  assertEqual(MAX_CLIENTS, ROOM_MAX_PLAYERS, "prediction's MAX_CLIENTS");
  assertEqual(LERP_PLAYERS, MAX_CLIENTS, "the lerp history's players");
  assertEqual(
    Room_ClampMaxPlayers(1e9),
    BROWSER_HOST_MAX_PLAYERS,
    "a lobby room",
  );
});

Deno.test("a browser's room is no bigger than a dedicated one, which fits what the client reads", () => {
  assertEqual(BROWSER_HOST_MAX_PLAYERS <= ROOM_MAX_PLAYERS, true, "browser");
  assertEqual(ROOM_MAX_PLAYERS <= MAX_SCOREBOARD, true, "scoreboard");
  // a mask of player slots is a 32-bit int (entity_send.ts, clientdata.ts)
  assertEqual(ROOM_MAX_PLAYERS <= 31, true, "a slot mask");
  // demos are for other engines, which stop at 16
  assertEqual(REC_MAX_CLIENTS, 16, "demo limit");
});

Deno.test("a page's server has the slots of a browser's room", () => {
  const saved = svs.clients;
  const limit = svs.maxclientslimit;
  try {
    svAllocClients(4);
    assertEqual(svs.maxclientslimit, BROWSER_HOST_MAX_PLAYERS, "slots");
    assertEqual(svs.clients.length, BROWSER_HOST_MAX_PLAYERS, "clients");
  } finally {
    svs.clients = saved;
    svs.maxclientslimit = limit;
  }
});

Deno.test("the base game's QuakeC holds a time for every player of a room", async () => {
  const run = await Deno.readTextFile("content/base/qc/run.qc");
  const hud = await Deno.readTextFile("content/base/csqc/hud.qc");
  const n = ROOM_MAX_PLAYERS;
  assertEqual(run.includes("float RUN_PLAYERS = " + n + ";"), true, "run.qc");
  assertEqual(run.includes("float run_times[" + n + "];"), true, "run_times");
  assertEqual(hud.includes("float MAX_PLAYERS = " + n + ";"), true, "hud.qc");
});
