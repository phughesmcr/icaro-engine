// Origin: Icaro; WinQuake/gl_warp.c; WinQuake/gl_rsurf.c; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h
// Unified Three.js r188 TSL NodeMaterial system for WebGPURenderer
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
  Break,
  cameraFar,
  cameraNear,
  cameraProjectionMatrix,
  clamp,
  color,
  convertColorSpace,
  cross,
  cubeTexture,
  dFdx,
  dFdy,
  Discard,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  greaterThan,
  If,
  instancedDynamicBufferAttribute,
  int,
  ivec2,
  ivec3,
  length,
  log2,
  Loop,
  materialOpacity,
  max,
  min,
  mix,
  modelViewMatrix,
  modelViewProjection,
  normalize,
  normalLocal,
  output,
  PI,
  positionLocal,
  positionView,
  positionWorld,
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
  texture3D,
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
import { MAX_DLIGHTS } from "../sim/limits.ts";
import {
  CLUSTER_X,
  CLUSTER_Y,
  CLUSTER_Z,
  DLIGHT_CLUSTERS,
} from "./shared/dlight_clusters.ts";
import { GL_NEAREST, glTexFilter } from "./shared/texture_filter.ts";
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
const _noDiffuseTex: (THREE.DataTexture | null)[] = [null, null];
const _noFullbrightTex: (THREE.DataTexture | null)[] = [null, null];

/** Whether game textures are nearest both ways: gl_texturemode GL_NEAREST. */
function _nearestMode(): boolean {
  return glTexFilter.glFilterMin === GL_NEAREST &&
    glTexFilter.glFilterMax === GL_NEAREST;
}

function _nearestBothWays(tex: THREE.Texture): boolean {
  return tex.minFilter === THREE.NearestFilter &&
    tex.magFilter === THREE.NearestFilter;
}

/**
 * One texel for a map a world material doesn't have yet, wrapped and filtered
 * like a world texture. An animation can put a real map there later, and
 * three's WebGPU shader keeps the wrap and filtering of the texture it was
 * compiled with: one that is nearest both ways is read without a sampler
 * (WGSLNodeBuilder.isUnfilterable) with the wrap written into the shader, so
 * after a clamped one the real map would show on its first repeat only. With
 * one level the mipmap filter changes nothing else.
 */
function _worldPlaceholder(
  value: number,
  unfilterable: boolean,
): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(4).fill(value),
    1,
    1,
    THREE.RGBAFormat,
  );
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = unfilterable ?
    THREE.NearestFilter :
    THREE.NearestMipmapNearestFilter;
  tex.magFilter = unfilterable ? THREE.NearestFilter : THREE.LinearFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The material whose state a draw takes its values from: the material itself,
 * or the one a stand-in draws for (view_buffers.ts rStandInMaterial), which
 * borrows its nodes but has no state of its own.
 */
function _stateSource(material: THREE.Material | null): THREE.Material | null {
  const source = material?.userData?.quakeSource as THREE.Material | undefined;
  return source ?? material;
}

/** The slice of three's NodeFrame the update hooks read. */
interface DrawFrame {
  material: THREE.Material | null;
  renderer: unknown;
  object?: THREE.Object3D | null;
}

/**
 * The material whose state the draw being updated takes its values from. Under
 * a scene's overrideMaterial (r_showtris, debug_view.ts) three draws the
 * override with the source's positionNode, so the frame's material is the
 * override: the source is the renderer's private `_currentSourceMaterial`
 * (three 0.188 Renderer.js, set at 4110 before the object is drawn, put back
 * at 4198; RenderObject.js:332 keeps it too). Else a stand-in
 * (view_buffers.ts) names its source in userData.
 */
function _drawnMaterial(frame: DrawFrame): THREE.Material | null {
  const source = (frame.renderer as {
    _currentSourceMaterial?: THREE.Material | null;
  } | null)?._currentSourceMaterial;
  return _stateSource(source ?? frame.material);
}

/**
 * Makes `standin`, a material that draws with nodes borrowed from `source`, take
 * its per-material values from `source` as well.
 */
export function glBorrowMaterialState(
  standin: THREE.Material,
  source: THREE.Material,
): void {
  standin.userData.quakeSource = source;
}

/**
 * A texture node of a shared shape, holding a placeholder from `placeholder`
 * until a material binds its own. three keys a build on the node's current
 * texture's type and filters, which is the last material's, not the one about
 * to draw, so the key here holds what the shader depends on instead: whether
 * WebGPU reads the texture without a sampler (WGSLNodeBuilder.isUnfilterable;
 * nearest both ways). For a game texture that is gl_texturemode being
 * GL_NEAREST (glCreateRGBA, and definitions.ts glUpdateTextureFiltering, which
 * rebuilds the shaders when it changes). A build is made with the texture the
 * node holds, so the key swaps in a placeholder when the node holds a texture
 * the key doesn't describe (the last material's, or the missing-texture
 * checkerboard, which is nearest both ways in any mode).
 */
