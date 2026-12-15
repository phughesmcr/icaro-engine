// Origin: WinQuake/gl_warp.c
// Sky drawing: EmitSkyPolys, EmitBothSkyLayers and R_DrawSkyChain. The world's
// sky comes from the walk's list (frontend/world_vis.ts), a brush entity's from
// brush_draw.ts.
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
import { threeTables } from "./scene_tables.ts";
import { type SkySurface } from "./definitions.ts";
import { VERTEXSIZE } from "../sim/model/types.ts";
import {
  type SurfaceList,
  WORLD_SURF_SKY,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";
import { modelState } from "../sim/model/model_state.ts";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { rWarpTime } from "./surface_anim.ts";
import {
  _skyMeshesInScene,
  _skyMeshesThisFrame,
  _skySurfaces,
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

/** Exported for tests: rBuildWorldSky fills the same caches. */
export function emitSkyPolysQuake(
  fa: SkySurface,
  layer: number,
): THREE.BufferGeometry | null {
  // The UVs are computed per fragment in glCreateSkyMaterial from the view
  // direction (view.eye) and speedscale, so the geometry is static and built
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
    _skySurfaces.add(fa);
  }

  return cached.geometry;
}

/** A sky layer's geometry of `count` vertices of desc from `first`. */
function rSkyGeometryFromDesc(
  desc: WorldDesc,
  first: number,
  count: number,
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(
      desc.position.slice(first * 3, (first + count) * 3),
      3,
    ),
  );
  // unused: the shader sets vMapUv
  geometry.setAttribute(
    "uv",
    new THREE.BufferAttribute(new Float32Array(count * 2), 2),
  );
  return geometry;
}

// The world's sky surfaces with a geometry, by their index in the world model,
// and those of the pass being drawn
export const worldSky: (SkySurface | undefined)[] = [];
const _worldSkyShown: SkySurface[] = [];

/**
 * SceneResources.loadWorld's sky: each world sky surface's two layer
 * geometries, from its rows in `desc` (rFillSkyArrays), in the caches
 * emitSkyPolysQuake would fill on its first draw. The same triangles, not
 * indexed. A brush model's sky has no vertices in `desc` and is built from
 * its polygons when drawn.
 */
export function rBuildWorldSky(desc: WorldDesc): void {
  worldSky.length = 0;
  for (let k = 0; k < desc.numSurfaces; k++) {
    if ((desc.flags[k] & WORLD_SURF_SKY) === 0) continue;
    const count = desc.vertexCount[k];
    if (count === 0) continue;
    const first = desc.firstVertex[k];
    const fa: SkySurface = {
      polys: null, // its geometry is made
      _skyGeoCache: {
        geometry: rSkyGeometryFromDesc(desc, first, count),
        vertexCount: count,
      },
      _skyGeoCache2: {
        geometry: rSkyGeometryFromDesc(desc, first, count),
        vertexCount: count,
      },
    };
    worldSky[k] = fa;
    _skySurfaces.add(fa);
  }
}

// rDrawSkySurfaces

export let solidSkyMaterial: MeshBasicNodeMaterial | null = null;
export let alphaSkyMaterial: MeshBasicNodeMaterial | null = null;

/**
 * Split out of rDrawSkySurfaces (web-only) so rWarmupMeshes can build the sky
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

/** Draws the world's sky surfaces in list (tables.world.sky). */
export function rDrawWorldSky(list: SurfaceList): void {
  let count = 0;
  for (let i = 0; i < list.count; i++) {
    const fa = worldSky[list.index[i]];
    if (fa !== undefined) _worldSkyShown[count++] = fa;
  }
  if (count > 0) rDrawSkySurfaces(_worldSkyShown, count);
}

/**
 * Draws the first `count` of surfaces.
 * @see WinQuake/gl_warp.c R_DrawSkyChain
 */
export function rDrawSkySurfaces(
  surfaces: readonly SkySurface[],
  count: number,
): void {
  if (!worldGroup) return;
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
  const { eye } = threeTables.view;
  glSetSkyOrigin(eye[0], eye[1], eye[2]);

  for (let i = 0; i < count; i++) {
    const fa = surfaces[i];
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

      _skyMeshesThisFrame.add(mesh);
      _skyMeshesInScene.add(mesh);
    }
  }

  // Alpha sky layer (overlay, speed = time*16)
  if (alphaSkyMaterial && sky === null && !_skyMasking) {
    let alphaSpeed = time * 16;
    alphaSpeed -= (alphaSpeed | 0) & ~127;
    glSetAlphaSkySpeed(alphaSpeed);

    for (let i = 0; i < count; i++) {
      const fa = surfaces[i];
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

        _skyMeshesThisFrame.add(mesh);
        _skyMeshesInScene.add(mesh);
      }
    }
  }
}

/** glBuildLightmaps: reset so the next map's sky and its textures are used. */
export function rDisposeSkyMaterials(): void {
  worldSky.length = 0;
  _worldSkyShown.length = 0;
  if (solidSkyMaterial) {
    solidSkyMaterial.dispose();
    solidSkyMaterial = null;
  }
  if (alphaSkyMaterial) {
    alphaSkyMaterial.dispose();
    alphaSkyMaterial = null;
  }
}
