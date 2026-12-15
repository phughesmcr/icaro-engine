// What the scene passes do for one alias entity before mesh.ts draws it: the
// front-end writes its instance row (render/frontend/instances.ts) at the
// bound frame's time. Tests of rDrawAliasModel and glDrawAliasShadow draw
// through it.

import {
  INSTANCE_HOLEY,
  type InstanceTable,
} from "../../src/platform/ports/scene_port.ts";
import type { Entity } from "../../src/sim/entity_types.ts";
import type { AliasHdr } from "../../src/sim/model/types.ts";
import {
  aliasSetupFrame,
  instanceModelSkin,
  instancesWriteAlias,
  type LerpData,
} from "../../src/render/frontend/instances.ts";
import { newInstanceTable } from "../../src/render/shared/tables.ts";
import { aliasSkinHandle } from "../../src/render/frontend/player_skin.ts";
import { rBound } from "../../src/render/bound.ts";
import type { QuakeTexture } from "../../src/render/definitions.ts";
import {
  glDrawAliasShadow,
  rDrawAliasModel,
  rGetAliasMaterial,
} from "../../src/render/mesh.ts";
import { type AliasMeshData, rMesh } from "../../src/render/mesh_handles.ts";
import { type DrawCache, drawCache } from "../../src/render/draw_cache.ts";

/** One row, refilled by each aliasRow. */
export const aliasTable: InstanceTable = newInstanceTable(1);

/**
 * Writes row 0 of aliasTable for e drawn with hdr, and returns 0, or -1 when
 * the header has nothing to draw. `gun` defaults to e === cl.viewent.
 */
export function aliasRow(
  e: Entity,
  hdr: AliasHdr,
  flags = 0,
  gun?: boolean,
): number {
  const frame = rBound.rFrame;
  aliasTable.count = 0;
  const row = instancesWriteAlias(
    aliasTable,
    e,
    hdr,
    frame !== null ? frame.time : 0,
    gun ?? (frame !== null && e === frame.viewent),
    flags,
  );
  // as instances.ts writeAlias does
  if (row >= 0) {
    aliasTable.skin[row] = aliasSkinHandle(
      e,
      hdr,
      frame !== null ? frame.maxclients : 0,
    );
  }
  return row;
}

// the shade vector of an entity facing yaw 0
const SHADE_VECTOR = [Math.SQRT1_2, 0, Math.SQRT1_2];

/**
 * rDrawAliasModel with the row aliasRow writes and this light in it, in place of
 * alias_light.ts's: null shadedots draws it unlit. Null when the header has
 * nothing to draw, and so no row.
 */
export function drawAlias(
  e: Entity,
  hdr: AliasHdr,
  shadedots: readonly number[] | Float32Array | null,
  shadecolor: ArrayLike<number> | undefined,
  shadevector: ArrayLike<number> = SHADE_VECTOR,
): ReturnType<typeof rDrawAliasModel> {
  if (aliasRow(e, hdr) < 0) return null;
  aliasTable.shadedots[0] = shadedots !== null ? 0 : -1;
  if (shadecolor !== undefined) aliasTable.shade.set(shadecolor);
  aliasTable.shadeVector.set(shadevector);
  return rDrawAliasModel(aliasTable, 0);
}

/** glDrawAliasShadow of row 0 of t, with this light spot and shade vector. */
export function drawShadow(
  t: InstanceTable,
  lightspot: ArrayLike<number>,
  shadevector: ArrayLike<number>,
): ReturnType<typeof glDrawAliasShadow> {
  t.shadowSpot.set(lightspot);
  t.shadeVector.set(shadevector);
  return glDrawAliasShadow(t, 0);
}

// The mesh of a header a test gives none, for its materials
const _meshes = new WeakMap<AliasHdr, AliasMeshData>();

/**
 * rGetAliasMaterial for skin `skinnum` of hdr at the bound frame's time, with
 * `texture` as the coloured skin (null: the model's own).
 */
export function aliasMaterial(
  hdr: AliasHdr,
  skinnum: number,
  hasLighting: boolean,
  texture: QuakeTexture | null,
  cache: DrawCache,
  holey = false,
): ReturnType<typeof rGetAliasMaterial> {
  let mesh = rMesh(hdr.mesh ?? -1) ?? _meshes.get(hdr);
  if (mesh === undefined) {
    mesh = { materials: new Map(), skel: null } as Partial<
      AliasMeshData
    > as AliasMeshData;
    _meshes.set(hdr, mesh);
  }
  const frame = rBound.rFrame;
  const time = frame !== null ? frame.time : 0;
  aliasTable.modelSkin[0] = aliasTable.modelSkinFirst[0] = -1;
  instanceModelSkin(aliasTable, 0, hdr, skinnum, time);
  aliasTable.flags[0] = holey ? INSTANCE_HOLEY : 0;
  return rGetAliasMaterial(mesh, aliasTable, 0, hasLighting, texture, cache);
}

/**
 * The backend's record for e's render key (render/draw_cache.ts): what was
 * cached on the entity before. Throws if e has no key, i.e. was never drawn.
 */
export function cacheOf(e: Entity): DrawCache {
  return drawCache(e.renderKey);
}

/** aliasSetupFrame at the bound frame's time (the old rSetupAliasFrame). */
export function setupFrame(
  e: Entity,
  hdr: AliasHdr,
  frame: number,
  lerpdata: LerpData,
): void {
  const f = rBound.rFrame;
  aliasSetupFrame(e, hdr, frame, f !== null ? f.time : 0, lerpdata);
}
