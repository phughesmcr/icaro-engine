// materials/: the node materials' settings, uniforms and texture swaps;
// with them, ?renderer= and the WebGPU device loss, and their shaders compiled
// on a GPU where there is one.

import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { texelsOf } from "../support/model_parts.ts";
import { fakeRenderer } from "../support/render_fakes.ts";
import * as THREE from "three";
import {
  type NodeBuilder,
  NodeFrame,
  RenderTarget,
  UniformNode,
  WebGPURenderer,
} from "three/webgpu";
import { uniform, uniformArray } from "three/tsl";
import {
  GL_NEAREST,
  glTexFilter,
} from "../../src/render/shared/texture_filter.ts";
import {
  glCreateAliasMaterial,
  glCreateMD5Material,
  glCreateShadowMaterial,
} from "../../src/render/materials/alias.ts";
import {
  glDlightGrid,
  glGetDynamicLightMode,
  glGetLightstyle,
  glSetDlightGrid,
  glSetDynamicLightmaps,
  glSetDynamicLightMode,
  glSetDynamicLights,
  glSetFullLight,
  glSetLightmapScale,
  glSetLightstyles,
} from "../../src/render/materials/lightmap_nodes.ts";
import { glGetSceneFogNode } from "../../src/render/materials/nodes.ts";
import {
  glCreateDraw2DMaterial,
  glCreateGammaMaterial,
  glCreateGammaUniforms,
  glCreateMirrorMaterial,
  glCreatePolyBlendMaterial,
  glCreateShowTrisMaterial,
  glCreateSoftEmuLutMaterial,
} from "../../src/render/materials/passes.ts";
import {
  glCreateDlightCoronaMaterial,
  glCreateParticleMaterial,
  glCreateScenePolyMaterial,
  glCreateScriptParticleMaterial,
  glCreateSpriteMaterial,
} from "../../src/render/materials/sprites.ts";
import {
  glBindWorldMaterial,
  glCreateSkyBoxMaterial,
  glCreateSkyMaterial,
  glCreateTurbMaterial,
  glCreateWorldArrayMaterial,
  glCreateWorldMaterial,
  glUpdateWorldMaterialTextures,
  glWorldMaterialDiffuse,
} from "../../src/render/materials/surfaces.ts";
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
import {
  rBuildLightClusters,
  rClusterZBias,
  rClusterZScale,
} from "../../src/render/shared/dlight_clusters.ts";
import { newDlightList } from "../../src/render/shared/tables.ts";
import type { DlightList } from "../../src/platform/ports/scene_port.ts";
import type { FogScene } from "../../src/render/definitions.ts";
import type { ParticleBlend } from "../../src/fx/particle_type.ts";
import { viewCopyCount, viewCopyRelease } from "../../src/render/view_copy.ts";
import { rPostprocessWarmupTarget } from "../../src/render/post_process.ts";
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
  const bound = glBindWorldMaterial(material);
  assertExists(bound.fullbright);
  // an animation can put a map there later: WebGPU keeps the wrap, and no
  // sampler for nearest both ways, of the texture the shader was compiled with
  for (const tex of [bound.diffuse, bound.fullbright]) {
    assertEqual(tex.wrapS, THREE.RepeatWrapping, "wrapS");
    assertEqual(tex.wrapT, THREE.RepeatWrapping, "wrapT");
    assertEqual(
      tex.minFilter === THREE.NearestFilter &&
        tex.magFilter === THREE.NearestFilter,
      false,
      "read with a sampler",
    );
  }
  assertEqual(texelsOf(bound.diffuse).join(), "255,255,255,255");
  assertEqual(texelsOf(bound.fullbright).join(), "0,0,0,0");
  assertEqual(bound.hasDiffuse, 0, "no diffuse");

  const glow = makeTex();
  glUpdateWorldMaterialTextures(material, makeTex(), glow);
  assertEqual(
    glBindWorldMaterial(material).fullbright,
    glow,
    "the frame's glow",
  );
  glUpdateWorldMaterialTextures(material, null, null);
  const back = glBindWorldMaterial(material);
  assertExists(back.fullbright);
  assertEqual(back.diffuse.wrapS, THREE.RepeatWrapping, "put back");
  assertEqual(back.fullbright.wrapS, THREE.RepeatWrapping, "put back");
});

Deno.test("a world material's texture swap needs no recompile", () => {
  const lit = glCreateWorldMaterial({
    diffuseMap: makeTex(),
    lightmap: { mono: true, styles: [makeTex()], dlight: null },
    fullbrightMap: makeTex(),
  });
  const diffuse2 = makeTex();
  const v0 = lit.version;
  assertEqual(glBindWorldMaterial(lit).hasFullbright, 1, "a glow to start");
  assertEqual(
    glUpdateWorldMaterialTextures(lit, diffuse2, null),
    true,
    "changed",
  );
  assertEqual(glWorldMaterialDiffuse(lit), diffuse2, "diffuse updated");
  const bound = glBindWorldMaterial(lit);
  assertEqual(bound.diffuse, diffuse2, "the node's texture");
  assertEqual(bound.hasFullbright, 0, "fullbright cleared");
  assertEqual(lit.version, v0, "no recompile on texture swap");
  assertEqual(
    glUpdateWorldMaterialTextures(lit, diffuse2, null),
    false,
    "no-op on identical textures",
  );
});

