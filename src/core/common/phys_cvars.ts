// Origin: WinQuake/sv_phys.c
// Physics cvars the client reads as well as the server. They live here, not
// in src/core/server/sv_phys.ts, so client code
// (src/core/client/cl_frame.ts, for particle fall) does not import the
// server. svInit registers them.

import { Cvar } from "../console/cvar_registry.ts";

export const sv_gravity = new Cvar("sv_gravity", "800", false, true);

/**
 * Opt-in player-movement fixes. Each is a server cvar (sv_phys.ts) that
 * defaults to Quake's own behaviour; _movevars carries the enabled ones to
 * the client as a mask (and pm_bunnyspeedcap as a number), so its NetQuake
 * prediction (pmove.ts) matches. Deliberate, opt-in deviations from id's
 * physics, for bugs on Quake Info Pool's list. DarkPlaces fixes the first
 * three always; none of the references has a cvar for them.
 */
/** sv_gameplayfix_maxvelocitylength: sv_maxvelocity bounds the vector's length */
export const NQFIX_MAXVELOCITY_LENGTH = 1;
/** sv_gameplayfix_entityground: any solid entity is ground, as in QW */
export const NQFIX_ENTITY_GROUND = 2;
/** sv_gameplayfix_creasevelocity: sliding along a crease keeps its speed */
export const NQFIX_CREASE_VELOCITY = 4;
