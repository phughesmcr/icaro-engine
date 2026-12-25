// Origin: Icaro
// The materials of what is drawn over the world's surfaces with no lighting:
// sprites, particles, dynamic light coronas and a program's polygons.

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import {
  MeshBasicNodeMaterial,
  NodeMaterial,
  SpriteNodeMaterial,
} from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  attribute,
  clamp,
  dot,
  float,
  instancedDynamicBufferAttribute,
  max,
  modelViewMatrix,
  positionLocal,
  renderGroup,
  select,
  texture,
  uniform,
  uv,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import type { ParticleBlend } from "../../fx/particle_type.ts";
import {
  _drawnMaterial,
  _fromSRGB,
  _getNoDiffuseTexture,
  _getWhiteTexture,
  _sharedTexNode,
  type ColorUniform,
  type FloatUniform,
  type TexNode,
  type Vec3Node,
  type Vec4Node,
} from "./nodes.ts";

const _uParticleUnits: FloatUniform = uniform(1).setGroup(renderGroup);

export function glSetParticleUnits(value: number): void {
  _uParticleUnits.value = value;
}

/** What a sprite material draws with: the texture its shared node samples. */
interface SpriteState {
  map: THREE.Texture | null;
  toJSON: () => undefined;
}

let _spriteNode: TexNode | null = null;

/**
 * The node graph of every sprite material: one texture node, bound to the
 * drawn material's texture before each draw (see WorldShape in surfaces.ts), so
 * a sprite texture met mid-game builds no program. A decal differs by a polygon offset,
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
    // one flat quad: three's second draw, for the other side, shows nothing
    forceSinglePass: true,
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
    // three would draw them all twice, for each side in turn. Only the flat ones
    // wind either way, by whether the eye is above or below them
    forceSinglePass: true,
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

/**
 * The material of a run of the scene's polygons (scene_poly_draw.ts): a page's
 * texels (or none: a flat colour) times the vertex colour, in the view, tested
 * against the depth buffer and not written to it. blend is a D2D_BLEND_*
 * mode (see glCreateDraw2DMaterial in passes.ts). The bytes are drawn as they
 * are, as the 2D pass does, so a program's colours look as they do in 2D.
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
  // three draws a two-sided transparent mesh twice, its back faces first: a
  // run's polygons can wind either way, and would leave the order of the
  // program's calls, which FTEQW keeps
  material.forceSinglePass = true;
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
