// Origin: Icaro; WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Quake's GameModule (src/core/game/game_module.ts): what the engine gets from
// Quake. It is Quake's row in src/app/games.ts, from which the entry points
// pass it to the host. In C, these were linked in;
// docs/design/engine-interfaces.md 2.7.
//
// Host_Give_f and Host_GiveArmor are ported from WinQuake/host_cmd.c (with
// QuakeSpasm's armour and hipnotic/rogue cases): give writes Quake's item
// bits, which stay in the game, so the game registers it.

import { CLIENT_OK } from "../../platform/trust.ts";
import { quakeAssets } from "./assets.ts";
import {
  Cmd_AddCommand,
  Cmd_Argv,
  Cmd_ForwardToServer,
  src_command,
} from "../../core/console/cmd.ts";
import { cmd_state } from "../../core/console/cmd_state.ts";
import { quake_args_state } from "./content.ts";
import { ED_FindFieldOffset } from "../../core/progs/pr_edict.ts";
import {
  HIT_LASER_CANNON,
  HIT_MJOLNIR,
  HIT_PROXIMITY_GUN,
  IT_ARMOR1,
  IT_ARMOR2,
  IT_ARMOR3,
  IT_GRENADE_LAUNCHER,
  IT_LIGHTNING,
  IT_NAILGUN,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
  RIT_LAVA_NAILGUN,
  RIT_LAVA_SUPER_NAILGUN,
  RIT_MULTI_GRENADE,
  RIT_MULTI_ROCKET,
  RIT_PLASMA_GUN,
} from "./quakedef.ts";
import { PROGHEADER_CRC } from "../../core/server/progdefs.ts";
import { pr_checkextension } from "../../core/progs/pr_builtins.ts";
import {
  PR_InitBuiltins,
  PR_InitProgsBuiltins,
} from "../../core/server/pr_cmds.ts";
import { default_cfg } from "./default_cfg.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import {
  Room_ApplyExitRules,
  Room_ApplyGameOptions,
  Room_ExitRuleValues,
} from "../shared/room_rules.ts";
import { Host_CheatAllowed } from "../../core/host/host_cmd.ts";
import { host_state } from "../../core/host/host_state.ts";
import type { GameModule } from "../../core/game/game_module.ts";

export const quakeGame: GameModule = {
  name: "quake",
  protocolId: ICARO_GAME_QUAKE,
  progs: {
    headerCrc: PROGHEADER_CRC,
    initBuiltins: PR_InitBuiltins,
    initProgsBuiltins: PR_InitProgsBuiltins,
    checkextensionCvar: pr_checkextension,
  },
  assets: quakeAssets,
  defaultCfg: default_cfg,
  roomRules: {
    applyGameOptions: Room_ApplyGameOptions,
    exitRuleValues: Room_ExitRuleValues,
    applyExitRules: Room_ApplyExitRules,
  },
  initCommands() {
    Cmd_AddCommand("give", Host_Give_f, CLIENT_OK);
  },
};

