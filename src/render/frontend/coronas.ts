// Origin: WinQuake/gl_rlight.c; QuakeSpasm Quake/gl_rlight.c; Ironwail Quake/gl_rlight.c
// A view's gl_flashblend coronas and its screen blend: R_RenderDlights's
// choice of lights, written to Scene.tables.coronas, and AddLightBlend's tint
// for an eye inside one, added to the client's colour shifts in
// tables.view.vBlend. Core: nothing here imports three.

import type {
  CoronaList,
  ViewRecord,
} from "../../platform/ports/scene_port.ts";
import type { RenderFrame } from "../../platform/ports/render_port.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";
import type { DLight } from "../../sim/entity_types.ts";
import { MAX_DLIGHTS } from "../../sim/limits.ts";
import type { Vec3Read } from "../../sim/mathlib.ts";
import { dlightState } from "./dynamic_light.ts";
import { gl_flashblend } from "./refdef.ts";

// Web-only: gl_dlightcap (kept registered for config compatibility and
// vid_quality presets) caps how many additive dlight coronas gl_flashblend 1
// draws.
export const gl_dlightcap: CvarDesc = {
  name: "gl_dlightcap",
  string: "64",
  value: 64,
  archive: true,
};

export function rDlightCap(): number {
  const cap = Math.trunc(gl_dlightcap.value);
  if (cap < 1) return 1;
  return cap > MAX_DLIGHTS ? MAX_DLIGHTS : cap;
}

/** An empty list, for every dynamic light. */
export function newCoronaList(): CoronaList {
  return {
    origin: new Float32Array(MAX_DLIGHTS * 3),
    radius: new Float32Array(MAX_DLIGHTS),
    color: new Float32Array(MAX_DLIGHTS * 3),
    count: 0,
  };
}

/** @see WinQuake/gl_rlight.c AddLightBlend */
function addLightBlend(
  vBlend: Float32Array,
  r: number,
  g: number,
  b: number,
  a2: number,
): void {
  const a = vBlend[3] + a2 * (1 - vBlend[3]);
  vBlend[3] = a;

  const a2f = a2 / a;

  vBlend[0] = vBlend[0] * (1 - a2f) + r * a2f;
  vBlend[1] = vBlend[1] * (1 - a2f) + g * a2f;
  vBlend[2] = vBlend[2] * (1 - a2f) + b * a2f;
}

/** @see WinQuake/gl_rlight.c R_RenderDlight */
function coronaAdd(
  t: CoronaList,
  vBlend: Float32Array,
  light: DLight,
  eye: Vec3Read,
): void {
  const rad = light.radius * 0.35;
  const org = light.origin;

  const x = org[0] - eye[0];
  const y = org[1] - eye[1];
  const z = org[2] - eye[2];
  if (Math.sqrt(x * x + y * y + z * z) < rad) {
    // view is inside the dlight - add screen blend, and no corona
    addLightBlend(vBlend, 1, 0.5, 0, light.radius * 0.0003);
    return;
  }

  const i = t.count++;
  t.origin[i * 3] = org[0];
  t.origin[i * 3 + 1] = org[1];
  t.origin[i * 3 + 2] = org[2];
  t.radius[i] = rad;

  // Coloured dlights (2021 rerelease powerup glows) use their own colour;
  // white dlights keep GLQuake's orange corona tint.
  const c = light.color;
  const white = c[0] === 1 && c[1] === 1 && c[2] === 1;
  t.color[i * 3] = c[0];
  t.color[i * 3 + 1] = white ? 0xaa / 255 : c[1];
  t.color[i * 3 + 2] = white ? 0x44 / 255 : c[2];
}

/**
 * Fills the view's coronas (none unless gl_flashblend is 1) and its screen
 * blend, once a view, from the view's own eye. `frameCount` is the renderer's
 * frame count before the view's passes advance it.
 *
 * Deviation: C adds the lights' blend into v_blend itself. The client's array
 * keeps only its colour shifts here, so a view into a render target leaves
 * the screen's blend alone.
 * @see WinQuake/gl_rlight.c R_RenderDlights
 */
export function coronasFill(
  t: CoronaList,
  view: ViewRecord,
  frame: RenderFrame,
  frameCount: number,
  eye: Vec3Read,
): void {
  const vBlend = view.vBlend;
  const shifts = frame.vBlend;
  for (let i = 0; i < 4; i++) vBlend[i] = shifts[i];

  t.count = 0;
  if (gl_flashblend.value === 0) return;

  // the surfaces the last rPushDlights lit read as unlit
  dlightState.dlightFrameCount = frameCount + 1;

  const cap = rDlightCap();
  const clDlights = frame.dlights;
  const time = frame.time; // a getter: one read, not one per light
  let shown = 0; // a light the eye is inside counts too

  for (let i = 0; i < MAX_DLIGHTS && shown < cap; i++) {
    const l = clDlights[i];
    // rAddDynamicLights stops where rad - dist falls to minlight
    if (
      l === undefined || l.die < time || l.radius <= 0 ||
      l.radius - l.minlight <= 0
    ) {
      continue;
    }
    shown++;
    coronaAdd(t, vBlend, l, eye);
  }
}
