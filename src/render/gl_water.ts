// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c; QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c; QuakeSpasm Quake/r_world.c; Ironwail Quake/r_brush.c
// The turbulent branches of R_RenderBrushPoly, R_DrawWaterSurfaces and
// R_DrawBrushModel, and EmitWaterPolys.
// Liquid alpha: QuakeSpasm Quake/gl_rmisc.c (GL_WaterAlphaForTextureType,
// R_SetWateralpha_f), Ironwail Quake/gl_rmisc.c R_ParseWorldspawn
// Lit water and brush liquids: QuakeSpasm Quake/r_world.c
// R_DrawTextureChains_Water, Ironwail Quake/r_brush.c R_DrawBrushModels_Water
//
// Split out of gl_rsurf.ts: liquid materials, the world's water batches
// (R_BuildWaterBatches, R_UpdateWaterBatches, R_ClearWaterBatches) and brush
// entities' liquids (R_BuildBrushLiquids, R_UpdateBrushLiquids).

import * as THREE from "three";
import {
  type BrushLiquid,
  GL_RegisterCullMaterial,
  r_wateralpha,
  type RenderEntity,
  VERTEXSIZE,
} from "./glquake.ts";
import { R_MergeBatchDraws } from "./gl_world_batch.ts";
import { GL_CreateTurbMaterial, GL_SetTurbTime } from "./gl_materials.ts";
import {
  ENTALPHA_DECODE,
  ENTALPHA_DEFAULT,
} from "../core/common/engine_defs.ts";
import {
  glpoly_t,
  type mleaf_t,
  type model_t,
  type msurface_t,
  r_lavaalpha,
  r_slimealpha,
  r_telealpha,
  SURF_DRAWLAVA,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
  type texture_t,
} from "../core/model/mod_types.ts";
import { ComParser } from "../core/common/common.ts";
import { r_state } from "./r_state.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import {
  r_clock,
  R_TextureAnimationFrame,
  R_WaterWarpTime,
} from "./gl_surf_anim.ts";
import { R_FillLightStyles, R_LightStylesAttribute } from "./gl_surf_polys.ts";
import {
  _leafNumbers,
  _turbSkySurfaces,
  _waterMeshesInScene,
  _waterMeshesThisFrame,
  type BatchTexture,
  instanceVisInfo,
  R_BatchTextureId,
  R_NumberLeaves,
  R_SetStatic,
  R_SurfaceOrder,
  type RenderSurface,
  worldBatchedMeshes,
} from "./gl_surf_state.ts";
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  lightmap_gpu_used,
  MAX_SANITY_LIGHTMAPS,
  R_BlockLightmap,
  R_UpdateSurfaceLightmap,
} from "./gl_lightmap.ts";

/**
 * r_litwater (QuakeSpasm/Ironwail gl_rmain.c, registered in gl_rmisc.ts): when
 * the map has lit water (model_t haslitwater), its lightmapped liquid faces
 * are drawn with their lightmaps, as Ironwail's WORLDSHADER_WATER does: the
 * texture coordinates warp, the lightmap's don't. With 0, or on a map whose
 * liquids are all TEX_SPECIAL, they are drawn fullbright as before.
 */
export const r_litwater = { name: "r_litwater", string: "1", value: 1 };

/**
 * A liquid face with a lightmap: SURF_DRAWTURB without SURF_DRAWTILED
 * (mod_brush.ts Mod_LoadFaces, from QuakeSpasm/Ironwail)
 */
export function R_IsLitTurb(s: msurface_t): boolean {
  return (s.flags & (SURF_DRAWTURB | SURF_DRAWTILED)) === SURF_DRAWTURB;
}

/** QuakeSpasm/Ironwail R_DrawBrushModels_Water's choice of program */
export function R_LitWaterActive(): boolean {
  const cl = r_bound.r_world;
  return cl !== null && cl.worldmodel != null &&
    cl.worldmodel.haslitwater === true && r_litwater.value !== 0;
}

/** One surface of a world water batch group (R_CollectWaterBatchGroups). */
interface WaterSurfaceData {
  leaves: mleaf_t[];
  surf: msurface_t;
  /** as WorldSurfaceData.order */
  order: number;
}

/**
 * The world's liquid surfaces sharing a texture and, for a lit group, a
 * lightmap block (lmNum; -1 for an unlit group).
 */
interface WaterBatchGroup {
  texture: texture_t;
  lmNum: number;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WaterSurfaceData[];
}

/** One world water batch: its mesh and what R_UpdateWaterBatches picks from. */
interface WaterBatch {
  mesh: THREE.BatchedMesh;
  texture: texture_t;
  /** the lightmap block of a lit group, -1 for an unlit one */
  lmNum: number;
  /** a surface of the group: its flags pick the liquid's alpha cvar */
  surf: msurface_t;
}

