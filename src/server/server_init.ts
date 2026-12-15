// Origin: Icaro; WinQuake/sv_main.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/host.c; Quakespasm-Spiked Quake/pr_cmds.c
// The server's cvars and commands, and the game module it runs.

import "../vm/progdefs.ts";
import { sysError } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import { pmoveInit } from "../sim/pmove/pmove.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";

import { MAX_MODELS } from "../sim/limits.ts";
import {
  PROTOCOL_FITZQUAKE,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
} from "../net/protocol/protocol_defs.ts";
import { sv, svUser } from "./state.ts";
import { deathmatch } from "../sim/rules_cvars.ts";
import { svEntityGame } from "./entity_game.ts";
import { prSetDeathmatch } from "../vm/edict.ts";

import type {
  DebugEdict,
  DebugServerView,
} from "../platform/ports/view_port.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { svFatPVS } from "./pvs.ts";
import { registerServerCvars } from "../sim/server_cvars.ts";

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
  /** host_cmd.c Host_Reconnect_f: the local client waits for a new level */
  hostExpectSignon(): void;
}

export const svMainDeps: SvMainDeps = {
  hostClearMemory: () => sysError("Host_ClearMemory: not registered"),
  dedicated: () => true,
  hostExpectSignon() {},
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
  registerServerCvars(game !== null ? game.manifest.physicsSounds : null);
  // pmove's box hull, which the driver's box physents trace against. The
  // client builds its own in prediction's init, but a server Worker has none.
  pmoveInit();
  cmdAddCommand("sv_protocol", svProtocolF); //johnfitz (QuakeSpasm SV_Init)
  prSetDeathmatch(deathmatch);

  for (let i = 0; i < MAX_MODELS; i++) {
    localmodels[i] = "*" + i;
  }

  // not in C: a game's TypeScript entities, registered once per realm
  // (tests run svInit again)
  if (game !== null && game.install !== undefined && !installed.has(game)) {
    installed.add(game);
    game.install(svEntityGame);
  }
}

/** The games whose install has run in this realm */
const installed = new WeakSet<GameModule>();

/**
 * The local server for r_showbboxes (render/frontend/debug_view.ts) as a DebugServerView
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
