// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: nudging out of solids

import { vectorCopy } from "../mathlib.ts";
import { testPlayerPosition } from "./pmove_hull.ts";
import { pmove } from "./pmove_state.ts";

const _pmNudgeBase = new Float32Array(3);
const _pmNudgeSign = [0, -1, 1];

/**
 * As QW: leaves the origin if it is clear, else moves it to the first of its
 * neighbours 1/8 away along each axis that is; leaves it as it was if none is.
 * Deviation: Icaro's wire sends origins as floats, so unlike Quakespasm-Spiked
 * (which rounds for 1/8-unit coordinates) nothing is snapped first.
 * @see QW/client/pmove.c NudgePosition
 * @see Quakespasm-Spiked Quake/pmove.c PM_NudgePosition
 */
export function nudgePosition() {
  const base = _pmNudgeBase;
  vectorCopy(pmove.origin, base);

  const sign = _pmNudgeSign;

  for (let z = 0; z <= 2; z++) {
    for (let x = 0; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        pmove.origin[0] = base[0] + (sign[x] * 1.0 / 8);
        pmove.origin[1] = base[1] + (sign[y] * 1.0 / 8);
        pmove.origin[2] = base[2] + (sign[z] * 1.0 / 8);
        if (testPlayerPosition(pmove.origin)) {
          return;
        }
      }
    }
  }

  vectorCopy(base, pmove.origin);
}
