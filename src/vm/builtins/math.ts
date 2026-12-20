/**
 * The QuakeC builtins for maths: vectors (normalize, vectoangles, crossproduct),
 * random numbers, rounding, trigonometry and the bounds of a number.
 *
 * Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
 *
 * @module
 */

import {
  crossProduct,
  M_PI,
  vectorCopy,
  vectorNormalize,
} from "../../sim/mathlib.ts";
import { OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_RETURN } from "../opcodes.ts";
import {
  prGlobalFloat,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
  qcvm,
} from "../progs.ts";
import { qFloatToInt } from "../qc_sprintf.ts";
import { sysRandom } from "../../platform/sys.ts";
import { pfDWarning } from "./core.ts";

/**
 * vector normalize(vector)
 * @see WinQuake/pr_cmds.c PF_normalize
 */
export function pfNormalize(): void {
  const value1 = prGlobalVector(OFS_PARM0);

  let len = value1[0] * value1[0] + value1[1] * value1[1] +
    value1[2] * value1[2];
  len = Math.sqrt(len);

  const ret = prGlobalVector(OFS_RETURN);
  if (len === 0) {
    ret[0] = ret[1] = ret[2] = 0;
  } else {
    len = 1 / len;
    ret[0] = value1[0] * len;
    ret[1] = value1[1] * len;
    ret[2] = value1[2] * len;
  }
}

/**
 * scalar vlen(vector)
 * @see WinQuake/pr_cmds.c PF_vlen
 */
export function pfVlen(): void {
  const value1 = prGlobalVector(OFS_PARM0);

  let len = value1[0] * value1[0] + value1[1] * value1[1] +
    value1[2] * value1[2];
  len = Math.sqrt(len);

  prSetGlobalFloat(OFS_RETURN, len);
}

/**
 * float vectoyaw(vector)
 * @see WinQuake/pr_cmds.c PF_vectoyaw
 */
export function pfVectoyaw(): void {
  const value1 = prGlobalVector(OFS_PARM0);
  let yaw;

  if (value1[1] === 0 && value1[0] === 0) {
    yaw = 0;
  } else {
    yaw = (Math.atan2(value1[1], value1[0]) * 180 / M_PI) | 0;
    if (yaw < 0) {
      yaw += 360;
    }
  }

  prSetGlobalFloat(OFS_RETURN, yaw);
}

/**
 * vector(vector fwd, optional vector up) vectoangles = #51
 *
 * One argument is id's builtin: whole degrees in 0..360. With `up` (Dp
 * extension DP_QC_VECTOANGLES_WITH_ROLL) it is Quakespasm-Spiked's, which
 * gives roll too. Deviation: Quakespasm-Spiked gives one argument its new
 * form as well (untruncated, -180..180); QuakeSpasm and Ironwail don't.
 * @see WinQuake/pr_cmds.c PF_vectoangles
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_ext_vectoangles
 */
export function pfVectoangles(): void {
  const value1 = prGlobalVector(OFS_PARM0);
  let yaw, pitch;

  if (qcvm.prArgc >= 2) {
    pfVectorAnglesUp(
      value1,
      prGlobalVector(OFS_PARM1),
      prGlobalVector(OFS_RETURN),
    );
    return;
  }

  if (value1[1] === 0 && value1[0] === 0) {
    yaw = 0;
    if (value1[2] > 0) {
      pitch = 90;
    } else {
      pitch = 270;
    }
  } else {
    yaw = (Math.atan2(value1[1], value1[0]) * 180 / M_PI) | 0;
    if (yaw < 0) {
      yaw += 360;
    }

    const forward = Math.sqrt(value1[0] * value1[0] + value1[1] * value1[1]);
    pitch = (Math.atan2(value1[2], forward) * 180 / M_PI) | 0;
    if (pitch < 0) {
      pitch += 360;
    }
  }

  prSetGlobalFloat(OFS_RETURN, pitch);
  prSetGlobalFloat(OFS_RETURN + 1, yaw);
  prSetGlobalFloat(OFS_RETURN + 2, 0);
}

