// Origin: WinQuake/gl_warp.c; Ironwail Quake/gl_sky.c
// Sky drawing: EmitSkyPolys, EmitBothSkyLayers and R_DrawSkyChain. The world's
// sky comes from the walk's list (frontend/world_vis.ts), a brush entity's from
// brush_draw.ts.
//
// Split out of world_surfaces.ts: the sky layer and skybox materials, the sky
// geometry and meshes, and their disposal (rDisposeSkyMaterials). The
// front-end makes the layers' pixels (frontend/warp.ts) and chooses the box
// (frontend/sky.ts).

import * as THREE from "three";
import {
  glCreateFastSkyMaterial,
  glCreateSkyBoxMaterial,
  glCreateSkyMaterial,
  glSetAlphaSkySpeed,
  glSetFastSkyColor,
  glSetSkyAlpha,
  glSetSkyBoxCubemap,
  glSetSkyOrigin,
  glSetSkyWind,
  glSetSolidSkySpeed,
  type SkyBoxNodeMaterial,
} from "./materials.ts";
import { threeTables } from "./scene_tables.ts";
import { asQuakeTexture, type SkySurface } from "./definitions.ts";
import {
  type SurfaceList,
  WORLD_SURF_SKY,
  type WorldDesc,
} from "../platform/ports/scene_port.ts";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { rWarpTime } from "./surface_anim.ts";
import {
  _skyMeshesInScene,
  _skyMeshesThisFrame,
  _skySurfaces,
  rSetStatic,
  worldGroup,
} from "./surface_state.ts";
import { rTexture, rTextureAdd } from "./texture_handles.ts";

// SceneResources.setSkyLayers and setSkyBox: texture handles, -1 for none. A
// freed one finds no texture, which is none too (handles are never reused).
let _solidLayer = -1;
let _alphaLayer = -1;
let _skyBox = -1;
let _layersFlat: readonly [number, number, number] = [0, 0, 0];
// r_fastsky's colour, taken when the solid material is made, as the layers are
let _flat = _layersFlat;

/**
 * SceneResources.setSkyLayers. rEnsureSkyMaterials reads them when it next
 * makes the materials, so a model with a sky texture that loads during a map
 * doesn't change the map's sky.
 */
export function rSetSkyLayers(
  solid: number,
  alpha: number,
  flat: readonly [number, number, number],
): void {
  _solidLayer = solid;
  _alphaLayer = alpha;
  _layersFlat = flat;
}

/** SceneResources.setSkyBox. */
export function rSetSkyBox(cube: number): void {
  _skyBox = cube;
}

/** The box drawn in place of both layers, or null for the scrolling sky. */
export function rSkyBox(): THREE.CubeTexture | null {
  const cube = rTexture(_skyBox);
  return cube instanceof THREE.CubeTexture ? cube : null;
}

/**
 * SceneResources.createCubeTexture. Not registered, so gl_texturemode and
 * gl_texture_anisotropy never change it.
 */
export function rCreateCubeTexture(
  size: number,
  faces: readonly (Uint8Array | null)[],
): number {
  const images: THREE.DataTexture[] = new Array(6);
  for (let i = 0; i < 6; i++) {
    const face = faces[i];
    const pixels = face !== null ? face : new Uint8Array(size * size * 4);
    images[i] = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  }

  // flipY stays false: the rows go up top first, as Ironwail's TexMgr does
  const cubemap = new THREE.CubeTexture(images);
  cubemap.format = THREE.RGBAFormat;
  cubemap.colorSpace = THREE.SRGBColorSpace;
  cubemap.magFilter = THREE.LinearFilter;
  cubemap.minFilter = THREE.LinearMipmapLinearFilter; // TEXPREF_MIPMAP
  cubemap.generateMipmaps = true;
  cubemap.needsUpdate = true;
  return rTextureAdd(asQuakeTexture(cubemap));
}

// The box standing still, and with wind: two materials, so a still sky pays for
// one sample
let skyBoxMaterial: SkyBoxNodeMaterial | null = null;
let windSkyBoxMaterial: SkyBoxNodeMaterial | null = null;

export function rSkyBoxMaterial(
  cubemap: THREE.CubeTexture,
  wind = false,
): SkyBoxNodeMaterial {
  let material = wind ? windSkyBoxMaterial : skyBoxMaterial;
  if (material === null) {
    material = glCreateSkyBoxMaterial(cubemap, wind);
    if (wind) windSkyBoxMaterial = material;
    else skyBoxMaterial = material;
  } else {
    glSetSkyBoxCubemap(material, cubemap);
  }

  return material;
}

/**
 * A sky layer's geometry of `positions`, a triangle list in Quake's space. The
 * shader works out s/t per fragment from the view direction (view.eye) and the
 * layer's speed (glCreateSkyMaterial), so it is built once.
 * @see WinQuake/gl_warp.c EmitSkyPolys
 */
