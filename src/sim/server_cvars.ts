// Origin: WinQuake/sv_phys.c; WinQuake/sv_main.c; WinQuake/sv_user.c; Ironwail Quake/host_cmd.c
// The server cvars only the server reads. They live here, not in src/server/,
// so a page, which runs no server code, can register them (its console sets
// them and its config saves them). phys_cvars.ts and rules_cvars.ts hold the
// ones client code reads too.

import { cvarFindVar, cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  sv_gameplayfix_maxvelocitylength,
  sv_gravity,
  sv_maxvelocity,
} from "./phys_cvars.ts";

export const sv_nostep = new Cvar("sv_nostep", "0");
export const sv_friction = new Cvar("sv_friction", "4", false, true);
export const sv_edgefriction = new Cvar("edgefriction", "2");
export const sv_stopspeed = new Cvar("sv_stopspeed", "100");
export const sv_maxspeed = new Cvar("sv_maxspeed", "320", false, true);
export const sv_accelerate = new Cvar("sv_accelerate", "10");
/**
 * QuakeWorld's water friction, sent to the client in `_movevars` (argument 9)
 * for `PM_Friction`'s QuakeWorld arm in `pmove.ts`. Deviation: QW's default
 * is 4, which with its level factor is three times NetQuake's friction fully
 * under water; 1.333 matches NetQuake there (docs/design/stage-5-pmove-protocol.md,
 * Water friction). The server's `SV_WaterMove` still uses `sv_friction` until
 * the server runs pmove. Kept apart from `sv_friction`, as in QW: from stage 5
 * PR 6, `sv_friction` and the Local game menu's Friction slider set ground
 * and ladder friction and this sets water friction, where NetQuake's `SV_WaterMove`
 * used `sv_friction` for both. Deriving one from the other would give QW's
 * name a meaning QW mods and configs don't expect.
 * @see QW/server/sv_phys.c sv_waterfriction
 */
export const sv_waterfriction = new Cvar("sv_waterfriction", "1.333");
/**
 * Whether clients predict QuakeC's water drag (id1's WaterMove, in
 * PlayerPreThink, which the client can't run): -1 detects it from the
 * progs (svPmoveDetectDrag), 0 never predicts it and 1 always does. It
 * changes prediction only, never the server's movement.
 * @see docs/design/stage-5-pmove-protocol.md Predicting QuakeC water drag
 */
export const sv_predict_waterdrag = new Cvar("sv_predict_waterdrag", "-1");
export const sv_idealpitchscale = new Cvar("sv_idealpitchscale", "0.8");
// Ironwail: when set, only the world and the clients run physics and sv.time
// stands still, freezing monsters, doors and projectiles. Default 0 (id)
export const sv_freezenonclients = new Cvar("sv_freezenonclients", "0");
/**
 * An entity standing on a pusher that the pusher would otherwise be blocked
 * by is nudged up instead: 0 off, 1 clients only, 2 all entities. Ironwail's
 * default of 2, unlike this file's other fixes, which are off by default.
 * @see Ironwail Quake/sv_phys.c sv_gameplayfix_elevators
 */
export const sv_gameplayfix_elevators = new Cvar(
  "sv_gameplayfix_elevators",
  "2",
  true,
);
/** @see Quakespasm-Spiked Quake/sv_phys.c sv_gameplayfix_spawnbeforethinks */
export const sv_gameplayfix_spawnbeforethinks = new Cvar(
  "sv_gameplayfix_spawnbeforethinks",
  "0",
);
/** @see Quakespasm-Spiked Quake/sv_phys.c sv_gameplayfix_bouncedownslopes */
export const sv_gameplayfix_bouncedownslopes = new Cvar(
  "sv_gameplayfix_bouncedownslopes",
  "0",
);
/** Bug #73: a player standing on a monster, box or player is on the ground */
export const sv_gameplayfix_entityground = new Cvar(
  "sv_gameplayfix_entityground",
  "0",
);
/**
 * Bug #10: a player sliding down a crease between two planes keeps its speed.
 * DarkPlaces always normalises the crease direction (SV_FlyMove, "slowed
 * falling in corners", thanks to taniwha of QuakeForge); id, QuakeSpasm and
 * Ironwail don't.
 * @see DarkPlaces sv_phys.c SV_FlyMove
 */
export const sv_gameplayfix_creasevelocity = new Cvar(
  "sv_gameplayfix_creasevelocity",
  "0",
);
/**
 * Bug #5: in the air, a player's own acceleration cannot take its horizontal
 * speed above sv_maxspeed times this (strafe-jumping stops gaining); 0 is
 * off, 1 caps at sv_maxspeed. Not in id's. The name and meaning are
 * Quakespasm-Spiked's and FTEQW's, whose QuakeWorld movement has it.
 * @see Quakespasm-Spiked Quake/pr_ext.c pm_bunnyspeedcap
 */