function _sharedTexNode(
  placeholder: (unfilterable: boolean) => THREE.Texture,
): TexNode {
  const node: TexNode = texture(placeholder(_nearestMode()), uv());
  node.customCacheKey = function (this: TexNode): number {
    const unfilterable = _nearestMode();
    if (_nearestBothWays(this.value) !== unfilterable) {
      this.value = placeholder(unfilterable);
    }
    return this.id * 2 + (unfilterable ? 1 : 0);
  };
  return node;
}

// Filtered as the game's textures are now (_nearestMode), which is how a
// shared node's build, made while it holds one, is keyed (_sharedTexNode)
function _getNoDiffuseTexture(
  unfilterable: boolean = _nearestMode(),
): THREE.DataTexture {
  const i = unfilterable ? 1 : 0;
  return _noDiffuseTex[i] ??= _worldPlaceholder(255, unfilterable);
}

function _getNoFullbrightTexture(
  unfilterable: boolean = _nearestMode(),
): THREE.DataTexture {
  const i = unfilterable ? 1 : 0;
  return _noFullbrightTex[i] ??= _worldPlaceholder(0, unfilterable);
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
// gl_overbright_models: the alias lighting's scale, 2 or 1
const _uOverbrightModels: FloatUniform = uniform(1).setGroup(renderGroup);

export function glSetLightmapOnly(value: number): void {
  _uLightmapOnly.value = value;
}

/** gl_overbright_models: the alias shading is doubled (mesh.ts) */
export function glSetOverbrightModels(on: boolean): void {
  _uOverbrightModels.value = on ? 2 : 1;
}

export function glGetOverbrightModels(): boolean {
  return _uOverbrightModels.value === 2;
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

// Ironwail gl_shaders.h: 1 - exp2( -Fog.w * dist * dist ) with dist the length
// of the view-space position, the radial distance from the eye (not three's
// view depth, which thins the fog towards the screen's edges).
function _sceneFogFactor(): FloatNode {
  const d = length(positionView).mul(_uSceneFogDensity);
  return exp(d.mul(d).negate()).oneMinus();
}

/** Fog colour in sRGB [0, 1] and the exp2 density (per unit of distance from the eye) */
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
    const factor = _sceneFogFactor();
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
// are added on the CPU, into a plane of their own (lightmap.ts), or with
// r_dlightpixel per pixel in the same shader, from the lights listed in
// _pixelState and the clusters (dlight_clusters.ts), the plane then only
// holding, as 32 bits a luxel, which lights may reach the surface.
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
  /**
   * the dynamic lights' plane: their light, already scaled (or with
   * r_dlightpixel a mask of the lights that may reach each luxel's surface);
   * null without one
   */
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

// r_dlightpixel: the dynamic lights are added per pixel in the world's shader,
// as Ironwail's world fragment shader adds them (Quake/gl_shaders.h at
// d5979e2; its lights are in a buffer, here a uniform array: two vec4 a light
// slot, origin and radius, then colour and minlight). The frustum's clusters
// say which slots may reach a pixel (an RG32UI 3D texture,
// shared/dlight_clusters.ts); the surface's own bits in the dlight plane say
// which may reach its surface (rMarkLights, with r_dlightpvs). Off, the
// default, the dlight plane holds the light itself (the CPU adds it per
// luxel) and none of this is made: the state below is made at its first use,
// by a shader built for it or the first lights set.
let _dlightPixel = false;

/**
 * Which way the world's materials made from now on add dynamic light: per
 * pixel (r_dlightpixel; the dlight plane is a mask) or from the plane. The
 * front-end builds the map again when it changes, so every material is made
 * for one or the other.
 */
export function glSetDynamicLightMode(pixel: boolean): void {
  _dlightPixel = pixel;
}

export function glGetDynamicLightMode(): boolean {
  return _dlightPixel;
}

const _vec2Uniform = (x: number, y: number) =>
  uniform(new THREE.Vector2(x, y)).setGroup(renderGroup);

interface PixelLights {
  values: THREE.Vector4[];
  lights: UniformArrayNode<"vec4">;
  clusters: THREE.Data3DTexture;
  /** > 0: the clusters are for this view; else every light is tried at every pixel */
  on: FloatUniform;
  /** Quake units to a world position's own: XR_SCALE in XR, where the scene is in metres, else 1 */
  scale: FloatUniform;
  /** the view's projection x and y scales */
  proj: ReturnType<typeof _vec2Uniform>;
  /** the depth slices: log2(depth) * scale + bias */
  z: ReturnType<typeof _vec2Uniform>;
}

let _pixelLights: PixelLights | null = null;

function _pixelState(): PixelLights {
  if (_pixelLights !== null) return _pixelLights;
  const values: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_DLIGHTS * 2; i++) values.push(new THREE.Vector4());
  const clusters = new THREE.Data3DTexture(
    new Uint32Array(DLIGHT_CLUSTERS * 2),
    CLUSTER_X,
    CLUSTER_Y,
    CLUSTER_Z,
  );
  clusters.format = THREE.RGIntegerFormat;
  clusters.type = THREE.UnsignedIntType;
  clusters.minFilter = THREE.NearestFilter;
  clusters.magFilter = THREE.NearestFilter;
  clusters.generateMipmaps = false;
  clusters.unpackAlignment = 1;
  clusters.needsUpdate = true;
  _pixelLights = {
    values,
    lights: uniformArray<"vec4">(values, "vec4").setGroup(renderGroup),
    clusters,
    on: uniform(0).setGroup(renderGroup),
    scale: uniform(1).setGroup(renderGroup),
    proj: _vec2Uniform(1, 1),
    z: _vec2Uniform(1, 0),
  };
  return _pixelLights;
}

/**
 * Sets the lights the world's shaders add (`data`, shared/dlight_clusters.ts
 * DlightList) before a view is drawn, with the clusters of its frustum when
 * the view's projection is the plain perspective one `projX` and `projY`
 * give, else `clusters` is null and every light is tried at every pixel.
 * `units` is how many Quake units a unit of the scene is: 1, or XR_SCALE
 * while the scene is in metres. Only with r_dlightpixel on.
 */
export function glSetDynamicLights(
  data: Float32Array,
  clusters: Uint32Array | null,
  projX: number,
  projY: number,
  zScale: number,
  zBias: number,
  units = 1,
): void {
  const state = _pixelState();
  state.scale.value = units;
  for (let i = 0; i < MAX_DLIGHTS * 2; i++) {
    state.values[i].fromArray(data, i * 4);
  }
  if (clusters === null) {
    state.on.value = 0;
    return;
  }
  (state.clusters.image.data as Uint32Array).set(clusters);
  state.clusters.needsUpdate = true;
  state.proj.value.set(projX, projY);
  state.z.value.set(zScale, zBias);
  state.on.value = 1;
}

/**
 * Whether the next draw reads the clusters (glSetDynamicLights). A pass from
 * another camera than the view's (a mirror's) turns them off while it draws.
 */
export function glDlightGrid(): boolean {
  return _pixelLights !== null && _pixelLights.on.value > 0;
}

export function glSetDlightGrid(on: boolean): void {
  if (_pixelLights !== null) _pixelLights.on.value = on ? 1 : 0;
}

/** The texel of the clusters texture at x, y, z: the two words of its mask. */
function _clusterWords(
  x: Node<"int">,
  y: Node<"int">,
  z: Node<"int">,
): { x: Node<"uint">; y: Node<"uint"> } {
  // an integer texture: the node's type is uvec4, whatever TSL's types say
  return texture3D(_pixelState().clusters, ivec3(x, y, z)).setSampler(false)
    .level(int(0)) as unknown as { x: Node<"uint">; y: Node<"uint"> };
}

/**
 * The light the dynamic lights add at a pixel of the world: Ironwail's loop
 * over the lights of the pixel's cluster. `pos` is the pixel's position in
 * Quake units and `plane` the surface's plane from the derivatives of it,
 * taken before any branch that isn't uniform (WGSL allows no derivatives in
 * one). `surface` is the 32-bit mask of lights that may reach the surface; a
 * surface none may reach skips the cluster fetch and the loops.
 *
 * The per-light term is R_AddDynamicLights' (radius cut by the plane
 * distance, the impact point on the plane, minlight), but per pixel and by
 * true distance, with Ironwail's 16-unit soft edge, which WinQuake has not.
 * @see Ironwail Quake/gl_shaders.h world_fragment_shader (light clusters)
 * @see WinQuake/gl_rsurf.c R_AddDynamicLights
 */
function _dynamicLightNode(
  pos: Node<"vec3">,
  plane: Node<"vec4">,
  surface: Node<"uint">,
): Node<"vec3"> {
  const pixel = _pixelState();
  const total = vec3(0.0).toVar();
  const normal = plane.xyz;

  const visit = (mask: Node<"uint">, first: number) => {
    Loop(32, ({ i }) => {
      If(mask.equal(uint(0)), () => {
        Break();
      });
      If(bitAnd(mask, uint(1)).equal(uint(1)), () => {
        const at = int(i).add(first).mul(2);
        const a = pixel.lights.element(at), b = pixel.lights.element(at.add(1));
        const dist = dot(a.xyz, normal).sub(plane.w);
        const rad = a.w.sub(abs(dist)).toVar();
        // a light the surface is too far from, or that is brighter than
        // minlight everywhere, adds nothing
        If(rad.greaterThanEqual(b.w), () => {
          const local = a.xyz.sub(normal.mul(dist));
          const fade = rad.sub(b.w);
          const d = length(pos.sub(local));
          total.addAssign(
            clamp(fade.sub(d).div(16.0), 0.0, 1.0)
              .mul(max(rad.sub(d), 0.0).div(256.0))
              .mul(b.xyz),
          );
        });
      });
      mask.assign(shiftRight(mask, uint(1)));
    });
  };

  If(surface.notEqual(uint(0)), () => {
    // the cluster: x and y from the pixel's place on screen (the same
    // projection the builder used), z from its depth
    const depth = positionView.z.negate();
    const ndc = vec2(
      pixel.proj.x.mul(positionView.x),
      pixel.proj.y.mul(positionView.y),
    ).div(depth);
    const tile = floor(ndc.mul(0.5).add(0.5).mul(vec2(CLUSTER_X, CLUSTER_Y)));
    const slice = floor(log2(depth).mul(pixel.z.x).add(pixel.z.y));
    const words = _clusterWords(
      int(clamp(tile.x, 0.0, CLUSTER_X - 1)),
      int(clamp(tile.y, 0.0, CLUSTER_Y - 1)),
      int(clamp(slice, 0.0, CLUSTER_Z - 1)),
    );
    const every = uint(0xffffffff);
    const word = (n: 0 | 1) =>
      bitAnd(
        select(pixel.on.greaterThan(0.0), n === 0 ? words.x : words.y, every),
        surface,
      ).toVar();
    visit(word(0), 0);
    visit(word(1), 32);
  });
  return total;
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
): { light: Vec3Node; planes: TexNode[]; dlight: TexNode | null } {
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
    if (dlight !== null && !_dlightPixel) {
      If(_uDynamicLightmaps.greaterThan(0.0), () => {
        sum.addAssign(sample(dlight).rgb);
      });
    } else if (dlight !== null) {
      // a uniform branch: with no light listed the pixel pays nothing, and
      // the derivatives (which need every pixel of the quad) are allowed
      If(_uDynamicLightmaps.greaterThan(0.0), () => {
        // in Quake units: the scene is in metres in XR
        const pos = positionWorld.mul(_pixelState().scale).toVar();
        const dx = dFdx(pos).toVar(), dy = dFdy(pos).toVar();
        const normal = normalize(cross(dx, dy)).toVar();
        const plane = vec4(normal, dot(pos, normal)).toVar();
        // the plane's four bytes are a 32-bit mask, little-endian
        const bytes = sample(dlight).mul(255.0).add(0.5);
        const byte = (c: FloatNode, shift: number) =>
          shiftLeft(uint(floor(c)), uint(shift));
        const surface = bitOr(
          bitOr(byte(bytes.x, 0), byte(bytes.y, 8)),
          bitOr(byte(bytes.z, 16), byte(bytes.w, 24)),
        );
        // the lights are in 1/256 units of the lightmap's 8.8 light, and
        // gl_overbright 0 has no doubling after the clamp
        const dynamic = _dynamicLightNode(pos, plane, surface).mul(
          float(2.0).div(_uLightmapScale),
        );
        // as Ironwail adds it: up to full light, and (a negative colour, from
        // QuakeC) never taking the lightmap's own light away
        sum.addAssign(max(min(dynamic, vec3(1.0).sub(sum)), 0.0));
      });
    }
    return select(
      _uFullLight.greaterThan(0.0),
      vec3(_uFullLight),
      min(sum, vec3(1.0)),
    );
  })();

  return { light: light.mul(_uLightmapScale), planes, dlight };
}