// The world's water batches (R_BuildWaterBatches), one BatchedMesh per
// (texture, lit lightmap block). They live in a group of their own, not
// worldGroup's children, which build_bench hashes; each is also in
// worldBatchedMeshes and instanceVisInfo, so the PVS pass shows them.
let waterGroup: THREE.Group | null = null;
const _waterBatches: WaterBatch[] = [];

// Water/sky material caches: texture -> material (avoid per-frame material creation)
const _waterMaterialCache = new Map<number, MeshBasicNodeMaterial>();
// Lit water materials, keyed by texture, lightmap block and opacity bucket
const _litWaterMaterialCache = new Map<number, MeshBasicNodeMaterial>();
// brush entities' liquids (_getBrushWaterMaterial)
const _brushWaterMaterialCache = new Map<number, MeshBasicNodeMaterial>();

// Liquid alpha
//
// Deliberate deviation, from QuakeSpasm (gl_rmisc.c, by ericw): lava, slime
// and teleporters can have their own alpha (r_lavaalpha, r_slimealpha,
// r_telealpha; 0 falls back to r_wateralpha), and a map's worldspawn can set
// _wateralpha, _lavaalpha, _slimealpha and _telealpha. GLQuake applies
// r_wateralpha to every liquid, which the defaults keep.
//
// QS reparses the worldspawn in R_NewMap and its cvar callbacks override the
// map's values when a cvar is set. This port's cvars have no callbacks and
// R_NewMap is in gl_rmisc.ts, so the values are parsed lazily after
// GL_BuildLightmaps (which R_NewMap calls) and a cvar is applied once its value
// changes.
//
// Ironwail (gl_rmisc.c R_ParseWorldspawn at 3fa96fe) also keeps a liquid
// opaque at map load, whatever the cvars say, when the map's vis can't see
// through it (contentstransparent, from Mod_CheckWaterVis), so the void behind
// it doesn't show. The worldspawn keys apply whatever the vis: the mapper
// asked for them. Setting a cvar during the map still applies it to every
// liquid (Ironwail's callbacks only warn), until the next map load. QS gates
// neither; GLQuake has neither the keys nor the gate.
let map_wateralpha = 1;
let map_lavaalpha = 0;
let map_slimealpha = 0;
let map_telealpha = 0;
let map_fallbackalpha = 1;
let _liquidAlphaWorld: model_t | null = null; // the worldmodel the map_*alpha values are for
// the cvar values last applied, standing in for QS's cvar callbacks
let _seenWaterAlpha = 1;
let _seenLavaAlpha = 0;
let _seenSlimeAlpha = 0;
let _seenTeleAlpha = 0;

// R_ParseWorldspawn (Ironwail gl_rmisc.c)
function R_ParseWorldspawn(worldmodel: model_t | null): void {
  // Ironwail always has a worldmodel here; without one there is no vis to
  // gate on, so the cvars apply as they are.
  const vised = worldmodel !== null ?
    worldmodel.contentstransparent :
    (SURF_DRAWWATER | SURF_DRAWLAVA | SURF_DRAWSLIME | SURF_DRAWTELE);

  map_fallbackalpha = r_wateralpha.value;
  map_wateralpha = (vised & SURF_DRAWWATER) !== 0 ? r_wateralpha.value : 1;
  map_lavaalpha = (vised & SURF_DRAWLAVA) !== 0 ? r_lavaalpha.value : 1;
  map_telealpha = (vised & SURF_DRAWTELE) !== 0 ? r_telealpha.value : 1;
  map_slimealpha = (vised & SURF_DRAWSLIME) !== 0 ? r_slimealpha.value : 1;

  if (
    worldmodel === null || worldmodel.entities === null ||
    worldmodel.entities === undefined
  ) {
    return;
  }

  const parser = new ComParser(worldmodel.entities);
  if (parser.next() === false) {
    return; // error
  }
  const openBrace = parser.token;
  if (openBrace !== "{") {
    return; // error
  }

  while (true) {
    if (parser.next() === false) {
      return; // error
    }
    const keyToken = parser.token;
    if (keyToken === "}") {
      break; // end of worldspawn
    }
    const key = (keyToken.charAt(0) === "_" ? keyToken.substring(1) : keyToken)
      .replace(/ +$/, "");
    if (parser.next() === false) {
      return; // error
    }
    let value = parseFloat(parser.token);
    if (Number.isNaN(value)) {
      value = 0; // atof
    }

    // whatever the vis (see above)
    if (key === "wateralpha") {
      map_wateralpha = value;
    } else if (key === "lavaalpha") {
      map_lavaalpha = value;
    } else if (key === "telealpha") {
      map_telealpha = value;
    } else if (key === "slimealpha") {
      map_slimealpha = value;
    }
  }
}

