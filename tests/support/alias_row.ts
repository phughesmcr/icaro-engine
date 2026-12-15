// What the scene passes do for one alias entity before mesh.ts draws it: the
// front-end writes its instance row (render/frontend/instances.ts) at the
// bound frame's time. Tests of rDrawAliasModel and glDrawAliasShadow draw
// through it.

import type { InstanceTable } from "../../src/platform/ports/scene_port.ts";
import type { Entity } from "../../src/sim/entity_types.ts";
import type { AliasHdr } from "../../src/sim/model/types.ts";
import {
  aliasSetupFrame,
  instancesWriteAlias,
  type LerpData,
} from "../../src/render/frontend/instances.ts";
import { newInstanceTable } from "../../src/render/shared/tables.ts";
import { aliasSkinHandle } from "../../src/render/frontend/player_skin.ts";
import { rBound } from "../../src/render/bound.ts";
import type { RenderEntity } from "../../src/render/definitions.ts";
import { rDrawAliasModel } from "../../src/render/mesh.ts";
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

/** rDrawAliasModel with the row aliasRow writes; the old call's arguments. */
export function drawAlias(
  e: RenderEntity,
  hdr: AliasHdr | null,
  shadedots: readonly number[] | Float32Array | null,
  shadecolor: ArrayLike<number> | undefined,
  shadevector: Float32Array | null = null,
): ReturnType<typeof rDrawAliasModel> {
  if (hdr !== null) aliasRow(e, hdr);
  return rDrawAliasModel(
    e,
    hdr,
    aliasTable,
    0,
    shadedots as readonly number[] | null,
    shadecolor,
    shadevector,
  );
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
