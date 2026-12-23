// Origin: WinQuake/gl_rmain.c; QuakeSpasm Quake/r_alias.c; Ironwail Quake/r_alias.c
// The light of the instance table's alias rows: R_SetupAliasLighting and the
// light trace under it, from render/scene_passes.ts. view_passes.ts calls
// aliasLightFill last before each pass is drawn; the backend (scene_passes.ts,
// mesh.ts) reads the columns only. Core: nothing here imports three.

import {
  INSTANCE_ALIAS,
  INSTANCE_SKELETAL,
  type InstanceTable,
} from "../../platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";
import type { Entity } from "../../sim/entity_types.ts";
import { colormodChannel, MAX_DLIGHTS } from "../../sim/limits.ts";
import { EF_FULLBRIGHT } from "../../sim/model/types.ts";
import { M_PI, vectorLength, vectorSubtract } from "../../sim/mathlib.ts";
import { gl_fullbrights, gl_overbright_models } from "../shared/cvars.ts";
import {
  lightcolor,
  lightspot,
  rDlightLeafBit,
  rDlightSeesLeaf,
  rLightPoint,
} from "./dynamic_light.ts";
import { instanceEntity } from "./instances.ts";
import { r_shadows } from "./refdef.ts";

const SHADEDOT_QUANT = 16;

// Pre-allocated vector for dynamic light distance calculation. A Float32Array: a
// plain array makes the shared vector helpers box their stores for every caller.
const _dlightDist = new Float32Array(3);

/**
 * Deliberate deviation (Ironwail R_SetupAliasLighting): if the trace from the
 * model's origin finds no light at all, try again from half the model's height
 * above it. This helps models whose origin is slightly below the floor (e.g. the
 * candles on some mod start maps), which id's C draws pitch black. The
 * model's maxs are its vertices' bounds, as Ironwail (Mod_LoadAliasModel).
 */
export function rAliasLightPoint(e: Entity, world: RenderWorld): number {
  const shadow = r_shadows.value !== 0;
  const light = rLightPoint(e.origin, world, 0, shadow);
  if (light !== 0) return light;
  // model is not null: only entities with a model are drawn
  return rLightPoint(e.origin, world, e.model!.maxs[2] * 0.5, shadow);
}

// QuakeSpasm r_alias.c lightcolor ("replaces float shadelight for lit
// support"): the shade rSetupAliasLighting leaves for its caller, r, g and b
// on shadelight's final scale. A double, as id's float shadelight is here.
export const shadecolor = new Float64Array(3);

// Lift every channel of shadecolor by what lifts the scalar from shadelight
// to `floor`: QuakeSpasm's `add / 3` on each channel, measured against id's
// scalar so a mono shade lands on `floor` exactly.
function rShadeColorFloor(shadelight: number, floor: number): void {
  shadecolor[0] = floor + (shadecolor[0] - shadelight);
  shadecolor[1] = floor + (shadecolor[1] - shadelight);
  shadecolor[2] = floor + (shadecolor[2] - shadelight);
}

// QuakeSpasm's minimum light: lifts the channels alike until they sum to floor
function rShadeSumFloor(floor: number): void {
  const add = floor - (shadecolor[0] + shadecolor[1] + shadecolor[2]);
  if (add > 0) {
    shadecolor[0] += add / 3;
    shadecolor[1] += add / 3;
    shadecolor[2] += add / 3;
  }
}

/**
 * The lighting block of id's R_DrawAliasModel (gl_rmain.c), carrying
 * QuakeSpasm's lightcolor beside the scalar shadelight so .lit maps tint alias
 * models (QuakeSpasm r_alias.c R_SetupAliasLighting). Leaves the shade in
 * shadecolor and returns the shadedots row (anorm_dots.h: the yaw in sixteenths
 * of a turn), or -1 with no world.
 *
 * With gl_overbright_models 0 this is id's order and clamps (the gun's 24
 * before the dlights, ambient 128 and ambient + shade 192, players' 8 after
 * the clamp, the flame names rather than MOD_FBRIGHTHACK), a deliberate
 * deviation from QuakeSpasm's order. Each channel follows the scalar: dlights
 * (white in id) add to all three, a floor lifts all three alike, and the clamp
 * scales them. Without a .lit every channel equals shadelight at each step, so
 * the shade is exactly id's.
 *
 * gl_overbright_models (on by default, as in QuakeSpasm) is QuakeSpasm's order
 * and clamp: the gun's and players' minimums after the dlights (the channels
 * summing to at least 72 and 24), then the channels may sum to 288 (96 each),
 * the flame hack is skipped, and mesh.ts doubles the shade after clamping
 * it to 1 (QuakeSpasm and Ironwail r_alias.c R_SetupAliasLighting and the
 * alias shader).
 * @see QuakeSpasm Quake/r_alias.c R_SetupAliasLighting
 */