function R_UpdateLiquidAlpha(): void {
  const worldmodel = r_bound.r_world !== null ?
    r_bound.r_world.worldmodel :
    null;
  if (worldmodel !== _liquidAlphaWorld) {
    _liquidAlphaWorld = worldmodel;
    R_ParseWorldspawn(worldmodel);
    _seenWaterAlpha = r_wateralpha.value;
    _seenLavaAlpha = r_lavaalpha.value;
    _seenSlimeAlpha = r_slimealpha.value;
    _seenTeleAlpha = r_telealpha.value;
  }

  // R_SetWateralpha_f and its siblings
  if (r_wateralpha.value !== _seenWaterAlpha) {
    _seenWaterAlpha = r_wateralpha.value;
    map_wateralpha = _seenWaterAlpha;
    map_fallbackalpha = _seenWaterAlpha;
  }

  if (r_lavaalpha.value !== _seenLavaAlpha) {
    _seenLavaAlpha = r_lavaalpha.value;
    map_lavaalpha = _seenLavaAlpha;
  }

  if (r_slimealpha.value !== _seenSlimeAlpha) {
    _seenSlimeAlpha = r_slimealpha.value;
    map_slimealpha = _seenSlimeAlpha;
  }

  if (r_telealpha.value !== _seenTeleAlpha) {
    _seenTeleAlpha = r_telealpha.value;
    map_telealpha = _seenTeleAlpha;
  }
}

// GL_WaterAlphaForSurface (QS gl_rmisc.c GL_WaterAlphaForTextureType)
export function GL_WaterAlphaForSurface(fa: msurface_t): number {
  R_UpdateLiquidAlpha();
  if (fa.flags & SURF_DRAWLAVA) {
    return map_lavaalpha > 0 ? map_lavaalpha : map_fallbackalpha;
  } else if (fa.flags & SURF_DRAWTELE) {
    return map_telealpha > 0 ? map_telealpha : map_fallbackalpha;
  } else if (fa.flags & SURF_DRAWSLIME) {
    return map_slimealpha > 0 ? map_slimealpha : map_fallbackalpha;
  } else {
    return map_wateralpha;
  }
}

// Whether any liquid is translucent (R_DrawWaterSurfaces' early out)
export function R_AnyLiquidTranslucent(): boolean {
  R_UpdateLiquidAlpha();
  return map_wateralpha !== 1 ||
    (map_lavaalpha > 0 ? map_lavaalpha : map_fallbackalpha) !== 1 ||
    (map_telealpha > 0 ? map_telealpha : map_fallbackalpha) !== 1 ||
    (map_slimealpha > 0 ? map_slimealpha : map_fallbackalpha) !== 1;
}

/**
 * Returns a cached material for the world's water/turb surfaces. Keyed by
 * texture object, opacity bucket and side: batched water (batched) is
 * FrontSide, a surface drawn on its own (R_DrawTurbSurface) DoubleSide.
 */
export function _getWaterMaterial(
  t: texture_t | null,
  opacity: number,
  batched = false,
): MeshBasicNodeMaterial {
  // Use texture + opacity bucket as key
  const opKey = opacity < 1.0 ? 0 : 1;
  const key = (t && t.gl_texture) ? t.gl_texture : null;
  const cacheKey = ((key ? key.id * 2 + opKey : opKey) * 2) +
    (batched ? 1 : 0);

  let material = _waterMaterialCache.get(cacheKey);
  if (!material) {
    material = GL_CreateTurbMaterial({
      diffuseMap: key,
      transparent: opKey === 0,
      opacity,
      side: batched ? THREE.FrontSide : THREE.DoubleSide,
    });
    _waterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== opacity) material.opacity = opacity;

  return material;
}

/**
 * Returns a cached material for a lit water surface (r_litwater): the turb
 * texture times its lightmap block (TSL NodeMaterial). Liquids have no
 * fullbright layer (Ironwail loads them without one), so lit *lava is
 * darkened by its lightmap too.
 */
function _getLitWaterMaterial(
  t: texture_t | null,
  lightmapnum: number,
  opacity: number,
  batched = false,
): MeshBasicNodeMaterial {
  const opKey = opacity < 1.0 ? 0 : 1;
  const tex = (t && t.gl_texture) ? t.gl_texture : null;
  const cacheKey = (((tex !== null ? tex.id + 1 : 0) * MAX_SANITY_LIGHTMAPS +
            lightmapnum) * 2 + opKey) * 2 + (batched ? 1 : 0);

  let material = _litWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    const lightmap = R_BlockLightmap(lightmapnum);
    lightmap_gpu_used[lightmapnum] = 1;
    material = GL_CreateTurbMaterial({
      diffuseMap: tex,
      lightmap,
      transparent: opKey === 0,
      opacity,
      side: batched ? THREE.FrontSide : THREE.DoubleSide,
    });
    _litWaterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== opacity) material.opacity = opacity;

  return material;
}

