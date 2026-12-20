// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; QW/server/sv_user.c
// server code for moving users: the frame's loop over the clients.

import { sysError } from "../platform/sys.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { svReadClientMessage, svReadFailureReason } from "./client_messages.ts";
import {
  svAdvanceMoveClock,
  svClearMoveScratch,
  svFillMoves,
  svMoveClock,
  svMovesRun,
  svUpdateMoveAge,
} from "./client_move.ts";
import { svClearThinkScratch, svClientThink } from "./client_think.ts";
import { svInputStep } from "./qc_overrides.ts";
import type { Client } from "./state.ts";
import { DropHold, svClientPlays, svs, svUser } from "./state.ts";

/** What a client's message handling calls out to; src/wire/server.ts installs it. */
export interface PlayerDeps {
  /** host.c in C, client_drop.ts here: drops host_client */
  svDropClient(
    client: Client,
    crash: boolean,
    reason?: string,
    hold?: DropHold,
  ): void;
}

export const playerDeps: PlayerDeps = {
  svDropClient: () => sysError("SV_DropClient: not registered"),
};

/** Fills playerDeps; the wiring calls it (src/wire/server.ts). */
export function playerInstall(deps: PlayerDeps): void {
  Object.assign(playerDeps, deps);
}

/** @see WinQuake/sv_user.c SV_RunClients */
export function svRunClients(): void {
  svAdvanceMoveClock();

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];

    if (!svClientPlays(client)) {
      continue;
    }

    svUser.svPlayer = client.edict;

    // a held client has no connection to read: it sends no moves
    if (client.active && !svReadClientMessage(client)) {
      // a lost connection (no reason) holds the place; a misbehaving or
      // leaving client doesn't
      playerDeps.svDropClient(
        client,
        false,
        svReadFailureReason(),
        svReadFailureReason() === "" ? DropHold.Hold : DropHold.None,
      );
      continue;
    }

    if (!client.spawned) {
      // clear client movement until a new packet is received
      const clientCmd = client.cmd;
      clientCmd.forwardmove = 0;
      clientCmd.sidemove = 0;
      clientCmd.upmove = 0;
      client.move.cmdTime = svMoveClock();
      continue;
    }

    // always pause in single player if in console or menus
    if (!svMovesRun(client)) {
      client.move.cmdTime = svMoveClock();
    } else if (client.move.runs) {
      // revision 5: its moves ran as they were read
      svFillMoves(client);
      svUpdateMoveAge(client);
      continue;
    } else {
      // no move yet this level: NetQuake's frame, and its moves' time
      // starts from now
      const ent = client.edict!;
      svInputStep(
        hostTiming.hostFrametime * 1000,
        (ent.v.button0 !== 0 ? 1 : 0) | (ent.v.button2 !== 0 ? 2 : 0),
        0,
        0,
      );
      svClientThink(client);
      client.move.cmdTime = svMoveClock();
    }
    client.move.lead = 0;
    client.move.age = 0;
    client.move.tickOriginTime = -1; // sv.time starts again each level
  }
}

/**
 * Drops the scratch edicts of the think and the move for a new map. Not in C,
 * whose traces are on the stack: a scratch trace would keep the last map's
 * edicts, and with them its whole field block. Each use writes it before
 * reading it.
 */
export function svClearPlayerScratch(): void {
  svClearMoveScratch();
  svClearThinkScratch();
}
