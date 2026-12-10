// Origin: Ironwail Quake/r_brush.c; Ironwail Quake/r_alias.c; Ironwail Quake/r_sprite.c; Ironwail Quake/gl_rmain.c
// entity alpha
//
// FitzQuake added an alpha field to entities (protocol.ts ENTALPHA_*);
// Ironwail's R_DrawBrushModel draws an entity whose ENTALPHA_DECODE( alpha )
// is below 1 blended and without depth writes. The 2021 rerelease maps use it
// on func_illusionary, func_wall and similar brush entities.
//
// The port draws a brush entity as a cached THREE.Group whose meshes share
// materials from gl_brush.ts's material cache. R_EntAlpha_Apply runs after
// gl_brush.ts R_DrawBrushModel and swaps each mesh's material for a
// transparent clone keyed by (base material, alpha byte), and swaps the base
// back when the entity turns opaque again. Liquid faces are left alone: there
// the entity's alpha replaces the water alpha (gl_water.ts).
//
// Alias models (Ironwail r_alias.c R_DrawAliasModel, ENTALPHA_DECODE into
// the instance alpha): R_EntAlpha_ApplyMesh swaps the one mesh's material
// the same way, after gl_mesh.ts R_DrawAliasModel has set it. Ironwail
// draws a translucent alias model without depth writes and without back
// face culling (GLS_NO_ZWRITE, ~GLS_CULL_BACK), so those clones are double
// sided. The view model gets the alpha svc_clientdata's SU_WEAPONALPHA
// gives cl.viewent, and players the alpha svc_playerinfo's PF_ALPHA gives.
//
// Sprites ignore alpha, as in Ironwail: r_sprite.c draws every sprite in the
// opaque pass (GLS_BLEND_OPAQUE) whatever its alpha. Like every other entity,
// a sprite at ENTALPHA_ZERO is not drawn (gl_rmain.ts R_DrawEntitiesOnList,
// as Ironwail's R_SortEntities drops it).

import * as THREE from "three";
import {
  ENTALPHA_DECODE,
  ENTALPHA_DEFAULT,
  ENTALPHA_ONE,
} from "../core/common/engine_defs.ts";
import { GL_RegisterCullMaterial } from "./glquake.ts";
import type { RenderEntity } from "./glquake.ts";

/**
 * What this file reads of a world or alias material (WorldNodeMaterial and
 * AliasMaterial both fit).
 */
type AlphaMaterial = THREE.Material & {
  map?: THREE.Texture | null;
  fullbrightMap?: THREE.Texture | null;
};
type AlphaMesh = THREE.Mesh<THREE.BufferGeometry, AlphaMaterial>;

// base material -> Map( alpha byte -> transparent clone )
const _clonesByBase = new WeakMap<THREE.Material, Map<number, AlphaMaterial>>();
// transparent clone -> base material
const _baseByClone = new WeakMap<THREE.Material, AlphaMaterial>();

function _onBaseDispose(event: { target: THREE.Material }): void {
  const base = event.target;
  base.removeEventListener("dispose", _onBaseDispose);
  const clones = _clonesByBase.get(base);
  if (clones === undefined) return;
  _clonesByBase.delete(base);
  for (const clone of clones.values()) {
    clone.dispose();
  }
}

// double: Ironwail's translucent alias state drops GLS_CULL_BACK; brush
// clones keep gl_cull's side
function _alphaClone(
  base: AlphaMaterial,
  alpha: number,
  double: boolean,
): AlphaMaterial {
  let clones = _clonesByBase.get(base);
  if (clones === undefined) {
    clones = new Map();
    _clonesByBase.set(base, clones);
    base.addEventListener("dispose", _onBaseDispose);
  }

  let clone = clones.get(alpha);
  if (clone === undefined) {
    // TSL NodeMaterial.clone() preserves the entire node graph and shared
    // uniform/texture nodes natively. Material.copy JSON-clones userData,
    // which turns the texture and uniform nodes the setters reach through it
    // (e.g. userData.texNode) into plain objects, so the clone gets a shallow
    // copy that shares them with the base, as AliasMaterial.copy does.
    clone = base.clone();
    clone.userData = { ...base.userData };
    clone.transparent = true;
    clone.opacity = ENTALPHA_DECODE(alpha);
    clone.alphaTest = _cloneAlphaTest(base, clone);
    clone.depthWrite = false; // Ironwail: glDepthMask( GL_FALSE )
    if (double === true) {
      clone.side = THREE.DoubleSide;
    } else {
      GL_RegisterCullMaterial(clone);
    }
    clones.set(alpha, clone);
    _baseByClone.set(clone, base);
  }

  return clone;
}

