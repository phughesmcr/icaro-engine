// Origin: WinQuake/host_cmd.c; WinQuake/host.c
// Server. Who may run a cheat, and who is a guest.

import { Cvar } from "../../console/cvar_registry.ts";
import type { Client } from "../../server/state.ts";
import { netIsLocalServerSocket } from "../../net/transports.ts";
import { svClientPrintf } from "../../server/messages.ts";
import { prGlobalStruct } from "../../vm/progs_state.ts";
import type { CmdExecutionContext } from "../../console/cmd_state.ts";

// Deliberate deviation from host_cmd.c, which trusts every client: it gates
// god, notarget, fly, noclip, give and kick on deathmatch alone, and pause not
// at all, because NetQuake assumed a LAN of friends. Anyone with an Icaro
// room's link can join it, so a guest (hostClientIsGuest) can't kick or
// pause, and gets the cheats only when the server sets sv_guestcheats 1. The
// player at this machine (single-player, a room's host, the agent's headless
// host) keeps id's powers. Not saved: every server starts with guests barred.
export const sv_guestcheats = new Cvar("sv_guestcheats", "0");

/**
 * The client whose command is running. A command that came from a client
 * (`srcClient`) always has one: `svExecuteUserCommand` runs it.
 * @see WinQuake/host.c host_client
 */
export function hostCtxClient(ctx: CmdExecutionContext): Client {
  const client = ctx.client;
  if (client === null) {
    throw new Error("Command from a client ran without that client");
  }
  return client;
}

/**
 * Whether client joined over a network driver and isn't privileged: anyone
 * but the player on this machine's loopback connection (loopback.ts).
 */
export function hostClientIsGuest(client: Client): boolean {
  return client.privileged === false &&
    netIsLocalServerSocket(client.netconnection) === false;
}

/**
 * The cheat commands' check: host_cmd.c's, then Icaro's guest rule. Exported
 * for the game's cheat commands (game.ts give).
 */
export function hostCheatAllowed(ctx: CmdExecutionContext): boolean {
  const hostClient = hostCtxClient(ctx);
  if (
    prGlobalStruct().deathmatch !== 0 &&
    hostClient.privileged === false
  ) {
    return false; // id's C refuses silently
  }

  if (
    sv_guestcheats.value === 0 && hostClientIsGuest(hostClient)
  ) {
    svClientPrintf(hostClient, "Cheats are for the host only.\n");
    return false;
  }

  return true;
}
