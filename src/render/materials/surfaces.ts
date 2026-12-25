// Origin: Icaro; WinQuake/gl_warp.c; WinQuake/gl_rsurf.c; Ironwail Quake/gl_shaders.h
// The materials of BSP surfaces: the world's and brush models' walls, liquids
// and the sky; with them, the tint of an entity's colormod.

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import {
  MeshBasicNodeMaterial,
  type Node,
  type UniformArrayNode,
} from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  abs,
  attribute,
  cameraProjectionMatrix,
  color,
  cubeTexture,
  float,
  Fn,
  fract,
  int,
  length,
  materialOpacity,
  max,
  min,
  mix,
  normalize,
  PI,
  positionLocal,
  positionView,
  renderGroup,
  screenUV,
  select,
  sin,
  texture,
  trunc,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { viewColourCopy, viewDepthCopy } from "../view_copy.ts";
import {
  _quakeLightNode,
  _uLightmapOnly,
  glGetDynamicLightMode,
  type LightmapTextures,
} from "./lightmap_nodes.ts";
import {
  _drawnMaterial,
  _fromSRGB,
  _getNoDiffuseTexture,
  _getNoFullbrightTexture,
  _sceneFogFactor,
  _sharedTexNode,
  _toSRGB,
  _uFullbrights,
  _uSceneFogColor,
  _uSceneFogDensity,
  type CubeTexNode,
  type DrawFrame,
  type FloatUniform,
  type TexNode,
  type Vec3Node,
  type Vec3Uniform,
  type Vec4Node,
  type Vec4Uniform,
} from "./nodes.ts";

const _uWaterWarpTime: FloatUniform = uniform(0).setGroup(renderGroup);
const _uTurbTime: FloatUniform = uniform(0).setGroup(renderGroup);
const _uSkyOrigin: Vec3Uniform = uniform(new THREE.Vector3()).setGroup(
  renderGroup,
);
const _uSolidSkySpeed: FloatUniform = uniform(0).setGroup(renderGroup);
const _uAlphaSkySpeed: FloatUniform = uniform(0).setGroup(renderGroup);
const _uSkyFog: Vec4Uniform = uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(
  renderGroup,
);
// A world texture's base has black where its fullbright layer has the colour.
// With gl_fullbrights 0 the layer is added back before the light, as
// QuakeSpasm reloads the texture with the whole palette. The layer's alpha is
// 1 for that split and 0 for an external glow image, which is dropped.
function _worldTexel(base: Vec3Node, layer: TexNode): Vec3Node {
  return base.add(
    layer.rgb.mul(layer.a).mul(float(1.0).sub(_uFullbrights)),
  );
}

export function glSetWaterWarpTime(value: number): void {
  _uWaterWarpTime.value = value;
}

export function glGetWaterWarpTime(): number {
  return _uWaterWarpTime.value;
}

export function glSetTurbTime(value: number): void {
  _uTurbTime.value = value;
}

export function glGetTurbTime(): number {
  return _uTurbTime.value;
}

// r_oldwater 1's wave, in radians per texel, and whether it is on
const _uOldWaterWave: FloatUniform = uniform(0).setGroup(renderGroup);
const _uOldWater: FloatUniform = uniform(0).setGroup(renderGroup);

/** `wave` is ViewRecord.oldWaterWave; 0 warps per pixel. */
export function glSetOldWater(wave: number): void {
  _uOldWaterWave.value = wave;
  _uOldWater.value = wave > 0 ? 1 : 0;
}

export function glSetSkyOrigin(x: number, y: number, z: number): void {
  _uSkyOrigin.value.set(x, y, z);
}

export function glSetSolidSkySpeed(value: number): void {
  _uSolidSkySpeed.value = value;
}

export function glSetAlphaSkySpeed(value: number): void {
  _uAlphaSkySpeed.value = value;
}

export function glSetSkyFog(
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  _uSkyFog.value.set(r, g, b, a);
}

export function glGetSkyFog(): THREE.Vector4 {
  return _uSkyFog.value;
}

// World & Brush BSP Surfaces

interface WorldMaterialOptions {
  diffuseMap: THREE.Texture | null;
  lightmap?: LightmapTextures | null;
  fullbrightMap?: THREE.Texture | null;
  underwater?: boolean;
  alphaTest?: number;
}

/**
 * The textures a world material draws with. They are not nodes of its graph:
 * the graph is the shape's, shared with every material of the shape, and
 * each draw of the material points the shape's texture nodes here
 * (WorldShape.bind).
 */
