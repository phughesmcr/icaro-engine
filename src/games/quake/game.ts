// Origin: Icaro; WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Quake's GameModule (src/game-api/game_module.ts): the server half of what the
// engine gets from Quake, which only a realm with a server loads. It is Quake's
// row in src/games/registry.ts, from which the entry points pass it to the host.
// In C, these were linked in. What every realm loads, the page too, is manifest.ts.
//
// svGiveF and hostGiveArmor are ported from WinQuake/host_cmd.c (with
// QuakeSpasm's armour and hipnotic/rogue cases): give writes Quake's item
// bits, which stay in the game, so the game has it (manifest.ts names it).

import { quakeAssets } from "./assets.ts";
import { cmdArgv } from "../../console/cmd.ts";
import type { CmdExecutionContext } from "../../console/cmd_state.ts";
import { quakeArgsState } from "./content.ts";
import { edFindFieldOffset } from "../../vm/edict.ts";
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
} from "./constants.ts";
import {
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../server/builtins/server_builtins.ts";
import { quakeManifest } from "./manifest.ts";
import {
  roomApplyExitRules,
  roomApplyGameOptions,
  roomExitRuleValues,
} from "../shared/room_rules.ts";
import { hostCheatAllowed } from "../../server/commands/permissions.ts";
import type { GameModule } from "../../game-api/game_module.ts";
import { svWriteQuakeClientdata } from "../../server/client_data.ts";
import { QUAKE_CLIENTDATA_FIELDS } from "../../net/protocol/snapshot_state.ts";
import { svUser } from "../../server/state.ts";

export const quakeGame: GameModule = {
  manifest: quakeManifest,
  progs: {
    ...quakeManifest.progs,
    initBuiltins: prInitBuiltins,
    initProgsBuiltins: prInitProgsBuiltins,
  },
  assets: quakeAssets,
  roomRules: {
    applyGameOptions: roomApplyGameOptions,
    exitRuleValues: roomExitRuleValues,
    applyExitRules: roomApplyExitRules,
  },
  clientdataFields: QUAKE_CLIENTDATA_FIELDS,
  writeClientdata: svWriteQuakeClientdata,
  commands: { give: svGiveF },
};

/** @see WinQuake/host_cmd.c Host_Give_f */
function svGiveF(ctx: CmdExecutionContext) {
  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  // C reads sv_player unchecked; give is only reached from a client's command.
  const svPlayer = svUser.svPlayer!;
  const t = cmdArgv(1);
  const v = parseInt(cmdArgv(2)) || 0; // atoi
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
      if (quakeArgsState.hipnotic) {
        if (c0 === "6") {
          if (t.charAt(1) === "a") {
            svPlayer.v.items = (svPlayer.v.items | 0) |
              HIT_PROXIMITY_GUN;
          } else {
            svPlayer.v.items = (svPlayer.v.items | 0) |
              IT_GRENADE_LAUNCHER;
          }
        } else if (c0 === "9") {
          svPlayer.v.items = (svPlayer.v.items | 0) |
            HIT_LASER_CANNON;
        } else if (c0 === "0") {
          svPlayer.v.items = (svPlayer.v.items | 0) |
            HIT_MJOLNIR;
        } else if (c0 >= "2") {
          svPlayer.v.items = (svPlayer.v.items | 0) |
            (IT_SHOTGUN << (t.charCodeAt(0) - 50));
        }
      } else {
        if (c0 >= "2") {
          svPlayer.v.items = (svPlayer.v.items | 0) |
            (IT_SHOTGUN << (t.charCodeAt(0) - 50));
        }
      }

      break;

    case "s":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_shells1");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
        }
      }

      svPlayer.v.ammo_shells = v;
      break;

    case "n":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_nails1");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
          if (svPlayer.v.weapon <= IT_LIGHTNING) {
            svPlayer.v.ammo_nails = v;
          }
        }
      } else {
        svPlayer.v.ammo_nails = v;
      }

      break;

    case "l":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_lava_nails");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
          if (svPlayer.v.weapon > IT_LIGHTNING) {
            svPlayer.v.ammo_nails = v;
          }
        }
      }

      break;

    case "r":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_rockets1");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
          if (svPlayer.v.weapon <= IT_LIGHTNING) {
            svPlayer.v.ammo_rockets = v;
          }
        }
      } else {
        svPlayer.v.ammo_rockets = v;
      }

      break;

    case "m":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_multi_rockets");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
          if (svPlayer.v.weapon > IT_LIGHTNING) {
            svPlayer.v.ammo_rockets = v;
          }
        }
      }

      break;

    case "h":
      svPlayer.v.health = v;
      break;

    case "c":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_cells1");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
          if (svPlayer.v.weapon <= IT_LIGHTNING) {
            svPlayer.v.ammo_cells = v;
          }
        }
      } else {
        svPlayer.v.ammo_cells = v;
      }

      break;

    case "p":
      if (quakeArgsState.rogue) {
        ofs = edFindFieldOffset("ammo_plasma");
        if (ofs >= 0) {
          svPlayer._fieldAccessor.setFloat(ofs, v);
          if (svPlayer.v.weapon > IT_LIGHTNING) {
            svPlayer.v.ammo_cells = v;
          }
        }
      }

      break;

    // johnfitz -- give armour
    case "a":
      if (v > 150) {
        hostGiveArmor(0.8, v, IT_ARMOR3);
      } else if (v > 100) {
        hostGiveArmor(0.6, v, IT_ARMOR2);
      } else if (v >= 0) {
        hostGiveArmor(0.3, v, IT_ARMOR1);
      }
      break;
  }

  // johnfitz -- update currentammo to match new ammo (so statusbar updates correctly)
  switch (svPlayer.v.weapon | 0) {
    case IT_SHOTGUN:
    case IT_SUPER_SHOTGUN:
      svPlayer.v.currentammo = svPlayer.v.ammo_shells;
      break;
    case IT_NAILGUN:
    case IT_SUPER_NAILGUN:
    case RIT_LAVA_SUPER_NAILGUN:
      svPlayer.v.currentammo = svPlayer.v.ammo_nails;
      break;
    case IT_GRENADE_LAUNCHER:
    case IT_ROCKET_LAUNCHER:
    case RIT_MULTI_GRENADE:
    case RIT_MULTI_ROCKET:
      svPlayer.v.currentammo = svPlayer.v.ammo_rockets;
      break;
    case IT_LIGHTNING:
    case HIT_LASER_CANNON:
    case HIT_MJOLNIR:
      svPlayer.v.currentammo = svPlayer.v.ammo_cells;
      break;
    case RIT_LAVA_NAILGUN: // same as IT_AXE
      if (quakeArgsState.rogue) {
        svPlayer.v.currentammo = svPlayer.v.ammo_nails;
      }
      break;
    case RIT_PLASMA_GUN: // same as HIT_PROXIMITY_GUN
      if (quakeArgsState.rogue) {
        svPlayer.v.currentammo = svPlayer.v.ammo_cells;
      }
      if (quakeArgsState.hipnotic) {
        svPlayer.v.currentammo = svPlayer.v.ammo_rockets;
      }
      break;
  }
}

// johnfitz: "give a" replaces the armour type, as picking up armour does
function hostGiveArmor(armortype: number, value: number, item: number) {
  const svPlayer = svUser.svPlayer!; // as in hostGiveF
  const items = svPlayer.v.items | 0;
  svPlayer.v.armortype = armortype;
  svPlayer.v.armorvalue = value;
  svPlayer.v.items = items -
    (items & (IT_ARMOR1 | IT_ARMOR2 | IT_ARMOR3)) +
    item;
}
