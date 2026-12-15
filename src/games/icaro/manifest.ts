// Origin: Icaro
// Icaro's own game's manifest (GameManifest, src/game-api/game_module.ts): what
// every realm loads of it, the page too. It is its row in src/games/manifests.ts.
// It imports nothing from src/server/; the server half is game.ts.
//
// The base's QuakeC (content/base/qc/) has Quake's messages, so the protocol id
// is Quake's too.

import type { GameManifest } from "../../game-api/game_module.ts";
import { pr_checkextension } from "../../vm/builtins/core.ts";
import { PROGHEADER_CRC } from "../../vm/progdefs.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import { defaultCfg } from "./default_cfg.ts";

export const icaroManifest: GameManifest = {
  name: "icaro",
  protocolId: ICARO_GAME_QUAKE,
  defaultCfg,
  progs: { headerCrc: PROGHEADER_CRC, checkextensionCvar: pr_checkextension },
  commands: ["give"],
  physicsSounds: {
    landSound: null,
    splashSound: null,
  },
};