// 1. World & Brush BSP Surfaces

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
    (lightmap.dlight !== null ? (_dlightPixel ? "p" : "d") : "");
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
          _dlightPixel ?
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

// 3. Sky Surfaces (Dual-Layer Scrolling Sky & Cubemap Skybox)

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
  /**
   * Draw a batch of an .mdl's entities, one instance each, with each
   * entity's transform, light and blend in the instance attributes
   * (ALIAS_INSTANCE_*; alias_batch.ts writes them)
   */
  instanced?: boolean;
}

/**
 * The instance attributes of a batch of alias entities (alias_batch.ts), one
 * interleaved buffer of ALIAS_INSTANCE_STRIDE floats an entity: the rows of
 * its 3x4 transform, its shade colour and whether it is lit, its pose blend
 * and shade vector, and its label (view_buffers.ts).
 */
export const ALIAS_INSTANCE_STRIDE = 21;
export const ALIAS_INSTANCE_XF0 = 0;
export const ALIAS_INSTANCE_XF1 = 4;
export const ALIAS_INSTANCE_XF2 = 8;
export const ALIAS_INSTANCE_SHADE = 12;
export const ALIAS_INSTANCE_LERP = 16;
export const ALIAS_INSTANCE_LABEL = 20;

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
  shadeVecNode: Vec3Node,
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

