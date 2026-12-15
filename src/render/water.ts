// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c; QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c; QuakeSpasm Quake/r_world.c; Ironwail Quake/r_brush.c; Ironwail Quake/gl_rmain.c
// The turbulent branches of R_RenderBrushPoly, R_DrawWaterSurfaces and
// R_DrawBrushModel, and EmitWaterPolys.
// Liquid alpha: QuakeSpasm Quake/gl_rmisc.c (GL_WaterAlphaForTextureType,
// R_SetWateralpha_f), Ironwail Quake/gl_rmisc.c R_ParseWorldspawn
// Lit water and brush liquids: QuakeSpasm Quake/r_world.c
// R_DrawTextureChains_Water, Ironwail Quake/r_brush.c R_DrawBrushModels_Water
//
// Split out of world_surfaces.ts: liquid materials, the world's water batches
// (rBuildWaterBatches, rUpdateWaterBatches, rClearWaterBatches) and brush
// entities' liquids (rBuildBrushLiquids, rUpdateBrushLiquids).

import * as THREE from "three";
import {
  type BrushLiquid,
  glRegisterCullMaterial,
  r_wateralpha,
  type RenderEntity,
} from "./definitions.ts";
import { rMergeBatchDraws } from "./world_batch.ts";
import { glCreateTurbMaterial, glSetTurbTime } from "./materials.ts";
import { ENTALPHA_DEFAULT, entAlphaDecode } from "../sim/limits.ts";
import {
  GLPoly,
  type MLeaf,
  type Model,
  type MSurface,
  r_lavaalpha,
  r_slimealpha,
  r_telealpha,
  SURF_DRAWLAVA,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_DRAWWATER,
  type Texture,
  VERTEXSIZE,
} from "../sim/model/types.ts";
import { ComParser } from "../util/tokenize.ts";
import { rState } from "./render_state.ts";
import { rBound } from "./bound.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import {
  rClock,
  rTextureAnimationFrame,
  rWaterWarpTime,
} from "./surface_anim.ts";
import { rLightStylesAttribute } from "./surface_polys.ts";
import { rFillLightStyles } from "./frontend/world_desc.ts";
import {
  _leafNumbers,
  _turbSkySurfaces,
  _waterMeshesInScene,
  _waterMeshesThisFrame,
  type BatchTexture,
  instanceVisInfo,
  rBatchTextureId,
  type RenderSurface,
  rNumberLeaves,
  rSetStatic,
  rSurfaceOrder,
  worldBatchedMeshes,
} from "./surface_state.ts";
import { lightmapGpuUsed, rBlockLightmap } from "./lightmap.ts";
import {
  BLOCK_HEIGHT,
  BLOCK_WIDTH,
  MAX_SANITY_LIGHTMAPS,
  rUpdateSurfaceLightmap,
} from "./frontend/lightmap.ts";
import { rTexture } from "./texture_handles.ts";

/**
 * r_litwater (QuakeSpasm/Ironwail gl_rmain.c, registered in startup.ts): when
 * the map has lit water (Model haslitwater), its lightmapped liquid faces
 * are drawn with their lightmaps, as Ironwail's WORLDSHADER_WATER does: the
 * texture coordinates warp, the lightmap's don't. With 0, or on a map whose
 * liquids are all TEX_SPECIAL, they are drawn fullbright as before.
 */
export const r_litwater = { name: "r_litwater", string: "1", value: 1 };

/**
 * A liquid face with a lightmap: SURF_DRAWTURB without SURF_DRAWTILED
 * (bsp_geometry.ts loadFaces, from QuakeSpasm/Ironwail)
 */
export function rIsLitTurb(s: MSurface): boolean {
  return (s.flags & (SURF_DRAWTURB | SURF_DRAWTILED)) === SURF_DRAWTURB;
}

