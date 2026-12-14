// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Quakespasm-Spiked Quake/host_cmd.c
// Both realms. god, noclip and the other player commands: the server's halves
// (sv*) and the page's (host*).

import { qAtof } from "../../util/tokenize.ts";
import { conPrintf } from "../../console/print.ts";
import { prEdictToProg } from "../../vm/progs.ts";
import { prExecuteProgram } from "../../vm/exec.ts";
import { cmdArgc, cmdArgv, cmdForwardToServer } from "../../console/cmd.ts";
import { sv, svUser } from "../../server/state.ts";
import {
  FL_GODMODE,
  FL_NOTARGET,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../../sim/edict_constants.ts";
import { svLinkEdict } from "../../server/world.ts";
import { svCsqcEnable } from "../../server/csqc.ts";
import { svClientPrintf } from "../../server/messages.ts";
import { hostState } from "../host_state.ts";
import { prGlobalStruct } from "../../vm/progs_state.ts";
import {
  type CmdExecutionContext,
  srcClient,
  srcCommand,
} from "../../console/cmd_state.ts";
import { hostCheatAllowed, hostCtxClient } from "./permissions.ts";
import { hostServerCmds } from "./deps.ts";

/**
 * The client's program takes CSQC entities (it is full: csprogs.dat matches
 * the server's). Only from a client; typed at the console it does nothing.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_EnableCSQC_f
 */
export function hostEnableCsqcF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcClient) return;
  svCsqcEnable(hostCtxClient(ctx), true);
}

/** @see Quakespasm-Spiked Quake/host_cmd.c Host_DisableCSQC_f */
export function hostDisableCsqcF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcClient) return;
  svCsqcEnable(hostCtxClient(ctx), false);
}

/** @see WinQuake/host_cmd.c Host_Kill_f */
export function svKillF(ctx: CmdExecutionContext) {
  if (svUser.svPlayer!.v.health <= 0) {
    // id's text says "allready"; QuakeSpasm and Ironwail spell it "already"
    svClientPrintf(
      hostCtxClient(ctx),
      "Can't suicide -- already dead!\n",
    );
    return;
  }

  prGlobalStruct().time = sv.time;
  prGlobalStruct().self = prEdictToProg(svUser.svPlayer!);
  prExecuteProgram(prGlobalStruct().ClientKill);
}

/** @see WinQuake/host_cmd.c Host_God_f */
export function svGodF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  // johnfitz: "god 0" and "god 1" set it explicitly
  const hostClient = hostCtxClient(ctx);
  switch (cmdArgc()) {
    case 1:
      svUser.svPlayer!.v.flags = (svUser.svPlayer!.v.flags | 0) ^
        FL_GODMODE;
      if (!((svUser.svPlayer!.v.flags | 0) & FL_GODMODE)) {
        svClientPrintf(hostClient, "godmode OFF\n");
      } else {
        svClientPrintf(hostClient, "godmode ON\n");
      }
      break;
    case 2:
      if (qAtof(cmdArgv(1)) !== 0) {
        svUser.svPlayer!.v.flags = (svUser.svPlayer!.v.flags | 0) |
          FL_GODMODE;
        svClientPrintf(hostClient, "godmode ON\n");
      } else {
        svUser.svPlayer!.v.flags = (svUser.svPlayer!.v.flags | 0) &
          ~FL_GODMODE;
        svClientPrintf(hostClient, "godmode OFF\n");
      }

      break;
    default:
      conPrintf("god [value] : toggle god mode. values: 0 = off, 1 = on\n");
      break;
  }
}

/** @see WinQuake/host_cmd.c Host_Notarget_f */
export function svNotargetF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  // johnfitz: "notarget 0" and "notarget 1" set it explicitly
  const hostClient = hostCtxClient(ctx);
  switch (cmdArgc()) {
    case 1:
      svUser.svPlayer!.v.flags = (svUser.svPlayer!.v.flags | 0) ^
        FL_NOTARGET;
      if (!((svUser.svPlayer!.v.flags | 0) & FL_NOTARGET)) {
        svClientPrintf(hostClient, "notarget OFF\n");
      } else {
        svClientPrintf(hostClient, "notarget ON\n");
      }
      break;
    case 2:
      if (qAtof(cmdArgv(1)) !== 0) {
        svUser.svPlayer!.v.flags = (svUser.svPlayer!.v.flags | 0) |
          FL_NOTARGET;
        svClientPrintf(hostClient, "notarget ON\n");
      } else {
        svUser.svPlayer!.v.flags = (svUser.svPlayer!.v.flags | 0) &
          ~FL_NOTARGET;
        svClientPrintf(hostClient, "notarget OFF\n");
      }

      break;
    default:
      conPrintf(
        "notarget [value] : toggle notarget mode. values: 0 = off, 1 = on\n",
      );
      break;
  }
}