// What an AliasMaterial draws with: not nodes of its graph but values the
// shape's nodes take before each draw (AliasShape).
interface AliasState {
  skin: THREE.Texture | null;
  fullbright: THREE.Texture | null;
  lit: boolean;
  baseColor: THREE.Color;
  shadeColor: THREE.Vector3;
  shadeVector: THREE.Vector3;
  /** the pose blend: of the second pose, or of the current over the previous */
  lerp: number;
  /** skinned materials: the bone texture, and the first texel of each pose */
  bones: THREE.Texture | null;
  pose1: number;
  pose2: number;
}

/**
 * The node graph of every AliasMaterial of one kind (an .mdl's or a skinned
 * model's): see WorldShape. Materials differ by entity, a few thousand draws
 * a frame at most, so a graph of each would be a program build of each.
 */
interface AliasShape {
  colorNode: Vec4Node;
  positionNode: Vec3Node;
  diffuse: TexNode;
  fullbright: TexNode;
  hasMap: FloatUniform;
  hasFullbright: FloatUniform;
  baseColor: ColorUniform;
  shadeColor: Vec3Uniform;
  shadeVector: Vec3Uniform;
  lit: FloatUniform;
  lerp: FloatUniform;
  bones: TexNode | null;
  pose1: FloatUniform | null;
  pose2: FloatUniform | null;
}