export function rSkyGeometry(positions: Float32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  // unused: the shader sets vMapUv
  geometry.setAttribute(
    "uv",
    new THREE.BufferAttribute(new Float32Array(positions.length / 3 * 2), 2),
  );
  return geometry;
}

// The world's sky surfaces with a geometry, by their index in the world model,
// and those of the pass being drawn
export const worldSky: (SkySurface | undefined)[] = [];
const _worldSkyShown: SkySurface[] = [];

/**
 * SceneResources.loadWorld's sky: each world sky surface's two layer
 * geometries, from its rows in `desc` (rFillSkyArrays). A brush model's sky is
 * in no leaf; its entities draw it (brush_draw.ts).
 */
export function rBuildWorldSky(desc: WorldDesc): void {
  worldSky.length = 0;
  for (let k = 0; k < desc.numSurfaces; k++) {
    if ((desc.flags[k] & WORLD_SURF_SKY) === 0 || desc.order[k] < 0) continue;
    const count = desc.vertexCount[k];
    if (count === 0) continue;
    const first = desc.firstVertex[k] * 3;
    const end = first + count * 3;
    const fa: SkySurface = {
      _skyGeoCache: {
        geometry: rSkyGeometry(desc.position.slice(first, end)),
        vertexCount: count,
      },
      _skyGeoCache2: {
        geometry: rSkyGeometry(desc.position.slice(first, end)),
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

let _fastSkyMaterial: MeshBasicNodeMaterial | null = null;

/** r_fastsky's material, one for every map: its colour is a uniform. */
export function rFastSkyMaterial(): MeshBasicNodeMaterial {
  if (_fastSkyMaterial === null) _fastSkyMaterial = glCreateFastSkyMaterial();
  return _fastSkyMaterial;
}

/**
 * Split out of rDrawSkySurfaces (web-only) so rWarmupMeshes can build the sky
 * materials before the first frame. The code is unchanged.
 */
export function rEnsureSkyMaterials(): void {
  // Create or update sky materials from the sky textures (TSL NodeMaterials)
  const solid = rTexture(_solidLayer);
  if (solidSkyMaterial === null) _flat = _layersFlat;
  if (solid !== null && !solidSkyMaterial) {
    solidSkyMaterial = glCreateSkyMaterial({
      map: solid,
      layer: "solid",
    });
  }

  const alpha = rTexture(_alphaLayer);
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

  // Skybox (frontend/sky.ts): drawn on the sky surfaces in place of both layers
  const sky = rSkyBox();
  const view = threeTables.view;
  const { fastSky } = view;
  if (fastSky) {
    // QuakeSpasm Sky_DrawSky: the fog's colour, unmixed, while there is fog
    if (view.fogDensity > 0) {
      const c = view.fogColor;
      glSetFastSkyColor(c[0], c[1], c[2]);
    } else {
      glSetFastSkyColor(_flat[0], _flat[1], _flat[2]);
    }
  }
  const wind = view.skyWind;
  const windy = wind[0] !== 0 || wind[1] !== 0 || wind[2] !== 0;
  if (windy) glSetSkyWind(wind);
  const solidMaterial = fastSky ?
    rFastSkyMaterial() :
    sky !== null ?
    rSkyBoxMaterial(sky, windy) :
    solidSkyMaterial!; // rEnsureSkyMaterials made it

  // Solid sky layer (background, speed = time*8)
  const time = rWarpTime();
  let solidSpeed = time * 8;
  solidSpeed -= (solidSpeed | 0) & ~127;
  glSetSolidSkySpeed(solidSpeed);
  const { eye } = view;
  glSetSkyOrigin(eye[0], eye[1], eye[2]);

  for (let i = 0; i < count; i++) {
    const fa = surfaces[i];
    const geometry = fa._skyGeoCache?.geometry;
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
  if (
    alphaSkyMaterial !== null && sky === null && !fastSky && !_skyMasking
  ) {
    glSetSkyAlpha(view.skyAlpha);
    let alphaSpeed = time * 16;
    alphaSpeed -= (alphaSpeed | 0) & ~127;
    glSetAlphaSkySpeed(alphaSpeed);

    for (let i = 0; i < count; i++) {
      const fa = surfaces[i];
      const geometry = fa._skyGeoCache2?.geometry;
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
  } else {
    // web-only: the scene is retained and rCleanupSkyMeshes runs after the
    // render, so last frame's clouds would be drawn once more
    for (let i = 0; i < count; i++) surfaces[i]._skyMesh2?.removeFromParent();
  }
}

/** clearWorld: reset so the next map's sky and its textures are used. */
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
