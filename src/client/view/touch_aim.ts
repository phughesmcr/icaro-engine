// Origin: Icaro
// What helps a touch player aim, once a move: auto-fire (auto_fire.ts) and aim
// slowdown (aim_slow.ts), from one look at what is under the crosshair.

import type { AutoFireRules, GameClient } from "../../game-api/game_module.ts";
import { ca_connected, SIGNONS } from "../../host/client_port.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { STAT_HEALTH } from "../../sim/limits.ts";
import type { Model } from "../../sim/model/types.ts";
import { clSimorg } from "../predict/prediction.ts";
import { cl, clEntities, cls } from "../session.ts";
import { aimSlowAmount, aimSlowFrame } from "./aim_slow.ts";
import { autoFireAt, autoFireWeapon, touch_autofire } from "./auto_fire.ts";
import { clCrosshairTarget, crosshairTargetNone } from "./crosshair_target.ts";
import { vUsePrediction } from "./view.ts";

const _target = crosshairTargetNone();
const _eye = new Float32Array(3);

// The game's rules, asked once a map: finding them can allocate
let _world: Model | null = null;
let _rules: Readonly<AutoFireRules> | null = null;

/** The game's rules while a touch player is alive and in play, else null */
function aimRules(
  inGame: boolean,
  client: Pick<GameClient, "autoFireRules"> | null,
): Readonly<AutoFireRules> | null {
  if (
    !inGame || !touchArea.active || touchArea.editingLayout ||
    client === null ||
    cls.state !== ca_connected || cls.signon !== SIGNONS || cls.demoplayback ||
    cl.intermission !== 0 || cl.paused !== 0 || cl.stats[STAT_HEALTH] <= 0 ||
    // a camera (svc_setview) is not the player's view
    cl.viewentity !== cl.playerentity
  ) {
    return null;
  }
  if (cl.worldmodel !== _world) {
    _world = cl.worldmodel;
    _rules = client.autoFireRules();
  }
  return _rules;
}

/**
 * Whether auto-fire sends the attack button with this move; also sets how fast
 * a finger's drag turns the view. `inGame` is that keys go to the game, not a
 * menu, the console or a prompt; `client` is the running game's. Called every
 * move sent; does nothing while both cvars are 0.
 */
export function touchAimFrame(
  inGame: boolean,
  client: Pick<GameClient, "autoFireRules"> | null,
): boolean {
  const slow = aimSlowAmount();
  const rules = touch_autofire.value === 0 && slow === 0 ?
    null :
    aimRules(inGame, client);

  let weapon = null;
  let target = null;
  if (rules !== null) {
    const origin = vUsePrediction() ?
      clSimorg :
      clEntities[cl.viewentity].origin;
    weapon = autoFireWeapon(rules, origin);
    if (weapon !== null || slow !== 0) {
      _eye[0] = origin[0];
      _eye[1] = origin[1];
      _eye[2] = origin[2] + cl.viewheight;
      clCrosshairTarget(_eye, cl.viewangles, rules, _target);
      target = _target;
    }
  }
  aimSlowFrame(target, slow, hostTiming.hostFrametime);
  return autoFireAt(weapon, target);
}