/**
 * Returns a cached material for a brush entity's liquid, lit while lmNum >= 0.
 * Keyed by texture, lightmap block and alpha byte, not shared with the world's:
 * an entity's own alpha must not change another's. Back faces are culled
 * (gl_cull), and a blended one doesn't write depth (QuakeSpasm
 * R_BeginTransparentDrawing, Ironwail GLS_NO_ZWRITE).
 */
function _getBrushWaterMaterial(
  t: texture_t | null,
  lmNum: number,
  alpha: number,
): MeshBasicNodeMaterial {
  const tex = (t !== null && t.gl_texture) ? t.gl_texture : null;
  const alphaKey = alpha < 1 ? Math.max(0, Math.floor(alpha * 255)) : 255;
  const cacheKey = (((tex !== null ? tex.id + 1 : 0) *
      (MAX_SANITY_LIGHTMAPS + 1) + lmNum + 1) * 256) + alphaKey;

  let material = _brushWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    if (lmNum >= 0) lightmap_gpu_used[lmNum] = 1;
    material = GL_RegisterCullMaterial(GL_CreateTurbMaterial({
      diffuseMap: tex,
      lightmap: lmNum >= 0 ? R_BlockLightmap(lmNum) : null,
      transparent: alpha < 1,
      opacity: alpha,
    }));
    material.depthWrite = alpha >= 1;
    _brushWaterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== alpha) material.opacity = alpha;

  return material;
}

/**
 * Draws a turb surface into renderGroup: lit, with its lightmap kept up to
 * date as R_RenderDynamicLightmaps does for the world, while R_IsLitTurb and
 * R_LitWaterActive; else fullbright.
 */
export function R_DrawTurbSurface(
  s: RenderSurface,
  t: texture_t | null,
  renderGroup: THREE.Group,
): void {
  if (s._waterBatched === true) {
    // The world's liquid is drawn by its water batch (R_UpdateWaterBatches);
    // all that is left of the surface's turn is its lightmap.
    if (R_IsLitTurb(s) && R_LitWaterActive()) {
      R_UpdateSurfaceLightmap(s);
    }
    return;
  }

  const geometry = EmitWaterPolysQuake(s, r_clock[0]);
  if (geometry === null) {
    return;
  }

  const alpha = GL_WaterAlphaForSurface(s);
  let material;
  if (R_IsLitTurb(s) && R_LitWaterActive()) {
    R_UpdateSurfaceLightmap(s);
    material = _getLitWaterMaterial(t, s.lightmaptexturenum, alpha);
  } else {
    material = _getWaterMaterial(t, alpha);
  }
  _getWaterMesh(s, geometry, material, renderGroup);
}

/**
 * Returns a cached Mesh for a water/turb surface. Cached on the surface object.
 */
function _getWaterMesh(
  s: RenderSurface,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  renderGroup: THREE.Group,
): THREE.Mesh {
  let mesh = s._waterMesh;
  if (!mesh) {
    mesh = R_SetStatic(new THREE.Mesh(geometry, material));
    s._waterMesh = mesh;
  } else {
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    if (mesh.material !== material) mesh.material = material;
  }

  // Ensure mesh is in the correct parent group
  if (mesh.parent !== renderGroup) {
    if (mesh.parent) mesh.parent.remove(mesh);
    renderGroup.add(mesh);
  }

  _waterMeshesThisFrame.add(mesh);
  _waterMeshesInScene.add(mesh);

  return mesh;
}

// EmitWaterPolysQuake
//
// Builds water geometry with warped UVs in Quake coordinate space.
// Unlike gl_warp.ts version, keeps coordinates in Quake space to match
// the world geometry and camera setup.

