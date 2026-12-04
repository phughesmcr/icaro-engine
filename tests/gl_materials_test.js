// Comprehensive unit tests for the unified Three.js r187 TSL NodeMaterial
// architecture (src/render/gl_materials.ts), WebGPURenderer configuration,
// WebGPU device-lost handling, and strict architectural invariants (zero
// onBeforeCompile, GL_PatchShader, ShaderMaterial, renderer.properties, or
// PointLight bucket hacks anywhere in src/).

import { assert, assertEqual } from "./support/assert.js";
import * as THREE from "three";
import {
  AliasMaterial,
  GL_CreateAliasMaterial,
  GL_CreateDlightCoronaMaterial,
  GL_CreateGammaMaterial,
  GL_CreateGammaUniforms,
  GL_CreateMD5Material,
  GL_CreateMirrorMaterial,
  GL_CreateParticleMaterial,
  GL_CreatePolyBlendMaterial,
  GL_CreateScreenWarpMaterial,
  GL_CreateShadowMaterial,
  GL_CreateShowTrisMaterial,
  GL_CreateSkyBoxMaterial,
  GL_CreateSkyMaterial,
  GL_CreateSoftEmuLutMaterial,
  GL_CreateSpriteMaterial,
  GL_CreateTurbMaterial,
  GL_CreateWorldMaterial,
  GL_GetAlphaSkySpeed,
  GL_GetLightmapOnly,
  GL_GetLightmapScale,
  GL_GetLightstyle,
  GL_GetParticleUnits,
  GL_GetSkyFog,
  GL_GetSkyOrigin,
  GL_GetSolidSkySpeed,
  GL_GetTurbTime,
  GL_GetWaterWarpTime,
  GL_SetAlphaSkySpeed,
  GL_SetLightmapOnly,
  GL_SetLightmapScale,
  GL_SetLightstyles,
  GL_SetParticleMaterialSize,
  GL_SetParticleMaterialTexture,
  GL_SetParticleUnits,
  GL_SetSkyBoxCubemap,
  GL_SetSkyFog,
  GL_SetSkyOrigin,
  GL_SetSolidSkySpeed,
  GL_SetTurbTime,
  GL_SetWaterWarpTime,
  GL_UpdateWorldMaterialTextures,
} from "../src/render/gl_materials.ts";
import {
  GL_ContextLoss_Init,
  GL_ContextLoss_Reset,
  GL_ContextLost,
  GL_ContextRestored,
} from "../src/platform/browser/gl_contextloss.ts";
import {
  URLCfg_Parse,
  URLCfg_Renderer,
} from "../src/platform/browser/url_config.ts";
import { VID_ParseRenderer } from "../src/platform/browser/vid.ts";

