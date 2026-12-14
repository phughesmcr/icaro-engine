// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Quakespasm-Spiked Quake/host_cmd.c
// Page. god, noclip and the other player commands (the server's part is
// server/commands/cheats.ts).

import { cmdForwardToServer } from "../../console/cmd.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { hostServerCmds } from "./deps.ts";

/** @see WinQuake/host_cmd.c Host_Kill_f */
export function hostKillF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    // always forward, even to a local server, so the server runs it with
    // hostClient / svPlayer set to the client that typed it
    cmdForwardToServer();
    return;
  }
  hostServerCmds.kill(ctx);
}

/** @see WinQuake/host_cmd.c Host_God_f */
export function hostGodF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.god(ctx);
}

/** @see WinQuake/host_cmd.c Host_Notarget_f */
export function hostNotargetF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.notarget(ctx);
}

/** @see WinQuake/host_cmd.c Host_Fly_f */
export function hostFlyF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.fly(ctx);
}

/** @see WinQuake/host_cmd.c Host_Noclip_f */
export function hostNoclipF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.noclip(ctx);
}

/** @see QuakeSpasm Quake/host_cmd.c Host_SetPos_f */
export function hostSetPosF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.setpos(ctx);
}
