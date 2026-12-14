// Origin: WinQuake/gl_rlight.c; QuakeSpasm Quake/gl_rlight.c; Ironwail Quake/gl_rlight.c
// Dynamic lights' three.js side: gl_flashblend's coronas (R_RenderDlights)
// and the screen blend they add (AddLightBlend). Marking lights on surfaces,
// the light styles and R_LightPoint are the front-end's
// (frontend/dynamic_light.ts).

import * as THREE from "three";
import { vectorLength, vectorSubtract } from "../sim/mathlib.ts";
import { MAX_DLIGHTS } from "../sim/limits.ts";
import { DLight } from "../sim/entity_types.ts";
import { gl_flashblend } from "./definitions.ts";
import { glCreateDlightCoronaMaterial } from "./materials.ts";
import { rOrigin } from "./frontend/refdef.ts";
import { dlightState } from "./frontend/dynamic_light.ts";
import { rState } from "./render_state.ts";
import { rBound } from "./bound.ts";
import type { RenderFrame } from "../platform/ports/render_port.ts";

// DYNAMIC LIGHTS BLEND RENDERING

// Blends into the frame's vBlend (the client's one array, vCalcBlend's
// output), as C's AddLightBlend writes view.c's v_blend.
/** @see WinQuake/gl_rlight.c AddLightBlend */
function addLightBlend(
  r: number,
  g: number,
  b: number,
  a2: number,
): void {
  if (rBound.rFrame === null) return;
  const vBlend = rBound.rFrame.vBlend;
  let a: number;

  vBlend[3] = a = vBlend[3] + a2 * (1 - vBlend[3]);

  const a2f = a2 / a;

  vBlend[0] = vBlend[0] * (1 - a2f) + r * a2f;
  vBlend[1] = vBlend[1] * (1 - a2f) + g * a2f;
  vBlend[2] = vBlend[2] * (1 - a2f) + b * a2f;
}

// rRenderDlight
//
// Renders a dynamic light using Three.js PointLight.

// Reusable vector for distance check
const _dlightV = new Float32Array(3);

// Pool of lightweight additive corona sprites for gl_flashblend 1 (zero
// PointLights and zero shader bucket recompilations).
const _dlightCoronaPool: THREE.Sprite[] = [];

// Default warm orange of GLQuake's flashblend corona for uncoloured dlights.
const DLIGHT_FLASHBLEND_COLOR = 0xffaa44;

function _getDlightCorona(index: number): THREE.Sprite {
  if (_dlightCoronaPool[index] != null) return _dlightCoronaPool[index];

  const material = glCreateDlightCoronaMaterial(DLIGHT_FLASHBLEND_COLOR);
  const sprite = new THREE.Sprite(material);
  sprite.frustumCulled = false;
  _dlightCoronaPool[index] = sprite;
  return sprite;
}

// Reach of a dynamic light: rAddDynamicLights stops where rad - dist
// falls to minlight.
export function rDlightDistance(light: DLight): number {
  return light.radius - light.minlight;
}

/** @see WinQuake/gl_rlight.c R_RenderDlight */
function rRenderDlight(
  light: DLight,
  dlightIndex: number,
): THREE.Sprite | null {
  const rad = light.radius * 0.35;

  vectorSubtract(light.origin, rOrigin, _dlightV);
  if (vectorLength(_dlightV) < rad) {
    // view is inside the dlight - add screen blend, and no corona
    addLightBlend(1, 0.5, 0, light.radius * 0.0003);
    return null;
  }

  const corona = _getDlightCorona(dlightIndex);
  corona.position.set(light.origin[0], light.origin[1], light.origin[2]);
  const diameter = rad * 2;
  corona.scale.set(diameter, diameter, 1);

  // Coloured dlights (2021 rerelease powerup glows) use their own colour;
  // white dlights keep GLQuake's orange corona tint.
  const tint = corona.material.userData.uTint.value;
  const color = light.color;
  if (color[0] === 1 && color[1] === 1 && color[2] === 1) {
    tint.setHex(DLIGHT_FLASHBLEND_COLOR, THREE.SRGBColorSpace);
  } else {
    tint.setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace);
  }

  return corona;
}

// rRenderDlights
//
// Updates lightweight additive dlight coronas when gl_flashblend 1 is set,
// without creating PointLights or recompiling scene shaders.

let _dlightLimit = MAX_DLIGHTS;

export function rSetDlightLimit(n: number): void {
  _dlightLimit = n;
}

/**
 * `frame` is the RenderFrame: its clock and dlights.
 * @see WinQuake/gl_rlight.c R_RenderDlights
 */
export function rRenderDlights(
  frame: RenderFrame,
  scene: THREE.Scene | null,
): void {
  if (gl_flashblend.value === 0) {
    rRemoveDlights();
    return;
  }

  dlightState.dlightFrameCount = rState.rFrameCount + 1;

  let rendered = 0;

  const clDlights = frame.dlights;
  const time = frame.time; // a getter: one read, not one per light

  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const l = clDlights[i];
    const pooled = _dlightCoronaPool[i];

    const isActive = l != null && l.die >= time && l.radius > 0 &&
      rDlightDistance(l) > 0 && rendered < _dlightLimit;

    if (isActive) {
      rendered++;

      const corona = rRenderDlight(l, i);
      if (corona === null) {
        if (pooled != null && pooled.parent != null) {
          pooled.parent.remove(pooled);
        }
      } else if (scene != null && corona.parent == null) {
        scene.add(corona);
      }
    } else if (pooled != null && pooled.parent != null) {
      pooled.parent.remove(pooled);
    }
  }
}

// Not in C: removes every pooled dlight corona from its scene.
export function rRemoveDlights(): void {
  for (let i = 0; i < _dlightCoronaPool.length; i++) {
    const sprite = _dlightCoronaPool[i];
    if (sprite != null && sprite.parent != null) {
      sprite.parent.remove(sprite);
    }
  }
}