interface WorldMaterialState {
  shape: WorldShape;
  /** null: the surface has no diffuse map (a placeholder texel is sampled) */
  diffuse: THREE.Texture | null;
  /** null: no fullbright layer; always null for an unlit material */
  fullbright: THREE.Texture | null;
  lightmap: LightmapTextures | null;
  underwater: boolean;
  /**
   * Material.copy JSON-clones userData (a clone for an entity's alpha,
   * entity_alpha.ts, then shares the base's state): leave out the graph.
   */
  toJSON(): undefined;
}

export type WorldNodeMaterial = MeshBasicNodeMaterial & {
  userData: {
    quakeKind: "world";
    quakeWorld: WorldMaterialState;
  };
};

// An entity's colormod tint (Quakespasm-Spiked's netstate.colormod / 32) for
// the brush and sprite draws that have it: the drawn mesh's `userData.quakeTint`
// (red, green and blue as multipliers). Only a graph made by glTintedColorNode
// reads it, so a scene with no tinted entity draws with the graphs it had.
const _uEntityTint: Vec3Uniform = uniform(new THREE.Vector3(1, 1, 1));
_uEntityTint.onObjectUpdate((frame: DrawFrame) => {
  const tint = frame.object?.userData?.quakeTint as Float32Array | undefined;
  if (tint !== undefined) _uEntityTint.value.set(tint[0], tint[1], tint[2]);
});
const _tintedGraphs = new WeakMap<object, Vec4Node>();

/**
 * `colorNode` times the drawn mesh's tint, in display space as the light of
 * an alias model is (a tint of 0.5 halves the colour on screen). One graph a
 * source graph, so the tinted materials of a shape build one program.
 */
export function glTintedColorNode(colorNode: Vec4Node): Vec4Node {
  let tinted = _tintedGraphs.get(colorNode);
  if (tinted === undefined) {
    tinted = vec4(
      _fromSRGB(min(_toSRGB(colorNode.rgb).mul(_uEntityTint), vec3(1.0))),
      colorNode.a,
    );
    _tintedGraphs.set(colorNode, tinted);
  }
  return tinted;
}

const _tintedSprites = new WeakMap<THREE.Material, MeshBasicNodeMaterial>();

/** A sprite material drawn with the mesh's tint (`userData.quakeTint`) */
export function glTintedSpriteMaterial(
  base: MeshBasicNodeMaterial,
): MeshBasicNodeMaterial {
  let tinted = _tintedSprites.get(base);
  if (tinted === undefined) {
    tinted = base.clone();
    // the clone shares the sprite's state, as the alpha clones share a world
    // material's (entity_alpha.ts)
    tinted.userData = { ...base.userData };
    tinted.colorNode = glTintedColorNode(base.colorNode as Vec4Node);
    _tintedSprites.set(base, tinted);
  }
  return tinted;
}

/**
 * The node graph of every world material of one kind. three builds a
 * program from a material's graph on its first draw, and keys the build by
 * the graph's node ids, so materials with graphs of their own build one
 * each, though their programs are the same text. Materials of a shape share
 * one graph and draw with their own textures and flags, which `bind` puts
 * in the graph's nodes before each draw (a node's onObjectUpdate), as three's
 * own materials do for a map. A shape is the part of a material the program
 * differs by: the lightmap's layout (a mono lightmap, the style planes, a
 * dlight plane) and the underwater warp.
 */
interface WorldShape {
  colorNode: Vec4Node;
  positionNode: Vec3Node | null;
  diffuse: TexNode;
  hasDiffuse: FloatUniform;
  /** the nodes of a lit shape, else null */
  lit: {
    fullbright: TexNode;
    hasFullbright: FloatUniform;
    planes: TexNode[];
    dlight: TexNode | null;
  } | null;
}

const _worldShapes = new Map<string, WorldShape>();

