// Origin: Icaro
// Auto-fire for touch players (touch_autofire): whether this move sends the
// attack button because a live enemy is under the crosshair. It holds no
// KButton, so letting go needs no release and never touches a held FIRE.

import type { AutoFireRules, GameClient } from "../../game-api/game_module.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { ca_connected, SIGNONS } from "../../host/client_port.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import { STAT_HEALTH, STAT_WEAPON } from "../../sim/limits.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import type { Model } from "../../sim/model/types.ts";
import { CONTENTS_SKY, CONTENTS_WATER } from "../../sim/model/bspfile.ts";
import { clSimorg } from "../predict/prediction.ts";
import { cl, clEntities, cls } from "../session.ts";
import { clCrosshairTarget, crosshairTargetNone } from "./crosshair_target.ts";
import { vUsePrediction } from "./view.ts";

export const touch_autofire = new Cvar("touch_autofire", "0", true);

// How long, in cl.time seconds, it goes on firing after the enemy slips out
// from under the crosshair
const LINGER = 0.1;

const _target = crosshairTargetNone();
const _eye = new Float32Array(3);
const _feet = new Float32Array(3);

let _lastSeen = -Infinity;
let _lastWeapon = 0;
// The game's rules, asked once a map: finding them can allocate
let _world: Model | null = null;
let _rules: Readonly<AutoFireRules> | null = null;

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

function release(): boolean {
  _lastSeen = -Infinity;
  return false;
}

/**
 * Whether to send the attack button with this move. `inGame` is that keys go
 * to the game, not a menu, the console or a prompt; `client` is the running
 * game's. Called every move sent; does nothing while the cvar is 0.
 */
export function autoFireFrame(
  inGame: boolean,
  client: Pick<GameClient, "autoFireRules"> | null,
): boolean {
  if (touch_autofire.value === 0) return release();
  if (
    !inGame || !touchArea.active || touchArea.editingLayout ||
    client === null ||
    cls.state !== ca_connected || cls.signon !== SIGNONS || cls.demoplayback ||
    cl.intermission !== 0 || cl.paused !== 0 || cl.stats[STAT_HEALTH] <= 0 ||
    // a camera (svc_setview) is not the player's view
    cl.viewentity !== cl.playerentity
  ) {
    return release();
  }

  if (cl.worldmodel !== _world) {
    _world = cl.worldmodel;
    _rules = client.autoFireRules();
    release();
  }
  if (_rules === null) return false;

  const viewmodel = cl.modelPrecache[cl.stats[STAT_WEAPON]];
  const weapon = viewmodel === null || viewmodel === undefined ?
    undefined :
    _rules.weapons.get(viewmodel.name);
  if (weapon === undefined) return release();

  const origin = vUsePrediction() ? clSimorg : clEntities[cl.viewentity].origin;
  if (weapon.discharges === true && inLiquid(origin)) return release();

  _eye[0] = origin[0];
  _eye[1] = origin[1];
  _eye[2] = origin[2] + cl.viewheight;
  clCrosshairTarget(_eye, cl.viewangles, _rules, _target);
  if (_target.friendly) return release();
  if (_target.under && _target.distance <= weapon.range) {
    _lastSeen = cl.time;
    _lastWeapon = cl.stats[STAT_WEAPON];
    return true;
  }
  const since = cl.time - _lastSeen;
  return since >= 0 && since < LINGER && _lastWeapon === cl.stats[STAT_WEAPON];
}
