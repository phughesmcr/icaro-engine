// Origin: Icaro; WinQuake/host_cmd.c
// Icaro's own game, the server half (GameModule, src/core/game/game_module.ts): the
// plain game that Icaro's base plays and that a fork copies. It is its row in
// src/app/games.ts. The dedicated server loads this file, so it imports no
// client module; the client half is cl_game.ts.
//
// The rules are in the base's QuakeC (base/qc/). It has Quake's program header
// and messages, so the QuakeC profile and the protocol id are Quake's too.

import {
  cmdAddCommand,
  cmdArgv,
  cmdForwardToServer,
} from "../../core/console/cmd.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../core/console/cmd_state.ts";
import type { GameModule } from "../../core/game/game_module.ts";
import { hostCheatAllowed } from "../../core/host/host_cmd.ts";
import { hostState } from "../../core/host/host_state.ts";
import { pr_checkextension } from "../../core/progs/pr_builtins.ts";
import {
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../core/server/pr_cmds.ts";
import { PROGHEADER_CRC } from "../../core/server/progdefs.ts";
import { CLIENT_OK } from "../../platform/trust.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import {
  roomApplyExitRules,
  roomApplyGameOptions,
  roomExitRuleValues,
} from "../shared/room_rules.ts";
import { icaroAssets } from "./assets.ts";
import { defaultCfg } from "./default_cfg.ts";

export const icaroGame: GameModule = {
  name: "icaro",
  protocolId: ICARO_GAME_QUAKE,
  progs: {
    headerCrc: PROGHEADER_CRC,
    initBuiltins: prInitBuiltins,
    initProgsBuiltins: prInitProgsBuiltins,
    checkextensionCvar: pr_checkextension,
  },
  assets: icaroAssets,
  defaultCfg,
  roomRules: {
    applyGameOptions: roomApplyGameOptions,
    exitRuleValues: roomExitRuleValues,
    applyExitRules: roomApplyExitRules,
  },
  initCommands() {
    cmdAddCommand("give", giveF, CLIENT_OK);
  },
};

/**
 * give h <health>: Quake's cheat, for the one thing this game's player has.
 * @see WinQuake/host_cmd.c Host_Give_f
 */
function giveF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (hostCheatAllowed(ctx) === false || cmdArgv(1) !== "h") return;

  const health = parseInt(cmdArgv(2));
  // only a client's command gets here, so there is a player
  if (health > 0) hostState.svPlayer!.v.health = health;
}