// The kinds of alias shape: an .mdl's, a skeletal model's, a batch of an
// .mdl's entities
const ALIAS_SHAPE_MDL = 0;
const ALIAS_SHAPE_SKINNED = 1;
const ALIAS_SHAPE_INSTANCED = 2;

const _aliasShapes: (AliasShape | null)[] = [null, null, null];

function _aliasShapeKind(skinned: boolean, instanced: boolean): number {
  if (skinned) return ALIAS_SHAPE_SKINNED;
  return instanced ? ALIAS_SHAPE_INSTANCED : ALIAS_SHAPE_MDL;
}

function _bindAliasShape(shape: AliasShape, state: AliasState): void {
  shape.diffuse.value = state.skin ?? _getNoDiffuseTexture();
  shape.fullbright.value = state.fullbright ?? _getNoFullbrightTexture();
  shape.hasMap.value = state.skin !== null ? 1 : 0;
  shape.hasFullbright.value = state.fullbright !== null ? 1 : 0;
  shape.baseColor.value = state.baseColor;
  shape.shadeColor.value = state.shadeColor;
  shape.shadeVector.value = state.shadeVector;
  shape.lit.value = state.lit ? 1 : 0;
  shape.lerp.value = state.lerp;
  if (shape.bones !== null) {
    shape.bones.value = state.bones ?? _getBoneDummyTexture();
    shape.pose1!.value = state.pose1;
    shape.pose2!.value = state.pose2;
  }
}