/** What a placeholder sampled as a lightmap plane has: see rSetLightmapSampling */
function _lightmapPlaceholder(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** The same for the dlight plane with r_dlightpixel, whose bytes are read unfiltered. */
function _dlightPlaceholder(): THREE.DataTexture {
  const tex = _lightmapPlaceholder();
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

/** The key of the shape of a material with this lightmap. */
function _worldShapeKey(
  lightmap: LightmapTextures | null,
  underwater: boolean,
): string {
  const lit = lightmap === null ?
    "unlit" :
    (lightmap.mono ? "mono" : "rgb") + lightmap.styles.length +
    (lightmap.dlight !== null ? (glGetDynamicLightMode() ? "p" : "d") : "");
  return underwater ? lit + "_underwater" : lit;
}

function _bindWorldShape(shape: WorldShape, state: WorldMaterialState): void {
  shape.diffuse.value = state.diffuse ?? _getNoDiffuseTexture();
  shape.hasDiffuse.value = state.diffuse !== null ? 1 : 0;
  const lit = shape.lit;
  if (lit === null) return;
  lit.fullbright.value = state.fullbright ?? _getNoFullbrightTexture();
  lit.hasFullbright.value = state.fullbright !== null ? 1 : 0;
  const { styles, dlight } = state.lightmap!;
  for (let i = 0; i < lit.planes.length; i++) lit.planes[i].value = styles[i];
  if (lit.dlight !== null) lit.dlight.value = dlight!;
}

function _worldShape(
  lightmap: LightmapTextures | null,
  underwater: boolean,
): WorldShape {
  const key = _worldShapeKey(lightmap, underwater);
  let shape = _worldShapes.get(key);
  if (shape !== undefined) return shape;

  // Each texture node starts with a texture of its own: nodes holding the
  // same texture are one uniform to the builder.
  const diffuse: TexNode = _sharedTexNode(_getNoDiffuseTexture);
  const hasDiffuse: FloatUniform = uniform(0);
  const diffuseRgb = mix(vec3(1.0), diffuse.rgb, hasDiffuse);
  const diffuseAlpha = mix(float(1.0), diffuse.a, hasDiffuse);

  let colorNode: Vec4Node;
  let lit: WorldShape["lit"] = null;
  if (lightmap !== null) {
    const { light: quakeLight, planes, dlight } = _quakeLightNode(
      {
        mono: lightmap.mono,
        styles: lightmap.styles.map(_lightmapPlaceholder),
        dlight: lightmap.dlight === null ?
          null :
          glGetDynamicLightMode() ?
          _dlightPlaceholder() :
          _lightmapPlaceholder(),
      },
      null,
    );
    const fullbright: TexNode = _sharedTexNode(_getNoFullbrightTexture);
    const hasFullbright: FloatUniform = uniform(0);
    lit = { fullbright, hasFullbright, planes, dlight };

    const encodedTexel = mix(
      _toSRGB(_worldTexel(diffuseRgb, fullbright)),
      vec3(1.0),
      _uLightmapOnly,
    );
    const fbEncoded = _toSRGB(fullbright.rgb)
      .mul(hasFullbright)
      .mul(_uFullbrights)
      .mul(float(1.0).sub(_uLightmapOnly));
    const combined = min(
      encodedTexel.mul(quakeLight).add(fbEncoded),
      vec3(1.0),
    );
    colorNode = vec4(_fromSRGB(combined), diffuseAlpha);
  } else {
    colorNode = vec4(diffuseRgb, diffuseAlpha);
  }

  shape = {
    colorNode,
    positionNode: underwater ? _buildUnderwaterPositionNode() : null,
    diffuse,
    hasDiffuse,
    lit,
  };
  const made = shape;
  // one update binds the shape's nodes: any node of the graph would do
  diffuse.onObjectUpdate((frame) => {
    const state = (_drawnMaterial(frame) as Partial<WorldNodeMaterial>)
      .userData?.quakeWorld;
    if (state !== undefined) _bindWorldShape(made, state);
  });
  _worldShapes.set(key, shape);
  return shape;
}

/**
 * Builds the SURF_UNDERWATER vertex displacement node (WinQuake/gl_rsurf.c
 * DrawGLWaterPoly):
 *   nv[0] = v[0] + 8 * sin(v[1] * 0.05 + t) * sin(v[2] * 0.05 + t)
 *   nv[1] = v[1] + 8 * sin(v[0] * 0.05 + t) * sin(v[2] * 0.05 + t)
 *   nv[2] = v[2]
 */
function _buildUnderwaterPositionNode() {
  const warpZ = sin(positionLocal.z.mul(0.05).add(_uWaterWarpTime));
  const dx = sin(positionLocal.y.mul(0.05).add(_uWaterWarpTime))
    .mul(warpZ)
    .mul(8.0);
  const dy = sin(positionLocal.x.mul(0.05).add(_uWaterWarpTime))
    .mul(warpZ)
    .mul(8.0);
  return vec3(
    positionLocal.x.add(dx),
    positionLocal.y.add(dy),
    positionLocal.z,
  );
}

/**
 * Creates a TSL MeshBasicNodeMaterial for world and brush BSP surfaces:
 * - Display-space GL_MODULATE between diffuse texture and raw light (uv1)
 * - gl_overbright (1x/2x via _uLightmapScale) and r_lightmap (_uLightmapOnly)
 * - Optional fullbright overlay texture (palette indices 224-255)
 * - Optional fence ('{') alpha cutout (alphaTest)
 * - Optional SURF_UNDERWATER sinusoidal vertex warp
 * - Native Three.js scene.fog support
 *
 * Its graph is its shape's (WorldShape): a material makes no nodes, and its
 * first draw builds no program when a material of its shape has been drawn.
 * Its textures are not properties of the material (three's cache key would
 * tell textures apart): glWorldMaterialDiffuse and
 * glUpdateWorldMaterialTextures read and change them.
 */
export function glCreateWorldMaterial(
  options: WorldMaterialOptions,
): WorldNodeMaterial {
  const diffuse = options.diffuseMap ?? null;
  const lightmap = options.lightmap ?? null;
  const fullbright = lightmap !== null ? options.fullbrightMap ?? null : null;
  const underwater = options.underwater === true;

  if (lightmap !== null) lightmap.styles[0].channel = 1;

  const shape = _worldShape(lightmap, underwater);
  const material = new MeshBasicNodeMaterial({
    alphaTest: options.alphaTest ?? 0,
    fog: true,
  }) as WorldNodeMaterial;
  // Disable built-in lighting so Three.js never applies BasicLightMapNode or
  // scene lights on top of our explicit Quake display-space lightmap combine.
  material.lights = false;
  material.colorNode = shape.colorNode;
  if (shape.positionNode !== null) material.positionNode = shape.positionNode;

  material.userData = {
    quakeKind: "world",
    quakeWorld: {
      shape,
      diffuse,
      fullbright,
      lightmap,
      underwater,
      toJSON: () => undefined,
    },
  };

  return material;
}

interface WorldArrayMaterialOptions {
  diffuseArray: THREE.Texture;
  fullbrightArray: THREE.Texture | null;
  /**
   * The layer an animated slot is on now (an element a vec4's x); null when
   * no texture of the batch's array is animated.
   */
  layerMap: UniformArrayNode<"float"> | null;
  /** lightmap blocks as layers; a vertex names its block's layer (layerPage) */
  lightmapArray?: LightmapTextures | null;
  underwater?: boolean;
  alphaTest?: number;
}

/**
 * glCreateWorldMaterial for a batch drawing surfaces of many textures (a
 * texture array) and many lightmap blocks (a lightmap array). Each vertex's
 * layerPage holds texLayer (the diffuse layer, or -1 - slot for a texture
 * animation: layerMap[slot], see world_arrays.ts) and the lightmap block's
 * layer of lightmapArray. Both are resolved in the vertex stage and reach the fragment shader as flat
 * integer varyings, so the fragment shader does no uniform array lookup. The
 * blend is glCreateWorldMaterial's lit branch (an unlit batch has no
 * lightmapArray and takes its diffuse texel as is).
 */
export function glCreateWorldArrayMaterial(
  options: WorldArrayMaterialOptions,
): WorldNodeMaterial {
  const underwater = options.underwater === true;
  const lightmapArray = options.lightmapArray ?? null;

  const material = new MeshBasicNodeMaterial({
    alphaTest: options.alphaTest ?? 0,
    fog: true,
  }) as WorldNodeMaterial;
  // see glCreateWorldMaterial: no built-in lighting
  material.lights = false;

  // snorm16 (rWorldSurfaceGeometry): back to the integers
  const layerPage = attribute("layerPage", "vec2").mul(32767);
  const texLayer = layerPage.x;
  const staticLayer = int(texLayer.add(0.5));
  let layerNode: Node<"int"> = staticLayer;
  if (options.layerMap !== null) {
    // a float element is padded to a vec4: its x is the value
    const slot = int(max(texLayer.negate().sub(0.5), 0.0));
    const animated = int(
      options.layerMap.element(slot).x,
    );
    layerNode = select(texLayer.lessThan(0.0), animated, staticLayer);
  }
  const layer = varying(layerNode);

  const diffuseTexNode: TexNode = texture(options.diffuseArray, uv())
    .depth(layer);
  const diffuseRgb = diffuseTexNode.rgb;
  const diffuseAlpha = diffuseTexNode.a;

  if (lightmapArray !== null) {
    const page = varying(int(layerPage.y.add(0.5)));
    const quakeLight = _quakeLightNode(lightmapArray, page).light;
    let texel = diffuseRgb;
    let fbEncoded: Vec3Node = vec3(0.0);
    if (options.fullbrightArray !== null) {
      const fullbrightTexNode: TexNode = texture(options.fullbrightArray, uv())
        .depth(layer);
      texel = _worldTexel(texel, fullbrightTexNode);
      fbEncoded = _toSRGB(fullbrightTexNode.rgb)
        .mul(_uFullbrights)
        .mul(float(1.0).sub(_uLightmapOnly));
    }
    const encodedTexel = mix(_toSRGB(texel), vec3(1.0), _uLightmapOnly);
    const combined = min(
      encodedTexel.mul(quakeLight).add(fbEncoded),
      vec3(1.0),
    );
    material.colorNode = vec4(_fromSRGB(combined), diffuseAlpha);
  } else {
    material.colorNode = vec4(diffuseRgb, diffuseAlpha);
  }

  if (underwater) material.positionNode = _buildUnderwaterPositionNode();

  // no quakeWorld state: the layer map animates it, not a texture swap
  material.userData = { quakeKind: "world" } as WorldNodeMaterial["userData"];
  return material;
}

/**
 * Sets the nodes of a world material's shape to its textures, as before a
 * draw, and returns what they hold (what a test reads, without a renderer).
 */
export function glBindWorldMaterial(material: WorldNodeMaterial): {
  diffuse: THREE.Texture;
  hasDiffuse: number;
  fullbright: THREE.Texture | null;
  hasFullbright: number | null;
} {
  const { shape } = material.userData.quakeWorld;
  _bindWorldShape(shape, material.userData.quakeWorld);
  return {
    diffuse: shape.diffuse.value,
    hasDiffuse: shape.hasDiffuse.value,
    fullbright: shape.lit?.fullbright.value ?? null,
    hasFullbright: shape.lit?.hasFullbright.value ?? null,
  };
}

/** The diffuse texture of a world material, or null without one. */
export function glWorldMaterialDiffuse(
  material: THREE.Material,
): THREE.Texture | null {
  const state = (material as Partial<WorldNodeMaterial>).userData?.quakeWorld;
  return state !== undefined ?
    state.diffuse :
    (material as THREE.MeshBasicMaterial).map;
}

/**
 * Updates diffuse and fullbright textures on an animated world material in
 * place without triggering a shader recompile. Returns true when changed.
 */
export function glUpdateWorldMaterialTextures(
  material: THREE.Material,
  diffuse: THREE.Texture | null,
  fullbright: THREE.Texture | null,
): boolean {
  const state = (material as Partial<WorldNodeMaterial>).userData?.quakeWorld;
  if (state === undefined) {
    const basic = material as THREE.MeshBasicMaterial;
    if (basic.map === diffuse) return false;
    basic.map = diffuse;
    basic.needsUpdate = true;
    return true;
  }

  // an unlit material has no fullbright layer
  const nextFb = state.shape.lit !== null ? fullbright : null;
  if (state.diffuse === diffuse && state.fullbright === nextFb) return false;

  state.diffuse = diffuse;
  state.fullbright = nextFb;
  return true;
}

// Turbulent Liquid Surfaces (r_litwater 0 and r_litwater 1)

interface TurbMaterialOptions {
  diffuseMap: THREE.Texture | null;
  lightmap?: LightmapTextures | null;
  opacity?: number;
  transparent?: boolean;
  fallbackColor?: number;
  /**
   * Which faces draw: FrontSide (gl_cull) for a brush entity's water
   * (the WorldDesc's winding) and for the world's batched water, whose
   * paired faces (one per side of the surface, as the BSP walk picks by
   * viewer side) would blend twice otherwise.
   */
  side?: THREE.Side;
  /**
   * See-through water that bends what is behind it (r_waterstyle 2): the
   * view's colour so far, shifted by the waves and mixed with the water's by
   * its opacity, which replaces blending. Needs the view_copy.ts copy of the
   * target it is drawn into, so its caller uses it only where that works.
   */
  refract?: boolean;
}

/**
 * Creates a TSL MeshBasicNodeMaterial for turbulent (SURF_DRAWTURB) water,
 * lava, slime and teleporter surfaces:
 * - Vertex-evaluated Quake sinusoidal UV warp matching gl_warp.c EmitWaterPolys
 * - Optional lightmap (uv1) for r_litwater 1
 * - Configurable alpha/opacity and native scene.fog
 */
export function glCreateTurbMaterial(
  options: TurbMaterialOptions,
): MeshBasicNodeMaterial {
  const diffuseMap = options.diffuseMap ?? null;
  const lightmap = options.lightmap ?? null;
  const lightmapTex = lightmap !== null ? lightmap.styles[0] : null;
  const opacity = options.opacity ?? 1.0;
  const transparent = options.transparent ?? opacity < 1.0;
  const fallbackHex = options.fallbackColor ?? 0x406080;

  if (lightmapTex !== null) {
    lightmapTex.channel = 1;
  }

  const material = new MeshBasicNodeMaterial({
    map: diffuseMap,
    lightMap: lightmapTex,
    color: diffuseMap !== null ? 0xffffff : fallbackHex,
    transparent,
    opacity,
    side: options.side ?? THREE.DoubleSide,
    fog: true,
  });
  material.lights = false;

  // Two warps of s and t (texels), mixed by r_oldwater.
  // 1: at the vertices, matching gl_warp.c EmitWaterPolys (256-step quantized
  // sine table):
  //   warped = (uv + 8 * sin(trunc((uv.yx * wave + time) * (128 / PI)) * (PI / 128))) / 64
  // 0: per pixel, the wave QuakeSpasm renders into its warp image (WARPCALC),
  // as Ironwail's world shader writes it. QuakeSpasm's image is a grid of
  // r_waterquality cells; there is none here.
  const baseUv = uv();
  const turbIdx = trunc(
    vec2(baseUv.y, baseUv.x)
      .mul(_uOldWaterWave)
      .add(_uTurbTime)
      .mul(float(128.0).div(PI)),
  );
  const oldRipple = varying(sin(turbIdx.mul(PI.div(128.0))), "vRipple");
  const oldUv = varying(
    baseUv.add(sin(turbIdx.mul(PI.div(128.0))).mul(8.0)).mul(1.0 / 64.0),
    "vTurbUv",
  );
  const newRipple = sin(
    vec2(baseUv.y, baseUv.x).mul(PI.div(64.0)).add(_uTurbTime),
  );
  const newUv = baseUv.add(newRipple.mul(8.0)).mul(1.0 / 64.0);
  const turbUv = mix(newUv, oldUv, _uOldWater);

  const fallbackColorNode = color(fallbackHex);
  const baseColorNode: Vec3Node = diffuseMap !== null ?
    texture(diffuseMap, turbUv).rgb :
    vec3(fallbackColorNode.r, fallbackColorNode.g, fallbackColorNode.b);

  if (lightmap !== null) {
    const quakeLight = _quakeLightNode(lightmap, null).light;
    const encodedTexel = mix(
      _toSRGB(baseColorNode),
      vec3(1.0),
      _uLightmapOnly,
    );
    const combined = min(encodedTexel.mul(quakeLight), vec3(1.0));
    material.colorNode = vec4(_fromSRGB(combined), 1.0);
  } else {
    material.colorNode = vec4(baseColorNode, 1.0);
  }

  if (options.refract === true) {
    _refractTurb(
      material,
      mix(newRipple, oldRipple, _uOldWater),
      material.colorNode as Vec4Node,
    );
  }

  material.userData = {
    quakeKind: lightmapTex !== null ? "turb-lit" : "turb",
  };

  return material;
}

/** How far the waves move what is seen through the water, in screen widths */
const _REFRACT_SCALE = 0.012;

/**
 * The fragment's depth as the depth buffer holds it, from the camera's own
 * projection: a mirror's has an oblique near plane, which the depth from
 * cameraNear and cameraFar (viewZToPerspectiveDepth) doesn't know of. WebGL's
 * clip space runs from -1 to 1, WebGPU's from 0 to 1.
 */
const _fragmentDepth = Fn(
  (builder: { renderer: { coordinateSystem: number } }) => {
    const clip = cameraProjectionMatrix.mul(vec4(positionView, 1.0));
    const depth = clip.z.div(clip.w);
    return builder.renderer.coordinateSystem === THREE.WebGPUCoordinateSystem ?
      depth :
      depth.mul(0.5).add(0.5);
  },
);

/**
 * Makes `material` (a turbulent liquid) show the view behind it as the waves
 * bend it, in place of alpha blending: the colour behind, at a screen position
 * moved by the wave that moves the water's texture, mixed with the water's own
 * by the opacity. Where what is behind that position is nearer than the water
 * (something standing in front of it) the position isn't moved, so that it
 * doesn't smear into the water.
 * @see FTEQW engine/client/renderer.c r_waterstyle (2: refraction)
 */
function _refractTurb(
  material: MeshBasicNodeMaterial,
  ripple: Node<"vec2">,
  water: Vec4Node,
): void {
  const moved = screenUV.add(ripple.mul(_REFRACT_SCALE));
  const nearer = viewDepthCopy(moved).r.lessThan(_fragmentDepth());
  const behind = viewColourCopy(select(nearer, screenUV, moved)).rgb;
  // The fog is the water's alone: what is behind it has its own already
  const factor = _sceneFogFactor();
  const fogged = _fromSRGB(
    mix(_toSRGB(water.rgb), _uSceneFogColor, factor),
  );
  const surface = select(_uSceneFogDensity.greaterThan(0), fogged, water.rgb);
  material.colorNode = vec4(mix(behind, surface, materialOpacity), 1.0);
  material.fog = false;
  // the opacity is in the mix, and nothing is blended over what it mixed
  material.opacityNode = float(1.0);
  material.blending = THREE.NoBlending;
  material.transparent = true;
}

// Sky Surfaces (Dual-Layer Scrolling Sky & Cubemap Skybox)

interface SkyMaterialOptions {
  map: THREE.Texture | null;
  layer: "solid" | "alpha";
  fallbackColor?: number;
}

const _uSkyAlpha: FloatUniform = uniform(1).setGroup(renderGroup);

/** r_skyalpha: the alpha layer's opacity (QuakeSpasm Sky_DrawFaceQuad). */
export function glSetSkyAlpha(value: number): void {
  _uSkyAlpha.value = Math.min(Math.max(value, 0), 1);
}

const _uFastSkyColor: Vec3Uniform = uniform(new THREE.Vector3(0, 0, 0))
  .setGroup(renderGroup);

/** r_fastsky's colour, sRGB [0, 1]. */
export function glSetFastSkyColor(r: number, g: number, b: number): void {
  _uFastSkyColor.value.set(r, g, b);
}

export function glCreateFastSkyMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    side: THREE.DoubleSide,
    fog: false,
  });
  material.lights = false;
  material.colorNode = vec4(_fromSRGB(_uFastSkyColor), 1.0);
  material.userData = { quakeKind: "sky-fast" };
  return material;
}

