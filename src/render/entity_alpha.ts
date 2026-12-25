// Origin: Ironwail Quake/r_brush.c; Ironwail Quake/r_alias.c; Ironwail Quake/r_sprite.c; Ironwail Quake/gl_rmain.c
// entity alpha
//
// FitzQuake added an alpha field to entities (protocol.ts ENTALPHA_*);
// Ironwail's R_DrawBrushModel draws an entity whose ENTALPHA_DECODE( alpha )
// is below 1 blended and without depth writes. The 2021 rerelease maps use it
// on func_illusionary, func_wall and similar brush entities.
//
// The port draws a brush entity as a cached THREE.Group whose meshes share
// materials from brush_draw.ts's material cache. rEntAlphaApply runs after
// brush_draw.ts rDrawBrushModel and swaps each mesh's material for a
// transparent clone keyed by (base material, alpha byte), and swaps the base
// back when the entity turns opaque again. Liquid faces are left alone: there
// the entity's alpha replaces the water alpha (water.ts).
//
// Alias models (Ironwail r_alias.c R_DrawAliasModel, ENTALPHA_DECODE into
// the instance alpha): rEntAlphaApplyMesh swaps the one mesh's material
// the same way, after mesh.ts rDrawAliasModel has set it. Ironwail
// draws a translucent alias model without depth writes and without back
// face culling (GLS_NO_ZWRITE, ~GLS_CULL_BACK), so those clones are double
// sided. The view model gets the alpha svc_clientdata's SU_WEAPONALPHA
// gives cl.viewent, and players the alpha svc_playerinfo's PF_ALPHA gives.
//
// Sprites ignore alpha, as in Ironwail: r_sprite.c draws every sprite in the
// opaque pass (GLS_BLEND_OPAQUE) whatever its alpha. Like every other entity,
// a sprite at ENTALPHA_ZERO is not drawn (scene_passes.ts rDrawEntitiesOnList,
// as Ironwail's R_SortEntities drops it).

import * as THREE from "three";
import {
  colormodChannel,
  ENTALPHA_DEFAULT,
  ENTALPHA_ONE,
  entAlphaDecode,
} from "../sim/limits.ts";
import { glRegisterCullMaterial } from "./definitions.ts";
import { glTintedColorNode } from "./materials/surfaces.ts";
import type { DrawCache } from "./draw_cache.ts";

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
  additive: boolean,
  tinted = false,
  blended = true,
): AlphaMaterial {
  // an additive clone keeps its own entry: the alpha byte's 256 is clear of
  // it, and a tinted one's 512; an opaque tinted one is 1024 + the tint's
  const key = (blended ? alpha : 1024) + (additive ? 256 : 0) +
    (tinted ? 512 : 0);
  let clones = _clonesByBase.get(base);
  if (clones === undefined) {
    clones = new Map();
    _clonesByBase.set(base, clones);
    base.addEventListener("dispose", _onBaseDispose);
  }

  let clone = clones.get(key);
  if (clone === undefined) {
    // TSL NodeMaterial.clone() preserves the entire node graph and shared
    // uniform/texture nodes natively. Material.copy JSON-clones userData,
    // which turns the texture and uniform nodes the setters reach through it
    // (e.g. userData.texNode) into plain objects, so the clone gets a shallow
    // copy that shares them with the base, as AliasMaterial.copy does.
    clone = base.clone();
    clone.userData = { ...base.userData };
    if (blended) {
      clone.transparent = true;
      clone.opacity = entAlphaDecode(alpha);
      clone.alphaTest = _cloneAlphaTest(base, clone);
      clone.depthWrite = false; // Ironwail: glDepthMask( GL_FALSE )
      // EF_ADDITIVE: glBlendFunc( GL_SRC_ALPHA, GL_ONE ), Quakespasm-Spiked
      if (additive) clone.blending = THREE.AdditiveBlending;
      if (double === true) {
        clone.side = THREE.DoubleSide;
      } else {
        glRegisterCullMaterial(clone);
      }
    } else {
      glRegisterCullMaterial(clone);
    }
    // the entity's colormod: the same graph times the mesh's tint
    const graph = (base as { colorNode?: unknown }).colorNode;
    if (tinted && graph != null) {
      (clone as { colorNode?: unknown }).colorNode = glTintedColorNode(
        graph as Parameters<typeof glTintedColorNode>[0],
      );
    }
    clones.set(key, clone);
    _baseByClone.set(clone, base);
  }

  return clone;
}