// Quakespasm-Spiked's VectorAngles, with the pitch negated as
// PF_ext_vectoangles does for models
function pfVectorAnglesUp(
  forward: Float32Array,
  up: Float32Array,
  angles: Float32Array,
): void {
  const toDegrees = 180 / M_PI;
  const x = forward[0], y = forward[1], z = forward[2];
  const upx = up[0], upy = up[1], upz = up[2];
  if (x === 0 && y === 0) {
    // straight up or down
    const s = z > 0 ? -1 : 1;
    angles[0] = z > 0 ? 90 : -90;
    angles[1] = Math.atan2(s * upy, s * upx) * toDegrees;
    angles[2] = 0;
    return;
  }
  const pitch = -Math.atan2(z, Math.sqrt(x * x + y * y));
  const yaw = Math.atan2(y, x);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const left = upx * -sy + upy * cy;
  const above = upx * sp * cy + upy * sp * sy + upz * cp;
  angles[0] = -pitch * toDegrees;
  angles[1] = yaw * toDegrees;
  angles[2] = -Math.atan2(left, above) * toDegrees;
}

// pfRandom
//
// Returns a number from 0<= num < 1
//
// random()
/** @see WinQuake/pr_cmds.c PF_random */
export function pfRandom(): void {
  // The C returns ( rand() & 0x7fff ) / (float)0x7fff; sysRandom keeps the
  // port's 0 <= num < 1 and can be seeded (see sysSetRandomSeed)
  prSetGlobalFloat(OFS_RETURN, sysRandom());
}

/** @see WinQuake/pr_cmds.c PF_fabs */
export function pfFabs(): void {
  const v = prGlobalFloat(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, Math.abs(v));
}

/** @see WinQuake/pr_cmds.c PF_rint */
export function pfRint(): void {
  const f = prGlobalFloat(OFS_PARM0);
  if (f > 0) {
    prSetGlobalFloat(OFS_RETURN, (f + 0.5) | 0);
  } else {
    prSetGlobalFloat(OFS_RETURN, (f - 0.5) | 0);
  }
}

/** @see WinQuake/pr_cmds.c PF_floor */
export function pfFloor(): void {
  prSetGlobalFloat(OFS_RETURN, Math.floor(prGlobalFloat(OFS_PARM0)));
}

/** @see WinQuake/pr_cmds.c PF_ceil */
export function pfCeil(): void {
  prSetGlobalFloat(OFS_RETURN, Math.ceil(prGlobalFloat(OFS_PARM0)));
}