/** QuakeSpasm/Ironwail R_DrawBrushModels_Water's choice of program */
export function rLitWaterActive(): boolean {
  const cl = rBound.rWorld;
  return cl !== null && cl.worldmodel != null &&
    cl.worldmodel.haslitwater === true && r_litwater.value !== 0;
}

/** One surface of a world water batch group (rCollectWaterBatchGroups). */
interface WaterSurfaceData {
  leaves: MLeaf[];
  surf: MSurface;
  /** The surface's index in the world model. */
  surface: number;
  /** as WorldSurfaceData.order */
  order: number;
}

/**
 * The world's liquid surfaces sharing a texture and, for a lit group, a
 * lightmap block (lmNum; -1 for an unlit group).
 */
interface WaterBatchGroup {
  texture: Texture;
  lmNum: number;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WaterSurfaceData[];
}

/** One world water batch: its mesh and what rUpdateWaterBatches picks from. */
interface WaterBatch {
  mesh: THREE.BatchedMesh;
  texture: Texture;
  /** the lightmap block of a lit group, -1 for an unlit one */
  lmNum: number;
  /** a surface of the group: its flags pick the liquid's alpha cvar */
  surf: MSurface;
}

// The world's water batches (rBuildWaterBatches), one BatchedMesh per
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
// rNewMap is in startup.ts, so the values are parsed lazily after
// glBuildLightmaps (which rNewMap calls) and a cvar is applied once its value
// changes.
//
// Ironwail (gl_rmisc.c R_ParseWorldspawn at 3fa96fe) also keeps a liquid
// opaque at map load, whatever the cvars say, when the map's vis can't see
// through it (contentstransparent, from modCheckWaterVis), so the void behind
// it doesn't show. The worldspawn keys apply whatever the vis: the mapper
// asked for them. Setting a cvar during the map still applies it to every
// liquid (Ironwail's callbacks only warn), until the next map load. QS gates
// neither; GLQuake has neither the keys nor the gate.
/** @see Ironwail Quake/gl_rmain.c map_wateralpha */
let mapWaterAlpha = 1;
/** @see Ironwail Quake/gl_rmain.c map_lavaalpha */
let mapLavaAlpha = 0;
/** @see Ironwail Quake/gl_rmain.c map_slimealpha */
let mapSlimeAlpha = 0;
/** @see Ironwail Quake/gl_rmain.c map_telealpha */
let mapTeleAlpha = 0;
/** @see Ironwail Quake/gl_rmain.c map_fallbackalpha */
let mapFallbackAlpha = 1;
let _liquidAlphaWorld: Model | null = null; // the worldmodel the map_*alpha values are for
// the cvar values last applied, standing in for QS's cvar callbacks
let _seenWaterAlpha = 1;
let _seenLavaAlpha = 0;
let _seenSlimeAlpha = 0;
let _seenTeleAlpha = 0;

// R_ParseWorldspawn (Ironwail gl_rmisc.c)
/** @see QuakeSpasm Quake/gl_rmisc.c R_ParseWorldspawn */
function rParseWorldspawn(worldmodel: Model | null): void {
  // Ironwail always has a worldmodel here; without one there is no vis to
  // gate on, so the cvars apply as they are.
  const vised = worldmodel !== null ?
    worldmodel.contentstransparent :
    (SURF_DRAWWATER | SURF_DRAWLAVA | SURF_DRAWSLIME | SURF_DRAWTELE);

  mapFallbackAlpha = r_wateralpha.value;
  mapWaterAlpha = (vised & SURF_DRAWWATER) !== 0 ? r_wateralpha.value : 1;
  mapLavaAlpha = (vised & SURF_DRAWLAVA) !== 0 ? r_lavaalpha.value : 1;
  mapTeleAlpha = (vised & SURF_DRAWTELE) !== 0 ? r_telealpha.value : 1;
  mapSlimeAlpha = (vised & SURF_DRAWSLIME) !== 0 ? r_slimealpha.value : 1;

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
      mapWaterAlpha = value;
    } else if (key === "lavaalpha") {
      mapLavaAlpha = value;
    } else if (key === "telealpha") {
      mapTeleAlpha = value;
    } else if (key === "slimealpha") {
      mapSlimeAlpha = value;
    }
  }
}

