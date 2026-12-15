// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";

await import("../support/server_calls.ts");
await import("../support/client_calls.ts");

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const glquake = await import("../../src/render/definitions.ts");
const gl_rlight = await import("../../src/render/dynamic_light.ts");
const view = await import("../../src/client/view/view.ts");
const THREE = await import("three");
const { cl, cls, clDlights } = await import("../../src/client/session.ts");
const { setLocalServer } = await import("../../src/host/local_server.ts");
const { hostTiming } = await import("../../src/sim/frame_clock.ts");
const { clState } = await import("../../src/client/client_state.ts");
const { cl_nopred } = await import("../../src/client/predict/prediction.ts");
const { rOrigin } = await import("../../src/render/frontend/refdef.ts");
const { TR_BindClient, clFrame } = await import("../support/render_bind.ts");
TR_BindClient();

Deno.test("dynamic light corona scale comes from radius, not time left, with zero PointLights", () => {
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldOrigin = new Float32Array(rOrigin);
  const oldLights = clDlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;
    rOrigin.set([1000, 1000, 1000]);
    for (const light of clDlights) {
      light.die = 0;
      light.radius = 0;
    }

    const light = clDlights[0];
    light.origin.fill(0);
    light.radius = 200;
    light.minlight = 32;

    light.die = 10.1;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(scene.children.length, 1, "corona attached");
    const corona = scene.children[0];
    assertEqual(corona instanceof THREE.Sprite, true, "additive corona sprite");
    const shortLivedScale = corona.scale.x;
    assertNear(
      shortLivedScale,
      200 * 0.35 * 2,
      1e-6,
      "corona diameter matches radius",
    );

    light.die = 10.5;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertNear(
      corona.scale.x,
      shortLivedScale,
      1e-6,
      "scale independent of die",
    );

    light.radius = 100;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertNear(
      corona.scale.x,
      shortLivedScale / 2,
      1e-6,
      "scale halves with radius",
    );

    light.radius = 30;
    gl_rlight.rRenderDlights(clFrame, scene);
    assertEqual(
      scene.children.length,
      0,
      "radius inside minlight adds no corona",
    );
  } finally {
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    rOrigin.set(oldOrigin);
    clDlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
    gl_rlight.rRenderDlights(clFrame, scene);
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

Deno.test("view effects use prediction on a connection that predicts, single player's included, not on a lockstep step", () => {
  const oldDemo = cls.demoplayback;
  const oldNopred = cl_nopred.value;
  const oldPredicting = clState.clPredictionActive;

  try {
    setLocalServer(null);
    cls.demoplayback = false;
    cl_nopred.value = 0;
    clState.clPredictionActive = true;
    assertEqual(view.vUsePrediction(), true, "remote client");

    setLocalServer({
      active: true,
      name: "test",
      maxClients: 1,
      maxClientsLimit: 16,
      spawnCount: 1,
      activeClients: 1,
    });
    assertEqual(view.vUsePrediction(), true, "single player's server");
    hostTiming.hostStepped = true;
    assertEqual(view.vUsePrediction(), false, "a lockstep step");
    hostTiming.hostStepped = false;

    setLocalServer(null);
    cls.demoplayback = true;
    assertEqual(view.vUsePrediction(), false, "demo playback");

    cls.demoplayback = false;
    cl_nopred.value = 1;
    assertEqual(view.vUsePrediction(), false, "cl_nopred 1");

    cl_nopred.value = 0;
    clState.clPredictionActive = false;
    assertEqual(view.vUsePrediction(), false, "prediction not running");
  } finally {
    setLocalServer(null);
    hostTiming.hostStepped = false;
    cls.demoplayback = oldDemo;
    cl_nopred.value = oldNopred;
    clState.clPredictionActive = oldPredicting;
  }
});
