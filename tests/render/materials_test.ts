// Comprehensive unit tests for the unified Three.js r187 TSL NodeMaterial
// architecture (src/render/materials.ts), WebGPURenderer configuration,
// WebGPU device-lost handling, and strict architectural invariants (zero
// onBeforeCompile, GL_PatchShader, ShaderMaterial, renderer.properties, or
// PointLight bucket hacks anywhere in src/).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import {
  AliasMaterial,
  glCreateAliasMaterial,
  glCreateDlightCoronaMaterial,
  glCreateGammaMaterial,
  glCreateGammaUniforms,
  glCreateMD5Material,
  glCreateMirrorMaterial,
  glCreateParticleMaterial,
  glCreatePolyBlendMaterial,
  glCreateScenePolyMaterial,
  glCreateScreenWarpMaterial,
  glCreateShadowMaterial,
  glCreateShowTrisMaterial,
  glCreateSkyBoxMaterial,
  glCreateSkyMaterial,
  glCreateSoftEmuLutMaterial,
  glCreateSpriteMaterial,
  glCreateTurbMaterial,
  glCreateWorldMaterial,
  glGetLightstyle,
  glSetLightstyles,
  glSetParticleMaterialSize,
  glSetParticleMaterialTexture,
  glSetSkyBoxCubemap,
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