function _aliasShape(kind: number): AliasShape {
  const cached = _aliasShapes[kind];
  if (cached !== null) return cached;
  const skinned = kind === ALIAS_SHAPE_SKINNED;

  // Each texture node starts with a texture of its own: nodes holding the
  // same texture are one uniform to the builder.
  const diffuse: TexNode = _sharedTexNode(_getNoDiffuseTexture);
  const fullbright: TexNode = _sharedTexNode(_getNoFullbrightTexture);
  const hasMap: FloatUniform = uniform(0);
  const hasFullbright: FloatUniform = uniform(0);
  const baseColor: ColorUniform = uniform(new THREE.Color());
  const shadeColor: Vec3Uniform = uniform(new THREE.Vector3(1, 1, 1));
  const shadeVector: Vec3Uniform = uniform(new THREE.Vector3(0, 0, 1));
  const lit: FloatUniform = uniform(1);
  const lerp: FloatUniform = uniform(1);

  let bones: TexNode | null = null;
  let pose1: FloatUniform | null = null;
  let pose2: FloatUniform | null = null;
  let positionNode: Vec3Node;
  let shade: FloatNode;
  // a batch's: the entity's shade colour and whether it's lit, from its
  // instance; null takes them from the uniforms
  let instanceShade: Vec4Node | null = null;
  if (kind === ALIAS_SHAPE_INSTANCED) {
    // the entity's pose blend and shade vector, and its transform: the
    // batch's mesh draws at the scene's origin. (Not three's InstancedMesh:
    // NodeMaterial.setupPosition applies instanceMatrix to positionLocal
    // before positionNode replaces it, so the pose blend below would lose it.)
    const instLerp = vec4(attribute("aliasLerp", "vec4"));
    instanceShade = vec4(attribute("aliasShade", "vec4"));
    const xf0 = vec4(attribute("aliasXf0", "vec4"));
    const xf1 = vec4(attribute("aliasXf1", "vec4"));
    const xf2 = vec4(attribute("aliasXf2", "vec4"));
    const blend = instLerp.x;
    const shadeVec = instLerp.yzw;
    const pose1Pos = vec3(attribute("pose1", "vec3"));
    const local = mix(pose1Pos, positionLocal, blend);
    positionNode = vec3(
      dot(xf0.xyz, local).add(xf0.w),
      dot(xf1.xyz, local).add(xf1.w),
      dot(xf2.xyz, local).add(xf2.w),
    );
    const dot1 = _aliasShadeDot(vec3(attribute("normal1", "vec3")), shadeVec);
    const dot2 = _aliasShadeDot(normalLocal, shadeVec);
    shade = mix(dot1, dot2, blend);
  } else if (skinned) {
    bones = texture(_getBoneDummyTexture(), uv());
    pose1 = uniform(0);
    pose2 = uniform(0);
    const skin = _skinAliasVertex(bones, pose1, pose2, lerp);
    positionNode = skin.position;
    shade = _aliasShadeDot(skin.normal, shadeVector);
  } else {
    // GPU vertex pose lerp: pose1 (previous pose) -> positionLocal (current pose)
    const pose1Pos = vec3(attribute("pose1", "vec3"));
    positionNode = mix(pose1Pos, positionLocal, lerp);

    // GPU directional alias vertex lighting (lerped across pose1/pose2 normals)
    const dot1 = _aliasShadeDot(
      vec3(attribute("normal1", "vec3")),
      shadeVector,
    );
    const dot2 = _aliasShadeDot(normalLocal, shadeVector);
    shade = mix(dot1, dot2, lerp);
  }
  const shadeRgb: Vec3Node = instanceShade !== null ?
    instanceShade.xyz :
    shadeColor;
  const isLit: FloatNode = instanceShade !== null ? instanceShade.w : lit;
  const litShade = clamp(shadeRgb.mul(shade), 0.0, 1.0).mul(
    _uOverbrightModels,
  );
  const vertexShade = mix(vec3(1.0), litShade, isLit);
  const vAliasShade = varying(vertexShade, "vAliasShade");

  // Fragment: display-space GL_MODULATE + clamp to 1 + fullbright mask overlay
  const baseRgb = vec3(baseColor.r, baseColor.g, baseColor.b);
  const texRgb = mix(baseRgb, diffuse.rgb, hasMap);
  const texAlpha = mix(float(1.0), diffuse.a, hasMap);
  const encodedTex = _toSRGB(texRgb);
  const modulated = min(encodedTex.mul(vAliasShade), vec3(1.0));
  // The layer replaces the lit skin where its alpha is 1 (an 8-bit skin's
  // fullbright texels, which hold their own colour there) and is added to it
  // where its alpha is 0 (a _glow or _luma image's colour): one formula,
  // lit * (1 - a) + rgb, as Quakespasm-Spiked's r_alias.c adds the glow.
  const fbScale = hasFullbright.mul(_uFullbrights);
  const fbAlpha = fullbright.a.mul(fbScale);
  // A filtered or mipmapped layer holds f * colour and f (the covered share)
  // in linear light, so the colour is encoded from rgb / a and scaled by a:
  // a texel covering f adds f of its colour on screen, as GLQuake does. A
  // glow image (alpha 0) is encoded as it is.
  const fbEncoded = select(
    greaterThan(fullbright.a, 0.0001),
    _toSRGB(min(fullbright.rgb.div(max(fullbright.a, 0.0001)), vec3(1.0))).mul(
      fullbright.a,
    ),
    _toSRGB(fullbright.rgb),
  ).mul(fbScale);
  const finalEncoded = min(
    modulated.mul(float(1.0).sub(fbAlpha)).add(fbEncoded),
    vec3(1.0),
  );

  const shape: AliasShape = {
    colorNode: vec4(_fromSRGB(finalEncoded), texAlpha),
    positionNode,
    diffuse,
    fullbright,
    hasMap,
    hasFullbright,
    baseColor,
    shadeColor,
    shadeVector,
    lit,
    lerp,
    bones,
    pose1,
    pose2,
  };
  // one update binds the shape's nodes: any node of the graph would do, and a
  // stand-in that borrows only the vertex nodes (view_buffers.ts) has `lerp`
  // On a node of positionNode's graph, which a stand-in keeps without the
  // colour (view_buffers.ts). A batch's takes nothing for its positions from
  // the material, so its hook is on the colour's.
  const hook: FloatUniform = kind === ALIAS_SHAPE_INSTANCED ? hasMap : lerp;
  hook.onObjectUpdate((frame) => {
    const source = _drawnMaterial(frame) as AliasMaterial | null;
    if (source?.isAliasMaterial === true) _bindAliasShape(shape, source._state);
  });
  _aliasShapes[kind] = shape;
  return shape;
}