/**
 * Called once per drawn brush entity, after brush_draw.ts rDrawBrushModel,
 * with its row's alpha byte and its render key's record.
 */
export function rEntAlphaApply(
  alpha: number,
  cache: DrawCache,
  additive = false,
  colormod = 0,
): void {
  const group = cache.brushGroup;
  if (group === null) return;

  const blended = additive ||
    (alpha !== ENTALPHA_DEFAULT && alpha !== ENTALPHA_ONE);
  const tinted = colormod !== 0;

  // opaque, untinted and never blended: nothing to do (the common case)
  if (
    blended === false && tinted === false && cache.entalphaApplied === false
  ) {
    return;
  }

  const children = group.children as AlphaMesh[];
  for (let i = 0; i < children.length; i++) {
    const mesh = children[i];
    const current = mesh.material;
    if (current == null) continue;
    // liquids take the entity's alpha in water.ts rUpdateBrushLiquids
    const kind = current.userData.quakeKind;
    if (kind === "turb" || kind === "turb-lit") continue;
    const base = _baseByClone.get(current);

    if (blended || tinted) {
      const from = base !== undefined ? base : current;
      const want = _alphaClone(from, alpha, false, additive, tinted, blended);
      if (current !== want) mesh.material = want;
      if (tinted) _setTint(mesh, colormod);
    } else if (base !== undefined) {
      mesh.material = base;
    }
  }

  cache.entalphaApplied = blended || tinted;
}

// The mesh's tint for glTintedColorNode's graph: colormod's channels, in the
// array the mesh keeps (made once)
function _setTint(mesh: THREE.Object3D, colormod: number): void {
  let tint = mesh.userData.quakeTint as Float32Array | undefined;
  if (tint === undefined) {
    tint = new Float32Array(3);
    mesh.userData.quakeTint = tint;
  }
  tint[0] = colormodChannel(colormod, 0);
  tint[1] = colormodChannel(colormod, 1);
  tint[2] = colormodChannel(colormod, 2);
}

// Ironwail's alpha-tested shaders (MF_HOLEY skins, fence textures) discard on
// the texel's own alpha, before the entity alpha multiplies it in. Three
// compares opacity * texel alpha, so the clone's threshold is scaled by its
// opacity to keep the same texels.
function _cloneAlphaTest(base: AlphaMaterial, clone: AlphaMaterial): number {
  return base.alphaTest * clone.opacity;
}

// mesh.ts changes some alias materials in place: an entity's
// r_lerpmodels material (rGetAliasLerpMaterial) takes the map, fullbright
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
 * mesh.ts rDrawAliasModel has set the mesh's material for this frame, with
 * its row's alpha byte and its render key's record.
 */
export function rEntAlphaApplyMesh(
  alpha: number,
  mesh: AlphaMesh,
  cache: DrawCache,
  additive = false,
): void {
  const blended = additive ||
    (alpha !== ENTALPHA_DEFAULT && alpha !== ENTALPHA_ONE);

  // opaque and never blended: nothing to do (the common case)
  if (blended === false && cache.entalphaApplied === false) return;

  const current = mesh.material;
  if (current == null) return;
  const base = _baseByClone.get(current);

  if (blended) {
    const from = base !== undefined ? base : current;
    const want = _alphaClone(from, alpha, true, additive);
    _syncClone(want, from);
    if (current !== want) mesh.material = want;
  } else if (base !== undefined) {
    mesh.material = base;
  }

  cache.entalphaApplied = blended;
}

// True for a transparent clone made here (scene_passes.ts rDrawViewModel uses
// it as is instead of cloning it again for the depth range hack).
export function rEntAlphaIsClone(material: THREE.Material): boolean {
  return _baseByClone.has(material);
}