export const pm_bunnyspeedcap = new Cvar("pm_bunnyspeedcap", "0");
/** Bug #2: a tossed entity splashes when it crosses the waterline in flight */
export const sv_gameplayfix_tosssplash = new Cvar(
  "sv_gameplayfix_tosssplash",
  "0",
);
/**
 * The sound of a tossed entity entering or leaving water; empty for none. The
 * game gives the default (setPhysicsSoundDefaults).
 * @see Quakespasm-Spiked Quake/sv_phys.c sv_sound_watersplash
 */
export const sv_sound_watersplash = new Cvar("sv_sound_watersplash", "");
/**
 * The sound of a monster landing after a fall; empty for none.
 * @see Quakespasm-Spiked Quake/sv_phys.c sv_sound_land
 */
export const sv_sound_land = new Cvar("sv_sound_land", "");
// johnfitz (FitzQuake, kept by QuakeSpasm and Ironwail): noclip flies where
// you look at sv_maxspeed. Deliberate deviation: Ironwail defaults it to 1;
// the port defaults to 0, id's noclip
export const sv_altnoclip = new Cvar("sv_altnoclip", "0", true);
/** 0 turns lag compensation off */
export const sv_antilag = new Cvar("sv_antilag", "1");
/**
 * pfAim's cone: the cosine of its half-angle. Deviation from id ("0.93",
 * autoaim on): "1" as QuakeSpasm and Quakespasm-Spiked ("ericw -- turn
 * autoaim off by default. was 0.93"), so shots go where the player looks.
 * @see Quakespasm-Spiked Quake/pr_cmds.c sv_aim
 */
export const sv_aim = new Cvar("sv_aim", "1");
// Ironwail host_cmd.c (registered in sv_main.c there): whether restarting a
// level loads the last save. 0 never, 1 asks, 2 when the player is dead,
// 3 or more always.
export const sv_autoload = new Cvar("sv_autoload", "2", true);
// Deliberate deviation from host_cmd.c, which trusts every client: it gates
// god, notarget, fly, noclip, give and kick on deathmatch alone, and pause not
// at all, because NetQuake assumed a LAN of friends. Anyone with an Icaro
// room's link can join it, so a guest (hostClientIsGuest) can't kick or
// pause, and gets the cheats only when the server sets sv_guestcheats 1. The
// player at this machine (single-player, a room's host, the agent's headless
// host) keeps id's powers. Not saved: every server starts with guests barred.
export const sv_guestcheats = new Cvar("sv_guestcheats", "0");

/**
 * The defaults of sv_sound_watersplash and sv_sound_land are the game's
 * (none in a game without them).
 */
export interface PhysicsSounds {
  readonly landSound: string | null;
  readonly splashSound: string | null;
}

/** sv_sound_watersplash's and sv_sound_land's values, before a config's */
export function setPhysicsSoundDefaults(sounds: PhysicsSounds | null): void {
  sv_sound_watersplash.string = sounds?.splashSound ?? "";
  sv_sound_land.string = sounds?.landSound ?? "";
}

/**
 * SV_Init's cvars, in its order, the sounds with the game's defaults: svInit
 * registers them, and so does a page.
 * @see WinQuake/sv_main.c SV_Init
 */
export function registerServerCvars(sounds: PhysicsSounds | null): void {
  cvarRegisterVariable(sv_maxvelocity);
  cvarRegisterVariable(sv_gravity);
  cvarRegisterVariable(sv_friction);
  cvarRegisterVariable(sv_edgefriction);
  cvarRegisterVariable(sv_stopspeed);
  cvarRegisterVariable(sv_maxspeed);
  cvarRegisterVariable(sv_accelerate);
  cvarRegisterVariable(sv_waterfriction);
  cvarRegisterVariable(sv_predict_waterdrag);
  cvarRegisterVariable(sv_idealpitchscale);
  cvarRegisterVariable(sv_aim);
  cvarRegisterVariable(sv_antilag);
  cvarRegisterVariable(sv_nostep);
  cvarRegisterVariable(sv_altnoclip); // johnfitz
  cvarRegisterVariable(sv_freezenonclients);
  cvarRegisterVariable(sv_gameplayfix_spawnbeforethinks);
  cvarRegisterVariable(sv_gameplayfix_bouncedownslopes);
  cvarRegisterVariable(sv_gameplayfix_maxvelocitylength);
  cvarRegisterVariable(sv_gameplayfix_elevators);
  cvarRegisterVariable(sv_gameplayfix_entityground);
  cvarRegisterVariable(sv_gameplayfix_creasevelocity);
  cvarRegisterVariable(pm_bunnyspeedcap);
  cvarRegisterVariable(sv_gameplayfix_tosssplash);
  setPhysicsSoundDefaults(sounds);
  cvarRegisterVariable(sv_sound_watersplash);
  cvarRegisterVariable(sv_sound_land);
}

/** The cvars the server's command registrar adds (svInitCommands). */
export function registerServerCommandCvars(): void {
  if (cvarFindVar(sv_guestcheats.name) !== null) return;
  cvarRegisterVariable(sv_guestcheats);
  cvarRegisterVariable(sv_autoload);
}