/** @see WinQuake/host_cmd.c Host_Fly_f */
export function svFlyF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  const player = svUser.svPlayer!;
  const on = hostCheatArgument(
    player.v.movetype !== MOVETYPE_FLY,
    "fly [value] : toggle fly mode. values: 0 = off, 1 = on\n",
  );
  if (on === null) return;
  player.v.movetype = on ? MOVETYPE_FLY : MOVETYPE_WALK;
  svClientPrintf(
    hostCtxClient(ctx),
    on ? "flymode ON\n" : "flymode OFF\n",
  );
}

/** @see WinQuake/host_cmd.c Host_Noclip_f */
export function svNoclipF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  const player = svUser.svPlayer!;
  const on = hostCheatArgument(
    player.v.movetype !== MOVETYPE_NOCLIP,
    "noclip [value] : toggle noclip mode. values: 0 = off, 1 = on\n",
  );
  if (on === null) return;
  hostState.noclipAnglehack = on;
  player.v.movetype = on ? MOVETYPE_NOCLIP : MOVETYPE_WALK;
  svClientPrintf(hostCtxClient(ctx), on ? "noclip ON\n" : "noclip OFF\n");
}

/**
 * What `fly` or `noclip` sets: `toggled` with no argument, else the argument
 * (0 off); null, after printing `usage`, with more.
 * @see QuakeSpasm Quake/host_cmd.c Host_Noclip_f
 */
function hostCheatArgument(toggled: boolean, usage: string): boolean | null {
  switch (cmdArgc()) {
    case 1:
      return toggled;
    case 2:
      return qAtof(cmdArgv(1)) !== 0;
    default:
      conPrintf(usage);
      return null;
  }
}

/**
 * QuakeSpasm host_cmd.c Host_SetPos_f (from FTEQW, by Alex Shadowalker). C
 * only refuses in deathmatch; this takes noclip's check, so a guest can't
 * teleport either.
 * @see QuakeSpasm Quake/host_cmd.c Host_SetPos_f
 */
export function svSetPosF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  const v = svUser.svPlayer!.v;
  const argc = cmdArgc();
  const hostClient = hostCtxClient(ctx);
  if (argc !== 7 && argc !== 4) {
    svClientPrintf(hostClient, "usage:\n");
    svClientPrintf(hostClient, "   setpos <x> <y> <z>\n");
    svClientPrintf(
      hostClient,
      "   setpos <x> <y> <z> <pitch> <yaw> <roll>\n",
    );
    svClientPrintf(hostClient, "current values:\n");
    // one string: svClientPrintf formats only %s
    svClientPrintf(
      hostClient,
      `   ${v.origin[0] | 0} ${v.origin[1] | 0} ${v.origin[2] | 0} ` +
        `${v.v_angle[0] | 0} ${v.v_angle[1] | 0} ${v.v_angle[2] | 0}\n`,
    );
    return;
  }

  if (v.movetype !== MOVETYPE_NOCLIP) {
    hostState.noclipAnglehack = true;
    v.movetype = MOVETYPE_NOCLIP;
    svClientPrintf(hostClient, "noclip ON\n");
  }

  // make sure they're not going to whizz away from it
  for (let i = 0; i < 3; i++) {
    v.velocity[i] = 0;
    v.origin[i] = qAtof(cmdArgv(1 + i));
  }

  if (argc === 7) {
    for (let i = 0; i < 3; i++) {
      v.angles[i] = qAtof(cmdArgv(4 + i));
    }
    v.fixangle = 1;
  }

  svLinkEdict(sv.world, svUser.svPlayer!, false);
}

// The page halves (docs/design/stage-4-separate-realms.md, PR 4b)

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
