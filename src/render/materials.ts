// Origin: Icaro; WinQuake/gl_warp.c; WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h
// Unified Three.js r187 TSL NodeMaterial system for WebGPURenderer
// (WebGPU WGSL + automatic WebGL2 GLSL fallback).
// Replaces all legacy onBeforeCompile / GL_PatchShader / raw GLSL ShaderMaterial
// code with typed TSL node graphs.

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import {
  type CubeTextureNode,
  MeshBasicNodeMaterial,
  type Node,
  NodeMaterial,
  SpriteNodeMaterial,
  type TextureNode,
  type UniformArrayNode,
  type UniformNode,
} from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  abs,
  all,
  attribute,
  bitAnd,
  bitOr,
  bitXor,
  cameraFar,
  cameraNear,
  cameraProjectionMatrix,
  clamp,
  color,
  convertColorSpace,
  cubeTexture,
  densityFogFactor,
  Discard,
  dot,
  float,
  floor,
  Fn,
  fwidth,
  greaterThan,
  If,
  instancedDynamicBufferAttribute,
  int,
  ivec2,
  ivec3,
  length,
  Loop,
  materialOpacity,
  max,
  min,
  mix,
  modelViewMatrix,
  modelViewProjection,
  normalLocal,
  output,
  PI,
  positionLocal,
  positionView,
  pow,
  renderGroup,
  screenUV,
  select,
  shiftLeft,
  shiftRight,
  sin,
  sqrt,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  texture,
  textureLoad,
  trunc,
  uint,
  uniform,
  uniformArray,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
  viewportCoordinate,
  viewZToPerspectiveDepth,
} from "three/tsl";
import type { ParticleBlend } from "../fx/particle_type.ts";
import { viewColourCopy, viewDepthCopy } from "./view_copy.ts";

type FloatUniform = UniformNode<"float", number>;
type Vec3Uniform = UniformNode<"vec3", THREE.Vector3>;
type Vec2Uniform = UniformNode<"vec2", THREE.Vector2>;
type Vec4Uniform = UniformNode<"vec4", THREE.Vector4>;
type ColorUniform = UniformNode<"color", THREE.Color>;
type Mat4Uniform = UniformNode<"mat4", THREE.Matrix4>;
type TexNode = TextureNode<"vec4">;
type CubeTexNode = CubeTextureNode;

type FloatNode = Node<"float">;
type Vec3Node = Node<"vec3">;
type Vec4Node = Node<"vec4">;
type IVec2Node = Node<"ivec2">;

// Typed sRGB OETF/EOTF wrappers (@types/three returns a bare Node)
function _toSRGB(rgb: Parameters<typeof sRGBTransferOETF>[0]): Vec3Node {
  return sRGBTransferOETF(rgb) as Vec3Node;
}

function _fromSRGB(rgb: Parameters<typeof sRGBTransferEOTF>[0]): Vec3Node {
  return sRGBTransferEOTF(rgb) as Vec3Node;
}

// Fallback 1x1 textures (lazy-allocated once, Golden Rule #4)
let _whiteTex: THREE.DataTexture | null = null;
let _blackTex: THREE.DataTexture | null = null;

function _getWhiteTexture(): THREE.DataTexture {
  if (_whiteTex === null) {
    _whiteTex = new THREE.DataTexture(
      new Uint8Array([255, 255, 255, 255]),
      1,
      1,
      THREE.RGBAFormat,
    );
    _whiteTex.colorSpace = THREE.SRGBColorSpace;
    _whiteTex.needsUpdate = true;
  }
  return _whiteTex;
}

function _getBlackTexture(): THREE.DataTexture {
  if (_blackTex === null) {
    _blackTex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat,
    );
    _blackTex.colorSpace = THREE.SRGBColorSpace;
    _blackTex.needsUpdate = true;
  }
  return _blackTex;
}

// What a world material samples while it has no diffuse or fullbright map
let _noDiffuseTex: THREE.DataTexture | null = null;
let _noFullbrightTex: THREE.DataTexture | null = null;

/**
 * One texel for a map a world material doesn't have yet, wrapped and filtered
 * like a world texture. An animation can put a real map there later, and
 * three's WebGPU shader keeps the wrap and filtering of the texture it was
 * compiled with: one that is nearest both ways is read without a sampler
 * (WGSLNodeBuilder.isUnfilterable) with the wrap written into the shader, so
 * after a clamped one the real map would show on its first repeat only. With
 * one level the mipmap filter changes nothing else.
 */
function _worldPlaceholder(value: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(4).fill(value),
    1,
    1,
    THREE.RGBAFormat,
  );
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.NearestMipmapNearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function _getNoDiffuseTexture(): THREE.DataTexture {
  if (_noDiffuseTex === null) _noDiffuseTex = _worldPlaceholder(255);
  return _noDiffuseTex;
}

function _getNoFullbrightTexture(): THREE.DataTexture {
  if (_noFullbrightTex === null) _noFullbrightTex = _worldPlaceholder(0);
  return _noFullbrightTex;
}

// Shared engine-wide TSL uniforms (allocated once, Golden Rule #4). Each is set
// before a render() call, so all are in the render group: one buffer written
// once a render(), not one rewritten for every object that reads it.
const _uLightmapOnly: FloatUniform = uniform(0).setGroup(renderGroup);
const _uLightmapScale: FloatUniform = uniform(1).setGroup(renderGroup);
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
const _uParticleUnits: FloatUniform = uniform(1).setGroup(renderGroup);
const _uFullbrights: FloatUniform = uniform(1).setGroup(renderGroup);

export function glSetLightmapOnly(value: number): void {
  _uLightmapOnly.value = value;
}

/** gl_fullbrights, 0 or 1 */
export function glSetFullbrights(value: number): void {
  _uFullbrights.value = value;
}

// A world texture's base has black where its fullbright layer has the colour.
// With gl_fullbrights 0 the layer is added back before the light, as
// QuakeSpasm reloads the texture with the whole palette. The layer's alpha is
// 1 for that split and 0 for an external glow image, which is dropped.
function _worldTexel(base: Vec3Node, layer: TexNode): Vec3Node {
  return base.add(
    layer.rgb.mul(layer.a).mul(float(1.0).sub(_uFullbrights)),
  );
}

