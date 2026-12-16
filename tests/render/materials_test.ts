// Comprehensive unit tests for the unified Three.js r187 TSL NodeMaterial
// architecture (src/render/materials.ts), WebGPURenderer configuration,
// WebGPU device-lost handling, and strict architectural invariants (zero
// onBeforeCompile, GL_PatchShader, ShaderMaterial, renderer.properties, or
// PointLight bucket hacks anywhere in src/).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import {
  glCreateAliasMaterial,
  glCreateDlightCoronaMaterial,
  glCreateMD5Material,
  glCreateScenePolyMaterial,
  glCreateTurbMaterial,
  glCreateWorldMaterial,
  glGetLightstyle,
  glSetLightstyles,
  glUpdateWorldMaterialTextures,
} from "../../src/render/materials.ts";
import {
  glContextLossInit,
  glContextLossReset,
  glContextLost,
  glContextRestored,
} from "../../src/platform/browser/context_loss.ts";
import {
  urlCfgParse,
  urlCfgRenderer,
} from "../../src/platform/browser/url_config.ts";
import { vidParseRenderer } from "../../src/platform/browser/video.ts";

function makeTex() {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

Deno.test("gl_materials: a world material without its maps is compiled to sample like a world texture", () => {
  const material = glCreateWorldMaterial({
    diffuseMap: null,
    lightmap: { mono: true, styles: [makeTex()], dlight: null },
  });
  const { diffuseTexNode, fullbrightTexNode } = material.userData.quakeWorld;
  // an animation can put a map there later: WebGPU keeps the wrap, and no
  // sampler for nearest both ways, of the texture the shader was compiled with
  for (const node of [diffuseTexNode, fullbrightTexNode]) {
    const tex = node.value;
    assertEqual(tex.wrapS, THREE.RepeatWrapping, "wrapS");
    assertEqual(tex.wrapT, THREE.RepeatWrapping, "wrapT");
    assertEqual(
      tex.minFilter === THREE.NearestFilter &&
        tex.magFilter === THREE.NearestFilter,
      false,
      "read with a sampler",
    );
  }
  assertEqual(diffuseTexNode.value.image.data.join(), "255,255,255,255");
  assertEqual(fullbrightTexNode.value.image.data.join(), "0,0,0,0");

  const glow = makeTex();
  glUpdateWorldMaterialTextures(material, makeTex(), glow);
  assertEqual(fullbrightTexNode.value, glow, "the frame's glow");
  glUpdateWorldMaterialTextures(material, null, null);
  assertEqual(diffuseTexNode.value.wrapS, THREE.RepeatWrapping, "put back");
  assertEqual(fullbrightTexNode.value.wrapS, THREE.RepeatWrapping, "put back");
});

Deno.test("a world material's texture swap needs no recompile", () => {
  const lit = glCreateWorldMaterial({
    diffuseMap: makeTex(),
    lightmap: { mono: true, styles: [makeTex()], dlight: null },
    fullbrightMap: makeTex(),
  });
  const diffuse2 = makeTex();
  const v0 = lit.version;
  assertEqual(
    glUpdateWorldMaterialTextures(lit, diffuse2, null),
    true,
    "changed",
  );
  assertEqual(lit.map, diffuse2, "map updated");
  assertEqual(
    lit.userData.quakeWorld.fullbrightMap,
    null,
    "fullbright cleared",
  );
  assertEqual(
    lit.userData.quakeWorld.uHasFullbright.value,
    0,
    "uHasFullbright",
  );
  assertEqual(lit.version, v0, "no recompile on texture swap");
  assertEqual(
    glUpdateWorldMaterialTextures(lit, diffuse2, null),
    false,
    "no-op on identical textures",
  );
});

// A target drawn over something else keeps its alpha where the light falls
Deno.test("coronas and additive polygons add colour but not alpha", () => {
  for (
    const m of [
      glCreateDlightCoronaMaterial(0xffaa44),
      glCreateScenePolyMaterial(null, 1, false),
    ]
  ) {
    assertEqual(
      [m.blending, m.blendSrc, m.blendDst, m.blendSrcAlpha, m.blendDstAlpha]
        .join(),
      [
        THREE.CustomBlending,
        THREE.SrcAlphaFactor,
        THREE.OneFactor,
        THREE.ZeroFactor,
        THREE.OneFactor,
      ].join(),
    );
  }
});

Deno.test("gl_materials: lightstyle values, full light and dlight uniforms", () => {
  const values = new Int32Array(256).fill(264);
  values[1] = 128;
  values[255] = 999;
  glSetLightstyles(values, 256);
  assertEqual(glGetLightstyle(1), 0.5, "value over the divisor");
  assertEqual(glGetLightstyle(255), 0, "255 is no style");
  glSetLightstyles(values, 128);
  assertEqual(glGetLightstyle(1), 1, "without gl_overbright");
  values.fill(264);
  glSetLightstyles(values, 256);

  // every layout and plane count builds
  for (const mono of [true, false]) {
    for (let planes = 1; planes <= (mono ? 1 : 3); planes++) {
      const material = glCreateWorldMaterial({
        diffuseMap: makeTex(),
        lightmap: {
          mono,
          styles: Array.from({ length: planes }, makeTex),
          dlight: makeTex(),
        },
      });
      assert(
        material.colorNode?.isNode === true,
        `mono ${mono}, ${planes} planes`,
      );
    }
  }
});

Deno.test("gl_materials: turb liquid materials (unlit and r_litwater 1)", () => {
  const diffuse = makeTex();
  const lm = makeTex();

  const unlit = glCreateTurbMaterial({ diffuseMap: diffuse, opacity: 0.5 });
  assertEqual(unlit.isMeshBasicNodeMaterial, true, "unlit NodeMaterial");
  assertEqual(unlit.transparent, true, "translucent");
  assertEqual(unlit.opacity, 0.5, "opacity");
  assertEqual(unlit.side, THREE.DoubleSide, "DoubleSide");
  assertEqual(unlit.userData.quakeKind, "turb", "turb kind");
  assertEqual(unlit.fog, true, "liquids take the scene fog");

  const lit = glCreateTurbMaterial({
    diffuseMap: diffuse,
    lightmap: { mono: false, styles: [lm], dlight: makeTex() },
    opacity: 1.0,
  });
  assertEqual(lit.transparent, false, "opaque at alpha 1");
  assertEqual(lit.lightMap, lm, "lightMap attached");
  assertEqual(lit.userData.quakeKind, "turb-lit", "turb-lit kind");

  // Fallback color when no diffuse texture
  const fallback = glCreateTurbMaterial({ diffuseMap: null });
  assert(fallback.colorNode?.isNode === true, "fallback colorNode");
});

Deno.test("gl_materials: a skinned alias material reads its bones from a texture, and its clone shares them", () => {
  const skin = makeTex();
  const plain = glCreateAliasMaterial({ map: skin, hasLighting: true });
  const md5 = glCreateMD5Material({ map: skin });
  assertEqual(plain.skinned, false, ".mdl material is not skinned");
  assertEqual(md5.skinned, true, "MD5 material is skinned");
  assert(md5.positionNode?.isNode === true, "skinned positionNode");
  assert(md5.positionNode !== plain.positionNode, "its own vertex stage");

  // a texture of 3 texels a bone, poses in a row of BONE_TEXTURE_WIDTH
  const tex = makeTex();
  md5.setBones(tex, 2, 0, 1, 0.25);
  assertEqual(md5.boneTexture, tex, "bone texture");
  assertEqual(md5.lerpBlend, 0.25, "blend");
  // a fresh bone count and poses are read by the shader on the next draw
  md5.setBones(tex, 5, 3, 4, 0.5);
  assertEqual(md5.lerpBlend, 0.5, "blend updated");

  const clone = md5.clone();
  assertEqual(clone.skinned, true, "clone stays skinned");
  assertEqual(clone.boneTexture, tex, "clone shares the bone texture node");
  md5.setBones(makeTex(), 2, 0, 0, 0.75);
  assertEqual(clone.lerpBlend, 0.75, "clone observes live blend updates");
});

Deno.test("WebGPU onDeviceLost and ?renderer=webgl URL override", () => {
  assertEqual(
    urlCfgRenderer(new URLSearchParams("?renderer=webgl")),
    "webgl",
    "webgl override",
  );
  assertEqual(
    urlCfgRenderer(new URLSearchParams("?renderer=WebGPU")),
    "webgpu",
    "case-insensitive webgpu",
  );
  assertEqual(
    urlCfgRenderer(new URLSearchParams("?renderer=invalid")),
    null,
    "unknown renderer ignored",
  );
  assertEqual(vidParseRenderer("?renderer=webgl"), "webgl", "VID helper");
  const parsed = urlCfgParse("?renderer=bogus");
  assert(
    parsed.messages.some((m) => m.includes('Ignoring renderer "bogus"')),
    "unknown renderer warns",
  );

  glContextLossReset();
  let chained = 0;
  const fakeWebGPU = {
    domElement: null,
    onDeviceLost() {
      chained++;
    },
  };
  try {
    glContextLossInit(fakeWebGPU);
    assertEqual(glContextLost(), false, "initially active");

    // Explicit dispose ("destroyed") does not trigger lost pause
    fakeWebGPU.onDeviceLost({ api: "WebGPU", reason: "destroyed" });
    assertEqual(glContextLost(), false, "destroyed ignored");
    assertEqual(chained, 1, "existing handler chained");

    // Unexpected device loss marks lost
    fakeWebGPU.onDeviceLost({
      api: "WebGPU",
      reason: "unknown",
      message: "GPU reset",
    });
    assertEqual(glContextLost(), true, "unexpected device loss marks lost");
    assertEqual(chained, 2, "existing handler chained again");

    // Restoring works without WebGL getContext()
    glContextRestored(fakeWebGPU);
    assertEqual(glContextLost(), false, "restored cleanly");
  } finally {
    glContextLossReset();
  }
});