/**
 * Creates a TSL MeshBasicNodeMaterial for Quake's dual-layer scrolling sky
 * (gl_warp.c EmitSkyPolys) with Ironwail's flat r_skyfog mix.
 */
export function glCreateSkyMaterial(
  options: SkyMaterialOptions,
): MeshBasicNodeMaterial {
  const map = options.map ?? null;
  const isAlpha = options.layer === "alpha";
  const speedUniform = isAlpha ? _uAlphaSkySpeed : _uSolidSkySpeed;
  const fallbackHex = options.fallbackColor ?? 0x3366aa;

  const material = new MeshBasicNodeMaterial({
    map,
    color: map !== null ? 0xffffff : fallbackHex,
    side: THREE.DoubleSide,
    transparent: isAlpha,
    alphaTest: isAlpha ? 0.05 : 0,
    fog: false,
  });
  material.lights = false;
  // The cut moves with r_skyalpha, so a faint layer keeps its shape: QuakeSpasm
  // blends it with no alpha test (gl_sky.c Sky_DrawFaceQuad)
  if (isAlpha) material.alphaTestNode = float(0.05).mul(_uSkyAlpha);

  if (map !== null) {
    // Only the (linear) view direction is a varying; the normalisation, scale
    // and scroll are per fragment, so gl_subdivide_size does not show in the
    // picture (@see Ironwail Quake/gl_shaders.h sky_layers_vertex_shader and
    // sky_layers_fragment_shader; Quake Info Pool bug #148 "sky ripples").
    const delta = positionLocal.sub(_uSkyOrigin);
    const flatDir = varying(
      vec3(delta.x, delta.y, delta.z.mul(3.0)),
      "vSkyDir",
    );
    const scale = float(6.0 * 63.0).div(max(length(flatDir), float(0.0001)));
    const skyUv = vec2(flatDir.x, flatDir.y).mul(scale).add(speedUniform).mul(
      1.0 / 128.0,
    );
    const sample = texture(map, skyUv);
    const fogged = mix(_toSRGB(sample.rgb), _uSkyFog.xyz, _uSkyFog.w);
    material.colorNode = vec4(
      _fromSRGB(fogged),
      isAlpha ? sample.a.mul(_uSkyAlpha) : sample.a,
    );
  } else {
    const fb = color(fallbackHex);
    const fogged = mix(
      _toSRGB(vec3(fb.r, fb.g, fb.b)),
      _uSkyFog.xyz,
      _uSkyFog.w,
    );
    material.colorNode = vec4(_fromSRGB(fogged), 1.0);
  }

  material.userData = {
    quakeKind: isAlpha ? "sky-alpha" : "sky-solid",
  };

  return material;
}

