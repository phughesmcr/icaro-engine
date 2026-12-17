// Origin: Quakespasm-Spiked Quake/cl_input.c
// Quake's weapons by impulse, for `impulse 8 7 5`

import {
  IT_AXE,
  IT_GRENADE_LAUNCHER,
  IT_LIGHTNING,
  IT_NAILGUN,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
  STAT_CELLS,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SHELLS,
} from "./constants.ts";

/**
 * GameClient.weaponImpulseUsable: whether impulse 1 to 8 selects a weapon the
 * player has, with the ammo to fire it once (the super shotgun and super
 * nailgun take two). Any other impulse is not a weapon.
 * @see Quakespasm-Spiked Quake/cl_input.c IN_Impulse
 */
export function quakeWeaponImpulseUsable(
  impulse: number,
  items: number,
  stats: ArrayLike<number>,
): boolean {
  switch (impulse) {
    case 1:
      return (items & IT_AXE) !== 0;
    case 2:
      return (items & IT_SHOTGUN) !== 0 && stats[STAT_SHELLS] >= 1;
    case 3:
      return (items & IT_SUPER_SHOTGUN) !== 0 && stats[STAT_SHELLS] >= 2;
    case 4:
      return (items & IT_NAILGUN) !== 0 && stats[STAT_NAILS] >= 1;
    case 5:
      return (items & IT_SUPER_NAILGUN) !== 0 && stats[STAT_NAILS] >= 2;
    case 6:
      return (items & IT_GRENADE_LAUNCHER) !== 0 && stats[STAT_ROCKETS] >= 1;
    case 7:
      return (items & IT_ROCKET_LAUNCHER) !== 0 && stats[STAT_ROCKETS] >= 1;
    case 8:
      return (items & IT_LIGHTNING) !== 0 && stats[STAT_CELLS] > 0;
    default:
      return false;
  }
}