function makeTex() {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

Deno.test("gl_materials: world BSP material variants (lit, unlit, fullbright, cutout, underwater)", () => {
  const diffuse = makeTex();
  const lm = makeTex();
  const fb = makeTex();

  const lit = GL_CreateWorldMaterial({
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
    GL_UpdateWorldMaterialTextures(lit, diffuse2, null),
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
    GL_UpdateWorldMaterialTextures(lit, diffuse2, null),
    false,
    "no-op on identical textures",
  );

  // Unlit dry world material
  const unlit = GL_CreateWorldMaterial({ diffuseMap: diffuse });
  assertEqual(unlit.positionNode, null, "no vertex warp when dry");
  assertEqual(unlit.lightMap, null, "no lightMap when unlit");
});

Deno.test("gl_materials: lightstyle values, full light and dlight uniforms", () => {
  const values = new Int32Array(256).fill(264);
  values[1] = 128;
  values[255] = 999;
  GL_SetLightstyles(values, 256);
  assertEqual(GL_GetLightstyle(1), 0.5, "value over the divisor");
  assertEqual(GL_GetLightstyle(255), 0, "255 is no style");
  GL_SetLightstyles(values, 128);
  assertEqual(GL_GetLightstyle(1), 1, "without gl_overbright");
  values.fill(264);
  GL_SetLightstyles(values, 256);

  // every layout and plane count builds
  for (const mono of [true, false]) {
    for (let planes = 1; planes <= (mono ? 1 : 3); planes++) {
      const material = GL_CreateWorldMaterial({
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

  const unlit = GL_CreateTurbMaterial({ diffuseMap: diffuse, opacity: 0.5 });
  assertEqual(unlit.isMeshBasicNodeMaterial, true, "unlit NodeMaterial");
  assertEqual(unlit.transparent, true, "translucent");
  assertEqual(unlit.opacity, 0.5, "opacity");
  assertEqual(unlit.side, THREE.DoubleSide, "DoubleSide");
  assertEqual(unlit.userData.quakeKind, "turb", "turb kind");
  assertEqual(unlit.fog, true, "liquids take the scene fog");

  const lit = GL_CreateTurbMaterial({
    diffuseMap: diffuse,
    lightmap: { mono: false, styles: [lm], dlight: makeTex() },
    opacity: 1.0,
  });
  assertEqual(lit.transparent, false, "opaque at alpha 1");
  assertEqual(lit.lightMap, lm, "lightMap attached");
  assertEqual(lit.userData.quakeKind, "turb-lit", "turb-lit kind");

  // Fallback color when no diffuse texture
  const fallback = GL_CreateTurbMaterial({ diffuseMap: null });
  assert(fallback.colorNode?.isNode === true, "fallback colorNode");
});

Deno.test("gl_materials: sky scrolling layers and cubemap skybox", () => {
  const tex = makeTex();
  const solid = GL_CreateSkyMaterial({ map: tex, layer: "solid" });
  const alpha = GL_CreateSkyMaterial({ map: tex, layer: "alpha" });
  const fallback = GL_CreateSkyMaterial({ map: null, layer: "solid" });

  assertEqual(solid.isMeshBasicNodeMaterial, true, "sky NodeMaterial");
  assertEqual(solid.fog, false, "solid sky uses flat skyfog");
  assertEqual(alpha.fog, false, "alpha sky uses flat skyfog");
  assertEqual(solid.transparent, false, "solid sky opaque");
  assertEqual(alpha.transparent, true, "alpha sky transparent");
  assertEqual(alpha.alphaTest, 0.05, "alpha sky cutout");
  assert(fallback.colorNode?.isNode === true, "fallback sky colorNode");

  const cube1 = new THREE.CubeTexture();
  const cube2 = new THREE.CubeTexture();
  const box = GL_CreateSkyBoxMaterial(cube1);
  assertEqual(box.userData.quakeKind, "skybox", "skybox kind");
  assertEqual(box.userData.cubeTexNode.value, cube1, "initial cubemap");
  GL_SetSkyBoxCubemap(box, cube2);
  assertEqual(box.userData.cubeTexNode.value, cube2, "updated cubemap");
});

Deno.test("gl_materials: alias & MD5 GPU-lit materials, pose lerp, viewmodel depth, and cloning", () => {
  const skin = makeTex();
  const fb = makeTex();
  const alias = GL_CreateAliasMaterial({
    map: skin,
    fullbrightMap: fb,
    alphaTest: 0.666,
    hasLighting: true,
  });
  const md5 = GL_CreateMD5Material({ map: skin });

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

Deno.test("gl_materials: sprites, particles, dlight coronas, postprocess, mirror, and debug materials", () => {
  const tex = makeTex();
  const sprite = GL_CreateSpriteMaterial(tex, false);
  const decal = GL_CreateSpriteMaterial(tex, true);
  assertEqual(sprite.polygonOffset, false, "plain sprite no polygonOffset");
  assertEqual(decal.polygonOffset, true, "decal uses polygonOffset");

  const part = GL_CreateParticleMaterial(tex, 1.5);
  assertEqual(part.isSpriteNodeMaterial, true, "SpriteNodeMaterial");
  assert(part.scaleNode?.isNode === true, "particle scaleNode");
  assert(part.opacityNode?.isNode === true, "particle opacityNode");
  assert(part.positionNode?.isNode === true, "particle positionNode");
  assertEqual(part.transparent, true, "particles are transparent");
  assertEqual(part.depthWrite, false, "particles don't write depth");
  const tex2 = makeTex();
  GL_SetParticleMaterialTexture(part, tex2);
  assertEqual(part.map, tex2, "particle texture swapped");
  GL_SetParticleMaterialSize(part, 0.05);
  assertEqual(part.userData.uSize.value, 0.05, "particle size updated");

  const corona = GL_CreateDlightCoronaMaterial(0xffaa44);
  assertEqual(corona.isSpriteNodeMaterial, true, "SpriteNodeMaterial corona");
  assertEqual(corona.blending, THREE.AdditiveBlending, "additive blending");

  const gammaUniforms = GL_CreateGammaUniforms();
  for (const mode of [0, 1, 2]) {
    const g = GL_CreateGammaMaterial(mode, gammaUniforms);
    assertEqual(g.isNodeMaterial, true, `gamma mode ${mode} NodeMaterial`);
    assert(g.vertexNode?.isNode === true, `gamma mode ${mode} vertexNode`);
    assert(g.fragmentNode?.isNode === true, `gamma mode ${mode} fragmentNode`);
  }

  const palTex = new THREE.DataTexture(
    new Float32Array(512 * 4),
    512,
    1,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  const lut = GL_CreateSoftEmuLutMaterial(palTex);
  assertEqual(lut.isNodeMaterial, true, "softemu LUT NodeMaterial");
  assert(lut.fragmentNode?.isNode === true, "softemu LUT fragmentNode");

  const warp = GL_CreateScreenWarpMaterial(1 / 256);
  assertEqual(warp.isNodeMaterial, true, "screenwarp NodeMaterial");
  assert(warp.fragmentNode?.isNode === true, "screenwarp fragmentNode");

  const mirror = GL_CreateMirrorMaterial(new THREE.Matrix4());
  assertEqual(mirror.isMeshBasicNodeMaterial, true, "mirror NodeMaterial");
  assert(mirror.colorNode?.isNode === true, "mirror colorNode");

  const tris = GL_CreateShowTrisMaterial(true, 0.0005);
  assertEqual(tris.isNodeMaterial, true, "showtris NodeMaterial");
  assert(
    tris.vertexNode?.isNode === true && tris.fragmentNode?.isNode === true,
    "showtris nodes",
  );

  const polyblend = GL_CreatePolyBlendMaterial();
  assertEqual(
    polyblend.isMeshBasicNodeMaterial,
    true,
    "polyblend NodeMaterial",
  );
  assertEqual(polyblend.toneMapped, false, "polyblend un-tonemapped");

  const shadow = GL_CreateShadowMaterial();
  assertEqual(shadow.isMeshBasicNodeMaterial, true, "shadow NodeMaterial");
});

Deno.test("gl_materials: shared engine uniform getters/setters round-trip", () => {
  const saved = {
    lmOnly: GL_GetLightmapOnly(),
    lmScale: GL_GetLightmapScale(),
    warpTime: GL_GetWaterWarpTime(),
    turbTime: GL_GetTurbTime(),
    skyOrigin: GL_GetSkyOrigin().clone(),
    solidSpeed: GL_GetSolidSkySpeed(),
    alphaSpeed: GL_GetAlphaSkySpeed(),
    skyFog: GL_GetSkyFog().clone(),
    partUnits: GL_GetParticleUnits(),
  };
  try {
    GL_SetLightmapOnly(1);
    GL_SetLightmapScale(2);
    GL_SetWaterWarpTime(1.5);
    GL_SetTurbTime(2.5);
    GL_SetSkyOrigin(1, 2, 3);
    GL_SetSolidSkySpeed(16);
    GL_SetAlphaSkySpeed(32);
    GL_SetSkyFog(0.1, 0.2, 0.3, 0.5);
    GL_SetParticleUnits(30);

    assertEqual(GL_GetLightmapOnly(), 1, "lmOnly");
    assertEqual(GL_GetLightmapScale(), 2, "lmScale");
    assertEqual(GL_GetWaterWarpTime(), 1.5, "warpTime");
    assertEqual(GL_GetTurbTime(), 2.5, "turbTime");
    assertEqual(GL_GetSkyOrigin().z, 3, "skyOrigin");
    assertEqual(GL_GetSolidSkySpeed(), 16, "solidSpeed");
    assertEqual(GL_GetAlphaSkySpeed(), 32, "alphaSpeed");
    assertEqual(GL_GetSkyFog().w, 0.5, "skyFog");
    assertEqual(GL_GetParticleUnits(), 30, "partUnits");
  } finally {
    GL_SetLightmapOnly(saved.lmOnly);
    GL_SetLightmapScale(saved.lmScale);
    GL_SetWaterWarpTime(saved.warpTime);
    GL_SetTurbTime(saved.turbTime);
    GL_SetSkyOrigin(saved.skyOrigin.x, saved.skyOrigin.y, saved.skyOrigin.z);
    GL_SetSolidSkySpeed(saved.solidSpeed);
    GL_SetAlphaSkySpeed(saved.alphaSpeed);
    GL_SetSkyFog(
      saved.skyFog.x,
      saved.skyFog.y,
      saved.skyFog.z,
      saved.skyFog.w,
    );
    GL_SetParticleUnits(saved.partUnits);
  }
});

Deno.test("WebGPU onDeviceLost and ?renderer=webgl URL override", () => {
  assertEqual(
    URLCfg_Renderer(new URLSearchParams("?renderer=webgl")),
    "webgl",
    "webgl override",
  );
  assertEqual(
    URLCfg_Renderer(new URLSearchParams("?renderer=WebGPU")),
    "webgpu",
    "case-insensitive webgpu",
  );
  assertEqual(
    URLCfg_Renderer(new URLSearchParams("?renderer=invalid")),
    null,
    "unknown renderer ignored",
  );
  assertEqual(VID_ParseRenderer("?renderer=webgl"), "webgl", "VID helper");
  const parsed = URLCfg_Parse("?renderer=bogus");
  assert(
    parsed.messages.some((m) => m.includes('Ignoring renderer "bogus"')),
    "unknown renderer warns",
  );

  GL_ContextLoss_Reset();
  let chained = 0;
  const fakeWebGPU = {
    domElement: null,
    onDeviceLost() {
      chained++;
    },
  };
  try {
    GL_ContextLoss_Init(fakeWebGPU);
    assertEqual(GL_ContextLost(), false, "initially active");

    // Explicit dispose ("destroyed") does not trigger lost pause
    fakeWebGPU.onDeviceLost({ api: "WebGPU", reason: "destroyed" });
    assertEqual(GL_ContextLost(), false, "destroyed ignored");
    assertEqual(chained, 1, "existing handler chained");

    // Unexpected device loss marks lost
    fakeWebGPU.onDeviceLost({
      api: "WebGPU",
      reason: "unknown",
      message: "GPU reset",
    });
    assertEqual(GL_ContextLost(), true, "unexpected device loss marks lost");
    assertEqual(chained, 2, "existing handler chained again");

    // Restoring works without WebGL getContext()
    GL_ContextRestored(fakeWebGPU);
    assertEqual(GL_ContextLost(), false, "restored cleanly");
  } finally {
    GL_ContextLoss_Reset();
  }
});

Deno.test("architecture invariant: zero onBeforeCompile, GL_PatchShader, ShaderMaterial, renderer.properties, or PointLight in src/", async () => {
  const srcRoot = new URL("../src/", import.meta.url);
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