export function glSetLightmapScale(value: number): void {
  _uLightmapScale.value = value;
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

// Scene fog (scene_passes.ts rSetupFog sets scene.fogNode to this). three's own
// FogExp2 node mixes in the linear working space, before the output
// conversion. Ironwail and GLQuake mix in display space, as dev's
// WebGLRenderer did (fog_fragment after colorspace_fragment), so the mix is
// done on sRGB-encoded values here, as the sky's r_skyfog is.
const _uSceneFogColor: Vec3Uniform = uniform(new THREE.Vector3(0, 0, 0))
  .setGroup(
    renderGroup,
  );
const _uSceneFogDensity: FloatUniform = uniform(0.0).setGroup(
  renderGroup,
);
let _sceneFogNode: Vec4Node | null = null;

/** Fog colour in sRGB [0, 1] and the FogExp2 density (per unit of depth) */
export function glSetSceneFog(
  r: number,
  g: number,
  b: number,
  density: number,
): void {
  _uSceneFogColor.value.set(r, g, b);
  _uSceneFogDensity.value = density;
}

/**
 * The fog node for scene.fogNode, made once. While the density is 0 (the fog
 * is off) it passes the colour through untouched, not round-tripped through
 * sRGB.
 */
export function glGetSceneFogNode(): Vec4Node {
  if (_sceneFogNode === null) {
    const factor = densityFogFactor(_uSceneFogDensity);
    const mixed = mix(_toSRGB(output.rgb), _uSceneFogColor, factor);
    _sceneFogNode = select(
      _uSceneFogDensity.greaterThan(0),
      vec4(_fromSRGB(mixed), output.a),
      output,
    );
  }
  return _sceneFogNode;
}

export function glSetParticleUnits(value: number): void {
  _uParticleUnits.value = value;
}

// Lightmaps (used by sections 1 and 2)
//
// A lightmap block holds each surface's samples by style, and the fragment
// shader combines them with the styles' current values, so an animated or
// interpolated lightstyle rebuilds and uploads nothing (Ironwail gl_shaders.h
// world shader at 3fa96fe; r_brush.c GL_FillSurfaceLightmap). Dynamic lights
// are still added on the CPU, into a plane of their own (lightmap.ts).
//
// Planes are RGBA textures (or texture arrays) of the same layout:
// - mono lighting: one plane, r g b a the samples of the surface's styles[0..3]
// - coloured (.lit), a surface with 1 or 2 styles: plane k's rgb is the RGB of
//   its style k
// - coloured, 3 or 4 styles: plane c's r g b a are channel c (r, g, b) of
//   styles[0..3], Ironwail's transposed layout, so it takes 3 fetches, not 4
//
// Deliberate deviation from QuakeSpasm r_brush.c R_BuildLightMap: it floors and
// clamps each luxel to a byte before GL filters them; here the samples are
// filtered, summed and then clamped, as in Ironwail.

/** The textures of one lightmap block, or of one array of blocks. */
export interface LightmapTextures {
  /** one byte a sample (no model has a .lit) */
  mono: boolean;
  /** the style planes: 1 when mono, else 1 to 3 */
  styles: THREE.Texture[];
  /** the dynamic lights' plane, already scaled to light; null without one */
  dlight: THREE.Texture | null;
}

// d_lightstylevalue / 256 (or / 128 without gl_overbright), as Ironwail's
// lightstyle buffer; 255 (no style) is 0. In the render group: set once a
// frame, whatever the number of materials.
const _lightstyleValues: number[] = new Array(256).fill(264 / 256);
_lightstyleValues[255] = 0;
const _uLightstyles = uniformArray<"float">(_lightstyleValues, "float")
  .setGroup(renderGroup);
// > 0: every luxel has this light (r_fullbright, a world without light data)
const _uFullLight: FloatUniform = uniform(0).setGroup(renderGroup);
// > 0: a surface drawn this frame has dynamic light in the dlight plane
const _uDynamicLightmaps: FloatUniform = uniform(0).setGroup(renderGroup);

/** Sets the styles' values from dLightStyleValue, each over divisor. */
export function glSetLightstyles(
  values: ArrayLike<number>,
  divisor: number,
): void {
  for (let i = 0; i < 255; i++) _lightstyleValues[i] = values[i] / divisor;
}

export function glGetLightstyle(style: number): number {
  return _lightstyleValues[style];
}

export function glSetFullLight(value: number): void {
  _uFullLight.value = value;
}

export function glGetFullLight(): number {
  return _uFullLight.value;
}

export function glSetDynamicLightmaps(active: boolean): void {
  _uDynamicLightmaps.value = active ? 1 : 0;
}

export function glGetDynamicLightmaps(): boolean {
  return _uDynamicLightmaps.value > 0;
}

/**
 * The light of a lit fragment at uv1, times the gl_overbright scale. The
 * geometry carries lmStyles (the surface's four style bytes, normalized);
 * layer is the block's layer when the textures are arrays. Fetches inside a
 * branch name level 0 (a lightmap has no other): WGSL allows no derivatives
 * there.
 */
function _quakeLightNode(
  lightmap: LightmapTextures,
  layer: Node<"int"> | null,
): { light: Vec3Node; base: TexNode } {
  const lmUv = uv(1);
  const planes = lightmap.styles.map((t) => {
    const node: TexNode = texture(t, lmUv);
    return layer !== null ? node.depth(layer) : node;
  });
  const sample = (node: TexNode): TexNode => node.level(int(0));

  // 0.5 over the byte, for int()
  const styles = attribute("lmStyles", "vec4").mul(255.0).add(0.5);
  const value = (style: FloatNode): FloatNode =>
    _uLightstyles.element(int(style)).x;
  const scales = varying(vec4(
    value(styles.x),
    value(styles.y),
    value(styles.z),
    value(styles.w),
  ));
  // 0: one style, 1: two, 2: three or four (the transposed layout)
  const kind = !lightmap.mono && planes.length > 1 ?
    varying(int(select(
      styles.z.lessThan(255.0),
      int(2),
      select(styles.y.lessThan(255.0), int(1), int(0)),
    ))) :
    null;
  const dlight = lightmap.dlight === null ? null : (
    layer !== null ?
      texture(lightmap.dlight, lmUv).depth(layer) :
      texture(lightmap.dlight, lmUv)
  );

  const light = Fn(() => {
    const sum = vec3(0.0).toVar();
    if (lightmap.mono) {
      sum.assign(vec3(dot(sample(planes[0]), scales)));
    } else if (kind === null) {
      sum.assign(sample(planes[0]).rgb.mul(scales.x));
    } else {
      const two = () => {
        sum.assign(
          sample(planes[0]).rgb.mul(scales.x)
            .add(sample(planes[1]).rgb.mul(scales.y)),
        );
      };
      const first = If(kind.equal(int(0)), () => {
        sum.assign(sample(planes[0]).rgb.mul(scales.x));
      });
      if (planes.length === 2) {
        first.Else(two);
      } else {
        first.ElseIf(kind.equal(int(1)), two).Else(() => {
          sum.assign(vec3(
            dot(sample(planes[0]), scales),
            dot(sample(planes[1]), scales),
            dot(sample(planes[2]), scales),
          ));
        });
      }
    }
    if (dlight !== null) {
      If(_uDynamicLightmaps.greaterThan(0.0), () => {
        sum.addAssign(sample(dlight).rgb);
      });
    }
    return select(
      _uFullLight.greaterThan(0.0),
      vec3(_uFullLight),
      min(sum, vec3(1.0)),
    );
  })();

  return { light: light.mul(_uLightmapScale), base: planes[0] };
}

// 1. World & Brush BSP Surfaces

interface WorldMaterialOptions {
  diffuseMap: THREE.Texture | null;
  lightmap?: LightmapTextures | null;
  fullbrightMap?: THREE.Texture | null;
  underwater?: boolean;
  alphaTest?: number;
}

interface WorldMaterialState {
  diffuseTexNode: TexNode;
  uHasDiffuse: FloatUniform;
  fullbrightTexNode: TexNode | null;
  uHasFullbright: FloatUniform | null;
  lightmapTexNode: TexNode | null;
  underwater: boolean;
  fullbrightMap: THREE.Texture | null;
}

export type WorldNodeMaterial = MeshBasicNodeMaterial & {
  userData: {
    quakeKind: "world";
    quakeWorld: WorldMaterialState;
  };
};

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
 */
export function glCreateWorldMaterial(
  options: WorldMaterialOptions,
): WorldNodeMaterial {
  const diffuseMap = options.diffuseMap ?? null;
  const lightmap = options.lightmap ?? null;
  const lightmapTex = lightmap !== null ? lightmap.styles[0] : null;
  const fullbrightMap = options.fullbrightMap ?? null;
  const underwater = options.underwater === true;
  const alphaTest = options.alphaTest ?? 0;

  if (lightmapTex !== null) {
    lightmapTex.channel = 1;
  }

  const material = new MeshBasicNodeMaterial({
    map: diffuseMap,
    lightMap: lightmapTex,
    alphaTest,
    fog: true,
  }) as WorldNodeMaterial;
  // Disable built-in lighting so Three.js never applies BasicLightMapNode or
  // scene lights on top of our explicit Quake display-space lightmap combine.
  material.lights = false;

  const diffuseTexNode: TexNode = texture(
    diffuseMap ?? _getNoDiffuseTexture(),
    uv(),
  );
  const uHasDiffuse: FloatUniform = uniform(diffuseMap !== null ? 1 : 0);

  let lightmapTexNode: TexNode | null = null;
  let fullbrightTexNode: TexNode | null = null;
  let uHasFullbright: FloatUniform | null = null;

  if (lightmap !== null) {
    const { light: quakeLight, base } = _quakeLightNode(lightmap, null);
    lightmapTexNode = base;
    fullbrightTexNode = texture(
      fullbrightMap ?? _getNoFullbrightTexture(),
      uv(),
    );
    uHasFullbright = uniform(fullbrightMap !== null ? 1 : 0);

    const diffuseRgb = mix(vec3(1.0), diffuseTexNode.rgb, uHasDiffuse);
    const diffuseAlpha = mix(float(1.0), diffuseTexNode.a, uHasDiffuse);

    const encodedTexel = mix(
      _toSRGB(
        _worldTexel(diffuseRgb, fullbrightTexNode),
      ),
      vec3(1.0),
      _uLightmapOnly,
    );
    const fbEncoded = _toSRGB(fullbrightTexNode.rgb)
      .mul(uHasFullbright)
      .mul(_uFullbrights)
      .mul(float(1.0).sub(_uLightmapOnly));
    const combined = min(
      encodedTexel.mul(quakeLight).add(fbEncoded),
      vec3(1.0),
    );
    material.colorNode = vec4(_fromSRGB(combined), diffuseAlpha);
  } else {
    const diffuseRgb = mix(vec3(1.0), diffuseTexNode.rgb, uHasDiffuse);
    const diffuseAlpha = mix(float(1.0), diffuseTexNode.a, uHasDiffuse);
    material.colorNode = vec4(diffuseRgb, diffuseAlpha);
  }

  if (underwater) {
    material.positionNode = _buildUnderwaterPositionNode();
  }

  material.userData = {
    quakeKind: "world",
    quakeWorld: {
      diffuseTexNode,
      uHasDiffuse,
      fullbrightTexNode,
      uHasFullbright,
      lightmapTexNode,
      underwater,
      fullbrightMap,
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
 * Updates diffuse and fullbright textures on an animated world material in
 * place without triggering a shader recompile. Returns true when changed.
 */
export function glUpdateWorldMaterialTextures(
  material: THREE.Material,
  diffuse: THREE.Texture | null,
  fullbright: THREE.Texture | null,
): boolean {
  const mat = material as Partial<WorldNodeMaterial>;
  const state = mat.userData?.quakeWorld;
  if (state === undefined) {
    const basic = material as THREE.MeshBasicMaterial;
    if (basic.map === diffuse) return false;
    basic.map = diffuse;
    basic.needsUpdate = true;
    return true;
  }

  const nextFb = state.fullbrightTexNode !== null ? fullbright : null;
  if (mat.map === diffuse && state.fullbrightMap === nextFb) {
    return false;
  }

  mat.map = diffuse;
  state.diffuseTexNode.value = diffuse ?? _getNoDiffuseTexture();
  state.uHasDiffuse.value = diffuse !== null ? 1 : 0;

  if (state.fullbrightTexNode !== null && state.uHasFullbright !== null) {
    state.fullbrightMap = nextFb;
    state.fullbrightTexNode.value = nextFb ?? _getNoFullbrightTexture();
    state.uHasFullbright.value = nextFb !== null ? 1 : 0;
  }

  return true;
}

// 2. Turbulent Liquid Surfaces (r_litwater 0 and r_litwater 1)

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

  // Vertex-evaluated turbulence matching gl_warp.c EmitWaterPolys (256-step
  // quantized sine table):
  //   warped = (uv + 8 * sin(trunc((uv.yx * 0.125 + time) * (128 / PI)) * (PI / 128))) / 64
  const baseUv = uv();
  const turbIdx = trunc(
    vec2(baseUv.y, baseUv.x)
      .mul(0.125)
      .add(_uTurbTime)
      .mul(float(128.0).div(PI)),
  );
  const turbUv = varying(
    baseUv.add(sin(turbIdx.mul(PI.div(128.0))).mul(8.0)).mul(1.0 / 64.0),
    "vTurbUv",
  );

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
    _refractTurb(material, turbIdx, material.colorNode as Vec4Node);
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
  turbIdx: Node<"vec2">,
  water: Vec4Node,
): void {
  const ripple = varying(sin(turbIdx.mul(PI.div(128.0))), "vRipple");
  const moved = screenUV.add(ripple.mul(_REFRACT_SCALE));
  const nearer = viewDepthCopy(moved).r.lessThan(_fragmentDepth());
  const behind = viewColourCopy(select(nearer, screenUV, moved)).rgb;
  // The fog is the water's alone: what is behind it has its own already
  const factor = densityFogFactor(_uSceneFogDensity);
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

// 3. Sky Surfaces (Dual-Layer Scrolling Sky & Cubemap Skybox)

interface SkyMaterialOptions {
  map: THREE.Texture | null;
  layer: "solid" | "alpha";
  fallbackColor?: number;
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
    material.colorNode = vec4(_fromSRGB(fogged), sample.a);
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

export type SkyBoxNodeMaterial = MeshBasicNodeMaterial & {
  userData: {
    quakeKind: "skybox";
    cubeTexNode: CubeTexNode;
  };
};

/**
 * Creates a TSL MeshBasicNodeMaterial for Ironwail's skybox cubemap surfaces
 * with flat r_skyfog blending.
 */
export function glCreateSkyBoxMaterial(
  cubemap: THREE.CubeTexture,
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
  const fogged = mix(
    _toSRGB(cubeTexNode.rgb),
    _uSkyFog.xyz,
    _uSkyFog.w,
  );
  material.colorNode = vec4(_fromSRGB(fogged), 1.0);

  material.userData = {
    quakeKind: "skybox",
    cubeTexNode,
  };

  return material;
}

export function glSetSkyBoxCubemap(
  material: SkyBoxNodeMaterial,
  cubemap: THREE.CubeTexture,
): void {
  material.userData.cubeTexNode.value = cubemap;
}

// 4. Alias & MD5 Models (GPU Pose Lerp + GPU Directional Vertex Lighting)

interface AliasMaterialOptions {
  map?: THREE.Texture | null;
  fullbrightMap?: THREE.Texture | null;
  color?: THREE.ColorRepresentation;
  alphaTest?: number;
  hasLighting?: boolean;
  lerpEnabled?: boolean;
  /** Skin on the GPU from a bone texture (MD5 and IQM models) */
  skinned?: boolean;
}

/** Texels per row of a bone texture (`skeleton_draw.ts` builds it that wide). */
export const BONE_TEXTURE_WIDTH = 1024;
const BONE_TEXTURE_SHIFT = 10;

// A 1x1 bone texture for a skinned material that has no model yet
let _boneDummyTex: THREE.DataTexture | null = null;

function _getBoneDummyTexture(): THREE.DataTexture {
  if (_boneDummyTex === null) {
    _boneDummyTex = new THREE.DataTexture(
      new Float32Array([1, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    _boneDummyTex.minFilter = THREE.NearestFilter;
    _boneDummyTex.magFilter = THREE.NearestFilter;
    _boneDummyTex.generateMipmaps = false;
    _boneDummyTex.needsUpdate = true;
  }
  return _boneDummyTex;
}

// Shared viewmodel depth node (maps perspective depth [0, 1] -> [0, 0.3],
// matching GLQuake's glDepthRange(0, 0.3) on both WebGPU and WebGL2).
let _viewmodelDepthNode: FloatNode | null = null;

function _getViewmodelDepthNode(): FloatNode {
  if (_viewmodelDepthNode === null) {
    _viewmodelDepthNode = float(
      viewZToPerspectiveDepth(positionView.z, cameraNear, cameraFar),
    ).mul(0.3);
  }
  return _viewmodelDepthNode;
}

// Ironwail alias vertex shader directional shading function:
//   d = dot(normal, shadevector)
//   return d < 0 ? 1 + d * (13 / 44) : 1 + d
function _aliasShadeDot(
  normalNode: Vec3Node,
  shadeVecNode: Vec3Uniform,
): FloatNode {
  const d = dot(normalNode, shadeVecNode);
  return select(
    d.lessThan(0.0),
    float(1.0).add(d.mul(13.0 / 44.0)),
    float(1.0).add(d),
  );
}

// Ironwail alias vertex shader skinning (r_alias.c, MD5 and IQM models):
// each vertex's four influences are 3x4 matrices fetched from the bone
// texture, three texels (rows) a matrix, for the two poses the entity is
// between. The posed position and normal are the weighted sum of the
// blended matrices applied to the bind-pose vertex. Joint indexes and weights
// come as the float attributes boneIdx and boneWt (vec4).
function _skinAliasVertex(
  boneTex: TexNode,
  basePose1: FloatUniform,
  basePose2: FloatUniform,
  lerp: FloatUniform,
): { position: Vec3Node; normal: Vec3Node } {
  const boneIdx = attribute("boneIdx", "vec4");
  const boneWt = attribute("boneWt", "vec4");
  const start1 = int(basePose1);
  const start2 = int(basePose2);
  const row = (texel: Node<"int">): Vec4Node =>
    boneTex.load(
      ivec2(
        bitAnd(texel, BONE_TEXTURE_WIDTH - 1),
        shiftRight(texel, BONE_TEXTURE_SHIFT),
      ),
    );

  let m0: Vec4Node = vec4(0.0);
  let m1: Vec4Node = vec4(0.0);
  let m2: Vec4Node = vec4(0.0);
  const idx = [boneIdx.x, boneIdx.y, boneIdx.z, boneIdx.w];
  const wt = [boneWt.x, boneWt.y, boneWt.z, boneWt.w];
  for (let k = 0; k < 4; k++) {
    const joint3 = int(idx[k].add(0.5)).mul(3);
    const a = start1.add(joint3);
    const b = start2.add(joint3);
    m0 = m0.add(mix(row(a), row(b), lerp).mul(wt[k]));
    m1 = m1.add(mix(row(a.add(1)), row(b.add(1)), lerp).mul(wt[k]));
    m2 = m2.add(mix(row(a.add(2)), row(b.add(2)), lerp).mul(wt[k]));
  }

  const p = positionLocal;
  const position = vec3(
    dot(m0.xyz, p).add(m0.w),
    dot(m1.xyz, p).add(m1.w),
    dot(m2.xyz, p).add(m2.w),
  );
  const n = normalLocal;
  const skinned = vec3(dot(m0.xyz, n), dot(m1.xyz, n), dot(m2.xyz, n));
  // a zero vector stays zero (md5SkinPose)
  const normal = skinned.div(max(length(skinned), 1e-6));
  return { position, normal };
}

/**
 * TSL MeshBasicNodeMaterial for Quake MDL alias models and Ironwail MD5
 * replacements:
 * - GPU vertex pose interpolation between attribute("pose1") and positionLocal
 *   controlled by uLerp (1.0 when not lerping).
 * - GPU directional vertex lighting using Ironwail's anorm_dots formula over
 *   attribute("normal1") and normalLocal, replacing per-entity CPU vertex
 *   color loops and per-frame DynamicDrawUsage VBO uploads.
 * - Display-space GL_MODULATE, gl_overbright_models 2x scaling, fullbright skin
 *   mask, MF_HOLEY alphaTest, entity alpha (opacity), and native scene.fog.
 */
export class AliasMaterial extends MeshBasicNodeMaterial {
  readonly isAliasMaterial = true;
  private _diffuseTexNode: TexNode;
  private _fullbrightTexNode: TexNode;
  private _uHasMap: FloatUniform;
  private _uHasFullbright: FloatUniform;
  private _uBaseColor: ColorUniform;
  private _uShadeColor: Vec3Uniform;
  private _uShadeVector: Vec3Uniform;
  private _uOverbrightModels: FloatUniform;
  private _uLitEnabled: FloatUniform;
  private _uLerp: FloatUniform;
  private _fullbrightMap: THREE.Texture | null = null;
  private _hasLighting = true;
  private _viewmodelDepth = false;
  // GPU skinning (options.skinned): the bone texture and the first texel of
  // the two poses the bones are blended between
  private _skinned = false;
  private _boneTexNode: TexNode | null = null;
  private _uBasePose1: FloatUniform | null = null;
  private _uBasePose2: FloatUniform | null = null;

  constructor(options: AliasMaterialOptions = {}) {
    const skinMap = options.map ?? null;
    const baseColor = options.color !== undefined ?
      new THREE.Color(options.color) :
      new THREE.Color(0xffffff);
    const hasLighting = options.hasLighting !== false;

    super({
      map: skinMap,
      color: baseColor,
      alphaTest: options.alphaTest ?? 0,
      fog: true,
    });
    this.lights = false;
    this._hasLighting = hasLighting;

    this._diffuseTexNode = texture(skinMap ?? _getWhiteTexture(), uv());
    this._fullbrightTexNode = texture(
      options.fullbrightMap ?? _getBlackTexture(),
      uv(),
    );
    this._fullbrightMap = options.fullbrightMap ?? null;
    this._uHasMap = uniform(skinMap !== null ? 1 : 0);
    this._uHasFullbright = uniform(this._fullbrightMap !== null ? 1 : 0);
    this._uBaseColor = uniform(baseColor.clone());
    this._uShadeColor = uniform(new THREE.Vector3(1, 1, 1));
    this._uShadeVector = uniform(new THREE.Vector3(0, 0, 1));
    this._uOverbrightModels = uniform(1);
    this._uLitEnabled = uniform(hasLighting ? 1 : 0);
    this._uLerp = uniform(1);

    let shade: FloatNode;
    if (options.skinned === true) {
      this._skinned = true;
      this._boneTexNode = texture(_getBoneDummyTexture(), uv());
      this._uBasePose1 = uniform(0);
      this._uBasePose2 = uniform(0);
      const skin = _skinAliasVertex(
        this._boneTexNode,
        this._uBasePose1,
        this._uBasePose2,
        this._uLerp,
      );
      this.positionNode = skin.position;
      shade = _aliasShadeDot(skin.normal, this._uShadeVector);
    } else {
      // GPU vertex pose lerp: pose1 (previous pose) -> positionLocal (current pose)
      const pose1Pos = vec3(attribute("pose1", "vec3"));
      this.positionNode = mix(pose1Pos, positionLocal, this._uLerp);

      // GPU directional alias vertex lighting (lerped across pose1/pose2 normals)
      const dot1 = _aliasShadeDot(
        vec3(attribute("normal1", "vec3")),
        this._uShadeVector,
      );
      const dot2 = _aliasShadeDot(normalLocal, this._uShadeVector);
      shade = mix(dot1, dot2, this._uLerp);
    }
    const litShade = clamp(this._uShadeColor.mul(shade), 0.0, 1.0).mul(
      this._uOverbrightModels,
    );
    const vertexShade = mix(vec3(1.0), litShade, this._uLitEnabled);
    const vAliasShade = varying(vertexShade, "vAliasShade");

    // Fragment: display-space GL_MODULATE + clamp to 1 + fullbright mask overlay
    const baseRgb = vec3(
      this._uBaseColor.r,
      this._uBaseColor.g,
      this._uBaseColor.b,
    );
    const texRgb = mix(baseRgb, this._diffuseTexNode.rgb, this._uHasMap);
    const texAlpha = mix(float(1.0), this._diffuseTexNode.a, this._uHasMap);
    const encodedTex = _toSRGB(texRgb);
    const modulated = min(encodedTex.mul(vAliasShade), vec3(1.0));
    const fbAlpha = this._fullbrightTexNode.a.mul(this._uHasFullbright)
      .mul(_uFullbrights);
    const finalEncoded = mix(modulated, encodedTex, fbAlpha);
    this.colorNode = vec4(_fromSRGB(finalEncoded), texAlpha);

    this.userData = {
      quakeKind: "alias",
      aliasUniforms: {
        uShadeColor: this._uShadeColor,
        uShadeVector: this._uShadeVector,
        uOverbrightModels: this._uOverbrightModels,
        uLitEnabled: this._uLitEnabled,
        uLerp: this._uLerp,
        uHasMap: this._uHasMap,
        uHasFullbright: this._uHasFullbright,
      },
    };
  }

  get fullbrightMap(): THREE.Texture | null {
    return this._fullbrightMap;
  }

  set fullbrightMap(tex: THREE.Texture | null) {
    this._fullbrightMap = tex;
    this._fullbrightTexNode.value = tex ?? _getBlackTexture();
    this._uHasFullbright.value = tex !== null ? 1 : 0;
  }

  get hasLighting(): boolean {
    return this._hasLighting;
  }

  set hasLighting(enabled: boolean) {
    this._hasLighting = enabled;
    this._uLitEnabled.value = enabled ? 1 : 0;
  }

  get lerpBlend(): number {
    return this._uLerp.value;
  }

  set lerpBlend(blend: number) {
    this._uLerp.value = blend;
  }

  get shadeColor(): THREE.Vector3 {
    return this._uShadeColor.value;
  }

  get shadeVector(): THREE.Vector3 {
    return this._uShadeVector.value;
  }

  get overbrightModels(): number {
    return this._uOverbrightModels.value;
  }

  set overbrightModels(scale: number) {
    this._uOverbrightModels.value = scale;
  }

  get viewmodelDepth(): boolean {
    return this._viewmodelDepth;
  }

  /**
   * Updates the skin map, fullbright mask, base color, alphaTest, and lighting
   * toggle without recompiling the shader pipeline.
   */
  setSkin(
    skinMap: THREE.Texture | null,
    fullbright: THREE.Texture | null,
    alphaTest: number,
    hasLighting: boolean,
    baseColor?: THREE.Color,
  ): void {
    this.map = skinMap;
    this._diffuseTexNode.value = skinMap ?? _getWhiteTexture();
    this._uHasMap.value = skinMap !== null ? 1 : 0;
    this.fullbrightMap = fullbright;
    this.hasLighting = hasLighting;
    if (baseColor !== undefined) {
      this.color.copy(baseColor);
      this._uBaseColor.value.copy(baseColor);
    }
    if (this.alphaTest !== alphaTest) {
      const hadCutout = this.alphaTest > 0;
      const hasCutout = alphaTest > 0;
      this.alphaTest = alphaTest;
      if (hadCutout !== hasCutout) {
        this.needsUpdate = true;
      }
    }
  }

  /** Updates per-entity GPU lighting uniforms in O(1) (no vertex upload). */
  setLighting(
    r: number,
    g: number,
    b: number,
    sx: number,
    sy: number,
    sz: number,
    overbright: boolean,
    enabled: boolean,
  ): void {
    this._uShadeColor.value.set(r, g, b);
    this._uShadeVector.value.set(sx, sy, sz);
    this._uOverbrightModels.value = overbright ? 2.0 : 1.0;
    this._uLitEnabled.value = enabled ? 1.0 : 0.0;
    this._hasLighting = enabled;
  }

  /** Whether this material skins its vertices from a bone texture. */
  get skinned(): boolean {
    return this._skinned;
  }

  /** The bone texture the vertices are skinned from (skinned materials). */
  get boneTexture(): THREE.Texture | null {
    return this._boneTexNode !== null ? this._boneTexNode.value : null;
  }

  /**
   * Points a skinned material at a bone texture and the two poses the
   * entity is between: pose indexes into the texture, `numjoints` bones a
   * pose, and `blend` of the second.
   */
  setBones(
    boneTexture: THREE.Texture,
    numjoints: number,
    pose1: number,
    pose2: number,
    blend: number,
  ): void {
    this._boneTexNode!.value = boneTexture;
    this._uBasePose1!.value = pose1 * numjoints * 3;
    this._uBasePose2!.value = pose2 * numjoints * 3;
    this._uLerp.value = blend;
  }

  /** Enables or disables the viewmodel 0..0.3 depth compression. */
  setViewmodelDepth(enabled: boolean): void {
    if (this._viewmodelDepth === enabled) return;
    this._viewmodelDepth = enabled;
    this.depthNode = enabled ? _getViewmodelDepthNode() : null;
    this.needsUpdate = true;
  }

  override clone(): this {
    return new AliasMaterial({ skinned: this._skinned }).copy(this) as this;
  }

  override copy(source: THREE.Material): this {
    super.copy(source);
    if (source instanceof AliasMaterial) {
      // Share the source's uniform/texture nodes so transparent clones
      // (entity_alpha.ts) automatically observe per-frame pose lerp, skin
      // animation, and GPU lighting updates made on the entity's material.
      this._diffuseTexNode = source._diffuseTexNode;
      this._fullbrightTexNode = source._fullbrightTexNode;
      this._uHasMap = source._uHasMap;
      this._uHasFullbright = source._uHasFullbright;
      this._uBaseColor = source._uBaseColor;
      this._uShadeColor = source._uShadeColor;
      this._uShadeVector = source._uShadeVector;
      this._uOverbrightModels = source._uOverbrightModels;
      this._uLitEnabled = source._uLitEnabled;
      this._uLerp = source._uLerp;
      this._fullbrightMap = source._fullbrightMap;
      this._hasLighting = source._hasLighting;
      this._viewmodelDepth = source._viewmodelDepth;
      this._skinned = source._skinned;
      this._boneTexNode = source._boneTexNode;
      this._uBasePose1 = source._uBasePose1;
      this._uBasePose2 = source._uBasePose2;
      this.depthNode = source.depthNode;
      this.positionNode = source.positionNode;
      this.colorNode = source.colorNode;
      this.userData = {
        quakeKind: "alias",
        aliasUniforms: source.userData.aliasUniforms,
      };
    }
    return this;
  }
}

export function glCreateAliasMaterial(
  options: AliasMaterialOptions = {},
): AliasMaterial {
  return new AliasMaterial(options);
}

/**
 * Skeletal models (an MD5 replacement, an IQM) skin on the GPU, from a bone
 * texture, in one pipeline of their own; their lighting, skins, fog and
 * alpha are the .mdl material's.
 */
export function glCreateMD5Material(
  options: AliasMaterialOptions = {},
): AliasMaterial {
  return new AliasMaterial({ ...options, skinned: true });
}

// 5. Sprites, Particles & Additive Dlight Coronas

export function glCreateSpriteMaterial(
  map: THREE.Texture | null,
  decal = false,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    map,
    transparent: true,
    alphaTest: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
  material.lights = false;
  if (map !== null) {
    material.colorNode = texture(map, uv());
  }
  if (decal) {
    material.polygonOffset = true;
    material.polygonOffsetFactor = -1;
    material.polygonOffsetUnits = -1;
  }
  material.userData = { quakeKind: decal ? "sprite-decal" : "sprite" };
  return material;
}

export type ParticleNodeMaterial = SpriteNodeMaterial & {
  userData: {
    quakeKind: "particle";
    texNode: TexNode;
    uSize: FloatUniform;
  };
};

/**
 * A scripted particle's material: a picture, or the soft ball or beam QSS
 * makes up for one without, times the corners' colour, blended as its type
 * says.
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_LoadTexture, PScript_DrawParticleTypes
 */
export function glCreateScriptParticleMaterial(
  source: THREE.Texture | "ball" | "beam",
  blend: ParticleBlend,
  premultiply: boolean,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    depthWrite: false,
    transparent: true,
    side: THREE.DoubleSide,
    // QSS draws every scripted particle and decal with fog off
    fog: false,
  });
  const tint = attribute("tint", "vec4");
  let colour: Vec3Node, alpha;
  if (typeof source === "string") {
    const out = uv().mul(2.0).sub(1.0);
    const square = source === "ball" ? out.dot(out) : out.y.mul(out.y);
    const shape = clamp(float(1.0).sub(square), 0.0, 1.0);
    // premultiplied as a loaded picture is, which QSS doesn't do to these:
    // its additive particles come out square without a picture
    colour = premultiply ? tint.rgb.mul(shape) : tint.rgb;
    alpha = shape.mul(tint.a);
  } else {
    const picture = texture(source, uv());
    colour = premultiply ?
      picture.rgb.mul(picture.a).mul(tint.rgb) :
      picture.rgb.mul(tint.rgb);
    alpha = picture.a.mul(tint.a);
  }
  if (blend === "blend") {
    material.colorNode = colour;
    material.opacityNode = alpha;
    return material;
  }

  const [src, dst] = SCRIPT_BLEND_FACTORS[blend];
  material.blending = THREE.CustomBlending;
  material.blendSrc = src;
  material.blendDst = dst;
  // QSS's factors cover alpha too, which nothing reads there; here the
  // canvas does, so what's behind keeps its own
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.OneFactor;
  material.colorNode = vec4(colour, alpha);
  return material;
}

/** GL's factors for each mode but "blend", which is three's normal blending */
const SCRIPT_BLEND_FACTORS = {
  blendcolour: [THREE.SrcColorFactor, THREE.OneMinusSrcColorFactor],
  adda: [THREE.SrcAlphaFactor, THREE.OneFactor],
  addc: [THREE.SrcColorFactor, THREE.OneFactor],
  subtract: [THREE.SrcAlphaFactor, THREE.OneMinusSrcColorFactor],
  invmoda: [THREE.ZeroFactor, THREE.OneMinusSrcAlphaFactor],
  invmodc: [THREE.ZeroFactor, THREE.OneMinusSrcColorFactor],
  premul: [THREE.OneFactor, THREE.OneMinusSrcAlphaFactor],
} as const;

/**
 * Creates a TSL SpriteNodeMaterial for instanced Quake particle billboards
 * (points.ts). Using instanced THREE.Sprite quads with uv() instead of
 * PointsNodeMaterial + pointUV avoids WebGPU's 1px point-primitive cap and
 * invalid WGSL gl_PointCoord emission while running identically on WebGPU
 * and WebGL2:
 * - Instanced per-particle world position & RGBA8 sRGB color attributes
 * - Round/square sprite texture sampled via quad uv()
 * - Quake's R_DrawParticles depth-based size scaling (qscale) with WebXR
 *   _uParticleUnits support
 * - Native scene.fog support
 */
export function glCreateParticleMaterial(
  map: THREE.Texture | null,
  size: number,
  positionAttribute: THREE.InstancedBufferAttribute | null = null,
  colorAttribute: THREE.InstancedBufferAttribute | null = null,
): ParticleNodeMaterial {
  const texNode: TexNode = texture(map ?? _getWhiteTexture(), uv());
  const uSize: FloatUniform = uniform(size);

  const material = new SpriteNodeMaterial({
    depthWrite: false,
    transparent: true,
    map,
    fog: true,
  }) as ParticleNodeMaterial;

  const posNode = positionAttribute !== null ?
    (instancedDynamicBufferAttribute(positionAttribute, "vec3") as Vec3Node) :
    positionLocal;
  material.positionNode = posNode;

  // Quake R_DrawParticles size formula:
  //   qdepth = -mvPosition.z * quakeUnits
  //   qscale = qdepth < 20 ? 1 : 1 + qdepth * 0.004
  const mvPos = modelViewMatrix.mul(vec4(posNode, 1.0));
  const qdepth = mvPos.z.negate().mul(_uParticleUnits);
  const qscale = select(
    qdepth.lessThan(20.0),
    float(1.0),
    float(1.0).add(qdepth.mul(0.004)),
  );
  material.scaleNode = uSize.mul(qscale);
  // The attribute is the pool's RGBA8 bytes, normalized on fetch; the sRGB
  // palette colour is decoded to linear here, once per vertex.
  material.colorNode = colorAttribute !== null ?
    texNode.rgb.mul(
      varying(
        _fromSRGB(
          (instancedDynamicBufferAttribute(colorAttribute, "vec4") as Vec4Node)
            .rgb,
        ),
        "vParticleColor",
      ),
    ) :
    texNode.rgb;
  material.opacityNode = texNode.a;

  material.userData = {
    quakeKind: "particle",
    texNode,
    uSize,
  };

  return material;
}

export function glSetParticleMaterialTexture(
  material: ParticleNodeMaterial,
  map: THREE.Texture | null,
): void {
  if (material.map === map) return;
  material.map = map;
  material.userData.texNode.value = map ?? _getWhiteTexture();
}

export function glSetParticleMaterialSize(
  material: ParticleNodeMaterial,
  size: number,
): void {
  material.userData.uSize.value = size;
}

/**
 * three's additive blending, but for alpha: the light hides nothing, so a
 * target drawn over something else (a view without the world, a CSQC render
 * target) keeps its own alpha.
 */
function _additive(material: NodeMaterial): void {
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.OneFactor;
}

/**
 * Lightweight additive dlight corona material for gl_flashblend 1.
 * Draws a soft radial additive glow (like original GLQuake's flashblend
 * corona) with zero PointLights and zero shader bucket recompilations.
 */
export function glCreateDlightCoronaMaterial(
  hexOrColor: THREE.ColorRepresentation = 0xffaa44,
): SpriteNodeMaterial {
  const uTint: ColorUniform = uniform(new THREE.Color(hexOrColor));
  const material = new SpriteNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
  });
  _additive(material);

  const centered = uv().sub(0.5).mul(2.0);
  const distSq = dot(centered, centered);
  const falloff = max(float(1.0).sub(distSq), float(0.0));
  const glow = falloff.mul(falloff).mul(0.35);
  const tintRgb = vec3(uTint.r, uTint.g, uTint.b);
  material.colorNode = vec4(tintRgb.mul(glow), glow);
  material.userData = {
    quakeKind: "dlight-corona",
    uTint,
  };
  return material;
}

// 6. Post-Process, SoftEmu LUT, Screen Warp, Mirror, Debug & Overlay Passes

export interface GammaUniforms {
  gammaTexNode: TexNode;
  paletteLutTexNode: TexNode;
  uGammaValue: FloatUniform;
  uContrastValue: FloatUniform;
  uBlendColor: Vec4Uniform;
  // gl_polyblend 1's blend (gamma.ts): linear colour, then its alpha
  uPolyBlend: Vec4Uniform;
  uDither: FloatUniform;
  uWarpTime: FloatUniform;
  uWarpAspect: FloatUniform;
}

/**
 * view: opaque. warp: Ironwail's underwater warp of one. over: a view without
 * the world, blended over the canvas.
 */
export type GammaKind = "view" | "warp" | "over";

export function glCreateGammaUniforms(): GammaUniforms {
  return {
    // three samples render targets top row first (its QuadMesh flips uv);
    // this pass draws a PlaneGeometry, whose uv is bottom-up
    gammaTexNode: texture(_getBlackTexture(), uv().flipY()),
    paletteLutTexNode: texture(_getBlackTexture(), uv()),
    uGammaValue: uniform(1.0),
    uContrastValue: uniform(1.0),
    uBlendColor: uniform(new THREE.Vector4(0, 0, 0, 0)),
    uPolyBlend: uniform(new THREE.Vector4(0, 0, 0, 0)),
    uDither: uniform(0.0),
    uWarpTime: uniform(0.0),
    uWarpAspect: uniform(1.0),
  };
}

// Ironwail draws the warp with amplitude 1/256 of the view
const WARP_AMP = 1 / 256;

// Ironwail R_WarpScaleView's texture coordinates
function _tslWarpUv(uniforms: GammaUniforms) {
  const aspect = uniforms.uWarpAspect;
  const amp = vec2(WARP_AMP, aspect.mul(WARP_AMP));
  const safeUv = amp.add(uv().mul(vec2(1.0).sub(amp.mul(2.0))));
  const phase = vec2(safeUv.y.div(aspect), safeUv.x)
    .mul(Math.PI * 8.0)
    .add(uniforms.uWarpTime);
  // bottom up, where three samples render targets top row first
  return safeUv.add(amp.mul(sin(phase))).flipY();
}

// 16x16 Bayer matrix value in [0, 255/256], matching Ironwail bayer01.
function _tslBayer01(coord: IVec2Node): FloatNode {
  const x = bitAnd(uint(coord.x), uint(15));
  const y = bitAnd(bitXor(uint(coord.y), uint(coord.x)), uint(15));
  const v = bitOr(
    bitOr(
      bitOr(
        shiftLeft(bitAnd(y, uint(1)), uint(7)),
        shiftLeft(bitAnd(x, uint(1)), uint(6)),
      ),
      bitOr(
        shiftLeft(bitAnd(y, uint(2)), uint(4)),
        shiftLeft(bitAnd(x, uint(2)), uint(3)),
      ),
    ),
    bitOr(
      bitOr(shiftLeft(bitAnd(y, uint(4)), uint(1)), bitAnd(x, uint(4))),
      bitOr(
        shiftRight(bitAnd(y, uint(8)), uint(2)),
        shiftRight(bitAnd(x, uint(8)), uint(3)),
      ),
    ),
  );
  return float(v).mul(1.0 / 256.0);
}

// Triangular noise distribution matching Ironwail tri().
function _tslTriNoise(xIn: FloatNode): FloatNode {
  const orig = xIn.mul(2.0).sub(1.0);
  const root = sqrt(abs(orig));
  return select(
    orig.lessThan(0.0),
    float(1.0).sub(root),
    root.sub(1.0),
  );
}

/**
 * Creates a TSL NodeMaterial for QuakeSpasm's gamma/contrast pass and
 * Ironwail's r_softemu palettization (palettize = 0 none, 1 dithered, 2 plain).
 */
export function glCreateGammaMaterial(
  palettize: 0 | 1 | 2,
  uniforms: GammaUniforms,
  kind: GammaKind = "view",
): NodeMaterial {
  const material = new NodeMaterial();
  const over = kind === "over";
  if (over) {
    material.transparent = true;
    material.blending = THREE.CustomBlending;
    material.blendEquation = THREE.AddEquation;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
  }
  material.depthTest = false;
  material.depthWrite = false;
  material.toneMapped = false;
  material.fog = false;

  material.vertexNode = vec4(positionLocal.xy, 0.0, 1.0);

  // The view target (post_process.ts) holds linear colour, and the canvas
  // takes the display values this writes (video.ts vidSetCanvasOutput), which
  // QuakeSpasm and Ironwail work on too.
  const fragFn = Fn(() => {
    const texel = kind === "warp" ?
      uniforms.gammaTexNode.sample(_tslWarpUv(uniforms)).toVar() :
      uniforms.gammaTexNode;
    // over: the target began transparent, so its colour is times its cover.
    // Additive light adds colour and no cover: the light beyond the cover
    // counts as cover here, encoded, which over a dark view comes close to the
    // linear sum the same light makes in a view with the world.
    const light = max(texel.r, max(texel.g, texel.b)).sub(texel.a);
    const cover = over ?
      clamp(
        texel.a.add(_toSRGB(vec3(clamp(light, 0.0, 1.0))).x),
        1e-4,
        1.0,
      ).toVar() :
      float(1.0);
    let linear = texel.rgb.div(cover);
    if (palettize === 0 && over === false) {
      // gl_polyblend 1: the view tint, blended as the quad that drew it did,
      // in linear light before the encode
      linear = mix(linear, uniforms.uPolyBlend.xyz, uniforms.uPolyBlend.w);
    }
    const rgb = _toSRGB(clamp(linear, 0.0, 1.0)).toVar();

    if (palettize === 1) {
      const noiseCoord = ivec2(floor(viewportCoordinate.xy));
      const dither = _tslTriNoise(_tslBayer01(noiseCoord)).mul(
        uniforms.uDither,
      );
      const sq = sqrt(max(rgb, vec3(0.0))).add(dither);
      rgb.assign(sq.mul(sq));
    }

    if (palettize >= 1) {
      const clr = ivec3(clamp(rgb, 0.0, 1.0).mul(127.0).add(0.5));
      const lutX = bitAnd(clr.z, int(15)).mul(128).add(clr.x);
      const lutY = shiftRight(clr.z, int(4)).mul(128).add(clr.y);
      const palRgb = uniforms.paletteLutTexNode.load(ivec2(lutX, lutY)).rgb;
      rgb.assign(mix(palRgb, uniforms.uBlendColor.xyz, uniforms.uBlendColor.w));
    }

    if (palettize === 0) {
      // gl_polyblend 0 (gamma.ts): the view blend is applied here, to
      // display values and before gamma, as WinQuake's palette shift was
      rgb.assign(mix(rgb, uniforms.uBlendColor.xyz, uniforms.uBlendColor.w));
    }

    const contrasted = max(rgb.mul(uniforms.uContrastValue), vec3(0.0));
    const corrected = pow(contrasted, vec3(uniforms.uGammaValue));
    return over ?
      vec4(corrected.mul(cover), clamp(texel.a, 0.0, 1.0)) :
      vec4(corrected, 1.0);
  });

  material.fragmentNode = fragFn();
  material.userData = {
    quakeKind: "gamma",
    palettize,
    kind,
    uniforms,
  };
  return material;
}

export type SoftEmuLutMaterial = NodeMaterial & {
  userData: {
    quakeKind: "softemu-lut";
    paletteTexNode: TexNode;
    uMetric: FloatUniform;
  };
};

/**
 * Creates a TSL NodeMaterial that generates Ironwail's 2048x1024 (128^3)
 * software-emulation palette lookup table on the GPU for metrics:
 * 0 = Naive RGB, 1 = Riemersma, 2 = OKLab.
 */
export function glCreateSoftEmuLutMaterial(
  paletteTex: THREE.DataTexture,
): SoftEmuLutMaterial {
  const material = new NodeMaterial() as SoftEmuLutMaterial;
  material.depthTest = false;
  material.depthWrite = false;
  material.toneMapped = false;
  material.fog = false;

  const paletteTexNode: TexNode = texture(paletteTex);
  const uMetric: FloatUniform = uniform(0);

  material.vertexNode = vec4(positionLocal.xy, 0.0, 1.0);

  const lutFn = Fn(() => {
    const p = ivec2(floor(viewportCoordinate.xy));
    const gidX = bitAnd(p.x, int(127));
    const gidY = bitAnd(p.y, int(127));
    const gidZ = shiftRight(p.y, int(7)).mul(16).add(shiftRight(p.x, int(7)));
    const c8 = ivec3(
      shiftLeft(gidX, int(1)).add(shiftRight(gidX, int(6))),
      shiftLeft(gidY, int(1)).add(shiftRight(gidY, int(6))),
      shiftLeft(gidZ, int(1)).add(shiftRight(gidZ, int(6))),
    );
    const target = vec3(c8).mul(1.0 / 255.0).toVar();

    If(uMetric.greaterThanEqual(1), () => {
      const linLow = target.div(12.92);
      const linHigh = pow(target.add(0.055).div(1.055), vec3(2.4));
      target.assign(
        vec3(
          select(target.x.greaterThan(0.04045), linHigh.x, linLow.x),
          select(target.y.greaterThan(0.04045), linHigh.y, linLow.y),
          select(target.z.greaterThan(0.04045), linHigh.z, linLow.z),
        ),
      );
    });

    If(uMetric.greaterThanEqual(2), () => {
      const l = pow(
        max(
          target.x
            .mul(0.4122214708)
            .add(target.y.mul(0.5363325363))
            .add(target.z.mul(0.0514459929)),
          float(0.0),
        ),
        float(1.0 / 3.0),
      );
      const m = pow(
        max(
          target.x
            .mul(0.2119034982)
            .add(target.y.mul(0.6806995451))
            .add(target.z.mul(0.1073969566)),
          float(0.0),
        ),
        float(1.0 / 3.0),
      );
      const s = pow(
        max(
          target.x
            .mul(0.0883024619)
            .add(target.y.mul(0.2817188376))
            .add(target.z.mul(0.6299787005)),
          float(0.0),
        ),
        float(1.0 / 3.0),
      );
      target.assign(
        vec3(
          l
            .mul(0.2104542553)
            .add(m.mul(0.7936177850))
            .sub(s.mul(0.0040720468)),
          l
            .mul(1.9779984951)
            .sub(m.mul(2.4285922050))
            .add(s.mul(0.4505937099)),
          l
            .mul(0.0259040371)
            .add(m.mul(0.7827717662))
            .sub(s.mul(0.8086757660)),
        ),
      );
    });

    const bestIdx = int(0).toVar();
    const bestDist = float(1e32).toVar();

    Loop(256, ({ i }) => {
      const palNorm = textureLoad(paletteTex, ivec2(i, int(0))).rgb;
      const delta = palNorm.sub(target).toVar();
      const dist = float(0.0).toVar();

      If(uMetric.equal(1), () => {
        const rmean = target.x.add(delta.x.mul(0.5));
        dist.assign(
          dot(
            delta.mul(delta),
            vec3(rmean.add(2.0), 4.0, float(3.0).sub(rmean)),
          ),
        );
      }).Else(() => {
        If(uMetric.equal(2), () => {
          delta.mulAssign(vec3(1.25, 1.0, 1.5));
        });
        dist.assign(dot(delta, delta));
      });

      If(dist.lessThan(bestDist), () => {
        bestIdx.assign(i);
        bestDist.assign(dist);
      });
    });

    const outRgb = textureLoad(paletteTex, ivec2(bestIdx.add(256), int(0))).rgb;
    return vec4(outRgb, 1.0);
  });

  material.fragmentNode = lutFn();
  material.userData = {
    quakeKind: "softemu-lut",
    paletteTexNode,
    uMetric,
  };
  return material;
}

export type MirrorNodeMaterial = MeshBasicNodeMaterial & {
  userData: {
    quakeKind: "mirror";
    diffuseTexNode: TexNode;
    reflectionTexNode: TexNode;
    uAlpha: FloatUniform;
    uTextureMatrix: Mat4Uniform;
  };
};

/**
 * Creates a TSL MeshBasicNodeMaterial for GLQuake's mirror overlay pass
 * (mirror.ts): mixes projective reflection with the mirror surface texture
 * in display space.
 */
export function glCreateMirrorMaterial(
  textureMatrix: THREE.Matrix4,
): MirrorNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    fog: false,
    toneMapped: false,
  }) as MirrorNodeMaterial;
  material.lights = false;

  const uTextureMatrix: Mat4Uniform = uniform(textureMatrix);
  const uAlpha: FloatUniform = uniform(1.0);

  const vReflUv = varying(
    uTextureMatrix.mul(vec4(positionLocal, 1.0)),
    "vMirrorReflUv",
  );
  // The reflection is a render target, which three samples top row first
  // on both backends, so the GL-style projective uv is flipped.
  const reflUv = vReflUv.xy.div(vReflUv.w);
  const reflectionTexNode: TexNode = texture(
    _getBlackTexture(),
    reflUv.flipY(),
  );
  const diffuseTexNode: TexNode = texture(_getWhiteTexture(), uv());

  const reflEncoded = _toSRGB(reflectionTexNode.rgb);
  const texEncoded = _toSRGB(diffuseTexNode.rgb);
  const mixed = mix(reflEncoded, texEncoded, uAlpha);
  material.colorNode = vec4(_fromSRGB(mixed), 1.0);

  material.userData = {
    quakeKind: "mirror",
    diffuseTexNode,
    reflectionTexNode,
    uAlpha,
    uTextureMatrix,
  };
  return material;
}

export type ShowTrisMaterial = NodeMaterial & {
  userData: {
    quakeKind: "showtris";
    uEdges: FloatUniform;
    uOffset: FloatUniform;
  };
};

/**
 * Creates a TSL NodeMaterial for Ironwail's r_showtris wireframe overlay
 * (debug_view.ts). Supports both unindexed BatchedMesh (via vertexIndex
 * barycentric edges) and indexed meshes (via wireframe mode).
 */
export function glCreateShowTrisMaterial(
  depthTest: boolean,
  offset: number,
): ShowTrisMaterial {
  const material = new NodeMaterial() as ShowTrisMaterial;
  material.depthTest = depthTest;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  material.toneMapped = false;
  material.fog = false;

  const uEdges: FloatUniform = uniform(0.0);
  const uOffset: FloatUniform = uniform(offset);

  // Barycentric corner from vertexIndex % 3
  const cornerIdx = int(vertexIndex).mod(int(3));
  const vCorner = varying(
    vec3(
      select(cornerIdx.equal(int(0)), float(1.0), float(0.0)),
      select(cornerIdx.equal(int(1)), float(1.0), float(0.0)),
      select(cornerIdx.equal(int(2)), float(1.0), float(0.0)),
    ),
    "vTrisCorner",
  );

  // @types/three types it as a bare Node
  const clipPos = modelViewProjection as Vec4Node;
  material.vertexNode = vec4(
    clipPos.x,
    clipPos.y,
    clipPos.z.sub(uOffset.mul(clipPos.w)),
    clipPos.w,
  );

  const fragFn = Fn(() => {
    If(
      uEdges.greaterThan(0.5).and(all(greaterThan(vCorner, fwidth(vCorner)))),
      () => {
        Discard();
      },
    );
    return vec4(1.0, 1.0, 1.0, 1.0);
  });

  material.fragmentNode = fragFn();
  material.userData = {
    quakeKind: "showtris",
    uEdges,
    uOffset,
  };
  return material;
}

/** Fullscreen color blend overlay material (rPolyBlend & xrPolyBlend). */
export function glCreatePolyBlendMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  material.lights = false;
  material.userData = { quakeKind: "polyblend" };
  return material;
}

