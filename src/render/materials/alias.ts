// Origin: Icaro; Ironwail Quake/gl_shaders.h
// The materials of alias and skeletal models, and of their shadows: poses
// blended, or bones applied, and lit on the GPU.

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import { MeshBasicNodeMaterial, type Node } from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  attribute,
  bitAnd,
  cameraFar,
  cameraNear,
  clamp,
  dot,
  float,
  greaterThan,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  normalLocal,
  positionLocal,
  positionView,
  renderGroup,
  select,
  shiftRight,
  texture,
  uniform,
  uv,
  varying,
  vec3,
  vec4,
  viewZToPerspectiveDepth,
} from "three/tsl";
import {
  _drawnMaterial,
  _fromSRGB,
  _getNoDiffuseTexture,
  _getNoFullbrightTexture,
  _sharedTexNode,
  _toSRGB,
  _uFullbrights,
  type ColorUniform,
  type FloatNode,
  type FloatUniform,
  type TexNode,
  type Vec3Node,
  type Vec3Uniform,
  type Vec4Node,
} from "./nodes.ts";

// gl_overbright_models: the alias lighting's scale, 2 or 1
const _uOverbrightModels: FloatUniform = uniform(1).setGroup(renderGroup);

/** gl_overbright_models: the alias shading is doubled (mesh.ts) */
export function glSetOverbrightModels(on: boolean): void {
  _uOverbrightModels.value = on ? 2 : 1;
}

export function glGetOverbrightModels(): boolean {
  return _uOverbrightModels.value === 2;
}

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
 * model's): see WorldShape in surfaces.ts. Materials differ by entity, a few
 * thousand draws a frame at most, so a graph of each would be a program build of each.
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

/** Alias model ground-plane shadow material (glDrawAliasShadow). */
export function glCreateShadowMaterial(): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
    // flat and all one colour: the order of its faces doesn't show, so three
    // needn't draw the back ones first in a draw of their own
    forceSinglePass: true,
    fog: true,
  });
  material.lights = false;
  material.userData = { quakeKind: "shadow" };
  return material;
}
