// Origin: Icaro; WinQuake/host_cmd.c
// Icaro's own game, the server half (GameModule, src/core/game/game_module.ts): the
// plain game that Icaro's base plays and that a fork copies. It is its row in
// src/app/games.ts. The dedicated server loads this file, so it imports no
// client module; the client half is cl_game.ts.
//
// The rules are in the base's QuakeC (base/qc/). It has Quake's program header
// and messages, so the QuakeC profile and the protocol id are Quake's too.

import {
  Cmd_AddCommand,
  Cmd_Argv,
  Cmd_ForwardToServer,
  src_command,
} from "../../core/console/cmd.ts";
import { cmd_state } from "../../core/console/cmd_state.ts";
import type { GameModule } from "../../core/game/game_module.ts";
import { Host_CheatAllowed } from "../../core/host/host_cmd.ts";
import { host_state } from "../../core/host/host_state.ts";
import { pr_checkextension } from "../../core/progs/pr_builtins.ts";
import {
  PR_InitBuiltins,
  PR_InitProgsBuiltins,
} from "../../core/server/pr_cmds.ts";
import { PROGHEADER_CRC } from "../../core/server/progdefs.ts";
import { CLIENT_OK } from "../../platform/trust.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import {
  Room_ApplyExitRules,
  Room_ApplyGameOptions,
  Room_ExitRuleValues,
} from "../shared/room_rules.ts";
import { icaroAssets } from "./assets.ts";
import { default_cfg } from "./default_cfg.ts";

export const icaroGame: GameModule = {
  name: "icaro",
  protocolId: ICARO_GAME_QUAKE,
  progs: {
    headerCrc: PROGHEADER_CRC,
    initBuiltins: PR_InitBuiltins,
    initProgsBuiltins: PR_InitProgsBuiltins,
    checkextensionCvar: pr_checkextension,
  },
  assets: icaroAssets,
  defaultCfg: default_cfg,
  roomRules: {
    applyGameOptions: Room_ApplyGameOptions,
    exitRuleValues: Room_ExitRuleValues,
    applyExitRules: Room_ApplyExitRules,
  },
  initCommands() {
    Cmd_AddCommand("give", Give_f, CLIENT_OK);
  },
};

/** give h <health>: Quake's cheat, for the one thing this game's player has. */
function Give_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false || Cmd_Argv(1) !== "h") return;

  const health = parseInt(Cmd_Argv(2));
  // only a client's command gets here, so there is a player
  if (health > 0) host_state.sv_player!.v.health = health;
}
