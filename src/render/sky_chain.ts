// Origin: WinQuake/gl_warp.c
// Sky drawing: EmitSkyPolys, EmitBothSkyLayers and
// R_DrawSkyChain (the skychain R_RecursiveWorldNode in gl_rsurf.c builds)
//
// Split out of world_surfaces.ts: the sky layer and skybox materials, the sky
// geometry and meshes, and their disposal (rDisposeSkyMaterials).

import * as THREE from "three";
import { skyGetSkyBox } from "./sky.ts";
import {
  glCreateSkyBoxMaterial,
  glCreateSkyMaterial,
  glSetAlphaSkySpeed,
  glSetSkyBoxCubemap,
  glSetSkyOrigin,
  glSetSolidSkySpeed,
  type SkyBoxNodeMaterial,
} from "./materials.ts";
import { rOrigin } from "./frontend/refdef.ts";
import { type SkySurface } from "./definitions.ts";
import { VERTEXSIZE } from "../sim/model/types.ts";
import { modelState } from "../sim/model/model_state.ts";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { rWarpTime } from "./surface_anim.ts";
import {
  _turbSkySurfaces,
  _waterMeshesInScene,
  _waterMeshesThisFrame,
  rSetStatic,
  worldGroup,
} from "./surface_state.ts";
import { rTexture } from "./texture_handles.ts";

let skyBoxMaterial: SkyBoxNodeMaterial | null = null;

export function rSkyBoxMaterial(
  cubemap: THREE.CubeTexture,
): SkyBoxNodeMaterial {
  if (skyBoxMaterial === null) {
    skyBoxMaterial = glCreateSkyBoxMaterial(cubemap);
  } else {
    glSetSkyBoxCubemap(skyBoxMaterial, cubemap);
  }

  return skyBoxMaterial;
}

// emitSkyPolysQuake
//
// Builds sky geometry in Quake coordinate space.
// layer: 0 = solid layer, 1 = alpha layer

function emitSkyPolysQuake(
  fa: SkySurface,
  layer: number,
): THREE.BufferGeometry | null {
  // The UVs are computed per fragment in glCreateSkyMaterial from the view
  // direction (rOrigin) and speedscale, so the geometry is static and built
  // once.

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

// rDrawSkyChain

export let solidSkyMaterial: MeshBasicNodeMaterial | null = null;
export let alphaSkyMaterial: MeshBasicNodeMaterial | null = null;

/**
 * Split out of rDrawSkyChain (web-only) so rWarmupMeshes can build the sky
 * materials before the first frame. The code is unchanged.
 */
export function rEnsureSkyMaterials(): void {
  // Create or update sky materials from the sky textures (TSL NodeMaterials)
  const solid = rTexture(modelState.solidskytexture);
  if (solid !== null && !solidSkyMaterial) {
    solidSkyMaterial = glCreateSkyMaterial({
      map: solid,
      layer: "solid",
    });
  }

  const alpha = rTexture(modelState.alphaskytexture);
  if (alpha !== null && !alphaSkyMaterial) {
    alphaSkyMaterial = glCreateSkyMaterial({
      map: alpha,
      layer: "alpha",
    });
  }

  // Fallback if sky textures not loaded
  if (!solidSkyMaterial) {
    solidSkyMaterial = glCreateSkyMaterial({
      map: null,
      layer: "solid",
      fallbackColor: 0x3366aa,
    });
  }
}

// Skyrooms (Quakespasm-Spiked): while one is drawn behind the sky, the view's
// sky surfaces only write depth, from this scene, which scene_passes.ts draws
// before the world (the renderer does not sort by renderOrder).
let _skyMaskScene: THREE.Scene | null = null;
let _skyMaskMaterial: MeshBasicNodeMaterial | null = null;
let _skyMasking = false;
let _skySeen = false;

/** Whether a sky surface was drawn since the last call. */
export function rTakeSkySeen(): boolean {
  const seen = _skySeen;
  _skySeen = false;
  return seen;
}

/** Starts or stops masking the sky; returns the scene holding the mask. */
export function rSetSkyMask(on: boolean): THREE.Scene {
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

/** @see WinQuake/gl_warp.c R_DrawSkyChain */
export function rDrawSkyChain(s: SkySurface): void {
  if (!worldGroup) return;
  _skySeen = true;
  const parent = _skyMasking ? _skyMaskScene! : worldGroup;

  rEnsureSkyMaterials();

  // Skybox (sky.ts): drawn on the sky surfaces in place of both layers
  const sky = skyGetSkyBox();
  const solidMaterial = sky !== null ?
    rSkyBoxMaterial(sky.cubemap) :
    solidSkyMaterial!; // rEnsureSkyMaterials made it

  // Solid sky layer (background, speed = time*8)
  const time = rWarpTime();
  let solidSpeed = time * 8;
  solidSpeed -= (solidSpeed | 0) & ~127;
  glSetSolidSkySpeed(solidSpeed);
  glSetSkyOrigin(rOrigin[0], rOrigin[1], rOrigin[2]);

  for (let fa: SkySurface | null = s; fa; fa = fa.texturechain) {
    if (!fa.polys) continue;

    const geometry = emitSkyPolysQuake(fa, 0);
    if (geometry) {
      // Cache sky mesh on surface, keyed by layer
      let mesh = fa._skyMesh;
      if (!mesh) {
        mesh = rSetStatic(new THREE.Mesh(geometry, solidMaterial));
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
    glSetAlphaSkySpeed(alphaSpeed);

    for (let fa: SkySurface | null = s; fa; fa = fa.texturechain) {
      if (!fa.polys) continue;

      const geometry = emitSkyPolysQuake(fa, 1);
      if (geometry) {
        let mesh = fa._skyMesh2;
        if (!mesh) {
          mesh = rSetStatic(new THREE.Mesh(geometry, alphaSkyMaterial));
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

/** glBuildLightmaps: reset so the next map's sky textures are used. */
export function rDisposeSkyMaterials(): void {
  if (solidSkyMaterial) {
    solidSkyMaterial.dispose();
    solidSkyMaterial = null;
  }
  if (alphaSkyMaterial) {
    alphaSkyMaterial.dispose();
    alphaSkyMaterial = null;
  }
}
