// Origin: WinQuake/host_cmd.c; QW/server/sv_user.c; QW/server/sv_ccmds.c; QW/server/sv_main.c; Ironwail Quake/host_cmd.c
// Page. say, say_team and tell (the server's part is server/commands/chat.ts).

import { cmdForwardToServer } from "../../console/cmd.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { hostDedicated } from "./local_view.ts";
import { hostServerCmds } from "./deps.ts";

/** @see WinQuake/host_cmd.c Host_Say_f */
export function hostSayF(ctx: CmdExecutionContext) {
  hostSay(false, ctx);
}

/** @see WinQuake/host_cmd.c Host_Say_Team_f */
export function hostSayTeamF(ctx: CmdExecutionContext) {
  hostSay(true, ctx);
}

/** @see WinQuake/host_cmd.c Host_Say */
function hostSay(teamonly: boolean, ctx: CmdExecutionContext): void {
  if (ctx.source === srcCommand && !hostDedicated()) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.say(teamonly, ctx);
}

/** @see WinQuake/host_cmd.c Host_Tell_f */
export function hostTellF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.tell(ctx);
}
