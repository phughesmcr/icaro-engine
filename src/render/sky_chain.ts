// Origin: WinQuake/gl_warp.c; Ironwail Quake/gl_sky.c
// Sky drawing: EmitSkyPolys, EmitBothSkyLayers and R_DrawSkyChain. The world's
// sky comes from the walk's list (frontend/world_vis.ts) and is one batch, a
// draw a layer; a brush entity's comes from brush_draw.ts, a mesh a face.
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

// The world's sky batch: every world sky surface's triangles in one geometry,
// and an index holding those of the surfaces the pass lists, rewritten when the
// list changes. One mesh a layer draws it, so the world's sky is a draw a layer
// however many sky surfaces show. QuakeSpasm collects the indices of the
// surfaces it draws the same way (R_BatchSurface). The two layer meshes share
// the geometry.

/** Each world surface's slot in the batch, by its index; -1 for none. */
export let worldSkySlot = new Int32Array(0);
/** Each slot's first vertex, and after the last one the vertex count. */
export let worldSkyFirst = new Uint32Array(1);
let _skyGeometry: THREE.BufferGeometry | null = null;
let _skyIndex: THREE.BufferAttribute | null = null;
/** the one upload range, reused: addUpdateRange allocates */
const _skyUpload = { start: 0, count: 0 };
let _skySolidBatch: THREE.Mesh | null = null;
let _skyAlphaBatch: THREE.Mesh | null = null;
// The list the index was last written from: a pass that lists the same sky
// surfaces as the one before it uploads nothing
let _skyListed = new Int32Array(0);
let _skyListedCount = -1;

/** The world's sky batch geometry, or null before a world has sky. */
export function rWorldSkyGeometry(): THREE.BufferGeometry | null {
  return _skyGeometry;
}

/**
 * SceneResources.loadWorld's sky: the world sky surfaces' triangles, from their
 * rows in `desc` (rFillSkyArrays), in one batch. A brush model's sky is in no
 * leaf; its entities draw it (brush_draw.ts).
 */
export function rBuildWorldSky(desc: WorldDesc): void {
  rDisposeWorldSky();
  const n = desc.numSurfaces;
  worldSkySlot = new Int32Array(n).fill(-1);
  _skyListed = new Int32Array(n);
  let slots = 0;
  let verts = 0;
  for (let k = 0; k < n; k++) {
    if ((desc.flags[k] & WORLD_SURF_SKY) === 0 || desc.order[k] < 0) continue;
    const count = desc.vertexCount[k];
    if (count === 0) continue;
    worldSkySlot[k] = slots++;
    verts += count;
  }
  if (slots === 0) return;

  worldSkyFirst = new Uint32Array(slots + 1);
  const positions = new Float32Array(verts * 3);
  for (let k = 0, at = 0; k < n; k++) {
    const slot = worldSkySlot[k];
    if (slot < 0) continue;
    const first = desc.firstVertex[k] * 3;
    const count = desc.vertexCount[k];
    positions.set(desc.position.subarray(first, first + count * 3), at * 3);
    worldSkyFirst[slot] = at;
    at += count;
  }
  worldSkyFirst[slots] = verts;

  _skyGeometry = rSkyGeometry(positions);
  _skyIndex = new THREE.BufferAttribute(new Uint32Array(verts), 1);
  _skyGeometry.setIndex(_skyIndex);
  _skyGeometry.setDrawRange(0, 0);
}

/**
 * Writes the triangles of the world sky surfaces in `list` into the batch's
 * index, unless the index already holds that list. Allocates nothing.
 */
function rWriteWorldSky(list: SurfaceList): void {
  const count = list.count;
  const index = list.index;
  let same = count === _skyListedCount;
  for (let i = 0; same && i < count; i++) same = index[i] === _skyListed[i];
  if (same) return;

  const out = _skyIndex!.array as Uint32Array;
  const slots = worldSkySlot;
  // a list longer than the world's surfaces can't come from its walk
  const listed = Math.min(count, _skyListed.length);
  let at = 0;
  for (let i = 0; i < listed; i++) {
    const k = index[i];
    _skyListed[i] = k;
    const slot = k >= 0 && k < slots.length ? slots[k] : -1;
    if (slot < 0) continue;
    for (let v = worldSkyFirst[slot], end = worldSkyFirst[slot + 1]; v < end;) {
      out[at++] = v++;
    }
  }
  _skyListedCount = listed;
  _skyGeometry!.drawRange.count = at;
  if (at === 0) return;
  _skyUpload.count = at;
  // the backend empties the list once it has uploaded
  const ranges = _skyIndex!.updateRanges;
  if (ranges.length === 0) ranges.push(_skyUpload);
  _skyIndex!.needsUpdate = true;
}