function rUpdateLiquidAlpha(): void {
  const worldmodel = rBound.rWorld !== null ? rBound.rWorld.worldmodel : null;
  if (worldmodel !== _liquidAlphaWorld) {
    _liquidAlphaWorld = worldmodel;
    rParseWorldspawn(worldmodel);
    _seenWaterAlpha = r_wateralpha.value;
    _seenLavaAlpha = r_lavaalpha.value;
    _seenSlimeAlpha = r_slimealpha.value;
    _seenTeleAlpha = r_telealpha.value;
  }

  // R_SetWateralpha_f and its siblings
  if (r_wateralpha.value !== _seenWaterAlpha) {
    _seenWaterAlpha = r_wateralpha.value;
    mapWaterAlpha = _seenWaterAlpha;
    mapFallbackAlpha = _seenWaterAlpha;
  }

  if (r_lavaalpha.value !== _seenLavaAlpha) {
    _seenLavaAlpha = r_lavaalpha.value;
    mapLavaAlpha = _seenLavaAlpha;
  }

  if (r_slimealpha.value !== _seenSlimeAlpha) {
    _seenSlimeAlpha = r_slimealpha.value;
    mapSlimeAlpha = _seenSlimeAlpha;
  }

  if (r_telealpha.value !== _seenTeleAlpha) {
    _seenTeleAlpha = r_telealpha.value;
    mapTeleAlpha = _seenTeleAlpha;
  }
}

// GL_WaterAlphaForSurface (QS gl_rmisc.c GL_WaterAlphaForTextureType)
/** @see QuakeSpasm Quake/gl_rmisc.c GL_WaterAlphaForSurface */
export function glWaterAlphaForSurface(fa: MSurface): number {
  rUpdateLiquidAlpha();
  if (fa.flags & SURF_DRAWLAVA) {
    return mapLavaAlpha > 0 ? mapLavaAlpha : mapFallbackAlpha;
  } else if (fa.flags & SURF_DRAWTELE) {
    return mapTeleAlpha > 0 ? mapTeleAlpha : mapFallbackAlpha;
  } else if (fa.flags & SURF_DRAWSLIME) {
    return mapSlimeAlpha > 0 ? mapSlimeAlpha : mapFallbackAlpha;
  } else {
    return mapWaterAlpha;
  }
}

// Whether any liquid is translucent (rDrawWaterSurfaces' early out)
export function rAnyLiquidTranslucent(): boolean {
  rUpdateLiquidAlpha();
  return mapWaterAlpha !== 1 ||
    (mapLavaAlpha > 0 ? mapLavaAlpha : mapFallbackAlpha) !== 1 ||
    (mapTeleAlpha > 0 ? mapTeleAlpha : mapFallbackAlpha) !== 1 ||
    (mapSlimeAlpha > 0 ? mapSlimeAlpha : mapFallbackAlpha) !== 1;
}

/**
 * Returns a cached material for the world's water/turb surfaces. Keyed by
 * texture object, opacity bucket and side: batched water (batched) is
 * FrontSide, a surface drawn on its own (rDrawTurbSurface) DoubleSide.
 */
