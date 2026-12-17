// Origin: Icaro
// What touch_autofire may shoot at in Quake, and with what. Plain data: id1's
// monsters and weapons, which LibreQuake shares.

import type { AutoFireRules } from "../../game-api/game_module.ts";
import { comGameDirName } from "../../fs/game_files.ts";

/**
 * Weapons by view model, which names them whatever the item bits mean. One
 * that isn't here never fires by itself: the grenade and rocket launchers,
 * which hurt their owner, and any a mod adds. Ranges are in units.
 */
export const quakeAutoFireRules: AutoFireRules = {
  // Chthon (boss) and Shub-Niggurath (oldone) can't be hurt by shooting
  monsterModels: new Set(
    [
      "demon",
      "dog",
      "enforcer",
      "fish",
      "hknight",
      "knight",
      "ogre",
      "shalrath",
      "shambler",
      "soldier",
      "tarbaby",
      "wizard",
      "zombie",
    ].map((name) => `progs/${name}.mdl`),
  ),
  playerModel: "progs/player.mdl",
  weapons: new Map([
    // W_FireAxe traces 64
    ["progs/v_axe.mdl", { range: 64 }],
    ["progs/v_shot.mdl", { range: 1000 }],
    ["progs/v_shot2.mdl", { range: 600 }],
    ["progs/v_nail.mdl", { range: 1500 }],
    ["progs/v_nail2.mdl", { range: 1500 }],
    // W_FireLightning traces 600, and in water it kills its owner
    ["progs/v_light.mdl", { range: 600, discharges: true }],
  ]),
};

/**
 * GameClient.autoFireRules: null with a mod or mission pack mounted, whose
 * monsters may be friendly and whose weapons may be something else.
 */
export function quakeAutoFire(): AutoFireRules | null {
  return comGameDirName() === "id1" ? quakeAutoFireRules : null;
}
