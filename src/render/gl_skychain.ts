// Origin: WinQuake/gl_warp.c
// Sky drawing: EmitSkyPolys, EmitBothSkyLayers and
// R_DrawSkyChain (the skychain R_RecursiveWorldNode in gl_rsurf.c builds)
//
// Split out of gl_rsurf.ts: the sky layer and skybox materials, the sky
// geometry and meshes, and their disposal (R_DisposeSkyMaterials).

import * as THREE from "three";
import { Sky_GetSkyBox } from "./gl_sky.ts";
import {
  GL_CreateSkyBoxMaterial,
  GL_CreateSkyMaterial,
  GL_SetAlphaSkySpeed,
  GL_SetSkyBoxCubemap,
  GL_SetSkyOrigin,
  GL_SetSolidSkySpeed,
  type SkyBoxNodeMaterial,
} from "./gl_materials.ts";
import { r_origin } from "../core/draw/render.ts";
import { type SkySurface } from "./glquake.ts";
import { VERTEXSIZE } from "../core/model/mod_types.ts";
import { model_state } from "../core/model/model_state.ts";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { R_WarpTime } from "./gl_surf_anim.ts";
import {
  _turbSkySurfaces,
  _waterMeshesInScene,
  _waterMeshesThisFrame,
  R_SetStatic,
  worldGroup,
} from "./gl_surf_state.ts";

let skyBoxMaterial: SkyBoxNodeMaterial | null = null;

export function R_SkyBoxMaterial(
  cubemap: THREE.CubeTexture,
): SkyBoxNodeMaterial {
  if (skyBoxMaterial === null) {
    skyBoxMaterial = GL_CreateSkyBoxMaterial(cubemap);
  } else {
    GL_SetSkyBoxCubemap(skyBoxMaterial, cubemap);
  }

  return skyBoxMaterial;
}

// EmitSkyPolysQuake
//
// Builds sky geometry in Quake coordinate space.
// layer: 0 = solid layer, 1 = alpha layer