function EmitWaterPolysQuake(
  fa: RenderSurface,
  time: number,
): THREE.BufferGeometry | null {
  // The turbulence runs in the vertex shader (R_PatchTurbVertexShader), so
  // the geometry is built once per surface and only the clock changes.
  GL_SetTurbTime(R_WaterWarpTime(time));

  let cached = fa._waterGeoCache;

  if (!cached) {
    // every BSP face has a texinfo (Mod_LoadFaces), as C's gl_warp.c assumes
    const info = fa.texinfo;
    if (info === null) return null;
    // First time: build positions, UVs, indices and cache them
    const posArr: number[] = [];
    const uvArr: number[] = [];
    const lmArr: number[] | null = R_IsLitTurb(fa) ? [] : null;
    const idxArr: number[] = [];
    let vertexCount = 0;

    for (let p = fa.polys; p; p = p.next) {
      const startVert = vertexCount;
      const numverts = p.numverts;

      for (let i = 0; i < numverts; i++) {
        let vx, vy, vz, os, ot;

        if (p.verts instanceof Float32Array) {
          const vi = i * VERTEXSIZE;
          vx = p.verts[vi + 0];
          vy = p.verts[vi + 1];
          vz = p.verts[vi + 2];
          os = p.verts[vi + 3];
          ot = p.verts[vi + 4];
        } else {
          const v = p.verts[i];
          vx = v[0];
          vy = v[1];
          vz = v[2];
          os = v[3];
          ot = v[4];
        }

        posArr.push(vx, vy, vz);
        uvArr.push(os, ot); // unwarped s/t; the shader adds the turbulence
        if (lmArr !== null) {
          // BuildSurfaceDisplayList's lightmap coordinates: os/ot are the
          // texture's s/t without the vecs[3] offset (gl_warp.ts
          // SubdividePolygon, as in C)
          // a DECOUPLED_LM face's coordinates come from the position
          const lm = fa.lmvecs;
          const step = 1 << fa.lmshift;
          const ls = lm == null ?
            os + info.vecs[0][3] :
            vx * lm[0][0] + vy * lm[0][1] + vz * lm[0][2] + lm[0][3];
          const lt = lm == null ?
            ot + info.vecs[1][3] :
            vx * lm[1][0] + vy * lm[1][1] + vz * lm[1][2] + lm[1][3];
          lmArr.push(
            (ls - fa.texturemins[0] + fa.light_s * step + step / 2) /
              (BLOCK_WIDTH * step),
            (lt - fa.texturemins[1] + fa.light_t * step + step / 2) /
              (BLOCK_HEIGHT * step),
          );
        }
        vertexCount++;
      }

      for (let i = 2; i < numverts; i++) {
        idxArr.push(startVert, startVert + i - 1, startVert + i);
      }
    }

    if (posArr.length === 0) {
      return null;
    }

    const positions = new Float32Array(posArr);
    const uvs = new Float32Array(uvArr);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    if (lmArr !== null) {
      geometry.setAttribute(
        "uv1",
        new THREE.BufferAttribute(new Float32Array(lmArr), 2),
      );
      const lmStyles = new Uint8Array(vertexCount * 4);
      R_FillLightStyles(fa, lmStyles, 0, vertexCount);
      geometry.setAttribute("lmStyles", R_LightStylesAttribute(lmStyles));
    }
    geometry.setIndex(idxArr);
    geometry.computeVertexNormals();

    cached = { geometry, vertexCount };
    fa._waterGeoCache = cached;
    _turbSkySurfaces.add(fa);
  }

  return cached.geometry;
}

// A brush entity's liquid faces
//
// id gl_rsurf.c R_DrawBrushModel draws them with the model's other faces
// (R_RenderBrushPoly to EmitWaterPolys); QuakeSpasm R_DrawTextureChains_Water
// and Ironwail R_DrawBrushModels_Water add lit water and the entity's alpha.
// Unlike a sky face they stay in the posed brush group, one mesh per (texture,
// lit lightmap block). The material's FrontSide stands in for id's per-face
// test of the viewer's side.

/** Merges the model's liquid faces into meshes added to the brush group. */
export function R_BuildBrushLiquids(
  clmodel: model_t,
  brushGroup: THREE.Group,
): BrushLiquid[] | null {
  const groups: { lmNum: number; surfaces: msurface_t[] }[] = [];
  for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
    const surf = clmodel.surfaces![clmodel.firstmodelsurface + i];
    if (surf == null || (surf.flags & SURF_DRAWTURB) === 0) continue;
    if (!surf.polys) continue;

    const info = surf.texinfo;
    if (info === null) continue;
    const texture = info.texture;
    const lmNum = R_IsLitTurb(surf) ? surf.lightmaptexturenum : -1;
    let group = groups.find((g) =>
      g.lmNum === lmNum && g.surfaces[0].texinfo?.texture === texture
    );
    if (group === undefined) {
      group = { lmNum, surfaces: [] };
      groups.push(group);
    }
    group.surfaces.push(surf);
  }

  if (groups.length === 0) return null;

  return groups.map(({ lmNum, surfaces }) => {
    const names = lmNum >= 0 ?
      ["position", "uv", "uv1", "lmStyles"] :
      ["position", "uv"];
    const data: number[][] = names.map(() => []);
    for (const surf of surfaces) {
      // a scratch geometry: copy it before the next surface
      const source = R_WaterSurfaceGeometry(surf, lmNum >= 0);
      names.forEach((name, i) => {
        for (const value of source.attributes[name].array) data[i].push(value);
      });
    }

    const geometry = new THREE.BufferGeometry();
    names.forEach((name, i) => {
      geometry.setAttribute(
        name,
        name === "lmStyles" ?
          R_LightStylesAttribute(new Uint8Array(data[i])) :
          new THREE.Float32BufferAttribute(
            data[i],
            name === "position" ? 3 : 2,
          ),
      );
    });

    // R_UpdateBrushLiquids picks the material before the mesh is drawn
    const mesh = R_SetStatic(
      new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry),
    );
    brushGroup.add(mesh);
    return { mesh, lmNum, surfaces };
  });
}