/** Called once per drawn brush entity, after gl_brush.ts R_DrawBrushModel. */
export function R_EntAlpha_Apply(e: RenderEntity): void {
  const group = e._brushGroup;
  if (group == null) return;

  const alpha = e.alpha;
  const blended = alpha !== ENTALPHA_DEFAULT && alpha !== ENTALPHA_ONE;

  // opaque and never blended: nothing to do (the common case)
  if (blended === false && e._entalphaApplied !== true) return;

  const children = group.children as AlphaMesh[];
  for (let i = 0; i < children.length; i++) {
    const mesh = children[i];
    const current = mesh.material;
    if (current == null) continue;
    // liquids take the entity's alpha in gl_water.ts R_UpdateBrushLiquids
    const kind = current.userData.quakeKind;
    if (kind === "turb" || kind === "turb-lit") continue;
    const base = _baseByClone.get(current);

    if (blended) {
      const from = base !== undefined ? base : current;
      const want = _alphaClone(from, alpha, false);
      if (current !== want) mesh.material = want;
    } else if (base !== undefined) {
      mesh.material = base;
    }
  }

  e._entalphaApplied = blended;
}

// Ironwail's alpha-tested shaders (MF_HOLEY skins, fence textures) discard on
// the texel's own alpha, before the entity alpha multiplies it in. Three
// compares opacity * texel alpha, so the clone's threshold is scaled by its
// opacity to keep the same texels.
function _cloneAlphaTest(base: AlphaMaterial, clone: AlphaMaterial): number {
  return base.alphaTest * clone.opacity;
}

// gl_mesh.ts changes some alias materials in place: an entity's
// r_lerpmodels material (R_GetAliasLerpMaterial) takes the map, fullbright
// mask, alphaTest and vertexColors of whichever cached skin it follows. A
// clone made earlier would keep the old skin, so copy them across when they
// differ. The lerp blend is one shared uniform object (AliasMaterial.copy).
function _syncClone(clone: AlphaMaterial, base: AlphaMaterial): void {
  const alphaTest = _cloneAlphaTest(base, clone);
  if (
    clone.map === base.map && clone.alphaTest === alphaTest &&
    clone.vertexColors === base.vertexColors &&
    clone.fullbrightMap === base.fullbrightMap
  ) {
    return;
  }

  clone.map = base.map;
  clone.alphaTest = alphaTest;
  clone.vertexColors = base.vertexColors;
  if (base.fullbrightMap !== undefined) {
    clone.fullbrightMap = base.fullbrightMap;
  }
  clone.needsUpdate = true; // the map, fullbright and vertex colour paths are compiled in
}

/**
 * Called once per drawn alias entity (the view model included), after
 * gl_mesh.ts R_DrawAliasModel has set the mesh's material for this frame.
 */
export function R_EntAlpha_ApplyMesh(e: RenderEntity, mesh: AlphaMesh): void {
  const alpha = e.alpha;
  const blended = alpha !== ENTALPHA_DEFAULT && alpha !== ENTALPHA_ONE;

  // opaque and never blended: nothing to do (the common case)
  if (blended === false && e._entalphaApplied !== true) return;

  const current = mesh.material;
  if (current == null) return;
  const base = _baseByClone.get(current);

  if (blended) {
    const from = base !== undefined ? base : current;
    const want = _alphaClone(from, alpha, true);
    _syncClone(want, from);
    if (current !== want) mesh.material = want;
  } else if (base !== undefined) {
    mesh.material = base;
  }

  e._entalphaApplied = blended;
}

// True for a transparent clone made here (gl_rmain.ts R_DrawViewModel uses
// it as is instead of cloning it again for the depth range hack).
export function R_EntAlpha_IsClone(material: THREE.Material): boolean {
  return _baseByClone.has(material);
}