function Host_Give_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false) {
    return;
  }

  // C reads sv_player unchecked; give is only reached from a client's command.
  const sv_player = host_state.sv_player!;
  const t = Cmd_Argv(1);
  const v = parseInt(Cmd_Argv(2)) || 0; // atoi
  const c0 = t.charAt(0);
  let ofs: number;

  switch (c0) {
    case "0":
    case "1":
    case "2":
    case "3":
    case "4":
    case "5":
    case "6":
    case "7":
    case "8":
    case "9":
      // MED 01/04/97 added hipnotic give stuff
      if (quake_args_state.hipnotic) {
        if (c0 === "6") {
          if (t.charAt(1) === "a") {
            sv_player.v.items = (sv_player.v.items | 0) |
              HIT_PROXIMITY_GUN;
          } else {
            sv_player.v.items = (sv_player.v.items | 0) |
              IT_GRENADE_LAUNCHER;
          }
        } else if (c0 === "9") {
          sv_player.v.items = (sv_player.v.items | 0) |
            HIT_LASER_CANNON;
        } else if (c0 === "0") {
          sv_player.v.items = (sv_player.v.items | 0) |
            HIT_MJOLNIR;
        } else if (c0 >= "2") {
          sv_player.v.items = (sv_player.v.items | 0) |
            (IT_SHOTGUN << (t.charCodeAt(0) - 50));
        }
      } else {
        if (c0 >= "2") {
          sv_player.v.items = (sv_player.v.items | 0) |
            (IT_SHOTGUN << (t.charCodeAt(0) - 50));
        }
      }

      break;

    case "s":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_shells1");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
        }
      }

      sv_player.v.ammo_shells = v;
      break;

    case "n":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_nails1");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
          if (sv_player.v.weapon <= IT_LIGHTNING) {
            sv_player.v.ammo_nails = v;
          }
        }
      } else {
        sv_player.v.ammo_nails = v;
      }

      break;

    case "l":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_lava_nails");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
          if (sv_player.v.weapon > IT_LIGHTNING) {
            sv_player.v.ammo_nails = v;
          }
        }
      }

      break;

    case "r":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_rockets1");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
          if (sv_player.v.weapon <= IT_LIGHTNING) {
            sv_player.v.ammo_rockets = v;
          }
        }
      } else {
        sv_player.v.ammo_rockets = v;
      }

      break;

    case "m":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_multi_rockets");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
          if (sv_player.v.weapon > IT_LIGHTNING) {
            sv_player.v.ammo_rockets = v;
          }
        }
      }

      break;

    case "h":
      sv_player.v.health = v;
      break;

    case "c":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_cells1");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
          if (sv_player.v.weapon <= IT_LIGHTNING) {
            sv_player.v.ammo_cells = v;
          }
        }
      } else {
        sv_player.v.ammo_cells = v;
      }

      break;

    case "p":
      if (quake_args_state.rogue) {
        ofs = ED_FindFieldOffset("ammo_plasma");
        if (ofs >= 0) {
          sv_player._fieldAccessor.setFloat(ofs, v);
          if (sv_player.v.weapon > IT_LIGHTNING) {
            sv_player.v.ammo_cells = v;
          }
        }
      }

      break;

    // johnfitz -- give armour
    case "a":
      if (v > 150) {
        Host_GiveArmor(0.8, v, IT_ARMOR3);
      } else if (v > 100) {
        Host_GiveArmor(0.6, v, IT_ARMOR2);
      } else if (v >= 0) {
        Host_GiveArmor(0.3, v, IT_ARMOR1);
      }
      break;
  }

  // johnfitz -- update currentammo to match new ammo (so statusbar updates correctly)
  switch (sv_player.v.weapon | 0) {
    case IT_SHOTGUN:
    case IT_SUPER_SHOTGUN:
      sv_player.v.currentammo = sv_player.v.ammo_shells;
      break;
    case IT_NAILGUN:
    case IT_SUPER_NAILGUN:
    case RIT_LAVA_SUPER_NAILGUN:
      sv_player.v.currentammo = sv_player.v.ammo_nails;
      break;
    case IT_GRENADE_LAUNCHER:
    case IT_ROCKET_LAUNCHER:
    case RIT_MULTI_GRENADE:
    case RIT_MULTI_ROCKET:
      sv_player.v.currentammo = sv_player.v.ammo_rockets;
      break;
    case IT_LIGHTNING:
    case HIT_LASER_CANNON:
    case HIT_MJOLNIR:
      sv_player.v.currentammo = sv_player.v.ammo_cells;
      break;
    case RIT_LAVA_NAILGUN: // same as IT_AXE
      if (quake_args_state.rogue) {
        sv_player.v.currentammo = sv_player.v.ammo_nails;
      }
      break;
    case RIT_PLASMA_GUN: // same as HIT_PROXIMITY_GUN
      if (quake_args_state.rogue) {
        sv_player.v.currentammo = sv_player.v.ammo_cells;
      }
      if (quake_args_state.hipnotic) {
        sv_player.v.currentammo = sv_player.v.ammo_rockets;
      }
      break;
  }
}

// johnfitz: "give a" replaces the armour type, as picking up armour does
function Host_GiveArmor(armortype: number, value: number, item: number) {
  const sv_player = host_state.sv_player!; // as in Host_Give_f
  const items = sv_player.v.items | 0;
  sv_player.v.armortype = armortype;
  sv_player.v.armorvalue = value;
  sv_player.v.items = items -
    (items & (IT_ARMOR1 | IT_ARMOR2 | IT_ARMOR3)) +
    item;
}