// The properties of an AliasMaterial that hold what it draws with. They are
// accessors of each material, not of the class, and not enumerable: three keys
// a program build by a material's enumerable properties and its class's
// accessors, so a material with a skin and one without, or a lit one and an
// unlit one, or one blending and one not, would each build.
const _aliasAccessors: PropertyDescriptorMap & ThisType<AliasMaterial> = {
  map: {
    get() {
      return this._state.skin;
    },
    set(skin: THREE.Texture | null) {
      this._state.skin = skin;
    },
    configurable: true,
    enumerable: false,
  },
  fullbrightMap: {
    get() {
      return this._state.fullbright;
    },
    set(tex: THREE.Texture | null) {
      this._state.fullbright = tex;
    },
    configurable: true,
    enumerable: false,
  },
  hasLighting: {
    get() {
      return this._state.lit;
    },
    set(enabled: boolean) {
      this._state.lit = enabled;
    },
    configurable: true,
    enumerable: false,
  },
  lerpBlend: {
    get() {
      return this._state.lerp;
    },
    set(blend: number) {
      this._state.lerp = blend;
    },
    configurable: true,
    enumerable: false,
  },
  boneTexture: {
    get() {
      return this._state.bones;
    },
    configurable: true,
    enumerable: false,
  },
};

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
 *
 * Its node graph is its kind's (AliasShape), shared by every material of the
 * kind, so an entity's first draw builds no program when an entity of the
 * kind has been drawn.
 */
export class AliasMaterial extends MeshBasicNodeMaterial {
  readonly isAliasMaterial = true;
  /** @internal what the material draws with; a clone shares its base's */
  _state: AliasState;
  private _viewmodelDepth = false;
  private _skinned = false;
  private _instanced = false;

  // Accessors of the instance (_aliasAccessors)
  declare map: THREE.Texture | null;
  declare fullbrightMap: THREE.Texture | null;
  declare hasLighting: boolean;
  declare lerpBlend: number;
  declare readonly boneTexture: THREE.Texture | null;

  constructor(options: AliasMaterialOptions = {}) {
    const baseColor = options.color !== undefined ?
      new THREE.Color(options.color) :
      new THREE.Color(0xffffff);

    super({
      color: baseColor,
      alphaTest: options.alphaTest ?? 0,
      fog: true,
    });
    this.lights = false;
    this._skinned = options.skinned === true;
    // a skeletal model's batches aren't drawn yet (alias_batch.ts)
    this._instanced = options.instanced === true && this._skinned === false;
    this._state = {
      skin: options.map ?? null,
      fullbright: options.fullbrightMap ?? null,
      lit: options.hasLighting !== false,
      baseColor: baseColor.clone(),
      shadeColor: new THREE.Vector3(1, 1, 1),
      shadeVector: new THREE.Vector3(0, 0, 1),
      lerp: 1,
      bones: this._skinned ? _getBoneDummyTexture() : null,
      pose1: 0,
      pose2: 0,
    };
    Object.defineProperties(this, _aliasAccessors);

    const shape = _aliasShape(_aliasShapeKind(this._skinned, this._instanced));
    this.colorNode = shape.colorNode;
    this.positionNode = shape.positionNode;

    this.userData = { quakeKind: "alias" };
  }

  get shadeColor(): THREE.Vector3 {
    return this._state.shadeColor;
  }

