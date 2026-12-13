// Origin: Icaro
// Web addition: the game rules a multiplayer room applies before its map
// spawns. apps/room-server/game_server.ts uses them for lobby rooms. A room hosted in a
// browser (docs/design/browser-hosted-rooms.md) takes its exit rules from
// roomExitRuleValues (mHostInBrowser in menu_gameoptions.ts) and its game options from
// the menu's cvars, so both kinds of room behave alike.
// Moved here from apps/room-server/game_server.ts.
//
// Call these before svSpawnServer, while sv.active is false: noexit is a
// server cvar, and setting it on a running server broadcasts the change.

import { sysPrintf } from "../../platform/sys.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetValue,
} from "../../console/cvar.ts";
import { type Cvar } from "../../console/cvar_registry.ts";
import type { RoomOptions } from "../../game-api/game_module.ts";
import { noexit, samelevel } from "../../server/host_frame.ts";
import {
  coop,
  fraglimit,
  skill,
  teamplay,
  timelimit,
} from "../../host/server_defs.ts";

/** The options roomApplyGameOptions applies, in order */
const ROOM_GAME_OPTIONS: readonly (keyof RoomOptions)[] = [
  "coop",
  "teamplay",
  "skill",
  "fraglimit",
  "timelimit",
];

/**
 * menu.c M_GameOptions_Key sets coop, teamplay, skill, fraglimit and timelimit
 * before "map". Same here. Only the options given are touched; with none, the
 * room is exactly as before. hostInitLocal never runs in the dedicated room,
 * so register any it hasn't, or cvarSetValue finds nothing.
 */
export function roomApplyGameOptions(options: RoomOptions): void {
  const cvars: Record<keyof RoomOptions, Cvar> = {
    coop,
    teamplay,
    skill,
    fraglimit,
    timelimit,
  };
  for (const name of ROOM_GAME_OPTIONS) {
    if (Object.hasOwn(options, name) === false) continue;
    if (cvarFindVar(name) === null) cvarRegisterVariable(cvars[name]);
    cvarSetValue(name, options[name]!); // given: hasOwn above
  }
}

/** The noexit and samelevel values roomApplyExitRules sets. */
export function roomExitRuleValues(
  options: RoomOptions,
): { noexit: number; samelevel: number } {
  const coopRoom = options.coop === 1;
  return { noexit: coopRoom ? 0 : 1, samelevel: coopRoom ? 0 : 2 };
}

/**
 * Deliberate deviation from a C listen server, which leaves both at 0: a
 * deathmatch room keeps its map. noexit 1 makes id1's changelevel_touch kill a
 * player who walks into an exit, and samelevel 2 makes GotoNextMap reload the
 * same map after a fraglimit or timelimit intermission (QuakeC treats any
 * non-zero samelevel that way). A co-op room plays through the episode, so
 * both are 0 there, as in a C co-op game. QuakeC reads them with cvar(), which
 * goes through the cvar list; the dedicated room never registers them in
 * hostInitLocal, so register them first.
 */
export function roomApplyExitRules(options: RoomOptions): void {
  const coopRoom = options.coop === 1;
  const rules = roomExitRuleValues(options);
  for (
    const [cvar, value] of [[noexit, rules.noexit], [
      samelevel,
      rules.samelevel,
    ]] satisfies [Cvar, number][]
  ) {
    if (cvarFindVar(cvar.name) === null) cvarRegisterVariable(cvar);
    cvarSetValue(cvar.name, value);
  }

  sysPrintf(
    "Level exits: noexit %d, samelevel %d%s\n",
    noexit.value,
    samelevel.value,
    coopRoom ?
      " (co-op: exits change the map)" :
      " (exits kill the player; the room keeps its map)",
  );
}
