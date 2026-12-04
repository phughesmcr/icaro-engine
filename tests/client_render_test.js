import { assertEqual } from "./assert.js";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.ts");

const glquake = await import("../src/render/glquake.ts");
const gl_rlight = await import("../src/render/gl_rlight.ts");
const gl_materials = await import("../src/render/gl_materials.ts");
const r_part = await import("../src/render/r_part.ts");
const view = await import("../src/core/client/view.ts");
const THREE = await import("three");
const { cl, cls, cl_dlights } = await import("../src/core/client/client.ts");
const { sv } = await import("../src/core/server/server.ts");
const { cl_state } = await import("../src/core/client/cl_state.ts");
const { cl_nopred } = await import("../src/core/client/cl_pred.ts");
const { r_origin } = await import("../src/core/render.ts");
const { TR_BindClient, cl_frame } = await import("./render_bind.js");
TR_BindClient();

function assertNear(actual, expected, message, epsilon = 1e-6) {
  if (
    Number.isFinite(actual) === false || Math.abs(actual - expected) > epsilon
  ) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("dynamic light corona scale comes from radius, not time left, with zero PointLights", () => {
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldOrigin = new Float32Array(r_origin);
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;
    r_origin.set([1000, 1000, 1000]);
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    const light = cl_dlights[0];
    light.origin.fill(0);
    light.radius = 200;
    light.minlight = 32;

    light.die = 10.1;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(scene.children.length, 1, "corona attached");
    const corona = scene.children[0];
    assertEqual(corona instanceof THREE.Sprite, true, "additive corona sprite");
    const shortLivedScale = corona.scale.x;
    assertNear(
      shortLivedScale,
      200 * 0.35 * 2,
      "corona diameter matches radius",
    );

    light.die = 10.5;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertNear(corona.scale.x, shortLivedScale, "scale independent of die");

    light.radius = 100;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertNear(corona.scale.x, shortLivedScale / 2, "scale halves with radius");

    light.radius = 30;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(
      scene.children.length,
      0,
      "radius inside minlight adds no corona",
    );
  } finally {
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    r_origin.set(oldOrigin);
    cl_dlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
    gl_rlight.R_RenderDlights(cl_frame, scene);
  }
});

Deno.test("cshift percent truncates like a C int", () => {
  const cshift = cl.cshifts[0];
  const old = cshift.percent;

  try {
    cshift.percent = 12.9;
    assertEqual(cshift.percent, 12, "positive truncation");
    cshift.percent -= 0.5;
    assertEqual(cshift.percent, 11, "decrement truncation");
    cshift.percent = -3.7;
    assertEqual(cshift.percent, -3, "negative truncation toward zero");
  } finally {
    cshift.percent = old;
  }
});

Deno.test("particle TSL material configures instanced SpriteNodeMaterial with scaleNode", () => {
  r_part.R_InitParticles();
  const mat = r_part.R_GetParticleMaterial();
  assertEqual(mat.isSpriteNodeMaterial, true, "SpriteNodeMaterial");
  assertEqual(mat.positionNode !== null, true, "TSL positionNode bound");
  assertEqual(mat.scaleNode !== null, true, "TSL scaleNode bound");
  assertEqual(mat.colorNode !== null, true, "TSL colorNode bound");
  assertEqual(mat.opacityNode !== null, true, "TSL opacityNode bound");
  assertEqual(mat.transparent, true, "transparent");
  assertEqual(mat.depthWrite, false, "depthWrite off");
});

Deno.test("view effects use prediction only on a remote connection that predicts", () => {
  const oldActive = sv.active;
  const oldDemo = cls.demoplayback;
  const oldNopred = cl_nopred.value;
  const oldPredicting = cl_state.cl_prediction_active;

  try {
    sv.active = false;
    cls.demoplayback = false;
    cl_nopred.value = 0;
    cl_state.cl_prediction_active = true;
    assertEqual(view.V_UsePrediction(), true, "remote client");

    sv.active = true;
    assertEqual(view.V_UsePrediction(), false, "local server");

    sv.active = false;
    cls.demoplayback = true;
    assertEqual(view.V_UsePrediction(), false, "demo playback");

    cls.demoplayback = false;
    cl_nopred.value = 1;
    assertEqual(view.V_UsePrediction(), false, "cl_nopred 1");

    cl_nopred.value = 0;
    cl_state.cl_prediction_active = false;
    assertEqual(view.V_UsePrediction(), false, "prediction not running");
  } finally {
    sv.active = oldActive;
    cls.demoplayback = oldDemo;
    cl_nopred.value = oldNopred;
    cl_state.cl_prediction_active = oldPredicting;
  }
});

Deno.test("world lightmap TSL material configures encoded lightmap combine and cvars", () => {
  const diffuse = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );
  const lmTex = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );
  const fbTex = new THREE.DataTexture(
    new Uint8Array(4),
    1,
    1,
    THREE.RGBAFormat,
  );

  const mat = gl_materials.GL_CreateWorldMaterial({
    diffuseMap: diffuse,
    lightmap: { mono: true, styles: [lmTex], dlight: null },
    fullbrightMap: fbTex,
  });

  assertEqual(mat.isMeshBasicNodeMaterial, true, "MeshBasicNodeMaterial");
  assertEqual(mat.lights, false, "scene lights disabled");
  assertEqual(mat.fog, true, "fog enabled");
  assertEqual(mat.colorNode !== null, true, "TSL colorNode wired");
  assertEqual(lmTex.channel, 1, "lightmap uses uv1");
  assertEqual(
    mat.userData.quakeWorld.fullbrightMap,
    fbTex,
    "fullbright tracked",
  );

  const oldScale = gl_materials.GL_GetLightmapScale();
  const oldOnly = gl_materials.GL_GetLightmapOnly();
  try {
    gl_materials.GL_SetLightmapScale(2);
    gl_materials.GL_SetLightmapOnly(1);
    assertEqual(gl_materials.GL_GetLightmapScale(), 2, "overbright 2x scale");
    assertEqual(gl_materials.GL_GetLightmapOnly(), 1, "r_lightmap toggle");
  } finally {
    gl_materials.GL_SetLightmapScale(oldScale);
    gl_materials.GL_SetLightmapOnly(oldOnly);
  }
});
