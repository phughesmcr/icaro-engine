// materials.ts: the node materials' settings, uniforms and texture swaps;
// with them, ?renderer= and the WebGPU device loss, and their shaders compiled
// on a GPU where there is one.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import * as THREE from "three";
import { RenderTarget, WebGPURenderer } from "three/webgpu";
import { uniform, uniformArray } from "three/tsl";
import {
  glCreateAliasMaterial,
  glCreateDlightCoronaMaterial,
  glCreateDraw2DMaterial,
  glCreateGammaMaterial,
  glCreateGammaUniforms,
  glCreateMD5Material,
  glCreateMirrorMaterial,
  glCreateParticleMaterial,
  glCreatePolyBlendMaterial,
  glCreateScenePolyMaterial,
  glCreateScriptParticleMaterial,
  glCreateShadowMaterial,
  glCreateShowTrisMaterial,
  glCreateSkyBoxMaterial,
  glCreateSkyMaterial,
  glCreateSoftEmuLutMaterial,
  glCreateSpriteMaterial,
  glCreateTurbMaterial,
  glCreateWorldArrayMaterial,
  glCreateWorldMaterial,
  glGetLightstyle,
  glGetSceneFogNode,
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

// The node materials compiled against the machine's own GPU through wgpu, so
// broken WGSL fails here without a browser. Deno's adapter lacks
// core-features-and-limits, so three runs in compatibility mode, and naga, not
// Chrome's Tint, reads the shaders.
const adapter = await navigator.gpu?.requestAdapter() ?? null;

/**
 * Runs fn(renderer, errors) on a WebGPURenderer with the app's options, and
 * frees it. `errors` collects what three logs.
 */
async function withRenderer(fn) {
  const errors = [];
  const consoleError = console.error;
  const consoleWarn = console.warn;
  console.error = console.warn = (...args) => errors.push(args.join(" "));
  // three runs its animation loop from init to dispose, and compileAsync
  // yields between materials through requestAnimationFrame
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) =>
    setTimeout(() => callback(performance.now()), 4);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  let renderer = null;
  try {
    const canvas = {
      width: 1,
      height: 1,
      style: {},
      addEventListener() {},
      removeEventListener() {},
      getContext: () => null,
      getRootNode: () => null,
    };
    // the app's options (platform/browser/video.ts)
    renderer = new WebGPURenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
    });
    await renderer.init();
    await fn(renderer, errors);
  } finally {
    await renderer?.dispose();
    renderer?.backend.device?.destroy();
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
    withRenderer(async (renderer, errors) => {
      const device = renderer.backend.device;
      // three logs a failed pipeline and carries on, and draws nothing with it
      const pipelines = [];
      const create = device.createRenderPipelineAsync.bind(device);
      device.createRenderPipelineAsync = (descriptor) => {
        pipelines.push(descriptor.label);
        return create(descriptor);
      };

      const camera = new THREE.PerspectiveCamera();
      const canvasTarget = new RenderTarget(1, 1, { depthBuffer: false });
      for (
        const [target, depth, cases] of [
          [rPostprocessWarmupTarget(), true, viewCases()],
          [canvasTarget, false, canvasCases()],
        ]
      ) {
        const scene = new THREE.Scene();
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

Deno.test({
  name:
    "gl_materials: refracting water shows what is behind it, and a copy of a half-float view",
  ignore: adapter === null,
  fn: () =>
    withRenderer(async (renderer, errors) => {
      // as the view's target (post_process.ts): half-float, with depth
      const target = new RenderTarget(4, 4, {
        type: THREE.HalfFloatType,
        depthBuffer: true,
      });
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 5;
      const quad = (material, z) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
        m.position.z = z;
        m.frustumCulled = false;
        return m;
      };
      const scene = new THREE.Scene();
      scene.add(quad(new THREE.MeshBasicMaterial({ color: 0xff0000 }), 0));
      // water that doesn't refract makes no copy of the view
      viewCopyRelease();
      const plain = quad(
        glCreateTurbMaterial({ diffuseMap: makeTex(), opacity: 0.5 }),
        1,
      );
      scene.add(plain);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      assertEqual(viewCopyCount(), 0, "no copy without refraction");
      scene.remove(plain);

      // see-through: all of what is behind, none of the water
      const water = glCreateTurbMaterial({
        diffuseMap: makeTex(),
        opacity: 0,
        refract: true,
      });
      scene.add(quad(water, 1));
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 1);
      renderer.render(scene, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(
        target,
        0,
        0,
        4,
        4,
      );
      // half floats: red is 1.0 (0x3c00) at texel 0, and the rest is 0
      assertEqual(viewCopyCount(), 2, "one copy of colour and one of depth");
      assertEqual(pixels[0] > 0x3000, true, "the red behind the water");
      assertEqual(pixels[1] < 0x1000, true, "and no green");
      assertEqual(errors.join("\n"), "", "console");
      target.dispose();
    }),
});

/** A geometry of one triangle with attributes of [array type, size, normalized]. */
function geometry(attributes) {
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

const mesh = (material, attributes) =>
  new THREE.Mesh(geometry(attributes), material);

function batched(material, attributes) {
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
function viewCases() {
  const float2 = [Float32Array, 2];
  const float3 = [Float32Array, 3];
  const float4 = [Float32Array, 4];
  const position = { position: float3 };
  const textured = { position: float3, uv: float2 };
  const colored = { ...textured, color: [Uint8Array, 4, true] };
  // world_meshes.ts and water.ts
  const surface = {
    position: float3,
    normal: [Int8Array, 4, true],
    uv: float2,
    uv1: [Uint16Array, 2, true],
    lmStyles: [Uint8Array, 4, true],
  };
  const paged = { ...surface, layerPage: [Int16Array, 2, true] };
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

  const mono = (dlight = null) => ({ mono: true, styles: [makeTex()], dlight });
  const rgb = (planes, dlight = null) => ({
    mono: false,
    styles: Array.from({ length: planes }, makeTex),
    dlight,
  });
  const monoArray = (dlight = null) => ({
    mono: true,
    styles: [arrayTex()],
    dlight,
  });
  const rgbArray = (dlight = null) => ({
    mono: false,
    styles: [arrayTex(), arrayTex(), arrayTex()],
    dlight,
  });
  const world = (options) => mesh(glCreateWorldMaterial(options), surface);
  const worldArray = (options) =>
    batched(glCreateWorldArrayMaterial(options), paged);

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
    new THREE.InstancedBufferAttribute(new Float32Array(3), 3),
  ));
  particle.count = 1;
  const script = (source, blend) =>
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
function canvasCases() {
  const quad = { position: [Float32Array, 3], uv: [Float32Array, 2] };
  const vertex2d = {
    position: [Float32Array, 2],
    uv: [Float32Array, 2],
    color: [Uint8Array, 4, true],
  };
  const size = uniform(new THREE.Vector2(320, 200));
  const cases = {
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
  for (const kind of ["view", "warp", "over"]) {
    for (const palettize of [0, 1, 2]) {
      cases[`gamma-${kind}-${palettize}`] = mesh(
        glCreateGammaMaterial(palettize, uniforms, kind),
        quad,
      );
    }
  }
  return cases;
}
