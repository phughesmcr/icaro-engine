// Origin: Icaro; WinQuake/sv_main.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/host.c; Quakespasm-Spiked Quake/pr_cmds.c
// The server's cvars and commands, and the game module it runs.

import "../vm/progdefs.ts";
import { sysError } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { MAX_MODELS } from "../sim/limits.ts";
import {
  PROTOCOL_FITZQUAKE,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
} from "../net/protocol/protocol_defs.ts";
import { sv, svUser } from "./state.ts";
import { deathmatch } from "../sim/rules_cvars.ts";
import { prSetDeathmatch } from "../vm/edict.ts";
import {
  pm_bunnyspeedcap,
  setPhysicsSoundDefaults,
  sv_accelerate,
  sv_edgefriction,
  sv_freezenonclients,
  sv_friction,
  sv_gameplayfix_bouncedownslopes,
  sv_gameplayfix_creasevelocity,
  sv_gameplayfix_elevators,
  sv_gameplayfix_entityground,
  sv_gameplayfix_maxvelocitylength,
  sv_gameplayfix_spawnbeforethinks,
  sv_gameplayfix_tosssplash,
  sv_idealpitchscale,
  sv_maxspeed,
  sv_maxvelocity,
  sv_nostep,
  sv_sound_land,
  sv_sound_watersplash,
  sv_stopspeed,
  sv_waterfriction,
} from "./physics.ts";
import { sv_gravity } from "../sim/phys_cvars.ts";
import { sv_altnoclip } from "./player.ts";
import { svAntilagInit } from "./antilag.ts";
import type {
  DebugEdict,
  DebugServerView,
} from "../platform/ports/render_port.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { svFatPVS } from "./pvs.ts";

/**
 * The game module the server runs, or null: svInit's argument. Tests that
 * don't call svInit assign it.
 */
export const svGame: { module: GameModule | null } = { module: null };

/** The game's player model (C: "progs/player.mdl"), or null without one */
export function svPlayerModel(): string | null {
  const game = svGame.module;
  return game !== null ? game.assets.playerModel : null;
}

/** What spawning a server calls in host/, which imports this module. */
export interface SvMainDeps {
  /** host.c: frees the map's memory before a new one loads */
  hostClearMemory(): void;
  /** client.h cls.state == ca_dedicated: no local client can ever connect */
  dedicated(): boolean;
}

export const svMainDeps: SvMainDeps = {
  hostClearMemory: () => sysError("Host_ClearMemory: not registered"),
  dedicated: () => true,
};

/** Fills svMainDeps; the wiring calls it (src/wire/server.ts). */
export function svMainInstall(deps: SvMainDeps): void {
  Object.assign(svMainDeps, deps);
}

export const localmodels = new Array(MAX_MODELS);
for (let i = 0; i < MAX_MODELS; i++) {
  localmodels[i] = "*" + i;
}

/**
 * pfAim's cone: the cosine of its half-angle. Deviation from id ("0.93",
 * autoaim on): "1" as QuakeSpasm and Quakespasm-Spiked ("ericw -- turn
 * autoaim off by default. was 0.93"), so shots go where the player looks.
 * @see Quakespasm-Spiked Quake/pr_cmds.c sv_aim
 */
export const sv_aim = new Cvar("sv_aim", "1");

// Ironwail host.c: read by SV_SpawnServer, so a change applies from the next
// map. Deviation: registered in svInit, not hostInitLocal, and without
// Ironwail's Max_Edicts_f callback ("Changes to max_edicts will not take
// effect until the next time a map is loaded."), as cvar.ts has no callbacks.
export const max_edicts = new Cvar("max_edicts", "16384"); //johnfitz //ericw -- changed from 2048 to 8192, removed CVAR_ARCHIVE

/**
 * The sv_protocol command. Deviation: QuakeSpasm picks the protocol the
 * server sends from the next map on; Icaro's server always sends
 * PROTOCOL_ICARO, which carries more than 15, 666 and 999 do and which
 * prediction and netplay need, so a valid value changes nothing and says so.
 * Mod readmes and configs that set it no longer meet "Unknown command".
 * QuakeSpasm's -protocol command-line option is not read.
 * @see QuakeSpasm Quake/sv_main.c SV_Protocol_f
 */
export function svProtocolF(): void {
  switch (cmdArgc()) {
    case 1:
      conPrintf('"sv_protocol" is "' + PROTOCOL_ICARO + '"\n');
      break;
    case 2: {
      const i = Number.parseInt(cmdArgv(1), 10);
      if (
        i !== PROTOCOL_VERSION && i !== PROTOCOL_FITZQUAKE && i !== PROTOCOL_RMQ
      ) {
        conPrintf(
          "sv_protocol must be " + PROTOCOL_VERSION + " or " +
            PROTOCOL_FITZQUAKE + " or " + PROTOCOL_RMQ + "\n",
        );
      } else {
        conPrintf(
          "Icaro's server always sends protocol " + PROTOCOL_ICARO +
            "; sv_protocol changes nothing\n",
        );
      }
      break;
    }
    default:
      conPrintf("usage: sv_protocol <protocol>\n");
      break;
  }
}

/** @see WinQuake/sv_main.c SV_Init */
export function svInit(game: GameModule | null) {
  svGame.module = game;
  cvarRegisterVariable(sv_maxvelocity);
  cvarRegisterVariable(sv_gravity);
  cvarRegisterVariable(sv_friction);
  cvarRegisterVariable(sv_edgefriction);
  cvarRegisterVariable(sv_stopspeed);
  cvarRegisterVariable(sv_maxspeed);
  cvarRegisterVariable(sv_accelerate);
  cvarRegisterVariable(sv_waterfriction);
  cvarRegisterVariable(sv_idealpitchscale);
  cvarRegisterVariable(sv_aim);
  svAntilagInit();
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
  setPhysicsSoundDefaults(svGame.module);
  cvarRegisterVariable(sv_sound_watersplash);
  cvarRegisterVariable(sv_sound_land);
  cvarRegisterVariable(max_edicts); //johnfitz
  cmdAddCommand("sv_protocol", svProtocolF); //johnfitz (QuakeSpasm SV_Init)
  prSetDeathmatch(deathmatch);

  for (let i = 0; i < MAX_MODELS; i++) {
    localmodels[i] = "*" + i;
  }
}

/**
 * The local server for r_showbboxes (debug_view.ts) as a DebugServerView
 * (docs/design/engine-interfaces.md 2.2): the renderer sees the server only
 * through it. The page's compose.ts passes it in. Edicts are the server's own
 * objects, not wrappers, so the view allocates nothing.
 */
export const svDebugServerView: DebugServerView = {
  active: () => sv.active === true && sv.edicts !== null,
  numEdicts: () => sv.numEdicts,
  edict: (n: number) => (sv.edicts as DebugEdict[])[n],
  player: () => svUser.svPlayer,
  model: (index: number) => {
    const models = sv.models;
    const m = index >= 0 && index < models.length ? models[index] : null;
    return m !== null && m !== undefined ? m : null;
  },
  fatPVS: (org: Float32Array) => svFatPVS(org),
};
