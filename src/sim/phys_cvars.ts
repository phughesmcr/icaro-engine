// Origin: WinQuake/sv_phys.c
// Physics cvars the client reads as well as the server. They live here, not
// in src/server/physics.ts, so client code
// (src/client/frame.ts, for particle fall) does not import the
// server. svInit registers them.

import { Cvar } from "../console/cvar_registry.ts";

export const sv_gravity = new Cvar("sv_gravity", "800", false, true);
export const sv_maxvelocity = new Cvar("sv_maxvelocity", "2000");
/** Bug #31: sv_maxvelocity bounds the velocity vector's length, not each component */
export const sv_gameplayfix_maxvelocitylength = new Cvar(
  "sv_gameplayfix_maxvelocitylength",
  "0",
);

/**
 * 1: setmodel gives an alias model its real bounds, as QuakeSpasm and Ironwail
 * do; 0 (id's, Quakespasm-Spiked's and FTEQW's default) its +/-16 box, which
 * a mod that calls setmodel without setsize was written for. Read by the
 * server's and the client QuakeC's setmodel.
 * @see Quakespasm-Spiked Quake/pr_cmds.c sv_gameplayfix_setmodelrealbox
 */
export const sv_gameplayfix_setmodelrealbox = new Cvar(
  "sv_gameplayfix_setmodelrealbox",
  "0",
  false,
  true,
);

/**
 * Player-movement fixes, for bugs on Quake Info Pool's list. _movevars carries
 * the ones that are on to the client as a mask (and pm_bunnyspeedcap as a
 * number), so its NetQuake prediction (pmove.ts) matches.
 */
/** sv_gameplayfix_maxvelocitylength: sv_maxvelocity bounds the vector's length */
export const NQFIX_MAXVELOCITY_LENGTH = 1;
