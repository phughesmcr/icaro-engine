// Origin: WinQuake/gl_rmain.c; WinQuake/r_sprite.c; QuakeSpasm Quake/r_alias.c; Quakespasm-Spiked Quake/r_alias.c
// The instance table's producer.
// view_passes.ts calls the fills before each pass is
// drawn; they decide which entities are drawn, cull and light the brush
// entities (brush_entity.ts), work out the alias lerp and the sprite frame
// and axes, give each entity its render key, and write one row per entity.
// alias_light.ts then lights the alias rows. The backend draws the rows, and
// reads nothing of their entities.

import {
  INSTANCE_ADDITIVE,
  INSTANCE_ALIAS,
  INSTANCE_BRUSH,
  INSTANCE_DECAL,
  INSTANCE_DOUBLESIZE,
  INSTANCE_GUN,
  INSTANCE_HOLEY,
  INSTANCE_MIRROR_ONLY,
  INSTANCE_SHADOW,
  INSTANCE_SKELETAL,
  INSTANCE_SPRITE,
  INSTANCE_VIEWMODEL,
  type InstanceTable,
} from "../../platform/ports/scene_port.ts";
import { INSTANCE_CAPACITY } from "../shared/tables.ts";
import type { RenderFrame } from "../../platform/ports/view_port.ts";
import type { Entity, EntityCustomSkin } from "../../sim/entity_types.ts";
import {
  EFLAGS_EXTERIORMODEL,
  EFLAGS_VIEWMODEL,
  ENTALPHA_ZERO,
  entScaleDecode,
  LERP_EXPLICIT,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
} from "../../sim/limits.ts";
import { type AliasHdr, ST_FRAMETIME } from "../../sim/model/types_alias.ts";
import {
  EF_NOSHADOW,
  MF_HOLEY,
  mod_alias,
  mod_brush,
  MOD_NOLERP,
  MOD_NOSHADOW,
  mod_sprite,
  type Model,
} from "../../sim/model/types.ts";
import {
  type MSprite,
  type MSpriteFrame,
  type MSpriteGroup,
  SPR_FACING_UPRIGHT,
  SPR_ORIENTED,
  SPR_SINGLE,
  SPR_VP_PARALLEL,
  SPR_VP_PARALLEL_ORIENTED,
  SPR_VP_PARALLEL_UPRIGHT,
} from "../../sim/model/types_sprite.ts";
import { modEnhancedAliasHeader } from "../../sim/model/alias.ts";
import { skelExplicitPose, type SkelModel } from "../../sim/model/skeleton.ts";
import { aliasSkinHandle } from "./player_skin.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import { brushModelFirstRow } from "./brush_models.ts";
import {
  BRUSH_CULLED,
  BRUSH_SHOWS_SKY,
  brushEntityFill,
  type BrushFillState,
} from "./brush_entity.ts";
import {
  angleVectors,
  clamp,
  M_PI,
  vectorCompare,
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import {
  r_drawentities,
  r_drawviewmodel,
  r_lerpmodels,
  r_lerpmove,
  r_shadows,
  rOrigin,
  vpn,
  vright,
  vup,
} from "./refdef.ts";

// ---------------------------------------------------------------------------
// Alias lerp

/**
 * FitzQuake/QuakeSpasm (r_alias.c): what R_SetupAliasFrame and
 * R_SetupEntityTransform work out for one draw of one entity.
 * @see QuakeSpasm Quake/r_alias.c lerpdata_t
 */
export class LerpData {
  declare pose1: number;
  declare pose2: number;
  declare blend: number;
  declare origin: Float32Array;
  declare angles: Float32Array;

  constructor() {
    this.pose1 = 0;
    this.pose2 = 0;
    this.blend = 0;
    this.origin = new Float32Array(3);
    this.angles = new Float32Array(3);
  }
}

// aliasSetupFrame -- johnfitz -- rewritten to support lerping
//
// Ported from: QuakeSpasm r_alias.c. Deliberate deviation for r_lerpmodels
// (id's R_SetupAliasFrame picks one pose and draws it): blend from the
// previous pose to the new one over the frame's interval, 0.1 s for a
// single-pose frame. With r_lerpmodels 0, pose1 = pose2 = id's pose, and
// blend is 1. QS takes currententity and cl.time; this takes both.
/** @see QuakeSpasm Quake/r_alias.c R_SetupAliasFrame */
export function aliasSetupFrame(
  e: Entity,
  paliashdr: AliasHdr,
  frame: number,
  time: number,
  lerpdata: LerpData,
): void {
  if (frame >= paliashdr.numframes || frame < 0) {
    conDPrintf(
      "R_AliasSetupFrame: no such frame " + frame + " for '" +
        (e.model != null ? e.model.name : "") + "'\n",
    );
    frame = 0;
  }

  // A pose of a frame at an animation time in seconds, for an entity a CSQC
  // program drew with explicit frames. Deviation: the second frame's group
  // length is its own (QSS takes the first frame's). r_lerpmodels doesn't
  // apply, as in QSS: the blend is the program's, and the second frame is
  // usually the one it is leaving.
  if ((e.lerpflags & LERP_EXPLICIT) !== 0) {
    lerpdata.pose1 = skelExplicitPose(paliashdr, frame, e.frame1time);
    lerpdata.pose2 = skelExplicitPose(paliashdr, e.frame2, e.frame2time);
    lerpdata.blend = e.lerpfrac;
    return;
  }

  let posenum: number;
  let numposes: number;
  const frameInfo = paliashdr.frames != null ?
    paliashdr.frames[frame] :
    undefined;
  if (frameInfo != null) {
    posenum = frameInfo.firstpose;
    numposes = frameInfo.numposes;
  } else {
    posenum = frame;
    numposes = 1;
  }

  if (numposes > 1) {
    e.lerptime = frameInfo!.interval; // numposes > 1 came from frameInfo
    // Deviation: an ST_FRAMETIME (IQM) animation counts from -syncbase, the
    // time its frame or model began. Quakespasm-Spiked does the same.
    const animTime = e.model !== null && e.model.synctype === ST_FRAMETIME ?
      Math.max(time + e.syncbase, 0) :
      time;
    posenum += ((animTime / e.lerptime) | 0) % numposes;
  } else {
    e.lerptime = 0.1;
  }

  if (posenum >= paliashdr.numposes) {
    posenum = 0;
  }

  // Not in QS: something that sets e.model directly (view.ts, temp_entities.ts)
  // doesn't set LERP_RESETANIM, and the stored poses would index the old
  // model. Don't lerp across a model change, as QS's model-change sites do.
  if (e._lerphdr !== paliashdr) {
    e._lerphdr = paliashdr;
    e.lerpflags |= LERP_RESETANIM;
  }

  if ((e.lerpflags & LERP_RESETANIM) !== 0) {
    //kill any lerp in progress
    e.lerpstart = 0;
    e.previouspose = posenum;
    e.currentpose = posenum;
    e.lerpflags &= ~LERP_RESETANIM;
  } else if (e.currentpose !== posenum) {
    // pose changed, start new lerp
    if ((e.lerpflags & LERP_RESETANIM2) !== 0) {
      //defer lerping one more time
      e.lerpstart = 0;
      e.previouspose = posenum;
      e.currentpose = posenum;
      e.lerpflags &= ~LERP_RESETANIM2;
    } else {
      e.lerpstart = time;
      e.previouspose = e.currentpose;
      e.currentpose = posenum;
    }
  }

  const model = e.model!; // C: currententity->model, never NULL when drawn

  //set up values
  if (
    r_lerpmodels.value !== 0 &&
    !((model.flags & MOD_NOLERP) !== 0 && r_lerpmodels.value !== 2)
  ) {
    if ((e.lerpflags & LERP_FINISH) !== 0 && numposes === 1) {
      lerpdata.blend = clamp(
        (time - e.lerpstart) / (e.lerpfinish - e.lerpstart),
        0.0,
        1.0,
      );
    } else {
      lerpdata.blend = clamp((time - e.lerpstart) / e.lerptime, 0.0, 1.0);
    }
    if (lerpdata.blend === 1.0) {
      e.previouspose = e.currentpose;
    }
    lerpdata.pose1 = e.previouspose;
    lerpdata.pose2 = e.currentpose;
  } else {
    //don't lerp
    lerpdata.blend = 1;
    lerpdata.pose1 = posenum;
    lerpdata.pose2 = posenum;
  }
}

// aliasSetupTransform -- johnfitz -- set up transform part of lerpdata
//
// Ported from: QuakeSpasm r_alias.c. Deliberate deviation for r_lerpmove:
// a MOVETYPE_STEP entity (LERP_MOVESTEP) slides from its last position to
// the new one over 0.1 s instead of jumping at each think. As in QS, the
// slide ends at lerpfinish instead when the server sends one (LERP_FINISH:
// a think interval other than 0.1 s; PE_LERPFINISH, or U_LERPFINISH
// in 666 and 999 demos). `gun` is e === cl.viewent, which never slides.
/** @see QuakeSpasm Quake/r_alias.c R_SetupEntityTransform */
export function aliasSetupTransform(
  e: Entity,
  time: number,
  gun: boolean,
  lerpdata: LerpData,
): void {
  // if LERP_RESETMOVE, kill any lerps in progress
  if ((e.lerpflags & LERP_RESETMOVE) !== 0) {
    e.movelerpstart = 0;
    vectorCopy(e.origin, e.previousorigin);
    vectorCopy(e.origin, e.currentorigin);
    vectorCopy(e.angles, e.previousangles);
    vectorCopy(e.angles, e.currentangles);
    e.lerpflags &= ~LERP_RESETMOVE;
  } else if (
    !vectorCompare(e.origin, e.currentorigin) ||
    !vectorCompare(e.angles, e.currentangles)
  ) {
    // origin/angles changed, start new lerp
    e.movelerpstart = time;
    vectorCopy(e.currentorigin, e.previousorigin);
    vectorCopy(e.origin, e.currentorigin);
    vectorCopy(e.currentangles, e.previousangles);
    vectorCopy(e.angles, e.currentangles);
  }

  //set up values
  if (
    r_lerpmove.value !== 0 && gun === false &&
    (e.lerpflags & LERP_MOVESTEP) !== 0
  ) {
    let blend: number;
    // an attached entity slides as its top parent does (clAttachEntities)
    const inherit = e.slideInherit && e.tagEntity !== 0;
    const finish = inherit ? e.slideFinish : e.lerpfinish;
    if (inherit ? finish > 0 : (e.lerpflags & LERP_FINISH) !== 0) {
      blend = clamp(
        (time - e.movelerpstart) / (finish - e.movelerpstart),
        0.0,
        1.0,
      );
    } else {
      blend = clamp((time - e.movelerpstart) / 0.1, 0.0, 1.0);
    }

    //translation
    for (let i = 0; i < 3; i++) {
      lerpdata.origin[i] = e.previousorigin[i] +
        (e.currentorigin[i] - e.previousorigin[i]) * blend;
    }

    //rotation
    for (let i = 0; i < 3; i++) {
      let d = e.currentangles[i] - e.previousangles[i];
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      lerpdata.angles[i] = e.previousangles[i] + d * blend;
    }
  } else {
    //don't lerp
    vectorCopy(e.origin, lerpdata.origin);
    vectorCopy(e.angles, lerpdata.angles);
  }
}

// ---------------------------------------------------------------------------
// Sprites

/**
 * The frame a sprite entity shows at `time` (cl.time).
 * @see WinQuake/gl_rmain.c R_GetSpriteFrame
 */
export function spriteFrame(e: Entity, time: number): MSpriteFrame {
  // model is not null: the fill checks it; C reads cache.data as msprite_t *
  const psprite = e.model!.cache.data as MSprite;
  let frame = e.frame;

  if (frame >= psprite.numframes || frame < 0) {
    conPrintf("R_DrawSprite: no such frame " + frame + "\n");
    frame = 0;
  }

  if (psprite.frames[frame].type === SPR_SINGLE) {
    // C: frameptr is an mspriteframe_t * for a single frame
    return psprite.frames[frame].frameptr as MSpriteFrame;
  }
  // C casts frameptr to mspritegroup_t *
  const pspritegroup = psprite.frames[frame].frameptr as MSpriteGroup;
  // intervals is not null: modLoadSpriteGroup fills it
  const pintervals = pspritegroup.intervals!;
  const numframes = pspritegroup.numframes;
  const fullinterval = pintervals[numframes - 1];

  const t = time + e.syncbase;

  // when loading in modLoadSpriteGroup, we guaranteed all interval values
  // are positive, so we don't have to worry about division by 0
  const targettime = t - ((t / fullinterval) | 0) * fullinterval;

  let i;
  for (i = 0; i < (numframes - 1); i++) {
    if (pintervals[i] > targettime) {
      break;
    }
  }

  return pspritegroup.frames[i];
}

// Scratch axis for spriteAxes
const _spriteVForward = new Float32Array(3);

/**
 * Sets up and right for a sprite of the given type and returns true, or
 * returns false if the sprite isn't drawn this frame.
 *
 * id's GLQuake R_DrawSpriteModel handles only SPR_ORIENTED and draws every
 * other type parallel to the view plane. The five types below are id's own,
 * from WinQuake/r_sprite.c R_DrawSprite (the software renderer), which
 * QuakeSpasm and Ironwail also port. Like the software renderer, the two
 * upright types aren't drawn when the view is within 1 degree of straight up
 * or down. Deliberate deviation: an unknown type is skipped, as in QuakeSpasm,
 * rather than a sysError.
 * @see WinQuake/r_sprite.c R_DrawSprite
 */
export function spriteAxes(
  type: number,
  e: Entity,
  up: Float32Array,
  right: Float32Array,
): boolean {
  switch (type) {
    case SPR_FACING_UPRIGHT: {
      // vup straight up in worldspace, vright perpendicular to the
      // line from the viewer to the sprite
      const tvec = _spriteVForward;
      vectorSubtract(e.origin, rOrigin, tvec);
      vectorNormalize(tvec);
      const dot = tvec[2];
      if ((dot > 0.999848) || (dot < -0.999848)) { // cos(1 degree) = 0.999848
        return false;
      }
      up[0] = 0;
      up[1] = 0;
      up[2] = 1;
      right[0] = tvec[1];
      right[1] = -tvec[0];
      right[2] = 0;
      vectorNormalize(right);
      return true;
    }

    case SPR_VP_PARALLEL:
      vectorCopy(vup, up);
      vectorCopy(vright, right);
      return true;

    case SPR_VP_PARALLEL_UPRIGHT: {
      // vup straight up in worldspace, vright parallel to the viewplane
      const dot = vpn[2];
      if ((dot > 0.999848) || (dot < -0.999848)) { // cos(1 degree) = 0.999848
        return false;
      }
      up[0] = 0;
      up[1] = 0;
      up[2] = 1;
      right[0] = vpn[1];
      right[1] = -vpn[0];
      right[2] = 0;
      vectorNormalize(right);
      return true;
    }

    case SPR_ORIENTED:
      // the sprite's world orientation (bullet marks on walls)
      angleVectors(e.angles, _spriteVForward, right, up);
      return true;

    case SPR_VP_PARALLEL_ORIENTED: {
      // parallel to the viewplane, rotated by the entity's roll
      const angle = e.angles[2] * (M_PI * 2 / 360); // ROLL
      const sr = Math.sin(angle);
      const cr = Math.cos(angle);
      for (let i = 0; i < 3; i++) {
        right[i] = vright[i] * cr + vup[i] * sr;
        up[i] = vright[i] * -sr + vup[i] * cr;
      }

      return true;
    }

    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Render keys

let _nextKey = 1;
const _owners: Entity[] = [];

/**
 * The entity's render key, given the first time it is drawn in a map: dense
 * from 1 and not reused until instancesNewMap.
 */
export function instanceKey(e: Entity): number {
  // > 0, not !== 0: an entity-shaped object without the field gets one too
  if (!(e.renderKey > 0)) {
    e.renderKey = _nextKey++;
    _owners.push(e);
  }
  return e.renderKey;
}

/**
 * The entities given a key this map, in key order (owners[key - 1]). The
 * backend drops their caches at a new map, before instancesNewMap.
 */
export function instanceOwners(): readonly Entity[] {
  return _owners;
}

/**
 * The image of a custom skin's `replace` for one surface of a model: that of
 * a mesh name the surface draws, else the skin's fallback (the empty surface
 * name). A model without mesh names, or with one surface of one mesh (`only`),
 * takes the skin's one image as before.
 * @see FTEQW engine/common/com_mesh.c Mod_LoadAliasShaders
 */
function surfaceSkinImage(
  skin: EntityCustomSkin,
  surface: SkelModel | null,
  only: boolean,
): string {
  const names = surface?.meshNames;
  if (
    names === undefined || skin.surfaces === undefined ||
    (only && names.length <= 1)
  ) return skin.image;
  for (let n = 0; n < names.length; n++) {
    const image = skin.surfaces.get(names[n]);
    if (image !== undefined) return image;
  }
  return skin.fallback ?? "";
}

// The keys of the entity's meshes after the first (an .md5mesh with several),
// by the entity's own key: mesh k is _surfaceKeys.get(key)[k - 1]. Each mesh
// is a row of its own, so each has a draw cache of its own.
const _surfaceKeys = new Map<number, number[]>();

function surfaceKey(e: Entity, k: number): number {
  const key = instanceKey(e);
  let keys = _surfaceKeys.get(key);
  if (keys === undefined) {
    keys = [];
    _surfaceKeys.set(key, keys);
  }
  while (keys.length < k) {
    keys.push(_nextKey++);
    _owners.push(e);
  }
  return keys[k - 1];
}

// The entity of each row of the table last filled, for alias_light.ts
const _rowEntity: (Entity | null)[] = new Array(INSTANCE_CAPACITY).fill(null);

/**
 * A new map: every key is zeroed and numbering starts again at 1. The rows'
 * entities and the poses in `t` are let go, so the last map's entities aren't
 * kept alive.
 */
export function instancesNewMap(t: InstanceTable): void {
  for (let i = 0; i < _owners.length; i++) {
    _owners[i].renderKey = 0;
  }
  _owners.length = 0;
  _surfaceKeys.clear();
  _nextKey = 1;
  _rowEntity.fill(null);
  t.bones.fill(null);
}

// ---------------------------------------------------------------------------
// The fill

/** The entity row `row` was written for. */
export function instanceEntity(row: number): Entity {
  return _rowEntity[row]!;
}

const _lerp = new LerpData();
const _up = new Float32Array(3);
const _right = new Float32Array(3);

// Starts a row for e, or returns -1 when the table is full
function beginRow(
  t: InstanceTable,
  e: Entity,
  kind: number,
  flags: number,
): number {
  const row = t.count;
  if (row >= t.kind.length) return -1;
  t.count = row + 1;
  _rowEntity[row] = e;
  t.kind[row] = kind;
  t.flags[row] = e.additive === true ? flags | INSTANCE_ADDITIVE : flags;
  t.key[row] = instanceKey(e);
  t.label[row] = e._entityIndex !== undefined ? e._entityIndex : 0;
  t.mesh[row] = -1;
  t.skin[row] = -1;
  t.modelSkin[row] = -1;
  t.modelSkinFirst[row] = -1;
  t.skinImage[row] = "";
  t.firstSurface[row] = 0;
  t.surfaceCount[row] = 0;
  t.scale[row] = entScaleDecode(e.scale);
  t.alpha[row] = e.alpha;
  t.colormod[row] = e.colormod;
  t.frame[row] = e.frame;
  t.pose1[row] = 0;
  t.pose2[row] = 0;
  t.blend[row] = 1;
  t.bones[row] = null;
  t.originZ[row] = 0;
  t.shadedots[row] = -1; // aliasLightFill lights it
  t.portal[row] = -1;
  t.portalDepth[row] = 0;
  return row;
}

function writeVec3(out: Float32Array, row: number, v: ArrayLike<number>) {
  out[row * 3] = v[0];
  out[row * 3 + 1] = v[1];
  out[row * 3 + 2] = v[2];
}

/**
 * Writes the model's own skin for skin `skinnum` of `hdr` at `time` (cl.time):
 * a skin group cycles through its frames 0 to 3 every 0.1 seconds. A skinnum
 * the header has no slot for shows its first skin. A frame with no texture is
 * -1, and the backend shows the skin's first frame for it.
 * @see WinQuake/gl_rmain.c R_DrawAliasModel
 */
export function instanceModelSkin(
  t: InstanceTable,
  row: number,
  hdr: AliasHdr,
  skinnum: number,
  time: number,
): void {
  // C: anim = (int)(cl.time*10) & 3
  instanceSkinSlots(t, row, hdr.glTextureNum, skinnum, time);
}

// instanceModelSkin for a table of skins
function instanceSkinSlots(
  t: InstanceTable,
  row: number,
  skins: number[][],
  skinnum: number,
  time: number,
): void {
  const anim = Math.floor(time * 10) & 3;
  let frames: number[] | undefined = skins[skinnum];
  if (frames === undefined) frames = skins[0];
  if (frames === undefined) return; // no skins: beginRow wrote -1
  t.modelSkin[row] = frames[anim];
  t.modelSkinFirst[row] = frames[0];
}

/**
 * An alias entity's row: its lerp worked out now (the entity's lerp state
 * moves on), or -1 when its header has nothing to draw or the table is full.
 * @see WinQuake/gl_rmain.c R_DrawAliasModel
 */
function writeAlias(
  t: InstanceTable,
  e: Entity,
  frame: RenderFrame,
  flags: number,
): number {
  const model = e.model!;
  // the .mdl, or its MD5 replacement (r_enhancedmodels)
  const hdr = model.cache != null ? modEnhancedAliasHeader(model) : null;
  if (hdr === null) return -1;
  const row = instancesWriteAlias(
    t,
    e,
    hdr,
    frame.time,
    e === frame.viewent,
    flags,
  );
  if (row >= 0) t.skin[row] = aliasSkinHandle(e, hdr, frame.maxclients);
  return row;
}

/**
 * Appends the row of alias entity e drawn with header hdr at `time`; `gun`
 * is e === cl.viewent. Returns the row, or -1 when the header has nothing to
 * draw or the table is full (and then the lerp state doesn't move).
 */
export function instancesWriteAlias(
  t: InstanceTable,
  e: Entity,
  hdr: AliasHdr,
  time: number,
  gun: boolean,
  flags: number,
): number {
  if (hdr.posedata == null && hdr.md5 == null) return -1;
  if (t.count >= t.kind.length) return -1;

  aliasSetupFrame(e, hdr, e.frame, time, _lerp);
  aliasSetupTransform(e, time, gun, _lerp);

  if (gun) flags |= INSTANCE_GUN;
  if ((e.model!.flags & MF_HOLEY) !== 0) flags |= INSTANCE_HOLEY;
  if (e.model!.doublesize) flags |= INSTANCE_DOUBLESIZE;
  // r_shadows; aliasSetupFrame has refreshed MOD_NOSHADOW
  if (
    r_shadows.value !== 0 && (e.model!.flags & MOD_NOSHADOW) === 0 && !gun &&
    (e.effects & EF_NOSHADOW) === 0
  ) {
    flags |= INSTANCE_SHADOW;
  }
  const row = beginRow(
    t,
    e,
    hdr.md5 != null ? INSTANCE_SKELETAL : INSTANCE_ALIAS,
    flags,
  );
  t.mesh[row] = hdr.mesh;
  instanceModelSkin(t, row, hdr, e.skinnum, time);
  if (e.customSkin !== null) {
    t.skinImage[row] = surfaceSkinImage(
      e.customSkin,
      hdr.md5 ?? null,
      hdr.surfaces === undefined,
    );
  }
  t.bones[row] = e.skelBones;
  t.originZ[row] = e.origin[2];
  writeVec3(t.origin, row, _lerp.origin);
  writeVec3(t.angles, row, _lerp.angles);
  t.pose1[row] = _lerp.pose1;
  t.pose2[row] = _lerp.pose2;
  t.blend[row] = _lerp.blend;
  // the model's other surfaces (an .md5mesh's meshes, an IQM's materials): a
  // row each, posed as the first and with its flags (so each casts its own
  // shadow and the mirror's body has them all, after its first row)
  if (hdr.surfaces !== undefined) {
    for (let k = 0; k < hdr.surfaces.length; k++) {
      const surface = hdr.surfaces[k];
      const extra = beginRow(t, e, INSTANCE_SKELETAL, flags);
      if (extra < 0) break;
      t.key[extra] = surfaceKey(e, k + 1);
      t.mesh[extra] = surface.mesh;
      instanceSkinSlots(t, extra, surface.glTextureNum, e.skinnum, time);
      // an .md5mesh's other meshes (no names) keep their own skins
      const extraModel = hdr.md5?.extra?.[k] ?? null;
      if (e.customSkin !== null && extraModel?.meshNames !== undefined) {
        t.skinImage[extra] = surfaceSkinImage(e.customSkin, extraModel, false);
      }
      t.bones[extra] = e.skelBones;
      t.originZ[extra] = e.origin[2];
      writeVec3(t.origin, extra, _lerp.origin);
      writeVec3(t.angles, extra, _lerp.angles);
      t.pose1[extra] = _lerp.pose1;
      t.pose2[extra] = _lerp.pose2;
      t.blend[extra] = _lerp.blend;
    }
  }
  return row;
}

// Nothing when the entity is out of the view. Returns whether it shows sky.
function writeBrush(
  t: InstanceTable,
  e: Entity,
  frame: RenderFrame,
  world: Model | null,
  state: BrushFillState,
): boolean {
  const shown = brushEntityFill(e, frame, world, state, rOrigin);
  if (shown === BRUSH_CULLED) return false;
  const row = beginRow(t, e, INSTANCE_BRUSH, 0);
  if (row < 0) return false;
  const model = e.model!;
  writeVec3(t.origin, row, e.origin);
  writeVec3(t.angles, row, e.angles);
  t.firstSurface[row] = brushModelFirstRow(model);
  t.surfaceCount[row] = model.nummodelsurfaces;
  return shown === BRUSH_SHOWS_SKY;
}

/** @see WinQuake/gl_rmain.c R_DrawSpriteModel */
function writeSprite(t: InstanceTable, e: Entity, time: number): void {
  // C reads cache.data as msprite_t *
  const model = e.model!;
  const psprite = model.cache != null ?
    model.cache.data as MSprite | null :
    null;
  if (
    psprite == null || psprite.frames == null || psprite.frames.length === 0
  ) return;

  const f = spriteFrame(e, time);
  if (f == null) return;

  if (spriteAxes(psprite.type, e, _up, _right) === false) return;

  const row = beginRow(
    t,
    e,
    INSTANCE_SPRITE,
    psprite.type === SPR_ORIENTED ? INSTANCE_DECAL : 0,
  );
  if (row < 0) return;
  // -1 until modLoadSpriteFrame loads it; the backend skips a row without one
  t.skin[row] = f.glTextureNum;
  writeVec3(t.origin, row, e.origin);
  writeVec3(t.angles, row, e.angles);
  writeVec3(t.right, row, _right);
  writeVec3(t.up, row, _up);
  t.extents[row * 4] = f.left;
  t.extents[row * 4 + 1] = f.right;
  t.extents[row * 4 + 2] = f.up;
  t.extents[row * 4 + 3] = f.down;
}

/**
 * The view's entities, from the start of the table: alias and brush entities
 * in visedict order, then sprites (drawn separately because of alpha
 * blending). Call after the world walk, which adds the static entities, and
 * after the view's vectors and frustum are set. `world` is the map's model.
 * `skip` is an entity left out: a portal view's own far portal.
 * Returns whether a brush entity turns a sky face to the viewer.
 * @see WinQuake/gl_rmain.c R_DrawEntitiesOnList
 */
export function instancesFillEntities(
  t: InstanceTable,
  frame: RenderFrame | null,
  world: Model | null,
  state: BrushFillState,
  skip: Entity | null = null,
): boolean {
  t.count = 0;
  if (r_drawentities.value === 0) return false;
  if (frame === null) return false;
  let sky = false;
  const visedicts = frame.visedicts;
  const numvisedicts = frame.numvisedicts;

  // first pass: alias and brush models
  for (let i = 0; i < numvisedicts; i++) {
    const ent = visedicts[i];
    if (ent == null || ent.model == null) continue;

    // drawn with the weapon model (instancesAddViewModels), or only in the
    // player's own view from outside (never drawn: QSS draws them in the
    // chase camera's only)
    if ((ent.eflags & (EFLAGS_VIEWMODEL | EFLAGS_EXTERIORMODEL)) !== 0) {
      continue;
    }

    // Ironwail R_SortEntities: entities at ENTALPHA_ZERO are not drawn
    if (ent.alpha === ENTALPHA_ZERO) continue;

    switch (ent.model.type) {
      case mod_alias:
        writeAlias(t, ent, frame, 0);
        break;
      case mod_brush:
        if (writeBrush(t, ent, frame, world, state)) sky = true;
        break;
      default:
        break;
    }
  }

  // second pass: sprites
  for (let i = 0; i < numvisedicts; i++) {
    const ent = visedicts[i];
    if (ent == null || ent.model == null) continue;
    if (ent.alpha === ENTALPHA_ZERO || ent === skip) continue;
    // a view model sprite is drawn here: addViewModel takes alias models only
    if ((ent.eflags & EFLAGS_EXTERIORMODEL) !== 0) continue;
    if (ent.model.type === mod_sprite) writeSprite(t, ent, frame.time);
  }
  return sky;
}

// A weapon model's row. Only alias models are drawn as one (rDrawAliasModel
// drew nothing for another kind).
function addViewModel(t: InstanceTable, e: Entity, frame: RenderFrame): void {
  // Ironwail r_alias.c R_DrawAliasModel: "if (entalpha == 0) return;"
  if (e.alpha === ENTALPHA_ZERO) return;
  if (e.model!.type !== mod_alias) return;
  writeAlias(t, e, frame, INSTANCE_VIEWMODEL);
}

/**
 * Appends the weapon models, drawn in front of the world: a CSQC program's
 * RF_VIEWMODEL entities, then cl.viewent when the client draws it. Returns
 * the first row added (the table's count when none is).
 * @see WinQuake/gl_rmain.c R_DrawViewModel
 */
export function instancesAddViewModels(
  t: InstanceTable,
  frame: RenderFrame | null,
): number {
  const first = t.count;
  if (r_drawviewmodel.value === 0) return first;
  if (r_drawentities.value === 0) return first;
  if (frame === null) return first;

  // The program decides what it adds, so drawviewmodel does not hide them
  for (let i = 0; i < frame.numvisedicts; i++) {
    const ent = frame.visedicts[i];
    if (
      ent !== null && ent.model !== null &&
      (ent.eflags & EFLAGS_VIEWMODEL) !== 0
    ) {
      addViewModel(t, ent, frame);
    }
  }

  // The client decides (vRenderView: !chase_active, no IT_INVISIBILITY,
  // STAT_HEALTH > 0), as C reads cl.items and cl.stats here.
  if (frame.drawviewmodel === false) return first;

  const e = frame.viewent; // Ironwail R_DrawViewModel: &cl.viewent
  if (e == null || e.model == null) return first;
  addViewModel(t, e, frame);
  return first;
}

/**
 * The player's own body, for the mirror's reflected view, unless this view
 * already drew it (the chase camera). gl_rmain.c R_Mirror adds
 * cl_entities[cl.viewentity] to the entity list. Returns its row, or -1.
 * A portal view draws it as any entity (`flags` 0).
 * @see WinQuake/gl_rmain.c R_Mirror
 */
export function instancesAddMirrorBody(
  t: InstanceTable,
  frame: RenderFrame | null,
  entities: readonly Entity[] | null,
  flags = INSTANCE_MIRROR_ONLY,
): number {
  if (r_drawentities.value === 0 || frame === null || entities === null) {
    return -1;
  }
  const ent = entities[frame.viewentity];
  if (ent == null || ent.model == null || ent.model.type !== mod_alias) {
    return -1;
  }
  if (ent.renderKey !== 0) {
    for (let row = 0; row < t.count; row++) {
      if (t.key[row] === ent.renderKey) return -1;
    }
  }
  return writeAlias(t, ent, frame, flags);
}