export function _getWaterMaterial(
  t: Texture | null,
  opacity: number,
  batched = false,
): MeshBasicNodeMaterial {
  // Use texture + opacity bucket as key
  const opKey = opacity < 1.0 ? 0 : 1;
  const key = t != null ? rTexture(t.glTexture) : null;
  const cacheKey = ((key ? key.id * 2 + opKey : opKey) * 2) +
    (batched ? 1 : 0);

  let material = _waterMaterialCache.get(cacheKey);
  if (!material) {
    material = glCreateTurbMaterial({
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
  t: Texture | null,
  lightmapnum: number,
  opacity: number,
  batched = false,
): MeshBasicNodeMaterial {
  const opKey = opacity < 1.0 ? 0 : 1;
  const tex = t != null ? rTexture(t.glTexture) : null;
  const cacheKey = (((tex !== null ? tex.id + 1 : 0) * MAX_SANITY_LIGHTMAPS +
            lightmapnum) * 2 + opKey) * 2 + (batched ? 1 : 0);

  let material = _litWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    const lightmap = rBlockLightmap(lightmapnum);
    lightmapGpuUsed[lightmapnum] = 1;
    material = glCreateTurbMaterial({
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
  t: Texture | null,
  lmNum: number,
  alpha: number,
): MeshBasicNodeMaterial {
  const tex = t !== null ? rTexture(t.glTexture) : null;
  const alphaKey = alpha < 1 ? Math.max(0, Math.floor(alpha * 255)) : 255;
  const cacheKey = (((tex !== null ? tex.id + 1 : 0) *
      (MAX_SANITY_LIGHTMAPS + 1) + lmNum + 1) * 256) + alphaKey;

  let material = _brushWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    if (lmNum >= 0) lightmapGpuUsed[lmNum] = 1;
    material = glRegisterCullMaterial(glCreateTurbMaterial({
      diffuseMap: tex,
      lightmap: lmNum >= 0 ? rBlockLightmap(lmNum) : null,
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
 * date as rRenderDynamicLightmaps does for the world, while rIsLitTurb and
 * rLitWaterActive; else fullbright.
 */
export function rDrawTurbSurface(
  s: RenderSurface,
  t: Texture | null,
  renderGroup: THREE.Group,
): void {
  if (s._waterBatched === true) {
    // The world's liquid is drawn by its water batch (rUpdateWaterBatches);
    // all that is left of the surface's turn is its lightmap.
    if (rIsLitTurb(s) && rLitWaterActive()) {
      rUpdateSurfaceLightmap(s, rBound.rFrame, rState.rFrameCount);
    }
    return;
  }

  const geometry = emitWaterPolysQuake(s, rClock[0]);
  if (geometry === null) {
    return;
  }

  const alpha = glWaterAlphaForSurface(s);
  let material;
  if (rIsLitTurb(s) && rLitWaterActive()) {
    rUpdateSurfaceLightmap(s, rBound.rFrame, rState.rFrameCount);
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
    mesh = rSetStatic(new THREE.Mesh(geometry, material));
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

// emitWaterPolysQuake
//
// Builds water geometry with warped UVs in Quake coordinate space.
// Unlike warp.ts version, keeps coordinates in Quake space to match
// the world geometry and camera setup.

function emitWaterPolysQuake(
  fa: RenderSurface,
  time: number,
): THREE.BufferGeometry | null {
  // The turbulence runs in the vertex shader (glCreateTurbMaterial), so
  // the geometry is built once per surface and only the clock changes.
  glSetTurbTime(rWaterWarpTime(time));

  let cached = fa._waterGeoCache;

  if (!cached) {
    // every BSP face has a texinfo (Mod_LoadFaces), as C's gl_warp.c assumes
    const info = fa.texinfo;
    if (info === null) return null;
    // First time: build positions, UVs, indices and cache them
    const posArr: number[] = [];
    const uvArr: number[] = [];
    const lmArr: number[] | null = rIsLitTurb(fa) ? [] : null;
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
          // buildSurfaceDisplayList's lightmap coordinates: os/ot are the
          // texture's s/t without the vecs[3] offset (warp.ts
          // subdividePolygon, as in C)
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
            (ls - fa.texturemins[0] + fa.lightS * step + step / 2) /
              (BLOCK_WIDTH * step),
            (lt - fa.texturemins[1] + fa.lightT * step + step / 2) /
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
      rFillLightStyles(fa, lmStyles, 0, vertexCount);
      geometry.setAttribute("lmStyles", rLightStylesAttribute(lmStyles));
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
export function rBuildBrushLiquids(
  clmodel: Model,
  brushGroup: THREE.Group,
): BrushLiquid[] | null {
  const groups: { lmNum: number; surfaces: MSurface[] }[] = [];
  for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
    const surf = clmodel.surfaces![clmodel.firstmodelsurface + i];
    if (surf == null || (surf.flags & SURF_DRAWTURB) === 0) continue;
    if (!surf.polys) continue;

    const info = surf.texinfo;
    if (info === null) continue;
    const texture = info.texture;
    const lmNum = rIsLitTurb(surf) ? surf.lightmaptexturenum : -1;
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
      const source = rWaterSurfaceGeometry(surf, lmNum >= 0);
      names.forEach((name, i) => {
        for (const value of source.attributes[name].array) data[i].push(value);
      });
    }

    const geometry = new THREE.BufferGeometry();
    names.forEach((name, i) => {
      geometry.setAttribute(
        name,
        name === "lmStyles" ?
          rLightStylesAttribute(new Uint8Array(data[i])) :
          new THREE.Float32BufferAttribute(
            data[i],
            name === "position" ? 3 : 2,
          ),
      );
    });

    // rUpdateBrushLiquids picks the material before the mesh is drawn
    const mesh = rSetStatic(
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
export function rUpdateBrushLiquids(
  e: RenderEntity,
  liquids: readonly BrushLiquid[] | null,
): void {
  if (liquids === null) return;

  glSetTurbTime(rWaterWarpTime(rClock[0]));
  const litActive = rLitWaterActive();

  for (let i = 0; i < liquids.length; i++) {
    const liquid = liquids[i];
    const surfaces = liquid.surfaces;
    const lmNum = litActive ? liquid.lmNum : -1;
    if (lmNum >= 0) {
      for (let j = 0; j < surfaces.length; j++) {
        rUpdateSurfaceLightmap(
          surfaces[j],
          rBound.rFrame,
          rState.rFrameCount,
        );
      }
    }

    // a drawn surface has a texture (loadTexinfo)
    const texture = surfaces[0].texinfo?.texture ?? null;
    if (texture === null) continue;
    const material = _getBrushWaterMaterial(
      rTextureAnimationFrame(texture, e.frame),
      lmNum,
      e.alpha === ENTALPHA_DEFAULT ?
        glWaterAlphaForSurface(surfaces[0]) :
        entAlphaDecode(e.alpha),
    );
    if (liquid.mesh.material !== material) liquid.mesh.material = material;
  }
}

/**
 * First pass of rBuildWaterBatches: group the world's turbulent surfaces
 * (SURF_DRAWTURB: water, slime, lava, teleporters) by texture and, for a lit
 * surface (rIsLitTurb), lightmap block. The texture fixes the liquid, so
 * every surface of a group has the same alpha cvar.
 *
 * Deliberate deviation: GLQuake (gl_rsurf.c R_DrawWaterSurfaces, gl_warp.c
 * EmitWaterPolys) draws a liquid polygon by polygon as the BSP walk reaches
 * it. Here the static polygons are batched and the PVS shows them, as for the
 * world's other surfaces (rCollectWorldBatchGroups); the batch's FrontSide
 * material stands in for the walk's per-surface test of the viewer's side.
 */
export function rCollectWaterBatchGroups(
  worldmodel: Model,
  surfaceToLeaves: Map<MSurface, MLeaf[]>,
): Map<number, WaterBatchGroup> {
  const groups = new Map<number, WaterBatchGroup>();
  rNumberLeaves(worldmodel);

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
    for (let p: GLPoly | null = surf.polys; p; p = p.next) {
      if (p.numverts >= 3) tris += p.numverts - 2;
    }
    if (tris === 0) continue;

    const t: BatchTexture = surf.texinfo.texture;
    const lmNum = rIsLitTurb(surf) ? surf.lightmaptexturenum : -1;
    const key = rBatchTextureId(t) * 2097152 +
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
      surface: k,
      order: rSurfaceOrder(leaves, k),
    });
  }

  _leafNumbers.clear();
  // neighbours in a batch, so rMergeBatchDraws can draw the shown ones at once
  for (const group of groups.values()) {
    group.surfaceData.sort((a, b) => a.order - b.order);
  }
  return groups;
}

// Scratch BufferGeometry per (triangle count, lit) for rWaterSurfaceGeometry
const _waterScratchGeoms = new Map<number, THREE.BufferGeometry>();

/**
 * Fills and returns a scratch geometry holding a liquid surface's warp
 * polygons as drawGLPoly's non-indexed triangle list (the winding the world
 * batches use): position, the unwarped s/t that the material's vertex shader
 * turbulates, and for a lit surface its lightmap coordinates (uv1, as
 * emitWaterPolysQuake computes them). BatchedMesh.addGeometry copies it.
 */
export function rWaterSurfaceGeometry(
  surf: MSurface,
  lit: boolean,
): THREE.BufferGeometry {
  let tris = 0;
  for (let p: GLPoly | null = surf.polys; p; p = p.next) {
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
        rLightStylesAttribute(new Uint8Array(tris * 12)),
      );
    }
    _waterScratchGeoms.set(cacheKey, geometry);
  }

  const positions = geometry.attributes.position.array;
  const uvs = geometry.attributes.uv.array;
  const lmUvs = lit ? geometry.attributes.uv1.array : null;
  if (lit) {
    rFillLightStyles(surf, geometry.attributes.lmStyles.array, 0, tris * 3);
  }
  const info = surf.texinfo; // rCollectWaterBatchGroups checked it
  if (info === null) {
    throw new Error("R_WaterSurfaceGeometry: surface without a texinfo");
  }
  const step = 1 << surf.lmshift;
  const lm = surf.lmvecs; // a DECOUPLED_LM face's own, from the position
  const sOffset = info.vecs[0][3] - surf.texturemins[0] +
    surf.lightS * step + step / 2;
  const tOffset = info.vecs[1][3] - surf.texturemins[1] +
    surf.lightT * step + step / 2;

  let v = 0; // output vertex
  for (let p: GLPoly | null = surf.polys; p; p = p.next) {
    const numverts = p.numverts;
    const flat = p.verts instanceof Float32Array;
    for (let i = 0; i < numverts - 2; i++) {
      // triangle fan: vertex 0, i+2, i+1 (rFillPolyArrays' winding)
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
          // os/ot are the texture's s/t without the vecs[3] offset (warp.ts
          // subdividePolygon, as in C)
          const ls = lm == null ?
            os + sOffset :
            vx * lm[0][0] + vy * lm[0][1] + vz * lm[0][2] + lm[0][3] +
            surf.lightS * step + step / 2;
          const lt = lm == null ?
            ot + tOffset :
            vx * lm[1][0] + vy * lm[1][1] + vz * lm[1][2] + lm[1][3] +
            surf.lightT * step + step / 2;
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
 * rBuildWorldMeshes' second pass for the liquids: one BatchedMesh per
 * rCollectWaterBatchGroups group, in waterGroup, with an instance per
 * surface shown by the PVS (instanceVisInfo, worldBatchedMeshes) like the
 * world's batches. A brush entity's liquid is in its brush group
 * (rBuildBrushLiquids).
 */
export function rBuildWaterBatches(
  worldmodel: Model,
  surfaceToLeaves: Map<MSurface, MLeaf[]>,
): void {
  if (waterGroup === null) {
    waterGroup = rSetStatic(new THREE.Group());
    waterGroup.name = "quake_water";
  }
  if (waterGroup.parent === null && rState.scene) {
    rState.scene.add(waterGroup);
  }

  const identityMatrix = new THREE.Matrix4();
  const groups = rCollectWaterBatchGroups(worldmodel, surfaceToLeaves);
  for (const group of groups.values()) {
    const lit = group.lmNum >= 0;
    const material = rWaterBatchMaterial(group.texture, group.lmNum, 1);
    const mesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );
    // static, no per-instance sort or frustum test (rInitWorldBatch): the
    // PVS picks the surfaces. The warp moves texels, not vertices, so the
    // batch's bounds stay right.
    rSetStatic(mesh);
    mesh.name = `water_${group.texture.name || ""}` +
      (lit ? `_lm${group.lmNum}` : "");
    mesh.sortObjects = false;
    mesh.perObjectFrustumCulled = false;
    // an opaque batch; a translucent one is sorted and takes Three.js's draws
    rMergeBatchDraws(mesh);

    for (const data of group.surfaceData) {
      const geoId = mesh.addGeometry(rWaterSurfaceGeometry(data.surf, lit));
      const instanceId = mesh.addInstance(geoId);
      mesh.setMatrixAt(instanceId, identityMatrix);
      instanceVisInfo.push({
        batch: mesh,
        batchIndex: worldBatchedMeshes.length,
        instanceId: instanceId,
        surface: data.surface,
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
export function rWaterBatchMeshes(): THREE.BatchedMesh[] {
  return _waterBatches.map((batch) => batch.mesh);
}

/** The FrontSide material for a world water batch: lit (lmNum >= 0) or not. */
function rWaterBatchMaterial(
  t: Texture,
  lmNum: number,
  alpha: number,
): MeshBasicNodeMaterial {
  if (lmNum >= 0 && rLitWaterActive()) {
    return _getLitWaterMaterial(t, lmNum, alpha, true);
  }
  return _getWaterMaterial(t, alpha, true);
}

/**
 * Each frame, after the PVS pass: sets the turbulence clock and gives every
 * shown water batch the material for its liquid's current alpha cvar
 * (glWaterAlphaForSurface) and for r_litwater. The materials come from the
 * caches, so nothing is created per frame.
 */
export function rUpdateWaterBatches(): void {
  if (_waterBatches.length === 0) return;

  if (waterGroup !== null && waterGroup.parent === null && rState.scene) {
    rState.scene.add(waterGroup);
  }

  glSetTurbTime(rWaterWarpTime(rClock[0]));
  for (let i = 0; i < _waterBatches.length; i++) {
    const batch = _waterBatches[i];
    if (!batch.mesh.visible) continue;
    const material = rWaterBatchMaterial(
      batch.texture,
      batch.lmNum,
      glWaterAlphaForSurface(batch.surf),
    );
    if (batch.mesh.material !== material) batch.mesh.material = material;
    // A translucent batch draws its instances back to front, as the old
    // per-surface meshes were sorted: the layers write depth, so a near face
    // drawn first would hide the far one. An opaque batch skips the sort.
    batch.mesh.sortObjects = material.transparent;
  }
}

/** Whether mesh is one of the world's water batches. */
export function rIsWaterBatch(mesh: THREE.BatchedMesh): boolean {
  return mesh.parent === waterGroup && waterGroup !== null;
}

/** Forgets the world's water batches (rDisposeWorldBatches disposes them). */
export function rClearWaterBatches(): void {
  _waterBatches.length = 0;
}

/** GL_BuildLightmaps: a new map reparses its worldspawn (QS R_NewMap). */
export function rResetLiquidAlpha(): void {
  _liquidAlphaWorld = null;
}

/** glBuildLightmaps: disposes the cached liquid materials. */
export function rDisposeWaterMaterials(): void {
  for (const mat of _waterMaterialCache.values()) mat.dispose();
  _waterMaterialCache.clear();
  for (const mat of _litWaterMaterialCache.values()) mat.dispose();
  _litWaterMaterialCache.clear();
  for (const mat of _brushWaterMaterialCache.values()) mat.dispose();
  _brushWaterMaterialCache.clear();
}
