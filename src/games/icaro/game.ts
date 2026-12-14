// Origin: Icaro; WinQuake/host_cmd.c
// Icaro's own game, the server half (GameModule, src/game-api/game_module.ts): the
// plain game that Icaro's base plays and that a fork copies. It is its row in
// src/games/registry.ts. The dedicated server loads this file, so it imports no
// client module; the client half is client.ts.
//
// The rules are in the base's QuakeC (content/base/qc/). It has Quake's program header
// and messages, so the QuakeC profile and the protocol id are Quake's too.

import {
  cmdAddCommand,
  cmdArgv,
  cmdForwardToServer,
} from "../../console/cmd.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import type { GameModule } from "../../game-api/game_module.ts";
import { hostCheatAllowed } from "../../server/commands/permissions.ts";
import { pr_checkextension } from "../../vm/builtins/core.ts";
import {
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../server/builtins/server_builtins.ts";
import { PROGHEADER_CRC } from "../../vm/progdefs.ts";
import { CLIENT_OK } from "../../platform/trust.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import {
  roomApplyExitRules,
  roomApplyGameOptions,
  roomExitRuleValues,
} from "../shared/room_rules.ts";
import { icaroAssets } from "./assets.ts";
import { defaultCfg } from "./default_cfg.ts";
import { installTsEntities } from "./ts_entities.ts";
import { svUser } from "../../server/state.ts";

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
  install: installTsEntities,
};

/** give's page half: forwards it. */
function giveF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  svGiveF(ctx);
}

/**
 * give h <health>: Quake's cheat, for the one thing this game's player has.
 * @see WinQuake/host_cmd.c Host_Give_f
 */
function svGiveF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false || cmdArgv(1) !== "h") return;

  const health = parseInt(cmdArgv(2));
  // only a client's command gets here, so there is a player
  if (health > 0) svUser.svPlayer!.v.health = health;
}
