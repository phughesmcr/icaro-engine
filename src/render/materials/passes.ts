// Origin: Icaro; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_shaders.h
// The materials of the passes that follow the scene: gamma with the palette and
// underwater warp, the software-emulation lookup table, mirrors, r_showtris,
// the view blend and the 2D screen.

// @ts-types="npm:@types/three@0.187.0"
import * as THREE from "three";
// @ts-types="npm:@types/three@0.187.0/webgpu"
import { MeshBasicNodeMaterial, NodeMaterial } from "three/webgpu";
// @ts-types="npm:@types/three@0.187.0/tsl"
import {
  abs,
  all,
  attribute,
  bitAnd,
  bitOr,
  bitXor,
  clamp,
  convertColorSpace,
  Discard,
  dot,
  float,
  floor,
  Fn,
  fwidth,
  greaterThan,
  If,
  int,
  ivec2,
  ivec3,
  Loop,
  max,
  mix,
  modelViewProjection,
  positionLocal,
  pow,
  select,
  shiftLeft,
  shiftRight,
  sin,
  sqrt,
  texture,
  textureLoad,
  uint,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
  viewportCoordinate,
} from "three/tsl";
import {
  _fromSRGB,
  _getBlackTexture,
  _getWhiteTexture,
  _toSRGB,
  type FloatNode,
  type FloatUniform,
  type IVec2Node,
  type Mat4Uniform,
  type TexNode,
  type Vec2Uniform,
  type Vec4Node,
  type Vec4Uniform,
} from "./nodes.ts";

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
  // three draws a two-sided transparent mesh twice, its back faces first: a
  // batch's lines and polygons can wind the other way from its pictures, and
  // would leave the list's order
  material.forceSinglePass = true;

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