/**
 * The 2D pass's material (draw2d_pass.ts): a page's texels times the vertex
 * colour, positions in 2D screen pixels placed by uSize, the screen's size.
 *
 * Canvas 2D drew sRGB bytes and blended them as they were. This does the same:
 * the page holds the bytes as they are and the pass draws them to the canvas
 * with no colour conversion (draw2d_pass.ts), so the blend unit works on the
 * encoded values, as GLQuake's did.
 *
 * blend is a D2D_BLEND_* mode (platform/ports/draw_flags.ts): 1 adds, 2 multiplies the
 * target (FTE's DRAWFLAG_ADD and DRAWFLAG_MODULATE).
 */
export function glCreateDraw2DMaterial(
  map: THREE.Texture,
  uSize: Vec2Uniform,
  blend = 0,
  target = false,
): NodeMaterial {
  const material = new NodeMaterial();
  material.transparent = true;
  if (blend === 1) {
    material.blending = THREE.AdditiveBlending;
  } else if (blend === 2) {
    material.blending = THREE.CustomBlending;
    material.blendEquation = THREE.AddEquation;
    material.blendSrc = THREE.DstColorFactor;
    material.blendDst = THREE.ZeroFactor;
    material.blendSrcAlpha = THREE.ZeroFactor;
    material.blendDstAlpha = THREE.OneFactor;
  }
  material.depthTest = false;
  material.depthWrite = false;
  material.toneMapped = false;
  material.fog = false;
  material.side = THREE.DoubleSide;

  const p = attribute("position", "vec2");
  material.vertexNode = vec4(
    p.x.div(uSize.x).mul(2.0).sub(1.0),
    float(1.0).sub(p.y.div(uSize.y).mul(2.0)),
    0.0,
    1.0,
  );

  const texel: TexNode = texture(map, attribute("uv", "vec2"));
  const c = (target ? targetBytes(texel) : texel).mul(
    attribute("color", "vec4"),
  );
  material.fragmentNode = c;

  material.userData = { quakeKind: "draw2d" };
  return material;
}