/**
 * Each draw of a brush entity: the turbulence clock, its lit liquids' lightmaps
 * and each liquid's material for its alpha and r_litwater. The entity's own
 * alpha replaces the liquid's (QuakeSpasm GL_WaterAlphaForEntitySurface).
 */
export function R_UpdateBrushLiquids(e: RenderEntity): void {
  const liquids = e._brushLiquids;
  if (liquids === null || liquids === undefined) return;

  GL_SetTurbTime(R_WaterWarpTime(r_clock[0]));
  const litActive = R_LitWaterActive();

  for (let i = 0; i < liquids.length; i++) {
    const liquid = liquids[i];
    const surfaces = liquid.surfaces;
    const lmNum = litActive ? liquid.lmNum : -1;
    if (lmNum >= 0) {
      for (let j = 0; j < surfaces.length; j++) {
        R_UpdateSurfaceLightmap(surfaces[j]);
      }
    }

    // a drawn surface has a texture (Mod_LoadTexinfo)
    const texture = surfaces[0].texinfo?.texture ?? null;
    if (texture === null) continue;
    const material = _getBrushWaterMaterial(
      R_TextureAnimationFrame(texture, e.frame),
      lmNum,
      e.alpha === ENTALPHA_DEFAULT ?
        GL_WaterAlphaForSurface(surfaces[0]) :
        ENTALPHA_DECODE(e.alpha),
    );
    if (liquid.mesh.material !== material) liquid.mesh.material = material;
  }
}

/**
 * First pass of R_BuildWaterBatches: group the world's turbulent surfaces
 * (SURF_DRAWTURB: water, slime, lava, teleporters) by texture and, for a lit
 * surface (R_IsLitTurb), lightmap block. The texture fixes the liquid, so
 * every surface of a group has the same alpha cvar.
 *
 * Deliberate deviation: GLQuake (gl_rsurf.c R_DrawWaterSurfaces, gl_warp.c
 * EmitWaterPolys) draws a liquid polygon by polygon as the BSP walk reaches
 * it. Here the static polygons are batched and the PVS shows them, as for the
 * world's other surfaces (R_CollectWorldBatchGroups); the batch's FrontSide
 * material stands in for the walk's per-surface test of the viewer's side.
 */
export function R_CollectWaterBatchGroups(
  worldmodel: model_t,
  surfaceToLeaves: Map<msurface_t, mleaf_t[]>,
): Map<number, WaterBatchGroup> {
  const groups = new Map<number, WaterBatchGroup>();
  R_NumberLeaves(worldmodel);

  const surfStart = worldmodel.firstmodelsurface || 0;
  const surfEnd = surfStart +
    (worldmodel.nummodelsurfaces || worldmodel.numsurfaces);

  for (let k = surfStart; k < surfEnd; k++) {
    const surf = worldmodel.surfaces![k]; // a loaded map has surfaces
    if (!surf) continue;
    if ((surf.flags & SURF_DRAWTURB) === 0) continue;
    if (!surf.polys) continue;
    if (!surf.texinfo || !surf.texinfo.texture) continue;

    const leaves = surfaceToLeaves.get(surf);
    if (!leaves || leaves.length === 0) continue;

    let tris = 0;
    for (let p: glpoly_t | null = surf.polys; p; p = p.next) {
      if (p.numverts >= 3) tris += p.numverts - 2;
    }
    if (tris === 0) continue;

    const t: BatchTexture = surf.texinfo.texture;
    const lmNum = R_IsLitTurb(surf) ? surf.lightmaptexturenum : -1;
    const key = R_BatchTextureId(t) * 2097152 +
      lmNum + 1;

    let group = groups.get(key);
    if (group === undefined) {
      group = {
        texture: t,
        lmNum: lmNum,
        totalVerts: 0,
        totalGeoms: 0,
        surfaceData: [],
      };
      groups.set(key, group);
    }

    group.totalVerts += tris * 3;
    group.totalGeoms++;
    group.surfaceData.push({
      leaves: leaves,
      surf: surf,
      order: R_SurfaceOrder(leaves, k),
    });
  }

  _leafNumbers.clear();
  // neighbours in a batch, so R_MergeBatchDraws can draw the shown ones at once
  for (const group of groups.values()) {
    group.surfaceData.sort((a, b) => a.order - b.order);
  }
  return groups;
}

// Scratch BufferGeometry per (triangle count, lit) for R_WaterSurfaceGeometry
const _waterScratchGeoms = new Map<number, THREE.BufferGeometry>();

