// Origin: Icaro; Ironwail Quake/gl_shaders.h
// What the engine's materials share: the types of their nodes, the sRGB
// transfers, the textures they sample before they have one of their own, how a
// graph many materials draw with takes the drawn one's values, gl_fullbrights
// and the scene's fog.
//
// The materials are typed Three.js r188 TSL node graphs, which WebGPURenderer
// compiles to WGSL, or to GLSL for its WebGL2 fallback.

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import type {
  CubeTextureNode,
  Node,
  TextureNode,
  UniformNode,
} from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  exp,
  length,
  mix,
  output,
  positionView,
  renderGroup,
  select,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  texture,
  uniform,
  uv,
  vec4,
} from "three/tsl";
import { GL_NEAREST, glTexFilter } from "../shared/texture_filter.ts";

export type FloatUniform = UniformNode<"float", number>;
export type Vec3Uniform = UniformNode<"vec3", THREE.Vector3>;
export type Vec2Uniform = UniformNode<"vec2", THREE.Vector2>;
export type Vec4Uniform = UniformNode<"vec4", THREE.Vector4>;
export type ColorUniform = UniformNode<"color", THREE.Color>;
export type Mat4Uniform = UniformNode<"mat4", THREE.Matrix4>;
export type TexNode = TextureNode<"vec4">;
export type CubeTexNode = CubeTextureNode;

export type FloatNode = Node<"float">;
export type Vec3Node = Node<"vec3">;
export type Vec4Node = Node<"vec4">;
export type IVec2Node = Node<"ivec2">;

// Typed sRGB OETF/EOTF wrappers (@types/three returns a bare Node)
export function _toSRGB(rgb: Parameters<typeof sRGBTransferOETF>[0]): Vec3Node {
  return sRGBTransferOETF(rgb) as Vec3Node;
}

export function _fromSRGB(
  rgb: Parameters<typeof sRGBTransferEOTF>[0],
): Vec3Node {
  return sRGBTransferEOTF(rgb) as Vec3Node;
}

// Fallback 1x1 textures (made once, on first use)
let _whiteTex: THREE.DataTexture | null = null;
let _blackTex: THREE.DataTexture | null = null;

export function _getWhiteTexture(): THREE.DataTexture {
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

export function _getBlackTexture(): THREE.DataTexture {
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
export interface DrawFrame {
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
export function _drawnMaterial(frame: DrawFrame): THREE.Material | null {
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
export function _sharedTexNode(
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
export function _getNoDiffuseTexture(
  unfilterable: boolean = _nearestMode(),
): THREE.DataTexture {
  const i = unfilterable ? 1 : 0;
  return _noDiffuseTex[i] ??= _worldPlaceholder(255, unfilterable);
}

export function _getNoFullbrightTexture(
  unfilterable: boolean = _nearestMode(),
): THREE.DataTexture {
  const i = unfilterable ? 1 : 0;
  return _noFullbrightTex[i] ??= _worldPlaceholder(0, unfilterable);
}

// The uniforms the materials share, here and in the other modules of this
// folder, are allocated once. Each is set before a render() call, so all are in
// the render group: one buffer written once a render(), not one rewritten for
// every object that reads it.
export const _uFullbrights: FloatUniform = uniform(1).setGroup(renderGroup);
/** gl_fullbrights, 0 or 1 */
export function glSetFullbrights(value: number): void {
  _uFullbrights.value = value;
}

// Scene fog (scene_passes.ts rSetupFog sets scene.fogNode to this). three's own
// FogExp2 node mixes in the linear working space, before the output
// conversion. Ironwail and GLQuake mix in display space, as dev's
// WebGLRenderer did (fog_fragment after colorspace_fragment), so the mix is
// done on sRGB-encoded values here, as the sky's r_skyfog is.
export const _uSceneFogColor: Vec3Uniform = uniform(new THREE.Vector3(0, 0, 0))
  .setGroup(
    renderGroup,
  );
export const _uSceneFogDensity: FloatUniform = uniform(0.0).setGroup(
  renderGroup,
);
let _sceneFogNode: Vec4Node | null = null;

// Ironwail gl_shaders.h: 1 - exp2( -Fog.w * dist * dist ) with dist the length
// of the view-space position, the radial distance from the eye (not three's
// view depth, which thins the fog towards the screen's edges).
export function _sceneFogFactor(): FloatNode {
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
