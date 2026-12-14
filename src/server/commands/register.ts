// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Server. Registers the commands whose whole handler is the server's. Commands
// with a page half are the page registrar's (host/commands/register.ts).

import { CLIENT_OK } from "../../platform/trust.ts";
import { cvarFindVar, cvarRegisterVariable } from "../../console/cvar.ts";
import { cmdAddCommand } from "../../console/cmd.ts";
import { sv_guestcheats } from "./permissions.ts";
import { hostFloodprotF, hostFloodprotmsgF } from "./chat.ts";
import { hostDisableCsqcF, hostEnableCsqcF } from "./cheats.ts";
import { sv_autoload } from "./level.ts";
import { hostBeginF, hostPreSpawnF, hostSpawnF } from "./signon.ts";

/** @see WinQuake/host_cmd.c Host_InitCommands */
export function svInitCommands(): void {
  if (cvarFindVar(sv_guestcheats.name) === null) {
    cvarRegisterVariable(sv_guestcheats);
    cvarRegisterVariable(sv_autoload);
  }
  // CLIENT_OK below: id's list of what a client may send (sv_user.c
  // svReadClientMessage; its ban is in svClientCommandAllowed)
  cmdAddCommand("floodprot", hostFloodprotF);
  cmdAddCommand("floodprotmsg", hostFloodprotmsgF);
  // CLIENT_OK: Quakespasm-Spiked's, sent by a client whose program takes
  // CSQC entities (csqc.ts)
  cmdAddCommand("enablecsqc", hostEnableCsqcF, CLIENT_OK);
  cmdAddCommand("disablecsqc", hostDisableCsqcF, CLIENT_OK);
  cmdAddCommand("spawn", hostSpawnF, CLIENT_OK);
  cmdAddCommand("begin", hostBeginF, CLIENT_OK);
  cmdAddCommand("prespawn", hostPreSpawnF, CLIENT_OK);
}