Deno.test("r_dlightpixel gives world materials a shape of their own", () => {
  const make = () =>
    glCreateWorldMaterial({
      diffuseMap: makeTex(),
      lightmap: { mono: true, styles: [makeTex()], dlight: makeTex() },
    });
  const shape = (m: ReturnType<typeof make>) => m.userData.quakeWorld.shape;
  try {
    glSetDynamicLightMode(false);
    const luxel = make();
    assertEqual(shape(make()), shape(luxel), "the old way's shape is shared");
    assertEqual(glGetDynamicLightMode(), false);
    glSetDlightGrid(true); // a no-op while nothing per-pixel was ever made
    assertEqual(glDlightGrid(), false, "the old way made none of its state");

    glSetDynamicLightMode(true);
    const pixel = make();
    assertEqual(shape(pixel) !== shape(luxel), true, "per pixel: another");
    assertEqual(shape(make()), shape(pixel), "and shared too");
    glSetDynamicLightMode(false);
    assertEqual(shape(make()), shape(luxel), "off again: the first");
  } finally {
    glSetDynamicLightMode(false);
  }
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

// Without it three draws a transparent, two-sided mesh twice, back faces first
// (Renderer.js renderObject)
Deno.test("flat and batched two-sided materials are drawn in one pass", () => {
  const materials = {
    "2D": glCreateDraw2DMaterial(
      makeTex(),
      uniform(new THREE.Vector2(1, 1)),
    ),
    sprite: glCreateSpriteMaterial(makeTex()),
    "sprite decal": glCreateSpriteMaterial(makeTex(), true),
    "alias shadow": glCreateShadowMaterial(),
    "scene polygons": glCreateScenePolyMaterial(makeTex(), 0, true),
    "scripted particles": glCreateScriptParticleMaterial("ball", "adda", false),
  };
  for (const [name, material] of Object.entries(materials)) {
    assertEqual(material.transparent, true, `${name}: transparent`);
    assertEqual(material.side, THREE.DoubleSide, `${name}: two-sided`);
    assertEqual(material.forceSinglePass, true, `${name}: one pass`);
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
  assertEqual(unlit.transparent, true, "translucent");
  assertEqual(unlit.opacity, 0.5, "opacity");
  assertEqual(unlit.side, THREE.DoubleSide, "DoubleSide");
  assertEqual(unlit.fog, true, "liquids take the scene fog");

  const lit = glCreateTurbMaterial({
    diffuseMap: diffuse,
    lightmap: { mono: false, styles: [lm], dlight: makeTex() },
    opacity: 1.0,
  });
  assertEqual(lit.transparent, false, "opaque at alpha 1");
  assertEqual(lit.lightMap, lm, "lightMap attached");

  // Fallback color when no diffuse texture
  const fallback = glCreateTurbMaterial({ diffuseMap: null });
  assert(fallback.colorNode?.isNode === true, "fallback colorNode");
});

Deno.test("gl_materials: a refractive turb material is opaque, takes no scene fog and draws what is behind it", () => {
  const diffuse = makeTex();
  const plain = glCreateTurbMaterial({ diffuseMap: diffuse, opacity: 0.5 });
  const refracting = glCreateTurbMaterial({
    diffuseMap: diffuse,
    opacity: 0.5,
    refract: true,
  });
  assertEqual(plain.blending, THREE.NormalBlending, "plain water blends");
  assertEqual(
    refracting.blending,
    THREE.NoBlending,
    "refracting water replaces",
  );
  assertEqual(refracting.fog, false, "its fog is mixed into the water alone");
  assertEqual(plain.fog, true, "plain water keeps the scene fog");
  assert(refracting.colorNode?.isNode === true, "colorNode");
});

Deno.test("gl_materials: a skinned alias material reads its bones from a texture, and its clone shares them", () => {
  const skin = makeTex();
  const plain = glCreateAliasMaterial({ map: skin, hasLighting: true });
  const md5 = glCreateMD5Material({ map: skin });
  assertEqual(plain.skinned, false, ".mdl material is not skinned");
  assertEqual(md5.skinned, true, "MD5 material is skinned");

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
  const fakeWebGPU = fakeRenderer({
    domElement: {},
    onDeviceLost() {
      chained++;
    },
  });
  try {
    glContextLossInit(fakeWebGPU);
    assertEqual(glContextLost(), false, "initially active");

    // Explicit dispose ("destroyed") does not trigger lost pause
    fakeWebGPU.onDeviceLost({
      api: "WebGPU",
      reason: "destroyed",
      message: "",
      originalEvent: null,
    });
    assertEqual(glContextLost(), false, "destroyed ignored");
    assertEqual(chained, 1, "existing handler chained");

    // Unexpected device loss marks lost
    fakeWebGPU.onDeviceLost({
      api: "WebGPU",
      reason: "unknown",
      message: "GPU reset",
      originalEvent: null,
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

// The node materials compiled against the machine's own GPU through wgpu, so
// broken WGSL fails here without a browser. Deno's adapter lacks
// core-features-and-limits, so three runs in compatibility mode, and naga, not
// Chrome's Tint, reads the shaders.
const adapter = await navigator.gpu?.requestAdapter() ?? null;

/** The canvas as far as three uses one it never presents to. */
const fakeCanvas = (): OffscreenCanvas =>
  ({
    width: 1,
    height: 1,
    addEventListener() {},
    removeEventListener() {},
    getContext: () => null,
  }) as Partial<OffscreenCanvas> as OffscreenCanvas;

/** The renderer's device, which three's types leave out. */
function deviceOf({ backend }: WebGPURenderer): GPUDevice | null {
  return "device" in backend && backend.device instanceof GPUDevice ?
    backend.device :
    null;
}

/**
 * Runs fn(renderer, errors) on a WebGPU renderer made as the app makes it
 * (platform/browser/video.ts), on the machine's device; errors collects what
 * three logs.
 */
async function withWebGPU(
  fn: (renderer: WebGPURenderer, errors: string[]) => Promise<void>,
): Promise<void> {
  const errors: string[] = [];
  const consoleError = console.error;
  const consoleWarn = console.warn;
  console.error = console.warn = (...args) => errors.push(args.join(" "));
  // three runs its animation loop from init to dispose, and compileAsync
  // yields between materials through requestAnimationFrame
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) =>
    Number(setTimeout(() => callback(performance.now()), 4));
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  let renderer: WebGPURenderer | null = null;
  try {
    renderer = new WebGPURenderer({
      canvas: fakeCanvas(),
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
    });
    await renderer.init();
    await fn(renderer, errors);
  } finally {
    if (renderer !== null) {
      await renderer.dispose();
      deviceOf(renderer)?.destroy();
    }
    console.error = consoleError;
    console.warn = consoleWarn;
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = caf;
  }
}

Deno.test({
  name: "gl_materials: every material compiles on a WebGPU device",
  ignore: adapter === null,
  fn: () =>
    withWebGPU(async (renderer, errors) => {
      const device = deviceOf(renderer);
      assertExists(device);
      // three logs a failed pipeline and carries on, and draws nothing with it
      const pipelines: string[] = [];
      const create = device.createRenderPipelineAsync.bind(device);
      device.createRenderPipelineAsync = (descriptor) => {
        pipelines.push(descriptor.label ?? "");
        return create(descriptor);
      };

      const camera = new THREE.PerspectiveCamera();
      const canvasTarget = new RenderTarget(1, 1, { depthBuffer: false });
      const passes: [target: RenderTarget, depth: boolean, cases: Cases][] = [
        [rPostprocessWarmupTarget(), true, viewCases()],
        [canvasTarget, false, canvasCases()],
      ];
      for (const [target, depth, cases] of passes) {
        const scene: FogScene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x808080, 0.001);
        scene.fogNode = glGetSceneFogNode();
        for (const [name, object] of Object.entries(cases)) {
          object.material.name = name;
          object.frustumCulled = false;
          scene.add(object);
        }
        renderer.setRenderTarget(target);
        renderer.depth = depth;
        pipelines.length = 0;
        // a shader module's error is raised outside three's own scopes
        device.pushErrorScope("validation");
        await renderer.compileAsync(scene, camera);
        const error = await device.popErrorScope();
        assertEqual(error?.message ?? errors.join("\n"), "", "WebGPU errors");
        const uncompiled = Object.keys(cases).filter((name) =>
          !pipelines.some((label) =>
            label.startsWith(`renderPipeline_${name}_`)
          )
        );
        assertEqual(uncompiled.join(), "", "materials with no pipeline");
      }
      assertEqual(errors.join("\n"), "", "console");
      canvasTarget.dispose();
    }),
});

// Draws `meshes` side by side in a row of pixels, each over its own, and reads
// them back (RGBA bytes a mesh). three builds a program from a material's
// node graph the first time it draws, and `builds` counts the builds.
async function drawRow(
  renderer: WebGPURenderer,
  meshes: THREE.Mesh[],
  builds: { count: number },
): Promise<number[]> {
  const target = new RenderTarget(meshes.length, 1, { depthBuffer: false });
  const camera = new THREE.OrthographicCamera(0, meshes.length, 1, 0, -1, 1);
  const scene = new THREE.Scene();
  meshes.forEach((m, i) => {
    m.position.x = i;
    m.frustumCulled = false;
    scene.add(m);
  });
  renderer.debug.onNodeBuilderCreated = () => builds.count++;
  renderer.setRenderTarget(target);
  await renderer.compileAsync(scene, camera);
  renderer.render(scene, camera);
  const pixels = await renderer.readRenderTargetPixelsAsync(
    target,
    0,
    0,
    meshes.length,
    1,
  );
  renderer.debug.onNodeBuilderCreated = null;
  target.dispose();
  return Array.from(pixels);
}

/**
 * A unit square (two triangles) with the attributes of a world or alias mesh,
 * each filled with one value, or with the corners when that is null.
 */
function square(
  attributes: Record<string, [size: number, fill: number | null]>,
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const corners = [0, 0, 1, 0, 1, 1, 0, 1];
  for (const [name, [size, fill]] of Object.entries(attributes)) {
    const data = new Float32Array(4 * size);
    for (let v = 0; v < 4; v++) {
      for (let c = 0; c < size; c++) {
        data[v * size + c] = fill ?? (c < 2 ? corners[v * 2 + c] : 0);
      }
    }
    geo.setAttribute(name, new THREE.BufferAttribute(data, size));
  }
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  return geo;
}

// A texture of one colour
function colour(r: number, g: number, b: number): THREE.DataTexture {
  const t = new THREE.DataTexture(
    new Uint8Array([r, g, b, 255]),
    1,
    1,
    THREE.RGBAFormat,
  );
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.NearestMipmapNearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

Deno.test({
  name:
    "an alias skin's fullbright layer replaces the lit skin by its alpha and adds its colour",
  ignore: adapter === null,
  fn: () =>
    withWebGPU(async (renderer) => {
      const alias = square({
        position: [3, null],
        normal: [3, 0],
        uv: [2, null],
        pose1: [3, null],
        normal1: [3, 0],
      });
      const layer = (r: number, g: number, b: number, a: number) => {
        const t = new THREE.DataTexture(
          new Uint8Array([r, g, b, a]),
          1,
          1,
          THREE.RGBAFormat,
        );
        t.colorSpace = THREE.SRGBColorSpace;
        t.minFilter = THREE.NearestMipmapNearestFilter;
        t.magFilter = THREE.NearestFilter;
        t.needsUpdate = true;
        return t;
      };
      const aliasMesh = (map: THREE.Texture, fullbrightMap: THREE.Texture) => {
        const material = glCreateAliasMaterial({ map, fullbrightMap });
        material.setLighting(1, 1, 1, 0, 0, 0, true);
        material.side = THREE.DoubleSide;
        return new THREE.Mesh(alias, material);
      };
      const dark = colour(0, 0, 0);
      const pixels = await drawRow(renderer, [
        aliasMesh(dark, layer(0, 0, 255, 0)), // a glow image: its colour is added
        aliasMesh(colour(255, 0, 0), layer(0, 255, 0, 255)), // an 8-bit fullbright texel
        aliasMesh(colour(255, 0, 0), layer(0, 0, 0, 0)), // none
        // a filtered 30% of a red fullbright texel: linear 0.3 in the rgb
        // (149 encoded) and 0.3 alpha, which adds 30% on screen
        aliasMesh(dark, layer(149, 0, 0, 77)),
      ], { count: 0 });
      const hue = (i: number) =>
        pixels.slice(i * 4, i * 4 + 3).map((v) => v >> 6).join();
      assertEqual(hue(0), "0,0,3", "the glow's colour on a dark skin");
      assertEqual(hue(1), "0,3,0", "the layer replaces the lit skin");
      assertEqual(hue(2), "3,0,0", "no layer: the skin");
      // the readback is linear light: 0.3 on screen is 0.07, 19 of 255 (the
      // layer's colour encoded whole would read 77)
      assertEqual(
        Math.abs(pixels[12] - 19) <= 2,
        true,
        "a covered share adds that share: " + pixels[12],
      );
    }),
});

Deno.test({
  name: "materials of one kind draw their own textures from one node build",
  ignore: adapter === null,
  fn: () =>
    withWebGPU(async (renderer, errors) => {
      const builds = { count: 0 };
      const red = colour(255, 0, 0);
      const green = colour(0, 255, 0);
      const blue = colour(0, 0, 255);
      const alias = square({
        position: [3, null],
        normal: [3, 0],
        uv: [2, null],
        pose1: [3, null],
        normal1: [3, 0],
      });
      const aliasMesh = (map: THREE.Texture, hasLighting = true) => {
        const material = glCreateAliasMaterial({ map, hasLighting });
        // light of 1, so the skin's own colour is what is drawn
        material.setLighting(1, 1, 1, 0, 0, 0, hasLighting);
        material.side = THREE.DoubleSide;
        return new THREE.Mesh(alias, material);
      };
      // different skins, one lit and one not, one with a fullbright: one kind
      const skins = [
        aliasMesh(red),
        aliasMesh(green, false),
        aliasMesh(blue),
      ];
      skins[2].material.fullbrightMap = null;
      builds.count = 0;
      const first = await drawRow(renderer, skins, builds);
      assertEqual(
        [first.slice(0, 3), first.slice(4, 7), first.slice(8, 11)]
          .map((c) => c.map((v) => v >> 6).join()).join(" "),
        "3,0,0 0,3,0 0,0,3",
        "each skin is drawn",
      );
      assertEqual(builds.count, 1, "builds for three alias materials");

      // an entity not seen before: no build, as monsters spawn during play
      builds.count = 0;
      await drawRow(renderer, [aliasMesh(blue), aliasMesh(red)], builds);
      assertEqual(builds.count, 0, "builds for a new entity's material");

      // the same for world materials, and brush entities' lightmaps
      const surface = square({
        position: [3, null],
        normal: [3, 0],
        uv: [2, null],
        uv1: [2, null],
      });
      const lmStyles = new THREE.BufferAttribute(
        new Float32Array(16).fill(0),
        4,
      );
      surface.setAttribute("lmStyles", lmStyles);
      const worldMesh = (
        diffuse: THREE.Texture,
        lightmapColour: THREE.Texture,
      ) =>
        new THREE.Mesh(
          surface,
          glCreateWorldMaterial({
            diffuseMap: diffuse,
            lightmap: {
              mono: true,
              styles: [lightmapColour],
              dlight: null,
            },
          }),
        );
      // a lightmap of 0.5 grey: the diffuse colour shows, and only it
      const grey = colour(128, 128, 128);
      const hues = (row: number[]) =>
        [row.slice(0, 3), row.slice(4, 7), row.slice(8, 11)]
          .map((c) => c.map((v) => v >> 6).join()).join(" ");
      const lit = [worldMesh(red, grey), worldMesh(blue, grey)];
      builds.count = 0;
      const wall = await drawRow(renderer, lit, builds);
      assertEqual(builds.count, 1, "builds for two world materials");
      assert(wall[0] > 0 && wall[1] === 0 && wall[2] === 0, "red wall " + wall);
      assert(
        wall[4] === 0 && wall[5] === 0 && wall[6] > 0,
        "blue wall " + wall,
      );
      builds.count = 0;
      const pair = await drawRow(renderer, [worldMesh(green, grey)], builds);
      assertEqual(builds.count, 0, "builds for a brush entity's new pair");
      assert(pair[0] === 0 && pair[1] > 0 && pair[2] === 0, "green " + pair);

      // a fullbright layer adds its colour to the surface's own
      const dark = colour(0, 0, 0);
      const glowing = worldMesh(red, dark);
      glUpdateWorldMaterialTextures(glowing.material, red, blue);
      builds.count = 0;
      const glow = await drawRow(
        renderer,
        [glowing, worldMesh(red, dark)],
        builds,
      );
      assertEqual(builds.count, 0, "builds for a material with a fullbright");
      assertEqual(hues(glow), "3,0,3 3,0,0 ", "fullbright added, and none");

      // an animation frame: the same material, another texture, no build
      const animated = worldMesh(red, grey);
      await drawRow(renderer, [animated], builds);
      glUpdateWorldMaterialTextures(animated.material, blue, null);
      builds.count = 0;
      const frame = await drawRow(renderer, [animated], builds);
      assertEqual(builds.count, 0, "builds for an animation frame");
      assert(
        frame[0] === 0 && frame[2] > 0,
        "the next frame is drawn " + frame,
      );

      // sprites: a texture met mid-game builds nothing. A sprite is drawn in
      // one pass (forceSinglePass), so it is one build, and a decal's polygon
      // offset makes one more
      const quad = square({ position: [3, null], uv: [2, null] });
      const spriteMesh = (map: THREE.Texture, decal = false) =>
        new THREE.Mesh(quad, glCreateSpriteMaterial(map, decal));
      builds.count = 0;
      const sprites = await drawRow(
        renderer,
        [spriteMesh(red), spriteMesh(green)],
        builds,
      );
      assertEqual(builds.count, 1, "builds for two sprite materials");
      assert(
        sprites[0] > 0 && sprites[1] === 0 && sprites[2] === 0,
        "red sprite " + sprites,
      );
      assert(
        sprites[4] === 0 && sprites[5] > 0 && sprites[6] === 0,
        "green sprite " + sprites,
      );
      builds.count = 0;
      const next = await drawRow(renderer, [spriteMesh(blue)], builds);
      assertEqual(builds.count, 0, "builds for a sprite's new texture");
      assert(
        next[0] === 0 && next[1] === 0 && next[2] > 0,
        "blue sprite " + next,
      );
      builds.count = 0;
      const decals = await drawRow(
        renderer,
        [spriteMesh(blue, true), spriteMesh(red, true)],
        builds,
      );
      assertEqual(builds.count, 1, "builds for two decal materials");
      assert(
        decals[2] > 0 && decals[0] === 0 && decals[4] > 0 && decals[6] === 0,
        "decals " + decals,
      );
      assertEqual(errors.join("\n"), "", "console");
    }),
});

Deno.test({
  name:
    "2D, scene polygons and scripted particles draw in their list's order, whichever way each part winds",
  ignore: adapter === null,
  fn: () =>
    withWebGPU(async (renderer, errors) => {
      const white = colour(255, 255, 255);
      const materials = {
        "2D": () =>
          glCreateDraw2DMaterial(white, uniform(new THREE.Vector2(1, 1))),
        "scene polygons": () => glCreateScenePolyMaterial(white, 0, true),
        "scripted particles": () =>
          glCreateScriptParticleMaterial(white, "blend", false),
      };
      // two rectangles over the whole target, red then green
      const clockwise = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
      const other = [0, 0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1];
      const colours = new Uint8Array(12 * 4);
      for (let v = 0; v < 12; v++) {
        colours.set(v < 6 ? [255, 0, 0, 255] : [0, 255, 0, 255], v * 4);
      }
      for (const [name, create] of Object.entries(materials)) {
        for (const [below, above] of [[clockwise, other], [other, clockwise]]) {
          const corners = new Float32Array([...below, ...above]);
          const size = name === "2D" ? 2 : 3; // floats a position
          const positions = new Float32Array(12 * size);
          for (let v = 0; v < 12; v++) {
            positions.set(corners.subarray(v * 2, v * 2 + 2), v * size);
          }
          const geometry = new THREE.BufferGeometry();
          geometry.boundingSphere = new THREE.Sphere(); // 2D positions give none
          geometry.setAttribute(
            "position",
            new THREE.BufferAttribute(positions, size),
          );
          geometry.setAttribute("uv", new THREE.BufferAttribute(corners, 2));
          geometry.setAttribute(
            name === "scripted particles" ? "tint" : "color",
            new THREE.BufferAttribute(colours, 4, true),
          );
          const builds = { count: 0 };
          const pixel = await drawRow(
            renderer,
            [new THREE.Mesh(geometry, create())],
            builds,
          );
          assertEqual(
            pixel.slice(0, 3).join(),
            "0,255,0",
            `${name}: the later one shows`,
          );
          assertEqual(builds.count, 1, `${name}: one pass, so one build`);
        }
      }
      assertEqual(errors.join("\n"), "", "console");
    }),
});

// A texture of two texels, red and blue. Drawn over one pixel, a texture read
// with its filter is the mean of them, and one read at level 0 without a
// sampler (three's isUnfilterable: nearest both ways) is one of them.
function twoTexels(
  min: THREE.MinificationTextureFilter,
  mag: THREE.MagnificationTextureFilter,
): THREE.DataTexture {
  const t = new THREE.DataTexture(
    new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
    2,
    1,
    THREE.RGBAFormat,
  );
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = min;
  t.magFilter = mag;
  t.needsUpdate = true;
  return t;
}

const modelOf = (alias: THREE.BufferGeometry, map: THREE.Texture) => {
  const material = glCreateAliasMaterial({ map, hasLighting: false });
  material.side = THREE.DoubleSide;
  return new THREE.Mesh(alias, material);
};

const aliasSquare = () =>
  square({
    position: [3, null],
    normal: [3, 0],
    uv: [2, null],
    pose1: [3, null],
    normal1: [3, 0],
  });

// one shape's build is the same whichever texture the node held when it was
// made, and whichever texture the one drawn before it was
Deno.test({
  name:
    "materials of one kind are filtered as their own texture is, after a nearest one",
  ignore: adapter === null,
  fn: async () => {
    const alias = aliasSquare();
    const nearest = twoTexels(THREE.NearestFilter, THREE.NearestFilter);
    // the missing-texture checkerboard is nearest both ways, and is bound last
    await withWebGPU(async (renderer) => {
      await drawRow(renderer, [modelOf(alias, nearest)], { count: 0 });
    });
    await withWebGPU(async (renderer, errors) => {
      const linear = twoTexels(
        THREE.LinearMipmapLinearFilter,
        THREE.LinearFilter,
      );
      linear.generateMipmaps = true;
      const [r, g, b] = await drawRow(
        renderer,
        [modelOf(alias, linear)],
        { count: 0 },
      );
      assert(r > 32 && b > 32 && g === 0, "a blend of the texels " + [r, g, b]);
      assertEqual(errors.join("\n"), "", "console");
    });
  },
});

Deno.test({
  name:
    "materials of one kind are read at level 0 when gl_texturemode is GL_NEAREST",
  ignore: adapter === null,
  fn: async () => {
    const { glFilterMin, glFilterMax } = glTexFilter;
    glTexFilter.glFilterMin = GL_NEAREST;
    glTexFilter.glFilterMax = GL_NEAREST;
    try {
      await withWebGPU(async (renderer, errors) => {
        const alias = aliasSquare();
        const nearest = twoTexels(THREE.NearestFilter, THREE.NearestFilter);
        const [r, g, b] = await drawRow(
          renderer,
          [modelOf(alias, nearest)],
          { count: 0 },
        );
        assert(g === 0 && (r === 0) !== (b === 0), "one texel " + [r, g, b]);
        assertEqual(errors.join("\n"), "", "console");
      });
    } finally {
      glTexFilter.glFilterMin = glFilterMin;
      glTexFilter.glFilterMax = glFilterMax;
    }
  },
});

// The world's dynamic lights, per pixel: a light at the middle of a wall lights
// the middle more than the corner, only where its cluster and the surface's
// mask say it may, and as much with gl_overbright 0 as with it.
Deno.test({
  name: "the world shader adds a dynamic light per pixel through its clusters",
  ignore: adapter === null,
  fn: () =>
    withWebGPU(async (renderer, errors) => {
      const size = 16;
      const camera = new THREE.PerspectiveCamera(90, 1, 4, 1000);
      camera.updateMatrixWorld();
      const wall = new THREE.BufferGeometry();
      const corners = [-100, -100, 100, -100, 100, 100, -100, 100];
      const position = new Float32Array(12);
      for (let v = 0; v < 4; v++) {
        position.set([corners[v * 2], corners[v * 2 + 1], -100], v * 3);
      }
      wall.setAttribute("position", new THREE.BufferAttribute(position, 3));
      wall.setAttribute(
        "uv",
        new THREE.BufferAttribute(new Float32Array(8), 2),
      );
      wall.setAttribute(
        "uv1",
        new THREE.BufferAttribute(new Float32Array(8).fill(0.5), 2),
      );
      // style 0 only (the byte 0 over 255)
      wall.setAttribute(
        "lmStyles",
        new THREE.BufferAttribute(new Uint8Array(16), 4, true),
      );
      wall.setIndex([0, 1, 2, 0, 2, 3]);
      const dark = new THREE.DataTexture(
        new Uint8Array(4),
        1,
        1,
        THREE.RGBAFormat,
      );
      dark.needsUpdate = true;
      const maskTexture = (bits: number) => {
        const t = new THREE.DataTexture(
          new Uint8Array([bits & 255, (bits >> 8) & 255, 0, 0]),
          1,
          1,
          THREE.RGBAFormat,
        );
        t.minFilter = THREE.NearestFilter;
        t.magFilter = THREE.NearestFilter;
        t.needsUpdate = true;
        return t;
      };
      const wallWith = (bits: number, styleLight = dark) =>
        new THREE.Mesh(
          wall,
          glCreateWorldMaterial({
            diffuseMap: null,
            lightmap: {
              mono: true,
              styles: [styleLight],
              dlight: maskTexture(bits),
            },
          }),
        );
      const light = (list: DlightList, x: number) => {
        list.data.fill(0);
        list.data.set([x, 0, -90, 120, 1, 1, 1, 0], 0);
        list.count = 1;
      };
      const lit = newDlightList();
      const away = newDlightList();
      light(lit, 0);
      light(away, 5000); // off to the side: no cluster of the view has it
      const proj = camera.projectionMatrix.elements;
      const view = camera.matrixWorldInverse.elements;
      const grid = (list: DlightList) => {
        rBuildLightClusters(list, view, proj[0], proj[5], 4, 1000);
        return list.clusters;
      };
      // `units`: Quake units to a unit of the scene, XR_SCALE in a headset's
      // metres, where the lights are still in Quake units
      const draw = async (
        mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>,
        clusters: Uint32Array | null,
        scale = 2,
        list = lit,
        units = 1,
        view = camera,
        told = units, // what the shader is told the scene's unit is
      ) => {
        glSetDynamicLights(
          list.data,
          clusters,
          proj[0],
          proj[5],
          rClusterZScale(4, 1000),
          rClusterZBias(4, 1000),
          told,
        );
        mesh.scale.setScalar(1 / units);
        glSetLightmapScale(scale);
        const target = new RenderTarget(size, size, { depthBuffer: false });
        const scene = new THREE.Scene();
        mesh.frustumCulled = false;
        mesh.material.side = THREE.DoubleSide;
        scene.add(mesh);
        renderer.setRenderTarget(target);
        await renderer.compileAsync(scene, view);
        renderer.render(scene, view);
        const px = await renderer.readRenderTargetPixelsAsync(
          target,
          0,
          0,
          size,
          size,
        );
        target.dispose();
        const at = (x: number, y: number) => px[(y * size + x) * 4];
        return { centre: at(size / 2, size / 2), corner: at(3, size / 2) };
      };
      glSetFullLight(0);
      glSetDynamicLightmaps(true);
      glSetDynamicLightMode(true); // r_dlightpixel: the materials made now
      try {
        const noGrid = await draw(wallWith(1), null);
        assert(noGrid.centre > 100, "lit at the middle " + noGrid.centre);
        assert(
          noGrid.corner > 0 && noGrid.corner < noGrid.centre,
          "less towards the edge " + [noGrid.corner, noGrid.centre],
        );
        const clustered = await draw(wallWith(1), grid(lit));
        assertEqual(clustered.centre, noGrid.centre, "its cluster has it");
        assertEqual(clustered.corner, noGrid.corner, "and further out");
        const single = await draw(wallWith(1), grid(lit), 1);
        assertEqual(
          single.centre,
          noGrid.centre,
          "gl_overbright 0 is as bright",
        );
        const elsewhere = await draw(wallWith(1), grid(away));
        assertEqual(elsewhere.centre, 0, "no cluster of the view has it");
        const masked = await draw(wallWith(2), grid(lit));
        assertEqual(masked.centre, 0, "the surface's mask has not its bit");
        const paired = await draw(wallWith(1 << 8), null);
        assertEqual(paired.centre, 0, "bit 8 is slot 8, not slot 0");
        // slot 33: the second word of the cluster, the second light vec4s
        const high = newDlightList();
        high.count = 34;
        high.data.set([0, 0, -90, 120, 1, 1, 1, 0], 33 * 8);
        const slot33 = await draw(wallWith(2), grid(high), 2, high);
        assertEqual(slot33.centre, noGrid.centre, "slot 33 through its word");
        const bare = await draw(wallWith(2), null, 2, high);
        assertEqual(bare.centre, noGrid.centre, "and with no grid");
        const wrong = await draw(wallWith(1), grid(high), 2, high);
        assertEqual(wrong.centre, 0, "slot 33 is not slot 0");
        // XR: the scene is in metres, the lights still in Quake units
        const metres = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
        metres.updateMatrixWorld();
        const xr = await draw(wallWith(1), null, 2, lit, 30, metres);
        assertEqual(
          Math.abs(xr.centre - noGrid.centre) <= 2 &&
            Math.abs(xr.corner - noGrid.corner) <= 2,
          true,
          "XR_SCALE: the same light " + [xr.centre, xr.corner],
        );
        const unscaled = await draw(wallWith(1), null, 2, lit, 30, metres, 1);
        assertEqual(
          Math.abs(unscaled.centre - noGrid.centre) > 20,
          true,
          "a scene in metres without the scale is lit wrongly",
        );
        // a negative colour (QuakeC) adds no darkness to the lightmap's light
        const grey = new THREE.DataTexture(
          new Uint8Array([100, 100, 100, 255]),
          1,
          1,
          THREE.RGBAFormat,
        );
        grey.needsUpdate = true;
        const none = newDlightList();
        light(none, 0);
        none.data[3] = 0; // no radius
        const darkness = newDlightList();
        light(darkness, 0);
        darkness.data.set([-1, -1, -1], 4);
        const base = await draw(wallWith(1, grey), null, 2, none);
        assert(base.centre > 20, "the lightmap's own light " + base.centre);
        const taken = await draw(wallWith(1, grey), null, 2, darkness);
        assertEqual(taken.centre, base.centre, "a dark light takes none away");
        assertEqual(errors.join("\n"), "", "console");
      } finally {
        glSetDynamicLightmaps(false);
        glSetDynamicLightMode(false);
        glSetDlightGrid(false);
        glSetLightmapScale(1);
        renderer.setRenderTarget(null);
      }
    }),
});

Deno.test({
  name:
    "gl_materials: refracting water shows what is behind it, not what is nearer, and filters the copy",
  ignore: adapter === null,
  fn: () =>
    withWebGPU(async (renderer, errors) => {
      const W = 512;
      const H = 64;
      // as the view's target (post_process.ts): half-float, with depth
      const target = new RenderTarget(W, H, {
        type: THREE.HalfFloatType,
        depthBuffer: true,
      });
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 5;
      const quad = (
        material: THREE.Material,
        z: number,
        x0 = -1,
        x1 = 1,
        uvScale = 1,
      ) => {
        const geo = new THREE.PlaneGeometry(x1 - x0, 2, 1, H);
        geo.translate((x0 + x1) / 2, 0, 0);
        // the waves are worked out at the vertices, a row of pixels apart, and
        // go through a period every 50 or so of v
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) {
          uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale);
        }
        const m = new THREE.Mesh(geo, material);
        m.position.z = z;
        m.frustumCulled = false;
        return m;
      };
      const scene = new THREE.Scene();
      // far to near: red, the water, then green over the left half
      scene.add(quad(new THREE.MeshBasicMaterial({ color: 0xff0000 }), 0));
      scene.add(
        quad(new THREE.MeshBasicMaterial({ color: 0x00ff00 }), 2, -1, 0),
      );
      const draw = async () => {
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 1);
        // the app builds a material's shader before its first draw
        // (rWarmup), when it still holds no copy
        await renderer.compileAsync(scene, camera);
        renderer.render(scene, camera);
        return await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H);
      };

      // water that doesn't refract makes no copy of the view
      viewCopyRelease();
      const plain = quad(
        glCreateTurbMaterial({ diffuseMap: makeTex(), opacity: 0.5 }),
        1,
        -1,
        1,
        512,
      );
      scene.add(plain);
      await draw();
      assertEqual(viewCopyCount(), 0, "no copy without refraction");
      scene.remove(plain);

      // see-through: all of what is behind, none of the water
      const builders: NodeBuilder[] = [];
      renderer.debug.onNodeBuilderCreated = (b) => builders.push(b);
      const water = quad(
        glCreateTurbMaterial({
          diffuseMap: makeTex(),
          opacity: 0,
          refract: true,
        }),
        1,
        -1,
        1,
        512,
      );
      scene.add(water);
      const pixels = await draw();
      renderer.debug.onNodeBuilderCreated = null;
      assertEqual(viewCopyCount(), 2, "one copy of colour and one of depth");

      // half floats: 0x3c00 is 1.0. Right of the middle is the water over the
      // red, but a position bent up to 6 pixels may fall on the green, which
      // is nearer than the water and must not show through. The filter lets a
      // little of it into a pixel whose position is at its edge, never most.
      const at = (x: number, y: number, channel: number) =>
        pixels[(y * W + x) * 4 + channel];
      let bent = 0;
      for (let y = 0; y < H; y++) {
        assertEqual(at(W / 4, y, 1) > 0x3000, true, "the green over the water");
        for (let x = W / 2; x < W / 2 + 12; x++) {
          assertEqual(at(x, y, 0) > 0x3000, true, "red behind the water");
          assertEqual(at(x, y, 1) < 0x3a00, true, "no green smeared into it");
          bent++;
        }
      }
      assertEqual(bent, H * 12, "the pixels beside the green");

      // the copy is read through a sampler, not texel by texel: the only
      // texture here that is, as the water's own is nearest
      const shaders = builders
        .map((b) => "fragmentShader" in b ? b.fragmentShader : "").join("\n");
      assertEqual(
        shaders.includes("textureSample("),
        true,
        "the colour copy is filtered",
      );
      assertEqual(errors.join("\n"), "", "console");
      target.dispose();
    }),
});

type Attributes = Record<
  string,
  [
    type: new (length: number) => THREE.TypedArray,
    size: number,
    normalized?: boolean,
  ]
>;

/** What a pass draws, by the name its material gets */
type Cases = Record<string, THREE.Object3D & { material: THREE.Material }>;

/** A geometry of one triangle with `attributes`. */
function geometry(attributes: Attributes): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const [name, [Type, size, normalized]] of Object.entries(attributes)) {
    geo.setAttribute(
      name,
      new THREE.BufferAttribute(new Type(3 * size), size, normalized),
    );
  }
  // as the app's 2D meshes: three can't compute one from a vec2 position
  geo.boundingSphere = new THREE.Sphere();
  return geo;
}

const mesh = (material: THREE.Material, attributes: Attributes) =>
  new THREE.Mesh(geometry(attributes), material);

function batched(
  material: THREE.Material,
  attributes: Attributes,
): THREE.BatchedMesh {
  const batch = new THREE.BatchedMesh(1, 3, 0, material);
  batch.addInstance(batch.addGeometry(geometry(attributes)));
  batch.perObjectFrustumCulled = false;
  return batch;
}

function arrayTex() {
  const t = new THREE.DataArrayTexture(new Uint8Array(8), 1, 1, 2);
  t.needsUpdate = true;
  return t;
}

/** The materials drawn into the view's target (post_process.ts). */
function viewCases(): Cases {
  const float2: Attributes[string] = [Float32Array, 2];
  const float3: Attributes[string] = [Float32Array, 3];
  const float4: Attributes[string] = [Float32Array, 4];
  const position = { position: float3 };
  const textured = { position: float3, uv: float2 };
  const colored: Attributes = { ...textured, color: [Uint8Array, 4, true] };
  // world_meshes.ts and water.ts
  const surface: Attributes = {
    position: float3,
    normal: [Int8Array, 4, true],
    uv: float2,
    uv1: [Uint16Array, 2, true],
    lmStyles: [Uint8Array, 4, true],
  };
  const paged: Attributes = { ...surface, layerPage: [Int16Array, 2, true] };
  // mesh.ts
  const alias = {
    ...textured,
    normal: float3,
    pose1: float3,
    normal1: float3,
  };
  const skinned = {
    ...textured,
    normal: float3,
    boneIdx: float4,
    boneWt: float4,
  };

  const mono = (dlight: THREE.Texture | null = null) => ({
    mono: true,
    styles: [makeTex()],
    dlight,
  });
  const rgb = (planes: number, dlight: THREE.Texture | null = null) => ({
    mono: false,
    styles: Array.from({ length: planes }, makeTex),
    dlight,
  });
  const monoArray = (dlight: THREE.Texture | null = null) => ({
    mono: true,
    styles: [arrayTex()],
    dlight,
  });
  const rgbArray = (dlight: THREE.Texture | null = null) => ({
    mono: false,
    styles: [arrayTex(), arrayTex(), arrayTex()],
    dlight,
  });
  const world = (options: Parameters<typeof glCreateWorldMaterial>[0]) =>
    mesh(glCreateWorldMaterial(options), surface);
  const worldArray = (
    options: Parameters<typeof glCreateWorldArrayMaterial>[0],
  ) => batched(glCreateWorldArrayMaterial(options), paged);

  const cube = new THREE.CubeTexture(Array.from({ length: 6 }, makeTex));
  cube.needsUpdate = true;

  const viewmodel = glCreateAliasMaterial({ map: makeTex() });
  viewmodel.setViewmodelDepth(true);
  const seeThrough = glCreateAliasMaterial({ map: makeTex() }).clone();
  seeThrough.transparent = true;

  const particle = new THREE.Sprite(glCreateParticleMaterial(
    makeTex(),
    1,
    new THREE.InstancedBufferAttribute(new Float32Array(3), 3),
    new THREE.InstancedBufferAttribute(new Uint8Array(4), 4, true),
  ));
  particle.count = 1;
  const script = (
    source: THREE.Texture | "ball" | "beam",
    blend: ParticleBlend,
  ) =>
    mesh(glCreateScriptParticleMaterial(source, blend, true), {
      ...textured,
      tint: float4,
    });

  return {
    worldMono: world({
      diffuseMap: makeTex(),
      lightmap: mono(),
      fullbrightMap: makeTex(),
    }),
    worldUnderwaterDlight: world({
      diffuseMap: null,
      lightmap: mono(makeTex()),
      underwater: true,
    }),
    worldRgb1: world({ diffuseMap: makeTex(), lightmap: rgb(1) }),
    worldRgb2: world({ diffuseMap: makeTex(), lightmap: rgb(2, makeTex()) }),
    worldFence: world({
      diffuseMap: makeTex(),
      lightmap: rgb(3, makeTex()),
      alphaTest: 0.5,
    }),
    worldUnlit: world({ diffuseMap: makeTex() }),
    arrayAnimated: worldArray({
      diffuseArray: arrayTex(),
      fullbrightArray: arrayTex(),
      layerMap: uniformArray([0, 0], "float"),
      lightmapArray: monoArray(),
    }),
    arrayRgbUnderwater: worldArray({
      diffuseArray: arrayTex(),
      fullbrightArray: null,
      layerMap: null,
      lightmapArray: rgbArray(arrayTex()),
      underwater: true,
      alphaTest: 0.5,
    }),
    arrayUnlit: worldArray({
      diffuseArray: arrayTex(),
      fullbrightArray: null,
      layerMap: null,
    }),
    turb: mesh(glCreateTurbMaterial({ diffuseMap: makeTex() }), surface),
    turbRefract: mesh(
      glCreateTurbMaterial({
        diffuseMap: makeTex(),
        lightmap: rgb(3),
        opacity: 0.5,
        refract: true,
      }),
      surface,
    ),
    turbFlat: mesh(
      glCreateTurbMaterial({ diffuseMap: null, opacity: 0.5 }),
      surface,
    ),
    turbLit: mesh(
      glCreateTurbMaterial({ diffuseMap: makeTex(), lightmap: rgb(3) }),
      surface,
    ),
    skySolid: mesh(
      glCreateSkyMaterial({ map: makeTex(), layer: "solid" }),
      position,
    ),
    skyAlpha: mesh(
      glCreateSkyMaterial({ map: makeTex(), layer: "alpha" }),
      position,
    ),
    skyFlat: mesh(
      glCreateSkyMaterial({ map: null, layer: "solid" }),
      position,
    ),
    skyBox: mesh(glCreateSkyBoxMaterial(cube), position),
    alias: mesh(
      glCreateAliasMaterial({ map: makeTex(), fullbrightMap: makeTex() }),
      alias,
    ),
    aliasCutout: mesh(glCreateAliasMaterial({ alphaTest: 0.5 }), alias),
    aliasViewmodel: mesh(viewmodel, alias),
    aliasTransparent: mesh(seeThrough, alias),
    md5: mesh(glCreateMD5Material({ map: makeTex(), skinned: true }), skinned),
    sprite: mesh(glCreateSpriteMaterial(makeTex()), textured),
    spriteDecal: mesh(glCreateSpriteMaterial(null, true), textured),
    particle,
    scriptBall: script("ball", "blend"),
    scriptBeam: script("beam", "adda"),
    scriptPicture: script(makeTex(), "premul"),
    corona: new THREE.Sprite(glCreateDlightCoronaMaterial()),
    mirror: mesh(glCreateMirrorMaterial(new THREE.Matrix4()), textured),
    showTris: mesh(glCreateShowTrisMaterial(true, 0), position),
    // over the world's batches; three's batch node reads their normal
    showTrisBatched: batched(glCreateShowTrisMaterial(false, 0), surface),
    polyBlend: mesh(glCreatePolyBlendMaterial(), position),
    shadow: mesh(glCreateShadowMaterial(), position),
    scenePoly: mesh(glCreateScenePolyMaterial(makeTex(), 0, false), colored),
    scenePolyFlat: mesh(glCreateScenePolyMaterial(null, 1, true), colored),
    scenePolyModulate: mesh(
      glCreateScenePolyMaterial(makeTex(), 2, true),
      colored,
    ),
  };
}

/** The passes drawn to the canvas or a CSQC render target, without depth. */
function canvasCases(): Cases {
  const quad: Attributes = {
    position: [Float32Array, 3],
    uv: [Float32Array, 2],
  };
  const vertex2d: Attributes = {
    position: [Float32Array, 2],
    uv: [Float32Array, 2],
    color: [Uint8Array, 4, true],
  };
  const size = uniform(new THREE.Vector2(320, 200));
  const cases: Cases = {
    softEmuLut: mesh(glCreateSoftEmuLutMaterial(makeTex()), quad),
    draw2d: mesh(glCreateDraw2DMaterial(makeTex(), size), vertex2d),
    draw2dAdd: mesh(glCreateDraw2DMaterial(makeTex(), size, 1), vertex2d),
    draw2dModulate: mesh(glCreateDraw2DMaterial(makeTex(), size, 2), vertex2d),
    draw2dTarget: mesh(
      glCreateDraw2DMaterial(makeTex(), size, 0, true),
      vertex2d,
    ),
  };
  const uniforms = glCreateGammaUniforms();
  for (const kind of ["view", "warp", "over"] as const) {
    for (const palettize of [0, 1, 2] as const) {
      cases[`gamma-${kind}-${palettize}`] = mesh(
        glCreateGammaMaterial(palettize, uniforms, kind),
        quad,
      );
    }
  }
  return cases;
}

Deno.test("gl_materials: under a scene's overrideMaterial (r_showtris) a model draws with its own pose", () => {
  const monster = (lerp: number) => {
    const material = glCreateAliasMaterial({});
    material.lerpBlend = lerp;
    return new THREE.Mesh(new THREE.BufferGeometry(), material);
  };
  const [a, b] = [monster(0.25), monster(0.75)];
  // three draws the override with the source's positionNode, and holds the
  // source as the renderer's _currentSourceMaterial while it does
  const override = new THREE.MeshBasicMaterial();
  const { positionNode } = a.material;
  assertExists(positionNode);
  override.positionNode = positionNode;
  const lerpDrawn = (mesh: typeof a) => {
    // three's types leave the renderer's private field out
    const frame = Object.assign(new NodeFrame(), {
      material: override,
      object: mesh,
      renderer: { _currentSourceMaterial: mesh.material },
    });
    const values: number[] = [];
    positionNode.traverse((node) => {
      if (node.updateType === "object") node.update(frame);
      if (node instanceof UniformNode && typeof node.value === "number") {
        values.push(node.value);
      }
    });
    return values;
  };
  assert(lerpDrawn(a).includes(0.25), "the first model's pose");
  assert(lerpDrawn(b).includes(0.75), "the second model's pose");
});