/** Takes the world's sky batch out of the scene and frees its geometry. */
function rDisposeWorldSky(): void {
  _skySolidBatch?.removeFromParent();
  _skyAlphaBatch?.removeFromParent();
  _skySolidBatch = null;
  _skyAlphaBatch = null;
  _skyGeometry?.dispose();
  _skyGeometry = null;
  _skyIndex = null;
  worldSkySlot = new Int32Array(0);
  worldSkyFirst = new Uint32Array(1);
  _skyListed = new Int32Array(0);
  _skyListedCount = -1;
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

// rSkyLayers' alpha layer material, null when the layer isn't drawn
let _alphaDrawn: MeshBasicNodeMaterial | null = null;

/**
 * Sets the sky's uniforms for this pass (r_fastsky's colour, wind, the layers'
 * speeds, the eye) and returns the material of the solid layer, or of the
 * skyrooms' mask. Leaves the alpha layer's in _alphaDrawn, or null.
 * @see WinQuake/gl_warp.c R_DrawSkyChain
 */
function rSkyLayers(): THREE.Material {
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

  // Alpha sky layer (overlay, speed = time*16)
  _alphaDrawn = null;
  if (
    alphaSkyMaterial !== null && sky === null && !fastSky && !_skyMasking
  ) {
    glSetSkyAlpha(view.skyAlpha);
    let alphaSpeed = time * 16;
    alphaSpeed -= (alphaSpeed | 0) & ~127;
    glSetAlphaSkySpeed(alphaSpeed);
    _alphaDrawn = alphaSkyMaterial;
  }

  return _skyMasking ? _skyMaskMaterial! : solidMaterial;
}

/** Puts a sky mesh under `parent` with `material`, drawn this frame. */
function rPlaceSky(
  mesh: THREE.Mesh,
  material: THREE.Material,
  parent: THREE.Object3D,
): void {
  mesh.material = material;
  if (mesh.parent !== parent) {
    if (mesh.parent) mesh.parent.remove(mesh);
    parent.add(mesh);
  }
  _skyMeshesThisFrame.add(mesh);
  _skyMeshesInScene.add(mesh);
}

/** The scene sky meshes go in: the world's, or the skyrooms' mask. */
function rSkyParent(): THREE.Object3D {
  return _skyMasking ? _skyMaskScene! : worldGroup!;
}

/** A sky batch mesh of the world's geometry. */
function rSkyBatchMesh(material: THREE.Material): THREE.Mesh {
  const mesh = rSetStatic(new THREE.Mesh(_skyGeometry!, material));
  // the walk's list is culled to the view already, and the batch's bounds are
  // the whole world's sky
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Draws the world's sky surfaces in list (tables.world.sky): the batch, one
 * draw a layer.
 */
export function rDrawWorldSky(list: SurfaceList): void {
  if (!worldGroup || _skyGeometry === null) return;
  rWriteWorldSky(list);
  if (_skyGeometry.drawRange.count === 0) {
    // web-only, as for the clouds below: last frame's batch would be drawn
    // once more, with nothing in it, which WebGPU warns about
    _skySolidBatch?.removeFromParent();
    _skyAlphaBatch?.removeFromParent();
    return;
  }
  const parent = rSkyParent();

  const solid = rSkyLayers();
  _skySolidBatch ??= rSkyBatchMesh(solid);
  rPlaceSky(_skySolidBatch, solid, parent);

  if (_alphaDrawn !== null) {
    _skyAlphaBatch ??= rSkyBatchMesh(_alphaDrawn);
    rPlaceSky(_skyAlphaBatch, _alphaDrawn, parent);
  } else {
    // web-only: the scene is retained and rCleanupSkyMeshes runs after the
    // render, so last frame's clouds would be drawn once more
    _skyAlphaBatch?.removeFromParent();
  }
}

/**
 * Draws the first `count` of surfaces, a brush entity's, a mesh each.
 * @see WinQuake/gl_warp.c R_DrawSkyChain
 */
export function rDrawSkySurfaces(
  surfaces: readonly SkySurface[],
  count: number,
): void {
  if (!worldGroup) return;
  const parent = rSkyParent();
  const solid = rSkyLayers();

  for (let i = 0; i < count; i++) {
    const fa = surfaces[i];
    const geometry = fa._skyGeoCache?.geometry;
    if (geometry) {
      // Cache sky mesh on surface, keyed by layer
      let mesh = fa._skyMesh;
      if (!mesh) {
        mesh = rSetStatic(new THREE.Mesh(geometry, solid));
        fa._skyMesh = mesh;
      } else if (mesh.geometry !== geometry) mesh.geometry = geometry;
      rPlaceSky(mesh, solid, parent);
    }
  }

  const alpha = _alphaDrawn;
  if (alpha !== null) {
    for (let i = 0; i < count; i++) {
      const fa = surfaces[i];
      const geometry = fa._skyGeoCache2?.geometry;
      if (geometry) {
        let mesh = fa._skyMesh2;
        if (!mesh) {
          mesh = rSetStatic(new THREE.Mesh(geometry, alpha));
          fa._skyMesh2 = mesh;
        } else if (mesh.geometry !== geometry) mesh.geometry = geometry;
        rPlaceSky(mesh, alpha, parent);
      }
    }
  } else {
    // web-only: see rDrawWorldSky
    for (let i = 0; i < count; i++) surfaces[i]._skyMesh2?.removeFromParent();
  }
}

/** clearWorld: reset so the next map's sky and its textures are used. */
export function rDisposeSkyMaterials(): void {
  rDisposeWorldSky();
  if (solidSkyMaterial) {
    solidSkyMaterial.dispose();
    solidSkyMaterial = null;
  }
  if (alphaSkyMaterial) {
    alphaSkyMaterial.dispose();
    alphaSkyMaterial = null;
  }
}