  get shadeVector(): THREE.Vector3 {
    return this._state.shadeVector;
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
    const state = this._state;
    state.skin = skinMap;
    state.fullbright = fullbright;
    state.lit = hasLighting;
    if (baseColor !== undefined) {
      this.color.copy(baseColor);
      state.baseColor.copy(baseColor);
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
    enabled: boolean,
  ): void {
    const state = this._state;
    state.shadeColor.set(r, g, b);
    state.shadeVector.set(sx, sy, sz);
    state.lit = enabled;
  }

  /** Whether this material skins its vertices from a bone texture. */
  get skinned(): boolean {
    return this._skinned;
  }

  /** Whether this material draws a batch, its entities' values per instance. */
  get instanced(): boolean {
    return this._instanced;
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
    const state = this._state;
    state.bones = boneTexture;
    state.pose1 = pose1 * numjoints * 3;
    state.pose2 = pose2 * numjoints * 3;
    state.lerp = blend;
  }

  /** Enables or disables the viewmodel 0..0.3 depth compression. */
  setViewmodelDepth(enabled: boolean): void {
    if (this._viewmodelDepth === enabled) return;
    this._viewmodelDepth = enabled;
    this.depthNode = enabled ? _getViewmodelDepthNode() : null;
    this.needsUpdate = true;
  }

  override clone(): this {
    return new AliasMaterial({
      skinned: this._skinned,
      instanced: this._instanced,
    }).copy(this) as this;
  }

  override copy(source: THREE.Material): this {
    super.copy(source);
    if (source instanceof AliasMaterial) {
      // Share the source's state so transparent clones (entity_alpha.ts)
      // automatically observe per-frame pose lerp, skin animation, and GPU
      // lighting updates made on the entity's material.
      this._state = source._state;
      this._viewmodelDepth = source._viewmodelDepth;
      this._skinned = source._skinned;
      this._instanced = source._instanced;
      this.depthNode = source.depthNode;
      this.positionNode = source.positionNode;
      this.colorNode = source.colorNode;
      this.userData = { quakeKind: "alias" };
    }
    return this;
  }
}

/**
 * The nodes of the shape an alias material is drawn with, set to the
 * material's values as before a draw (what a test reads, without a renderer).
 */
export function glBindAliasMaterial(material: AliasMaterial): {
  hasMap: number;
  hasFullbright: number;
} {
  const shape = _aliasShape(
    _aliasShapeKind(material.skinned, material.instanced),
  );
  _bindAliasShape(shape, material._state);
  return {
    hasMap: shape.hasMap.value,
    hasFullbright: shape.hasFullbright.value,
  };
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

/** What a sprite material draws with: the texture its shared node samples. */
interface SpriteState {
  map: THREE.Texture | null;
  toJSON: () => undefined;
}

let _spriteNode: TexNode | null = null;

/**
 * The node graph of every sprite material: one texture node, bound to the
 * drawn material's texture before each draw (see WorldShape), so a sprite
 * texture met mid-game builds no program. A decal differs by a polygon offset,
 * which is not in the graph.
 */
function _getSpriteNode(): TexNode {
  if (_spriteNode !== null) return _spriteNode;
  const texNode: TexNode = _sharedTexNode(_getNoDiffuseTexture);
  texNode.onObjectUpdate((frame) => {
    const state = (_drawnMaterial(frame) as Partial<MeshBasicNodeMaterial>)
      .userData?.quakeSprite as SpriteState | undefined;
    if (state !== undefined) {
      texNode.value = state.map ?? _getNoDiffuseTexture();
    }
  });
  _spriteNode = texNode;
  return texNode;
}

export function glCreateSpriteMaterial(
  map: THREE.Texture | null,
  decal = false,
  additive = false,
): MeshBasicNodeMaterial {
  // no `map` option: three would key the build by the texture's properties
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    alphaTest: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
  material.lights = false;
  material.colorNode = _getSpriteNode();
  // EF_ADDITIVE. Quakespasm-Spiked's R_DrawSpriteModel doesn't read it (only
  // its alias and brush paths do); Icaro does, so Arcane Dimensions'
  // explosion sprites, which set it, add light as intended. Fog still blends
  // toward the fog colour, as it does for an additive alias model.
  if (additive) _additive(material);
  if (decal) {
    material.polygonOffset = true;
    material.polygonOffsetFactor = -1;
    material.polygonOffsetUnits = -1;
  }
  const state: SpriteState = { map, toJSON: () => undefined };
  material.userData = {
    quakeKind: decal ? "sprite-decal" : "sprite",
    quakeSprite: state,
  };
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
    const linear = texel.rgb.div(cover);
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
      // The view blend (gamma.ts), applied to display values before gamma,
      // as GLQuake's quad was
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
  correct: { uGamma: FloatUniform; uContrast: FloatUniform } | null = null,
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
  if (correct === null) {
    material.fragmentNode = c;
  } else {
    // gamma and contrast as gamma.ts applies them to the 3D view. A multiply
    // draw scales what is under it, which is corrected already: gamma alone
    // makes (d * s)^g what the finished frame would show. Exact at contrast 1;
    // above it the canvas has clamped the picture under to 1 already, where
    // QuakeSpasm multiplies first and applies contrast to the finished frame.
    const lit = blend === 2 ?
      c.rgb :
      max(c.rgb.mul(correct.uContrast), vec3(0.0));
    material.fragmentNode = vec4(pow(lit, vec3(correct.uGamma)), c.a);
  }

  material.userData = { quakeKind: "draw2d", corrected: correct !== null };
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
