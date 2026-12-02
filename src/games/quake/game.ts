// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Quake's GameModule (src/core/game_module.ts): what the engine gets from
// Quake. The entry points (main.js, server/game_server.js,
// server/headless_host.js) pass it to the host. Not in C, where these were
// linked in; docs/engine-interfaces.md 2.7.
//
// Host_Give_f and Host_GiveArmor are ported from WinQuake/host_cmd.c (with
// QuakeSpasm's armour and hipnotic/rogue cases): give writes Quake's item
// bits, which stay in the game, so the game registers it.

import { CLIENT_OK } from "../../platform/trust.ts";
import {
  Cmd_AddCommand,
  Cmd_Argv,
  Cmd_ForwardToServer,
  src_command,
} from "../../core/cmd.ts";
import { cmd_state } from "../../core/cmd_state.ts";
import { com_args_state } from "../../core/com_args_state.ts";
import { GetEdictFieldValue } from "../../core/pr_edict.ts";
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
import {
  pr_checkextension,
  PR_InitBuiltins,
  PR_InitProgsBuiltins,
} from "../../core/server/pr_cmds.ts";
import { default_cfg } from "./default_cfg.ts";
import { ICARO_GAME_QUAKE } from "./protocol.ts";
import {
  Room_ApplyExitRules,
  Room_ApplyGameOptions,
  Room_ExitRuleValues,
} from "./room_rules.ts";
import { Host_CheatAllowed } from "../../core/host_cmd.ts";
import { host_state } from "../../core/host_state.ts";

/** @type {import("../../core/game_module.ts").GameModule} */
export const quakeGame = {
  name: "quake",
  protocolId: ICARO_GAME_QUAKE,
  progs: {
    headerCrc: PROGHEADER_CRC,
    initBuiltins: PR_InitBuiltins,
    initProgsBuiltins: PR_InitProgsBuiltins,
    checkextensionCvar: pr_checkextension,
  },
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

  const t = Cmd_Argv(1);
  const v = parseInt(Cmd_Argv(2)) || 0; // atoi
  const c0 = t.charAt(0);
  let val;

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
      if (com_args_state.hipnotic) {
        if (c0 === "6") {
          if (t.charAt(1) === "a") {
            host_state.sv_player.v.items = (host_state.sv_player.v.items | 0) |
              HIT_PROXIMITY_GUN;
          } else {
            host_state.sv_player.v.items = (host_state.sv_player.v.items | 0) |
              IT_GRENADE_LAUNCHER;
          }
        } else if (c0 === "9") {
          host_state.sv_player.v.items = (host_state.sv_player.v.items | 0) |
            HIT_LASER_CANNON;
        } else if (c0 === "0") {
          host_state.sv_player.v.items = (host_state.sv_player.v.items | 0) |
            HIT_MJOLNIR;
        } else if (c0 >= "2") {
          host_state.sv_player.v.items = (host_state.sv_player.v.items | 0) |
            (IT_SHOTGUN << (t.charCodeAt(0) - 50));
        }
      } else {
        if (c0 >= "2") {
          host_state.sv_player.v.items = (host_state.sv_player.v.items | 0) |
            (IT_SHOTGUN << (t.charCodeAt(0) - 50));
        }
      }

      break;

    case "s":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_shells1");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
        }
      }

      host_state.sv_player.v.ammo_shells = v;
      break;

    case "n":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_nails1");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
          if (host_state.sv_player.v.weapon <= IT_LIGHTNING) {
            host_state.sv_player.v.ammo_nails = v;
          }
        }
      } else {
        host_state.sv_player.v.ammo_nails = v;
      }

      break;

    case "l":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_lava_nails");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
          if (host_state.sv_player.v.weapon > IT_LIGHTNING) {
            host_state.sv_player.v.ammo_nails = v;
          }
        }
      }

      break;

    case "r":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_rockets1");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
          if (host_state.sv_player.v.weapon <= IT_LIGHTNING) {
            host_state.sv_player.v.ammo_rockets = v;
          }
        }
      } else {
        host_state.sv_player.v.ammo_rockets = v;
      }

      break;

    case "m":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_multi_rockets");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
          if (host_state.sv_player.v.weapon > IT_LIGHTNING) {
            host_state.sv_player.v.ammo_rockets = v;
          }
        }
      }

      break;

    case "h":
      host_state.sv_player.v.health = v;
      break;

    case "c":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_cells1");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
          if (host_state.sv_player.v.weapon <= IT_LIGHTNING) {
            host_state.sv_player.v.ammo_cells = v;
          }
        }
      } else {
        host_state.sv_player.v.ammo_cells = v;
      }

      break;

    case "p":
      if (com_args_state.rogue) {
        val = GetEdictFieldValue(host_state.sv_player, "ammo_plasma");
        if (val) {
          val.accessor.setFloat(val.ofs, v);
          if (host_state.sv_player.v.weapon > IT_LIGHTNING) {
            host_state.sv_player.v.ammo_cells = v;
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
  switch (host_state.sv_player.v.weapon | 0) {
    case IT_SHOTGUN:
    case IT_SUPER_SHOTGUN:
      host_state.sv_player.v.currentammo = host_state.sv_player.v.ammo_shells;
      break;
    case IT_NAILGUN:
    case IT_SUPER_NAILGUN:
    case RIT_LAVA_SUPER_NAILGUN:
      host_state.sv_player.v.currentammo = host_state.sv_player.v.ammo_nails;
      break;
    case IT_GRENADE_LAUNCHER:
    case IT_ROCKET_LAUNCHER:
    case RIT_MULTI_GRENADE:
    case RIT_MULTI_ROCKET:
      host_state.sv_player.v.currentammo = host_state.sv_player.v.ammo_rockets;
      break;
    case IT_LIGHTNING:
    case HIT_LASER_CANNON:
    case HIT_MJOLNIR:
      host_state.sv_player.v.currentammo = host_state.sv_player.v.ammo_cells;
      break;
    case RIT_LAVA_NAILGUN: // same as IT_AXE
      if (com_args_state.rogue) {
        host_state.sv_player.v.currentammo = host_state.sv_player.v.ammo_nails;
      }
      break;
    case RIT_PLASMA_GUN: // same as HIT_PROXIMITY_GUN
      if (com_args_state.rogue) {
        host_state.sv_player.v.currentammo = host_state.sv_player.v.ammo_cells;
      }
      if (com_args_state.hipnotic) {
        host_state.sv_player.v.currentammo =
          host_state.sv_player.v.ammo_rockets;
      }
      break;
  }
}

// johnfitz: "give a" replaces the armour type, as picking up armour does
function Host_GiveArmor(armortype, value, item) {
  const items = host_state.sv_player.v.items | 0;
  host_state.sv_player.v.armortype = armortype;
  host_state.sv_player.v.armorvalue = value;
  host_state.sv_player.v.items = items -
    (items & (IT_ARMOR1 | IT_ARMOR2 | IT_ARMOR3)) +
    item;
}