/**
 * Fills and returns a scratch geometry holding a liquid surface's warp
 * polygons as DrawGLPoly's non-indexed triangle list (the winding the world
 * batches use): position, the unwarped s/t that the material's vertex shader
 * turbulates, and for a lit surface its lightmap coordinates (uv1, as
 * EmitWaterPolysQuake computes them). BatchedMesh.addGeometry copies it.
 */
export function R_WaterSurfaceGeometry(
  surf: msurface_t,
  lit: boolean,
): THREE.BufferGeometry {
  let tris = 0;
  for (let p: glpoly_t | null = surf.polys; p; p = p.next) {
    if (p.numverts >= 3) tris += p.numverts - 2;
  }

  const cacheKey = tris * 2 + (lit ? 1 : 0);
  let geometry = _waterScratchGeoms.get(cacheKey);
  if (geometry === undefined) {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(tris * 9), 3),
    );
    // Left at zero: no water material reads it, but Three.js's BatchedMesh
    // shader transforms the normal whether or not one does, and warns when
    // the geometry has none
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(tris * 9), 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(tris * 6), 2),
    );
    if (lit) {
      geometry.setAttribute(
        "uv1",
        new THREE.BufferAttribute(new Float32Array(tris * 6), 2),
      );
      geometry.setAttribute(
        "lmStyles",
        R_LightStylesAttribute(new Uint8Array(tris * 12)),
      );
    }
    _waterScratchGeoms.set(cacheKey, geometry);
  }

  const positions = geometry.attributes.position.array;
  const uvs = geometry.attributes.uv.array;
  const lmUvs = lit ? geometry.attributes.uv1.array : null;
  if (lit) {
    R_FillLightStyles(surf, geometry.attributes.lmStyles.array, 0, tris * 3);
  }
  const info = surf.texinfo; // R_CollectWaterBatchGroups checked it
  if (info === null) {
    throw new Error("R_WaterSurfaceGeometry: surface without a texinfo");
  }
  const step = 1 << surf.lmshift;
  const lm = surf.lmvecs; // a DECOUPLED_LM face's own, from the position
  const sOffset = info.vecs[0][3] - surf.texturemins[0] +
    surf.light_s * step + step / 2;
  const tOffset = info.vecs[1][3] - surf.texturemins[1] +
    surf.light_t * step + step / 2;

  let v = 0; // output vertex
  for (let p: glpoly_t | null = surf.polys; p; p = p.next) {
    const numverts = p.numverts;
    const flat = p.verts instanceof Float32Array;
    for (let i = 0; i < numverts - 2; i++) {
      // triangle fan: vertex 0, i+2, i+1 (R_FillPolyArrays' winding)
      for (let c = 0; c < 3; c++) {
        const vi = c === 0 ? 0 : (c === 1 ? i + 2 : i + 1);
        let vx, vy, vz, os, ot;
        if (flat) {
          const f = p.verts as Float32Array;
          const o = vi * VERTEXSIZE;
          vx = f[o];
          vy = f[o + 1];
          vz = f[o + 2];
          os = f[o + 3];
          ot = f[o + 4];
        } else {
          const a = (p.verts as Float32Array[])[vi];
          vx = a[0];
          vy = a[1];
          vz = a[2];
          os = a[3];
          ot = a[4];
        }
        positions[v * 3] = vx;
        positions[v * 3 + 1] = vy;
        positions[v * 3 + 2] = vz;
        uvs[v * 2] = os;
        uvs[v * 2 + 1] = ot;
        if (lmUvs !== null) {
          // os/ot are the texture's s/t without the vecs[3] offset (gl_warp.ts
          // SubdividePolygon, as in C)
          const ls = lm == null ?
            os + sOffset :
            vx * lm[0][0] + vy * lm[0][1] + vz * lm[0][2] + lm[0][3] +
            surf.light_s * step + step / 2;
          const lt = lm == null ?
            ot + tOffset :
            vx * lm[1][0] + vy * lm[1][1] + vz * lm[1][2] + lm[1][3] +
            surf.light_t * step + step / 2;
          lmUvs[v * 2] = ls / (BLOCK_WIDTH * step);
          lmUvs[v * 2 + 1] = lt / (BLOCK_HEIGHT * step);
        }
        v++;
      }
    }
  }

  return geometry;
}

/**
 * R_BuildWorldMeshes' second pass for the liquids: one BatchedMesh per
 * R_CollectWaterBatchGroups group, in waterGroup, with an instance per
 * surface shown by the PVS (instanceVisInfo, worldBatchedMeshes) like the
 * world's batches. A brush entity's liquid is in its brush group
 * (R_BuildBrushLiquids).
 */