export function rSetupAliasLighting(
  e: Entity,
  frame: RenderFrame,
  world: RenderWorld | null,
): number {
  if (world === null || !e.origin) return -1;
  const clDlights = frame.dlights;
  const clEntities = world.entities;

  // A CSQC program gave the entity its light (addentity_lighting): the
  // average plus half the range, as FTEQW's software path lights a sprite
  // (gl_alias.c); full light (1) is what an overbright shade of a half.
  // Deviation: the direction is not used, and nothing is added to it.
  if (e.lightKnown) {
    const g = e.lightGiven;
    const scale = gl_overbright_models.value !== 0 ? 0.5 : 1;
    for (let i = 0; i < 3; i++) {
      const c = g[3 + i] + 0.5 * g[6 + i];
      shadecolor[i] = (c < 0 ? 0 : c > 2 ? 2 : c) * scale;
    }
    const yaw = e.angles ? e.angles[1] : 0;
    return ((yaw * (SHADEDOT_QUANT / 360.0)) | 0) & (SHADEDOT_QUANT - 1);
  }

  let ambientlight, shadelight;
  ambientlight = shadelight = rAliasLightPoint(e, world);
  shadecolor[0] = lightcolor[0];
  shadecolor[1] = lightcolor[1];
  shadecolor[2] = lightcolor[2];

  const overbright = gl_overbright_models.value !== 0;
  const gun = e === frame.viewent;
  const index = e._entityIndex;
  const player = clEntities != null && index !== undefined && index >= 1 &&
    index <= frame.maxclients;

  // always give the gun some light (id's order: before the dlights)
  if (overbright === false && gun && ambientlight < 24) {
    rShadeColorFloor(shadelight, 24);
    ambientlight = shadelight = 24;
  }

  // add dynamic lights to ambient/shade (gl_rmain.c:482-497)
  if (clDlights !== null) {
    const time = frame.time; // a getter: one read, not one per light
    // r_dlightpvs (dynamic_light.ts): the entity's leaf, found at the first light
    // in reach (-2 until then)
    let leafBit = -2;
    for (let lnum = 0; lnum < MAX_DLIGHTS; lnum++) {
      if (clDlights[lnum].die >= time) {
        vectorSubtract(e.origin, clDlights[lnum].origin, _dlightDist);
        const add = clDlights[lnum].radius - vectorLength(_dlightDist);

        if (add > 0) {
          const worldmodel = world.worldmodel;
          if (leafBit === -2) {
            leafBit = rDlightLeafBit(
              e.origin,
              worldmodel,
              e.model!.maxs[2] * 0.5,
            );
          }
          if (!rDlightSeesLeaf(lnum, clDlights[lnum], worldmodel, leafBit)) {
            continue;
          }
          ambientlight += add;
          shadelight += add;
          // QuakeSpasm R_SetupAliasLighting: lightcolor += add * color
          const color = clDlights[lnum].color;
          shadecolor[0] += add * color[0];
          shadecolor[1] += add * color[1];
          shadecolor[2] += add * color[2];
        }
      }
    }
  }

  if (overbright) {
    // QuakeSpasm R_SetupAliasLighting: the gun's and players' minimums come
    // after the dlights, each on the sum of the channels
    if (gun) rShadeSumFloor(72);
    if (player) rShadeSumFloor(24);
    // QuakeSpasm/Ironwail r_alias.c: clamp lighting so it doesn't overbright
    // as much (96). It takes the place of id's two clamps; mesh.ts then
    // doubles the shade.
    const sum = shadecolor[0] + shadecolor[1] + shadecolor[2];
    if (sum > 288) {
      const scale = 288 / sum;
      shadecolor[0] *= scale;
      shadecolor[1] *= scale;
      shadecolor[2] *= scale;
    }
  } else {
    // clamp lighting so it doesn't overbright as much
    if (ambientlight > 128) {
      ambientlight = 128;
    }
    if (ambientlight + shadelight > 192) {
      // shadelight > 64 here. Dividing first keeps a mono channel exact.
      const clamped = 192 - ambientlight;
      shadecolor[0] = clamped * (shadecolor[0] / shadelight);
      shadecolor[1] = clamped * (shadecolor[1] / shadelight);
      shadecolor[2] = clamped * (shadecolor[2] / shadelight);
      shadelight = clamped;
    }
  }

  // ZOID: never allow players to go totally black
  if (overbright === false && player && ambientlight < 8) {
    rShadeColorFloor(shadelight, 8);
    ambientlight = shadelight = 8;
  }

  // HACK HACK HACK -- no fullbright colors, so make torches full light.
  // QuakeSpasm and Ironwail skip it with gl_overbright_models, as the
  // fullbright pixels light the flames, and with gl_fullbrights 0.
  // model is not null: only entities with a model are drawn
  const clmodel = e.model!;
  if (
    overbright === false && gl_fullbrights.value !== 0 &&
    clmodel.fulllight === true
  ) {
    ambientlight = shadelight = 256;
    shadecolor[0] = shadecolor[1] = shadecolor[2] = 256;
  }

  // EF_FULLBRIGHT: lit as a torch is (overbright doubles the shade, so half)
  if ((e.effects & EF_FULLBRIGHT) !== 0) {
    const full = overbright ? 100 : 256;
    shadecolor[0] = shadecolor[1] = shadecolor[2] = full;
  }

  shadecolor[0] /= 200.0;
  shadecolor[1] /= 200.0;
  shadecolor[2] /= 200.0;

  // select shadedots row based on yaw angle
  const yaw = e.angles ? e.angles[1] : 0;
  return ((yaw * (SHADEDOT_QUANT / 360.0)) | 0) & (SHADEDOT_QUANT - 1);
}

