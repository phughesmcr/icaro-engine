// Origin: Icaro; QW/server/sv_user.c
// The movevars the server sends for client-side prediction (_movevars)

import { conPrintf } from "../../console/print.ts";
import { qAtof } from "../../util/tokenize.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { createMovevars } from "../../sim/pmove/pmove_state.ts";

/** The movevars the server sent (clMovevarsF) */
export const clientMovevars = createMovevars();

/** Bound on each _movevars value: far above any real cvar, yet finite. */
const MOVEVARS_LIMIT = 1e9;
const movevarsArgs = new Float64Array(17);

/**
 * Console command handler for _movevars. The server sends this via svc_stufftext
 * during signon to sync physics parameters for client-side prediction.
 * Matches original QuakeWorld's movevars protocol (QW/server/sv_user.c:98-108).
 *
 * Optional extra arguments 11, 12 and 13 carry the NetQuake edgefriction,
 * sv_maxvelocity and sv_altnoclip cvars for the NetQuake-physics mode;
 * servers that don't send them leave the WinQuake defaults. Optional extra
 * arguments 14 and 15 are the mask of the server's sv_gameplayfix_*
 * movement options (phys_cvars.ts NQFIX_*) and its pm_bunnyspeedcap, sent
 * only when one is on, so a _movevars without them means none: they are
 * reset, not left as an earlier server set them. Optional argument 16 is the
 * water drag and 17 is 1 for a progs with SV_RunClientCommand
 * (Movevars.programmove).
 *
 * Deviation (FTEQW-style hardening): each value is bounded to
 * +-MOVEVARS_LIMIT, and a command with a NaN is ignored. qAtof returns
 * Infinity for a long number, and a non-finite gravity or speed hung the
 * hull trace in prediction. QW's C trusts the server here.
 */
export function clMovevarsF() {
  const argc = cmdArgc();
  if (argc < 11) {
    return;
  }

  const v = movevarsArgs;
  const count = argc < 18 ? argc - 1 : 17;
  for (let i = 0; i < count; i++) {
    let x = qAtof(cmdArgv(i + 1));
    if (Number.isNaN(x)) {
      conPrintf("_movevars: ignored a value that is not a number\n");
      return;
    }
    if (x > MOVEVARS_LIMIT) x = MOVEVARS_LIMIT;
    else if (x < -MOVEVARS_LIMIT) x = -MOVEVARS_LIMIT;
    v[i] = x;
  }

  clientMovevars.gravity = v[0];
  clientMovevars.stopspeed = v[1];
  clientMovevars.maxspeed = v[2];
  clientMovevars.spectatormaxspeed = v[3];
  clientMovevars.accelerate = v[4];
  clientMovevars.airaccelerate = v[5];
  clientMovevars.wateraccelerate = v[6];
  clientMovevars.friction = v[7];
  clientMovevars.waterfriction = v[8];
  clientMovevars.entgravity = v[9];
  if (count >= 11) {
    clientMovevars.edgefriction = v[10];
  }
  if (count >= 12) {
    clientMovevars.maxvelocity = v[11];
  }
  if (count >= 13) {
    clientMovevars.altnoclip = v[12];
  }
  clientMovevars.gameplayfix = count >= 14 ? v[13] | 0 : 0;
  clientMovevars.bunnyspeedcap = count >= 15 ? v[14] : 0;
  // the QuakeC water drag the server predicts (sv_predict_waterdrag)
  clientMovevars.waterdrag = count >= 16 ? v[15] : 0;
  // whether the server's progs moves its players with SV_RunClientCommand
  clientMovevars.programmove = count >= 17 && v[16] !== 0 ? 1 : 0;
}
