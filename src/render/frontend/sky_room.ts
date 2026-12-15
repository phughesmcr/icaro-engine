// Origin: Quakespasm-Spiked Quake/gl_sky.c; Quakespasm-Spiked Quake/gl_rmain.c; Quakespasm-Spiked Quake/mathlib.c
// Skyrooms (Quakespasm-Spiked): the settings, the `skyroom` command, the
// camera, and what the passes keep between views (view_passes.ts draws the
// room behind the sky surfaces).

import { conPrintf } from "../../console/print.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import {
  angleVectors,
  rotatePointAroundVector,
  vectorNormalize,
} from "../../sim/mathlib.ts";
import { qAtof } from "../../util/tokenize.ts";

/**
 * The map's skyroom: a part of the world drawn behind the sky surfaces, from a
 * camera at `origin` (x, y, z), which follows the view by `origin[3]` (paralax)
 * and turns about the axis `orientation[0..2]` at `orientation[3]` degrees a
 * second.
 *
 * @see Quakespasm-Spiked Quake/gl_sky.c skyroom_enabled, skyroom_origin,
 * skyroom_orientation
 */
export const skyroom = {
  enabled: false,
  origin: new Float32Array(4),
  orientation: new Float32Array(4),
};

/** What the passes keep of the sky and the skyroom between views. */
export const skyroomPass = {
  /**
   * A brush entity's sky was drawn in this pass: the passes clear it, and the
   * backend sets it (brush_draw.ts rDrawBrushSky). The world's sky is in the
   * walk's list (tables.world.sky).
   */
  seen: false,
  /**
   * The last view on the screen saw sky from outside a solid leaf, so the next
   * one draws the skyroom behind it (a frame late, as Quakespasm-Spiked).
   */
  visible: false,
  /** The skyroom drawn in this view, for its rain: its frame count, or -1. */
  frame: -1,
  /** That skyroom's camera. */
  eye: new Float32Array(3),
};

// origin x y z paralax, then speed axis_x axis_y axis_z; the rest are 0
export function skyRoomSet(args: readonly string[]): void {
  const arg = (i: number) => i < args.length ? qAtof(args[i]) : 0;
  for (let i = 0; i < 4; i++) skyroom.origin[i] = arg(i);
  skyroom.orientation[3] = arg(4);
  for (let i = 0; i < 3; i++) skyroom.orientation[i] = arg(5 + i);
  skyroom.enabled = true;
}

/** @see Quakespasm-Spiked Quake/gl_sky.c Sky_SkyRoomCommand_f */
export function skySkyRoomCommandF(): void {
  const argc = cmdArgc();
  if (argc === 1) {
    const o = skyroom.origin;
    const r = skyroom.orientation;
    const text = skyroom.enabled ?
      [o[0], o[1], o[2], o[3], r[3], r[0], r[1], r[2]]
        .map((x) => x.toFixed(6)).join(" ") :
      "";
    conPrintf('"skyroom" is "' + text + '"\n');
  } else if (argc >= 4 && argc <= 9) {
    const args: string[] = [];
    for (let i = 1; i < argc; i++) args.push(cmdArgv(i));
    skyRoomSet(args);
  } else if (
    argc === 2 && (cmdArgv(1) === "" || cmdArgv(1).toLowerCase() === "off")
  ) {
    skyroom.enabled = false;
  } else {
    conPrintf(
      "usage: skyroom origin_x origin_y origin_z paralax_scale speed " +
        "axis_x axis_y axis_z\n",
    );
  }
}

const _skyForward = new Float32Array(3);
const _skyRight = new Float32Array(3);
const _skyUp = new Float32Array(3);
const _skyAxis = new Float32Array(3);
const _skyTurnedForward = new Float32Array(3);
const _skyTurnedUp = new Float32Array(3);

/**
 * Moves a view (in place) into the skyroom.
 *
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
export function skySkyRoomView(
  vieworg: Float32Array,
  viewangles: Float32Array,
  time: number,
): void {
  const o = skyroom.origin;
  for (let i = 0; i < 3; i++) vieworg[i] = o[i] + o[3] * vieworg[i];

  skyTurnView(
    viewangles,
    skyroom.orientation[0],
    skyroom.orientation[1],
    skyroom.orientation[2],
    skyroom.orientation[3] * time,
  );
}

/**
 * Turns a view's angles (in place) by degrees about an axis (a zero axis is
 * straight up). The C turns the last drawn view's axes; these are this view's.
 */
export function skyTurnView(
  viewangles: Float32Array,
  x: number,
  y: number,
  z: number,
  degrees: number,
): void {
  if (degrees === 0) return;
  _skyAxis[0] = x;
  _skyAxis[1] = y;
  _skyAxis[2] = z;
  if (x === 0 && y === 0 && z === 0) _skyAxis[2] = 1;
  vectorNormalize(_skyAxis);
  angleVectors(viewangles, _skyForward, _skyRight, _skyUp);
  rotatePointAroundVector(_skyTurnedForward, _skyAxis, _skyForward, degrees);
  rotatePointAroundVector(_skyTurnedUp, _skyAxis, _skyUp, degrees);
  skyVectorAngles(_skyTurnedForward, _skyTurnedUp, viewangles);
}

/** @see Quakespasm-Spiked Quake/mathlib.c VectorAngles */
function skyVectorAngles(
  forward: Float32Array,
  up: Float32Array,
  angles: Float32Array,
): void {
  const toDegrees = 180 / Math.PI;
  if (forward[0] === 0 && forward[1] === 0) {
    const sign = forward[2] > 0 ? -1 : 1;
    angles[0] = sign * 90;
    angles[1] = Math.atan2(sign * up[1], sign * up[0]) * toDegrees;
    angles[2] = 0;
    return;
  }
  const pitch = -Math.atan2(forward[2], Math.hypot(forward[0], forward[1]));
  const yaw = Math.atan2(forward[1], forward[0]);
  const sp = Math.sin(pitch), cp = Math.cos(pitch);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const left = -up[0] * sy + up[1] * cy;
  const level = up[0] * sp * cy + up[1] * sp * sy + up[2] * cp;
  angles[0] = pitch * toDegrees;
  angles[1] = yaw * toDegrees;
  angles[2] = -Math.atan2(left, level) * toDegrees;
}