/**
 * A render target's texel as the bytes a page of texels has: the target
 * holds the scene's colours as the canvas would, and samples as linear, so the
 * encoding the canvas applies is put back. A 2D page's bytes are drawn as they
 * are.
 */
function targetBytes(texel: TexNode): TexNode {
  return convertColorSpace(
    texel,
    THREE.LinearSRGBColorSpace,
    THREE.SRGBColorSpace,
  ) as unknown as TexNode;
}

/** Alias model ground-plane shadow material (glDrawAliasShadow). */
export function glCreateShadowMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
  material.lights = false;
  material.userData = { quakeKind: "shadow" };
  return material;
}

/**
 * The material of a run of the scene's polygons (scene_poly_draw.ts): a page's
 * texels (or none: a flat colour) times the vertex colour, in the view, tested
 * against the depth buffer and not written to it. blend is a D2D_BLEND_*
 * mode (see glCreateDraw2DMaterial). The bytes are drawn as they are, as the
 * 2D pass does, so a program's colours look as they do in 2D.
 */
export function glCreateScenePolyMaterial(
  map: THREE.Texture | null,
  blend: number,
  twoSided: boolean,
): NodeMaterial {
  const material = new NodeMaterial();
  material.transparent = true;
  material.depthTest = true;
  material.depthWrite = false;
  material.toneMapped = false;
  material.fog = false;
  // Quake's faces are clockwise seen from the front, which three's BackSide
  // draws (GLQuake culls GL_FRONT)
  material.side = twoSided ? THREE.DoubleSide : THREE.BackSide;
  if (blend === 1) {
    _additive(material);
  } else if (blend === 2) {
    material.blending = THREE.CustomBlending;
    material.blendEquation = THREE.AddEquation;
    material.blendSrc = THREE.DstColorFactor;
    material.blendDst = THREE.ZeroFactor;
    material.blendSrcAlpha = THREE.ZeroFactor;
    material.blendDstAlpha = THREE.OneFactor;
  }

  const color = attribute("color", "vec4");
  material.fragmentNode = map === null ?
    color :
    (texture(map, attribute("uv", "vec2")) as TexNode).mul(color);
  material.userData = { quakeKind: "scenepoly" };
  return material;
}