export function R_BuildWaterBatches(
  worldmodel: model_t,
  surfaceToLeaves: Map<msurface_t, mleaf_t[]>,
): void {
  if (waterGroup === null) {
    waterGroup = R_SetStatic(new THREE.Group());
    waterGroup.name = "quake_water";
  }
  if (waterGroup.parent === null && r_state.scene) {
    r_state.scene.add(waterGroup);
  }

  const identityMatrix = new THREE.Matrix4();
  const groups = R_CollectWaterBatchGroups(worldmodel, surfaceToLeaves);
  for (const group of groups.values()) {
    const lit = group.lmNum >= 0;
    const material = R_WaterBatchMaterial(group.texture, group.lmNum, 1);
    const mesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );
    // static, no per-instance sort or frustum test (R_InitWorldBatch): the
    // PVS picks the surfaces. The warp moves texels, not vertices, so the
    // batch's bounds stay right.
    R_SetStatic(mesh);
    mesh.name = `water_${group.texture.name || ""}` +
      (lit ? `_lm${group.lmNum}` : "");
    mesh.sortObjects = false;
    mesh.perObjectFrustumCulled = false;
    // an opaque batch; a translucent one is sorted and takes Three.js's draws
    R_MergeBatchDraws(mesh);

    for (const data of group.surfaceData) {
      const geoId = mesh.addGeometry(R_WaterSurfaceGeometry(data.surf, lit));
      const instanceId = mesh.addInstance(geoId);
      mesh.setMatrixAt(instanceId, identityMatrix);
      instanceVisInfo.push({
        batch: mesh,
        batchIndex: worldBatchedMeshes.length,
        instanceId: instanceId,
        leaves: data.leaves,
      });
      (data.surf as RenderSurface)._waterBatched = true;
    }

    waterGroup.add(mesh);
    worldBatchedMeshes.push(mesh);
    _waterBatches.push({
      mesh: mesh,
      texture: group.texture,
      lmNum: group.lmNum,
      surf: group.surfaceData[0].surf,
    });
  }
}

/** Tests only: the world's water batches, in build order. */
export function R_WaterBatchMeshes(): THREE.BatchedMesh[] {
  return _waterBatches.map((batch) => batch.mesh);
}

/** The FrontSide material for a world water batch: lit (lmNum >= 0) or not. */
function R_WaterBatchMaterial(
  t: texture_t,
  lmNum: number,
  alpha: number,
): MeshBasicNodeMaterial {
  if (lmNum >= 0 && R_LitWaterActive()) {
    return _getLitWaterMaterial(t, lmNum, alpha, true);
  }
  return _getWaterMaterial(t, alpha, true);
}

/**
 * Each frame, after the PVS pass: sets the turbulence clock and gives every
 * shown water batch the material for its liquid's current alpha cvar
 * (GL_WaterAlphaForSurface) and for r_litwater. The materials come from the
 * caches, so nothing is created per frame.
 */
export function R_UpdateWaterBatches(): void {
  if (_waterBatches.length === 0) return;

  if (waterGroup !== null && waterGroup.parent === null && r_state.scene) {
    r_state.scene.add(waterGroup);
  }

  GL_SetTurbTime(R_WaterWarpTime(r_clock[0]));
  for (let i = 0; i < _waterBatches.length; i++) {
    const batch = _waterBatches[i];
    if (!batch.mesh.visible) continue;
    const material = R_WaterBatchMaterial(
      batch.texture,
      batch.lmNum,
      GL_WaterAlphaForSurface(batch.surf),
    );
    if (batch.mesh.material !== material) batch.mesh.material = material;
    // A translucent batch draws its instances back to front, as the old
    // per-surface meshes were sorted: the layers write depth, so a near face
    // drawn first would hide the far one. An opaque batch skips the sort.
    batch.mesh.sortObjects = material.transparent;
  }
}

/** Whether mesh is one of the world's water batches. */
export function R_IsWaterBatch(mesh: THREE.BatchedMesh): boolean {
  return mesh.parent === waterGroup && waterGroup !== null;
}

/** Forgets the world's water batches (R_DisposeWorldBatches disposes them). */
export function R_ClearWaterBatches(): void {
  _waterBatches.length = 0;
}

/** GL_BuildLightmaps: a new map reparses its worldspawn (QS R_NewMap). */
export function R_ResetLiquidAlpha(): void {
  _liquidAlphaWorld = null;
}

/** GL_BuildLightmaps: disposes the cached liquid materials. */
export function R_DisposeWaterMaterials(): void {
  for (const mat of _waterMaterialCache.values()) mat.dispose();
  _waterMaterialCache.clear();
  for (const mat of _litWaterMaterialCache.values()) mat.dispose();
  _litWaterMaterialCache.clear();
  for (const mat of _brushWaterMaterialCache.values()) mat.dispose();
  _brushWaterMaterialCache.clear();
}