// maths stuff
/** @see Ironwail Quake/pr_cmds.c PF_Sin */
export function pfSin(): void {
  prSetGlobalFloat(OFS_RETURN, Math.sin(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_Cos */
export function pfCos(): void {
  prSetGlobalFloat(OFS_RETURN, Math.cos(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_Sqrt */
export function pfSqrt(): void {
  prSetGlobalFloat(OFS_RETURN, Math.sqrt(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_asin */
export function pfAsin(): void {
  prSetGlobalFloat(OFS_RETURN, Math.asin(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_acos */
export function pfAcos(): void {
  prSetGlobalFloat(OFS_RETURN, Math.acos(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_tan */
export function pfTan(): void {
  prSetGlobalFloat(OFS_RETURN, Math.tan(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_atan */
export function pfAtan(): void {
  prSetGlobalFloat(OFS_RETURN, Math.atan(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_atan2 */
export function pfAtan2(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    Math.atan2(prGlobalFloat(OFS_PARM0), prGlobalFloat(OFS_PARM1)),
  );
}

/** @see Ironwail Quake/pr_cmds.c PF_pow */
export function pfPow(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    Math.pow(prGlobalFloat(OFS_PARM0), prGlobalFloat(OFS_PARM1)),
  );
}

/** @see Ironwail Quake/pr_cmds.c PF_mod */
export function pfMod(): void {
  const a = prGlobalFloat(OFS_PARM0);
  const n = prGlobalFloat(OFS_PARM1);

  if (n === 0) {
    pfDWarning("PF_mod: mod by zero\n");
    prSetGlobalFloat(OFS_RETURN, 0);
  } else {
    // because QC is inherantly floaty, lets use floats.
    // C: a - ( n * (int)( a / n ) ), all in single precision
    const q = qFloatToInt(Math.fround(a / n));
    prSetGlobalFloat(OFS_RETURN, Math.fround(a - Math.fround(n * q)));
  }
}

/** @see Ironwail Quake/pr_cmds.c PF_min */
export function pfMin(): void {
  let r = prGlobalFloat(OFS_PARM0);
  for (let i = 1; i < qcvm.prArgc; i++) {
    if (r > prGlobalFloat(OFS_PARM0 + i * 3)) {
      r = prGlobalFloat(OFS_PARM0 + i * 3);
    }
  }

  prSetGlobalFloat(OFS_RETURN, r);
}

/** @see Ironwail Quake/pr_cmds.c PF_max */
export function pfMax(): void {
  let r = prGlobalFloat(OFS_PARM0);
  for (let i = 1; i < qcvm.prArgc; i++) {
    if (r < prGlobalFloat(OFS_PARM0 + i * 3)) {
      r = prGlobalFloat(OFS_PARM0 + i * 3);
    }
  }

  prSetGlobalFloat(OFS_RETURN, r);
}

/** @see Ironwail Quake/pr_cmds.c PF_bound */
export function pfBound(): void {
  const minval = prGlobalFloat(OFS_PARM0);
  let curval = prGlobalFloat(OFS_PARM1);
  const maxval = prGlobalFloat(OFS_PARM2);
  if (curval > maxval) {
    curval = maxval;
  }
  if (curval < minval) {
    curval = minval;
  }
  prSetGlobalFloat(OFS_RETURN, curval);
}

/** @see Ironwail Quake/pr_cmds.c PF_vectorvectors */
export function pfVectorvectors(): void {
  const forward = prGlobalStruct().v_forward;
  const right = prGlobalStruct().v_right;
  vectorCopy(prGlobalVector(OFS_PARM0), forward);
  vectorNormalize(forward);
  // C's !x: zero is false, NaN is not
  if (forward[0] === 0 && forward[1] === 0) {
    if (forward[2] !== 0) {
      right[1] = -1;
    } else {
      right[1] = 0;
    }
    right[0] = right[2] = 0;
  } else {
    right[0] = forward[1];
    right[1] = -forward[0];
    right[2] = 0;
    vectorNormalize(right);
  }
  crossProduct(right, forward, prGlobalStruct().v_up);
}

/** vector() randomvec = #91: a point inside the unit sphere */
export function pfRandomvec(): void {
  const ret = prGlobalVector(OFS_RETURN);
  let x, y, z;
  do {
    x = sysRandom() * 2 - 1;
    y = sysRandom() * 2 - 1;
    z = sysRandom() * 2 - 1;
  } while (x * x + y * y + z * z >= 1);
  ret[0] = x;
  ret[1] = y;
  ret[2] = z;
}

/**
 * float(float value) anglemod = #102
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_anglemod
 */
export function pfAnglemod(): void {
  let v = prGlobalFloat(OFS_PARM0);
  // in float32, as the C; stop where a turn is too small to change v (the C
  // would never return)
  while (v >= 360 && Math.fround(v - 360) !== v) v = Math.fround(v - 360);
  while (v < 0 && Math.fround(v + 360) !== v) v = Math.fround(v + 360);
  prSetGlobalFloat(OFS_RETURN, v);
}

/**
 * vector(vector v1, vector v2) crossproduct
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_crossproduct
 */
export function pfCrossproduct(): void {
  crossProduct(
    prGlobalVector(OFS_PARM0),
    prGlobalVector(OFS_PARM1),
    prGlobalVector(OFS_RETURN),
  );
}
