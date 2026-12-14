// Origin: Ironwail Quake/host.c
// The server's autosave check, run at the end of each tick.

import { CONTENTS_LAVA, CONTENTS_SLIME } from "../sim/model/bspfile.ts";
import { sysError } from "../platform/sys.ts";
import { cbufAddText } from "../console/cmd.ts";
import { sv, svs } from "./state.ts";
import { sv_autosave, sv_autosave_interval } from "../sim/rules_cvars.ts";
import {
  FL_GODMODE,
  FL_NOTARGET,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
} from "../sim/edict_constants.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { prGlobalStruct } from "../vm/progs_state.ts";
import type { LocalClient } from "../host/local_player.ts";

/** What the autosave check calls that the server doesn't hold. */
export interface AutosaveDeps {
  /** the local player's client, wherever it runs */
  localClient(): Pick<LocalClient, "present" | "intermission" | "signedOn">;
}

export const autosaveDeps: AutosaveDeps = {
  localClient: () => sysError("LocalClient: not registered"),
};

/** Fills autosaveDeps; the wiring calls it (src/wire/server.ts). */
export function autosaveInstall(deps: AutosaveDeps): void {
  Object.assign(autosaveDeps, deps);
}

/**
 * Ironwail host.c Host_CheckAutosave: saves to autosave/<map> when the single
 * player has gone long enough without saving and is not in danger. C's
 * sv_player is the one client's edict, and qcvm->time is sv.time.
 * @see Ironwail Quake/host.c Host_CheckAutosave
 */
export function hostCheckAutosave(): void {
  const local = autosaveDeps.localClient();
  // a dedicated server has no client to save for
  if (local.present === false) return;
  if (
    sv_autosave.value === 0 || sv_autosave_interval.value <= 0 ||
    svs.maxclients !== 1 || local.intermission !== 0
  ) return;
  const client = svs.clients[0];
  if (client.active !== true || client.edict === null) return;
  const v = client.edict.v;
  const health = v.health;
  if (health <= 0) return;

  const state = sv.autosave;
  const frametime = hostTiming.hostFrametime;

  if (local.signedOn) {
    // track new secrets
    const secrets = prGlobalStruct().found_secrets;
    if (secrets !== state.prevSecrets) {
      state.prevSecrets = secrets;
      state.secretBoost = 1;
    } else {
      state.secretBoost = Math.max(0, state.secretBoost - frametime / 1.5);
    }
  }

  // track health changes (0 is "not yet seen": the player is alive here)
  if (state.prevHealth === 0) state.prevHealth = health;
  const healthChange = health - state.prevHealth;
  if (
    healthChange < 0 &&
    (healthChange < -3 || health < 100 || v.watertype === CONTENTS_SLIME ||
      v.watertype === CONTENTS_LAVA)
  ) {
    state.hurtTime = sv.time;
  }
  state.prevHealth = health;

  // track attacking
  if (v.button0 !== 0) state.shootTime = sv.time;

  // time spent with cheats active doesn't count
  if (
    v.movetype === MOVETYPE_NOCLIP ||
    ((v.flags | 0) & (FL_GODMODE | FL_NOTARGET)) !== 0
  ) {
    state.cheat += frametime;
    return;
  }

  // don't save if the player has been hurt or has fired recently
  if (sv.time - state.hurtTime < 3) return;
  if (sv.time - state.shootTime < 3) return;

  // only save when the player slows down a bit
  const velocity = v.velocity;
  const speed = Math.sqrt(
    velocity[0] * velocity[0] + velocity[1] * velocity[1] +
      velocity[2] * velocity[2],
  );
  if (speed > 100) return;

  // Copper's func_void holds the player at the bottom for a bit before
  // inflicting damage, so no longer falling doesn't mean safe
  if (v.movetype === MOVETYPE_NONE) return;

  // don't save too often
  const elapsed = sv.time - state.time - state.cheat;
  if (elapsed < 3) return;

  // the fraction of the interval already passed
  let score = elapsed / sv_autosave_interval.value;
  // save less often with low health and armor
  score *= Math.min(100, health + v.armortype * v.armorvalue) / 100;
  // boost right after picking up health
  score += Math.max(0, healthChange) / 100;
  // favour standing still or slowing down
  score -= (speed / 100) * 0.25;
  // boost after finding a secret
  score += state.secretBoost * 0.25;
  // boost after teleporting
  score += Math.min(
    1,
    Math.max(0, 1 - (sv.time - v.teleport_time) / 1.5),
  ) * 0.5;

  if (score < 1) return;

  state.time = sv.time;
  state.cheat = 0;
  cbufAddText('save "autosave/' + sv.name + '" 0\n');
}