/**
 * Lights the alias rows: the light columns of the instance table, from the
 * rows' entities. Call it last before the pass is drawn: after fxStep, whose
 * effects may start a dynamic light (it shows in the same frame), and after
 * the weapons' and the mirror body's rows. In row order, which is the draw's:
 * a row whose light comes with no trace (a CSQC program's) or whose trace
 * hits nothing has the spot of the row before it, as C's global lightspot.
 * @see WinQuake/gl_rmain.c R_DrawAliasModel
 */
export function aliasLightFill(
  t: InstanceTable,
  frame: RenderFrame,
  world: RenderWorld | null,
): void {
  const { shade, shadeVector, shadowSpot } = t;
  for (let row = 0; row < t.count; row++) {
    const kind = t.kind[row];
    if (kind !== INSTANCE_ALIAS && kind !== INSTANCE_SKELETAL) continue;
    const e = instanceEntity(row);
    const x = row * 3;
    const y = x + 1;
    const z = x + 2;

    t.shadedots[row] = rSetupAliasLighting(e, frame, world);
    shade[x] = shadecolor[0];
    shade[y] = shadecolor[1];
    shade[z] = shadecolor[2];
    // Quakespasm-Spiked r_alias.c R_SetupAliasLighting: the light times the
    // entity's colormod (the skin's fullbright layer isn't lit, so it isn't tinted)
    const colormod = t.colormod[row];
    if (colormod !== 0) {
      shade[x] *= colormodChannel(colormod, 0);
      shade[y] *= colormodChannel(colormod, 1);
      shade[z] *= colormodChannel(colormod, 2);
    }
    shadowSpot[x] = lightspot[0];
    shadowSpot[y] = lightspot[1];
    shadowSpot[z] = lightspot[2];

    // the shade vector from the entity's yaw (gl_rmain.c:519-523), in C's
    // floats: normalized from the stored ones
    const an = (e.angles ? e.angles[1] : 0) / 180 * M_PI;
    shadeVector[x] = Math.cos(-an);
    shadeVector[y] = Math.sin(-an);
    shadeVector[z] = 1;
    const len = Math.sqrt(
      shadeVector[x] * shadeVector[x] + shadeVector[y] * shadeVector[y] +
        shadeVector[z] * shadeVector[z],
    );
    shadeVector[x] /= len;
    shadeVector[y] /= len;
    shadeVector[z] /= len;
  }
}
