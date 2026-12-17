// Origin: Icaro
// Auto-fire for touch players (touch_autofire): whether this move sends the
// attack button because a live enemy is under the crosshair. It holds no
// KButton, so letting go needs no release and never touches a held FIRE.
// touch_aim.ts calls it, once a move.

import type {
  AutoFireRules,
  AutoFireWeapon,
} from "../../game-api/game_module.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { STAT_WEAPON } from "../../sim/limits.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import type { Model } from "../../sim/model/types.ts";
import { CONTENTS_SKY, CONTENTS_WATER } from "../../sim/model/bspfile.ts";
import { cl } from "../session.ts";
import type { CrosshairTarget } from "./crosshair_target.ts";

export const touch_autofire = new Cvar("touch_autofire", "0", true);

// How long, in cl.time seconds, it goes on firing after the enemy slips out
// from under the crosshair
const LINGER = 0.1;

const _feet = new Float32Array(3);

let _lastSeen = -Infinity;
let _lastWeapon = 0;
let _lastWorld: Model | null = null;

export function autoFireInit(): void {
  cvarRegisterVariable(touch_autofire);
}

/** In water, or with feet about to be: where the lightning gun discharges */
function inLiquid(origin: Float32Array): boolean {
  if (cl.inwater || cl.worldmodel === null) return true;
  _feet[0] = origin[0];
  _feet[1] = origin[1];
  _feet[2] = origin[2] - 23;
  const contents = modPointInLeaf(_feet, cl.worldmodel).contents;
  return contents <= CONTENTS_WATER && contents > CONTENTS_SKY;
}

function release(): void {
  _lastSeen = -Infinity;
}

/**
 * The weapon in hand, if it may fire by itself from `origin` with `rules`
 * (null: not now). A null result lets go at once.
 */
export function autoFireWeapon(
  rules: Readonly<AutoFireRules> | null,
  origin: Float32Array,
): Readonly<AutoFireWeapon> | null {
  if (touch_autofire.value !== 0 && rules !== null) {
    const viewmodel = cl.modelPrecache[cl.stats[STAT_WEAPON]];
    const weapon = viewmodel === null || viewmodel === undefined ?
      undefined :
      rules.weapons.get(viewmodel.name);
    if (
      weapon !== undefined &&
      !(weapon.discharges === true && inLiquid(origin))
    ) {
      return weapon;
    }
  }
  release();
  return null;
}

/** Whether `weapon` (autoFireWeapon's) fires at what `target` found */
export function autoFireAt(
  weapon: Readonly<AutoFireWeapon> | null,
  target: Readonly<CrosshairTarget> | null,
): boolean {
  if (weapon === null || target === null || target.friendly) {
    release();
    return false;
  }
  if (target.under && target.distance <= weapon.range) {
    _lastSeen = cl.time;
    _lastWeapon = cl.stats[STAT_WEAPON];
    _lastWorld = cl.worldmodel;
    return true;
  }
  const since = cl.time - _lastSeen;
  return since >= 0 && since < LINGER && _lastWorld === cl.worldmodel &&
    _lastWeapon === cl.stats[STAT_WEAPON];
}
