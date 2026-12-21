// Origin: WinQuake/gl_rsurf.c; Ironwail Quake/gl_rmain.c
// The material table's Quake side: the textures the loaded world's brush
// surfaces name, numbered as the WorldDesc's rows first name them and then as
// a model loaded after it does (brush_models.ts), and what each view writes of
// them into Scene.tables.materials: the frame a cycle shows and its alternate
// (`+a`, for an entity frame that isn't 0), as texture handles, and a liquid's
// opacity.

import {
  type MaterialFrames,
  type MaterialRows,
  type ViewRecord,
  WORLD_MATERIAL_ALTERNATE,
  WORLD_MATERIAL_CYCLE,
  WORLD_MATERIAL_MIRROR,
} from "../../platform/ports/scene_port.ts";
import {
  SURF_DRAWSLIME,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
  type Texture,
} from "../../sim/model/types_brush.ts";
import { rLitWaterActive } from "./lightmap.ts";
import { r_waterstyle } from "./refdef.ts";
import { liquidAlpha, liquidAlphaUpdate, liquidWorld } from "./liquid_alpha.ts";
import { textureAnimation } from "./texture_anim.ts";
import type { SurfaceSpan } from "./world_desc.ts";

// the table's textures, their numbers, and the surface flags that pick a
// liquid's alpha (the texture's name sets them, so any of its surfaces' do)
const _textures: Texture[] = [];
const _liquidFlags: number[] = [];
const _numberOf = new Map<Texture, number>();
// the rows a view rewrites: the ones that animate, and the liquids'
let _animated = new Int32Array(0);
let _liquids = new Int32Array(0);

/** A texture whose frame changes with the time or the entity's frame. */
function materialAnimates(t: Texture): boolean {
  return t.animTotal > 0 || (t.alternateAnims ?? null) !== null;
}

/** A new map: the table is empty. */
export function worldMaterialsClear(): void {
  _textures.length = 0;
  _liquidFlags.length = 0;
  _numberOf.clear();
  _animated = new Int32Array(0);
  _liquids = new Int32Array(0);
}

/**
 * Writes the material of each surface of `spans` into `material` (-1 without a
 * texture) and numbers the textures the table doesn't have yet. Returns those,
 * with their frames at `tenths` (textureAnimationTenths). Allocates, at a load.
 */
export function worldMaterialsAdd(
  spans: readonly SurfaceSpan[],
  material: Int32Array,
  tenths: number,
): MaterialRows {
  const firstMaterial = _textures.length;
  let k = 0;
  for (const { model, first, count } of spans) {
    const { flags, texinfo } = model.surfaces!; // a brush model has both
    const textures = model.texinfo!.texture;
    for (let surf = first; surf < first + count; surf++, k++) {
      const texture = textures[texinfo[surf]];
      if (texture === null) {
        material[k] = -1;
        continue;
      }
      let m = _numberOf.get(texture);
      if (m === undefined) {
        m = _textures.length;
        _textures.push(texture);
        _liquidFlags.push(
          (flags[surf] & SURF_DRAWTURB) !== 0 ? flags[surf] : 0,
        );
        _numberOf.set(texture, m);
      }
      material[k] = m;
    }
  }

  const numMaterials = _textures.length - firstMaterial;
  const materialTexture = new Int32Array(numMaterials);
  const materialFlags = new Uint8Array(numMaterials);
  const materialName: string[] = [];
  const materialCycle: Int32Array[] = [];
  const materialFrames: MaterialFrames = {
    texture: new Int32Array(numMaterials),
    alternate: new Int32Array(numMaterials),
    alpha: new Float64Array(numMaterials).fill(1),
    refracts: new Uint8Array(numMaterials),
  };
  for (let i = 0; i < numMaterials; i++) {
    const t = _textures[firstMaterial + i];
    materialTexture[i] = t.glTexture;
    let flags = 0;
    if (t.animTotal > 0) flags |= WORLD_MATERIAL_CYCLE;
    if ((t.alternateAnims ?? null) !== null) flags |= WORLD_MATERIAL_ALTERNATE;
    if (isMirrorTexture(t)) flags |= WORLD_MATERIAL_MIRROR;
    materialFlags[i] = flags;
    materialName.push(t.name || "");
    materialCycle.push(textureCycle(t));
    materialFrames.texture[i] = textureAnimation(t, 0, tenths).glTexture;
    materialFrames.alternate[i] = textureAnimation(t, 1, tenths).glTexture;
    const liquid = _liquidFlags[firstMaterial + i];
    // a map's own are set by its first view, which parses its worldspawn
    if (liquid !== 0) materialFrames.alpha[i] = liquidAlpha(liquid);
    // FTEQW's r_lavastyle and r_telestyle are 1 whatever r_waterstyle is
    if ((liquid & (SURF_DRAWWATER | SURF_DRAWSLIME)) !== 0) {
      materialFrames.refracts[i] = 1;
    }
  }

  const animated: number[] = [];
  const liquids: number[] = [];
  for (let m = 0; m < _textures.length; m++) {
    if (materialAnimates(_textures[m])) animated.push(m);
    if (_liquidFlags[m] !== 0) liquids.push(m);
  }
  _animated = Int32Array.from(animated);
  _liquids = Int32Array.from(liquids);

  return {
    numMaterials,
    materialTexture,
    materialFlags,
    materialName,
    materialCycle,
    materialFrames,
  };
}

/**
 * GLQuake's mirror, by the name R_NewMap looks for.
 * @see WinQuake/gl_rmisc.c R_NewMap
 */
export function isMirrorTexture(t: Texture): boolean {
  return typeof t.name === "string" &&
    t.name.substring(0, 10) === "window02_1";
}

/** The handles of the textures t's cycle shows, t's own first. */
function textureCycle(t: Texture): Int32Array {
  const handles = [t.glTexture];
  if (t.animTotal !== 0) {
    for (
      let f = t.animNext;
      f != null && f !== t && handles.length < 100;
      f = f.animNext
    ) {
      handles.push(f.glTexture);
    }
  }
  return Int32Array.from(handles);
}

/**
 * Once a view, before the world is drawn or hidden: the frames of the
 * materials that animate at `tenths`, the liquids' opacity, and whether lit
 * liquids take their lightmaps. No allocation.
 */
export function worldMaterialsFill(
  frames: MaterialFrames,
  view: ViewRecord,
  tenths: number,
): void {
  for (let a = 0; a < _animated.length; a++) {
    const m = _animated[a];
    const base = _textures[m];
    frames.texture[m] = textureAnimation(base, 0, tenths).glTexture;
    frames.alternate[m] = textureAnimation(base, 1, tenths).glTexture;
  }
  liquidAlphaUpdate();
  for (let l = 0; l < _liquids.length; l++) {
    const m = _liquids[l];
    frames.alpha[m] = liquidAlpha(_liquidFlags[m]);
  }
  view.litWater = rLitWaterActive(liquidWorld());
  view.refractWater = r_waterstyle.value >= 2;
}

/** The material table's size: the next new material's number. */
export function worldMaterialsCount(): number {
  return _textures.length;
}