// The box's wind (frontend/sky.ts skySetupFrame)
const _uSkyWindDir: Vec3Uniform = uniform(new THREE.Vector3(0, 0, 0))
  .setGroup(renderGroup);
const _uSkyWindPhase: FloatUniform = uniform(0).setGroup(renderGroup);

/** view.skyWind. x is negated, as cubeTexture negates the direction's. */
export function glSetSkyWind(wind: Float32Array): void {
  _uSkyWindDir.value.set(-wind[0], wind[1], wind[2]);
  _uSkyWindPhase.value = wind[3];
}

export type SkyBoxNodeMaterial = MeshBasicNodeMaterial & {
  userData: {
    quakeKind: "skybox";
    /** One sample of the box, or three with wind */
    cubeTexNodes: CubeTexNode[];
  };
};

/**
 * Creates a TSL MeshBasicNodeMaterial for Ironwail's skybox cubemap surfaces
 * with flat r_skyfog blending. With `wind`, two samples scrolled along the
 * wind cross-fade over the box by their alpha (Ironwail Quake/gl_shaders.h
 * sky_cubemap_fragment_shader, ANIM).
 */
export function glCreateSkyBoxMaterial(
  cubemap: THREE.CubeTexture,
  wind = false,
): SkyBoxNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    side: THREE.DoubleSide,
    fog: false,
  }) as SkyBoxNodeMaterial;
  material.lights = false;

  // Ironwail's direction is (-y, z, x). cubeTexture negates x for a
  // CubeTexture (three's left-handed cube map convention; CubeTextureNode
  // setupUV), so x is passed un-negated to sample the face Ironwail does.
  const delta = positionLocal.sub(_uSkyOrigin);
  const skyDir = varying(
    vec3(delta.y, delta.z, delta.x),
    "vSkyBoxDir",
  );
  const cubeTexNode = cubeTexture(cubemap, skyDir);
  const cubeTexNodes = [cubeTexNode];
  let sky = _toSRGB(cubeTexNode.rgb);
  if (wind) {
    const dir = normalize(skyDir);
    const t1 = _uSkyWindPhase;
    const t2 = fract(t1).sub(0.5);
    const blend = abs(t1.mul(2.0));
    const layer1 = cubeTexture(cubemap, dir.add(_uSkyWindDir.mul(t1)));
    const layer2 = cubeTexture(cubemap, dir.add(_uSkyWindDir.mul(t2)));
    cubeTexNodes.push(layer1, layer2);
    const alpha1 = layer1.a.mul(float(1.0).sub(blend));
    const alpha2 = layer2.a.mul(blend);
    sky = sky.mul(float(1.0).sub(alpha1.add(alpha2)))
      .add(_toSRGB(layer1.rgb).mul(alpha1))
      .add(_toSRGB(layer2.rgb).mul(alpha2));
  }
  const fogged = mix(sky, _uSkyFog.xyz, _uSkyFog.w);
  material.colorNode = vec4(_fromSRGB(fogged), 1.0);

  material.userData = {
    quakeKind: "skybox",
    cubeTexNodes,
  };

  return material;
}

export function glSetSkyBoxCubemap(
  material: SkyBoxNodeMaterial,
  cubemap: THREE.CubeTexture,
): void {
  const nodes = material.userData.cubeTexNodes;
  for (let i = 0; i < nodes.length; i++) nodes[i].value = cubemap;
}