Deno.test("gl_materials: world BSP material variants (lit, unlit, fullbright, cutout, underwater)", () => {
  const diffuse = makeTex();
  const lm = makeTex();
  const fb = makeTex();

  const lit = glCreateWorldMaterial({
    diffuseMap: diffuse,
    lightmap: { mono: true, styles: [lm], dlight: null },
    fullbrightMap: fb,
    alphaTest: 0.666,
    underwater: true,
  });
  assertEqual(lit.isMeshBasicNodeMaterial, true, "MeshBasicNodeMaterial");
  assertEqual(lit.lights, false, "built-in lights disabled");
  assertEqual(lit.fog, true, "fog enabled");
  assertEqual(lit.alphaTest, 0.666, "fence alphaTest");
  assertEqual(lm.channel, 1, "lightmap uses uv1");
  assert(lit.colorNode?.isNode === true, "colorNode present");
  assert(lit.positionNode?.isNode === true, "underwater positionNode present");
  assertEqual(lit.userData.quakeKind, "world", "quakeKind");

  // Animated texture swap updates TextureNodes in place with no recompile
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

  // Unlit dry world material
  const unlit = glCreateWorldMaterial({ diffuseMap: diffuse });
  assertEqual(unlit.positionNode, null, "no vertex warp when dry");
  assertEqual(unlit.lightMap, null, "no lightMap when unlit");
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

Deno.test("gl_materials: sky scrolling layers and cubemap skybox", () => {
  const tex = makeTex();
  const solid = glCreateSkyMaterial({ map: tex, layer: "solid" });
  const alpha = glCreateSkyMaterial({ map: tex, layer: "alpha" });
  const fallback = glCreateSkyMaterial({ map: null, layer: "solid" });

  assertEqual(solid.isMeshBasicNodeMaterial, true, "sky NodeMaterial");
  assertEqual(solid.fog, false, "solid sky uses flat skyfog");
  assertEqual(alpha.fog, false, "alpha sky uses flat skyfog");
  assertEqual(solid.transparent, false, "solid sky opaque");
  assertEqual(alpha.transparent, true, "alpha sky transparent");
  assertEqual(alpha.alphaTest, 0.05, "alpha sky cutout");
  assert(fallback.colorNode?.isNode === true, "fallback sky colorNode");

  const cube1 = new THREE.CubeTexture();
  const cube2 = new THREE.CubeTexture();
  const box = glCreateSkyBoxMaterial(cube1);
  assertEqual(box.userData.quakeKind, "skybox", "skybox kind");
  assertEqual(box.userData.cubeTexNode.value, cube1, "initial cubemap");
  glSetSkyBoxCubemap(box, cube2);
  assertEqual(box.userData.cubeTexNode.value, cube2, "updated cubemap");
});

Deno.test("gl_materials: alias & MD5 GPU-lit materials, pose lerp, viewmodel depth, and cloning", () => {
  const skin = makeTex();
  const fb = makeTex();
  const alias = glCreateAliasMaterial({
    map: skin,
    fullbrightMap: fb,
    alphaTest: 0.666,
    hasLighting: true,
  });
  const md5 = glCreateMD5Material({ map: skin });

  assert(alias instanceof AliasMaterial, "AliasMaterial instance");
  assert(md5 instanceof AliasMaterial, "MD5 shares AliasMaterial pipeline");
  assert(alias.positionNode?.isNode === true, "GPU pose lerp positionNode");
  assert(alias.colorNode?.isNode === true, "GPU lit colorNode");
  assertEqual(alias.depthNode, null, "normal alias has no depthNode override");

  alias.setLighting(0.8, 0.6, 0.4, 1, 0, 0, true, true);
  assertEqual(alias.shadeColor.x, 0.8, "shadeColor r");
  assertEqual(alias.shadeVector.x, 1, "shadeVector x");
  assertEqual(alias.overbrightModels, 2, "overbright 2x");
  alias.lerpBlend = 0.35;
  assertEqual(alias.lerpBlend, 0.35, "lerpBlend");

  // Viewmodel depth compression (0..0.3) via TSL depthNode
  alias.setViewmodelDepth(true);
  assertEqual(alias.viewmodelDepth, true, "viewmodelDepth enabled");
  assert(alias.depthNode?.isNode === true, "viewmodel depthNode set");
  alias.setViewmodelDepth(false);
  assertEqual(alias.viewmodelDepth, false, "viewmodelDepth disabled");
  assertEqual(alias.depthNode, null, "depthNode cleared");

  // Clone shares uniform/texture nodes cleanly
  const clone = alias.clone();
  assert(clone instanceof AliasMaterial, "clone is AliasMaterial");
  alias.lerpBlend = 0.75;
  assertEqual(clone.lerpBlend, 0.75, "clone observes live lerp updates");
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

Deno.test("gl_materials: sprites, particles, dlight coronas, postprocess, mirror, and debug materials", () => {
  const tex = makeTex();
  const sprite = glCreateSpriteMaterial(tex, false);
  const decal = glCreateSpriteMaterial(tex, true);
  assertEqual(sprite.polygonOffset, false, "plain sprite no polygonOffset");
  assertEqual(decal.polygonOffset, true, "decal uses polygonOffset");

  const part = glCreateParticleMaterial(tex, 1.5);
  assertEqual(part.isSpriteNodeMaterial, true, "SpriteNodeMaterial");
  assert(part.scaleNode?.isNode === true, "particle scaleNode");
  assert(part.opacityNode?.isNode === true, "particle opacityNode");
  assert(part.positionNode?.isNode === true, "particle positionNode");
  assertEqual(part.transparent, true, "particles are transparent");
  assertEqual(part.depthWrite, false, "particles don't write depth");
  const tex2 = makeTex();
  glSetParticleMaterialTexture(part, tex2);
  assertEqual(part.map, tex2, "particle texture swapped");
  glSetParticleMaterialSize(part, 0.05);
  assertEqual(part.userData.uSize.value, 0.05, "particle size updated");

  const corona = glCreateDlightCoronaMaterial(0xffaa44);
  assertEqual(corona.isSpriteNodeMaterial, true, "SpriteNodeMaterial corona");
  // a target drawn over something else keeps its alpha where the light falls
  const light = (m) =>
    [m.blending, m.blendSrc, m.blendDst, m.blendSrcAlpha, m.blendDstAlpha]
      .join();
  const additive = [
    THREE.CustomBlending,
    THREE.SrcAlphaFactor,
    THREE.OneFactor,
    THREE.ZeroFactor,
    THREE.OneFactor,
  ].join();
  assertEqual(light(corona), additive, "additive, but not its alpha");
  assertEqual(
    light(glCreateScenePolyMaterial(null, 1, false)),
    additive,
    "a program's additive polygons too",
  );

  const gammaUniforms = glCreateGammaUniforms();
  for (const mode of [0, 1, 2]) {
    const g = glCreateGammaMaterial(mode, gammaUniforms);
    assertEqual(g.isNodeMaterial, true, `gamma mode ${mode} NodeMaterial`);
    assert(g.vertexNode?.isNode === true, `gamma mode ${mode} vertexNode`);
    assert(g.fragmentNode?.isNode === true, `gamma mode ${mode} fragmentNode`);
    assertEqual(g.transparent, false, `gamma mode ${mode} covers the canvas`);
    const over = glCreateGammaMaterial(mode, gammaUniforms, true);
    assertEqual(over.transparent, true, `gamma mode ${mode} over the canvas`);
    assertEqual(over.blendSrc, THREE.OneFactor, "its colour is premultiplied");
    assertEqual(over.blendDst, THREE.OneMinusSrcAlphaFactor, "the rest shows");
  }

  const palTex = new THREE.DataTexture(
    new Float32Array(512 * 4),
    512,
    1,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  const lut = glCreateSoftEmuLutMaterial(palTex);
  assertEqual(lut.isNodeMaterial, true, "softemu LUT NodeMaterial");
  assert(lut.fragmentNode?.isNode === true, "softemu LUT fragmentNode");

  const warp = glCreateScreenWarpMaterial(1 / 256);
  assertEqual(warp.isNodeMaterial, true, "screenwarp NodeMaterial");
  assert(warp.fragmentNode?.isNode === true, "screenwarp fragmentNode");

  const mirror = glCreateMirrorMaterial(new THREE.Matrix4());
  assertEqual(mirror.isMeshBasicNodeMaterial, true, "mirror NodeMaterial");
  assert(mirror.colorNode?.isNode === true, "mirror colorNode");

  const tris = glCreateShowTrisMaterial(true, 0.0005);
  assertEqual(tris.isNodeMaterial, true, "showtris NodeMaterial");
  assert(
    tris.vertexNode?.isNode === true && tris.fragmentNode?.isNode === true,
    "showtris nodes",
  );

  const polyblend = glCreatePolyBlendMaterial();
  assertEqual(
    polyblend.isMeshBasicNodeMaterial,
    true,
    "polyblend NodeMaterial",
  );
  assertEqual(polyblend.toneMapped, false, "polyblend un-tonemapped");

  const shadow = glCreateShadowMaterial();
  assertEqual(shadow.isMeshBasicNodeMaterial, true, "shadow NodeMaterial");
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

Deno.test("architecture invariant: zero onBeforeCompile, GL_PatchShader, ShaderMaterial, renderer.properties, or PointLight in src/", async () => {
  const srcRoot = new URL("../../src/", import.meta.url);
  const forbidden = [
    { name: "onBeforeCompile", re: /\bonBeforeCompile\b/ },
    { name: "GL_PatchShader", re: /\bGL_PatchShader\b/ },
    { name: "ShaderMaterial", re: /\bnew\s+(?:THREE\.)?ShaderMaterial\b/ },
    { name: "renderer.properties", re: /\b(?:renderer|r)\.properties\b/ },
    { name: "PointLight", re: /\bnew\s+(?:THREE\.)?PointLight\b/ },
    { name: "WebGLRenderer", re: /\bnew\s+(?:THREE\.)?WebGLRenderer\b/ },
  ];

  async function walk(dir) {
    for await (const entry of Deno.readDir(dir)) {
      const child = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
      if (entry.isDirectory) {
        await walk(child);
      } else if (entry.name.endsWith(".js") || entry.name.endsWith(".ts")) {
        const text = await Deno.readTextFile(child);
        // Strip single-line comments so doc notes mentioning history don't trip
        const codeOnly = text.replace(/^\s*\/\/.*$/gm, "");
        for (const rule of forbidden) {
          if (rule.re.test(codeOnly)) {
            throw new Error(
              `Forbidden legacy pattern ${rule.name} found in ${child.pathname}`,
            );
          }
        }
      }
    }
  }

  await walk(srcRoot);
});
