// Origin: WinQuake/host_cmd.c; WinQuake/host.c
// Server. Who may run a cheat, and who is a guest.

import type { Client } from "../../server/state.ts";
import { netIsLocalServerSocket } from "../../net/transports.ts";
import { svClientPrintf } from "../../server/messages.ts";
import { prGlobalStruct } from "../../vm/progs_state.ts";
import type { CmdExecutionContext } from "../../console/cmd_state.ts";
import { sv_guestcheats } from "../../sim/server_cvars.ts";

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