function EmitSkyPolysQuake(
  fa: SkySurface,
  layer: number,
): THREE.BufferGeometry | null {
  // The UVs are computed in the vertex shader (R_PatchSkyVertexShader) from
  // r_origin and speedscale, so the geometry is static and built once.

  // We use two caches per surface: _skyGeoCache (solid layer) and _skyGeoCache2 (alpha layer)
  const cacheKey = layer === 1 ? "_skyGeoCache2" : "_skyGeoCache";
  let cached = fa[cacheKey];

  if (!cached) {
    // First time: build positions and indices
    const posArr: number[] = [];
    const idxArr: number[] = [];
    let vertexCount = 0;

    for (let p = fa.polys; p; p = p.next) {
      const startVert = vertexCount;
      const numverts = p.numverts;

      for (let i = 0; i < numverts; i++) {
        let vx, vy, vz;

        if (p.verts instanceof Float32Array) {
          const vi = i * VERTEXSIZE;
          vx = p.verts[vi + 0];
          vy = p.verts[vi + 1];
          vz = p.verts[vi + 2];
        } else {
          const v = p.verts[i];
          vx = v[0];
          vy = v[1];
          vz = v[2];
        }

        posArr.push(vx, vy, vz);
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
    const uvs = new Float32Array(vertexCount * 2); // unused: the shader sets vMapUv

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(idxArr);

    cached = { geometry, vertexCount };
    fa[cacheKey] = cached;
    _turbSkySurfaces.add(fa);
  }

  return cached.geometry;
}

// R_DrawSkyChain

export let solidSkyMaterial: MeshBasicNodeMaterial | null = null;
export let alphaSkyMaterial: MeshBasicNodeMaterial | null = null;

/**
 * Split out of R_DrawSkyChain (web-only) so R_WarmupMeshes can build the sky
 * materials before the first frame. The code is unchanged.
 */
export function R_EnsureSkyMaterials(): void {
  // Create or update sky materials from the sky textures (TSL NodeMaterials)
  if (model_state.solidskytexture && !solidSkyMaterial) {
    solidSkyMaterial = GL_CreateSkyMaterial({
      map: model_state.solidskytexture,
      layer: "solid",
    });
  }

  if (model_state.alphaskytexture && !alphaSkyMaterial) {
    alphaSkyMaterial = GL_CreateSkyMaterial({
      map: model_state.alphaskytexture,
      layer: "alpha",
    });
  }

  // Fallback if sky textures not loaded
  if (!solidSkyMaterial) {
    solidSkyMaterial = GL_CreateSkyMaterial({
      map: null,
      layer: "solid",
      fallbackColor: 0x3366aa,
    });
  }
}

// Skyrooms (Quakespasm-Spiked): while one is drawn behind the sky, the view's
// sky surfaces only write depth, from this scene, which gl_rmain.ts draws
// before the world (the renderer does not sort by renderOrder).
let _skyMaskScene: THREE.Scene | null = null;
let _skyMaskMaterial: MeshBasicNodeMaterial | null = null;
let _skyMasking = false;
let _skySeen = false;

/** Whether a sky surface was drawn since the last call. */
export function R_TakeSkySeen(): boolean {
  const seen = _skySeen;
  _skySeen = false;
  return seen;
}

/** Starts or stops masking the sky; returns the scene holding the mask. */
export function R_SetSkyMask(on: boolean): THREE.Scene {
  if (_skyMaskScene === null) {
    _skyMaskScene = new THREE.Scene();
  }
  if (_skyMaskMaterial === null) {
    // two-sided, as the sky materials
    _skyMaskMaterial = new MeshBasicNodeMaterial({
      side: THREE.DoubleSide,
      fog: false,
    });
    _skyMaskMaterial.colorWrite = false;
  }
  _skyMasking = on;
  return _skyMaskScene;
}

export function R_DrawSkyChain(s: SkySurface): void {
  if (!worldGroup) return;
  _skySeen = true;
  const parent = _skyMasking ? _skyMaskScene! : worldGroup;

  R_EnsureSkyMaterials();

  // Skybox (gl_sky.ts): drawn on the sky surfaces in place of both layers
  const sky = Sky_GetSkyBox();
  const solidMaterial = sky !== null ?
    R_SkyBoxMaterial(sky.cubemap) :
    solidSkyMaterial!; // R_EnsureSkyMaterials made it

  // Solid sky layer (background, speed = time*8)
  const time = R_WarpTime();
  let solidSpeed = time * 8;
  solidSpeed -= (solidSpeed | 0) & ~127;
  GL_SetSolidSkySpeed(solidSpeed);
  GL_SetSkyOrigin(r_origin[0], r_origin[1], r_origin[2]);

  for (let fa: SkySurface | null = s; fa; fa = fa.texturechain) {
    if (!fa.polys) continue;

    const geometry = EmitSkyPolysQuake(fa, 0);
    if (geometry) {
      // Cache sky mesh on surface, keyed by layer
      let mesh = fa._skyMesh;
      if (!mesh) {
        mesh = R_SetStatic(new THREE.Mesh(geometry, solidMaterial));
        fa._skyMesh = mesh;
      } else {
        if (mesh.geometry !== geometry) mesh.geometry = geometry;
        mesh.material = solidMaterial;
      }
      if (_skyMasking) mesh.material = _skyMaskMaterial!;

      if (mesh.parent !== parent) {
        if (mesh.parent) mesh.parent.remove(mesh);
        parent.add(mesh);
      }

      _waterMeshesThisFrame.add(mesh);
      _waterMeshesInScene.add(mesh);
    }
  }

  // Alpha sky layer (overlay, speed = time*16)
  if (alphaSkyMaterial && sky === null && !_skyMasking) {
    let alphaSpeed = time * 16;
    alphaSpeed -= (alphaSpeed | 0) & ~127;
    GL_SetAlphaSkySpeed(alphaSpeed);

    for (let fa: SkySurface | null = s; fa; fa = fa.texturechain) {
      if (!fa.polys) continue;

      const geometry = EmitSkyPolysQuake(fa, 1);
      if (geometry) {
        let mesh = fa._skyMesh2;
        if (!mesh) {
          mesh = R_SetStatic(new THREE.Mesh(geometry, alphaSkyMaterial));
          fa._skyMesh2 = mesh;
        } else {
          if (mesh.geometry !== geometry) mesh.geometry = geometry;
          mesh.material = alphaSkyMaterial;
        }

        if (mesh.parent !== parent) {
          if (mesh.parent) mesh.parent.remove(mesh);
          parent.add(mesh);
        }

        _waterMeshesThisFrame.add(mesh);
        _waterMeshesInScene.add(mesh);
      }
    }
  }
}

/** GL_BuildLightmaps: reset so the next map's sky textures are used. */
export function R_DisposeSkyMaterials(): void {
  if (solidSkyMaterial) {
    solidSkyMaterial.dispose();
    solidSkyMaterial = null;
  }
  if (alphaSkyMaterial) {
    alphaSkyMaterial.dispose();
    alphaSkyMaterial = null;
  }
}
