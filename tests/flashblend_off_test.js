// Switching gl_flashblend from 1 to 0 must take the PointLights that
// R_RenderDlights added out of the scene; C draws nothing at 0.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.js");

const glquake = await import("../src/render/glquake.js");
const gl_rlight = await import("../src/render/gl_rlight.js");
const THREE = await import("three");
const { cl, cl_dlights } = await import("../src/core/client/client.js");
const { TR_BindClient, cl_frame } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function dlightCoronas(scene) {
  return scene.children.filter((child) => child instanceof THREE.Sprite)
    .length;
}

Deno.test("gl_flashblend 0 removes the dlight coronas left by gl_flashblend 1", () => {
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  try {
    cl.time = 10;
    for (let i = 0; i < cl_dlights.length; i++) {
      const light = cl_dlights[i];
      light.die = i < 3 ? 11 : 0;
      light.radius = i < 3 ? 200 : 0;
      light.minlight = 0;
      light.origin.set([1000, 1000, 1000]);
    }

    glquake.gl_flashblend.value = 1;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(dlightCoronas(scene), 3, "coronas drawn with gl_flashblend 1");
    assertEqual(
      scene.children.some((c) => c instanceof THREE.PointLight),
      false,
      "no PointLights created",
    );

    glquake.gl_flashblend.value = 0;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(
      dlightCoronas(scene),
      0,
      "coronas removed with gl_flashblend 0",
    );

    glquake.gl_flashblend.value = 1;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(dlightCoronas(scene), 3, "coronas back with gl_flashblend 1");
  } finally {
    for (const light of cl_dlights) {
      light.die = 0;
      light.radius = 0;
    }

    gl_rlight.R_RenderDlights(cl_frame, scene);
    glquake.gl_flashblend.value = oldFlashblend;
    cl.time = oldTime;
    cl_dlights.forEach((light, i) => {
      light.die = oldLights[i].die;
      light.radius = oldLights[i].radius;
      light.minlight = oldLights[i].minlight;
      light.origin.set(oldLights[i].origin);
    });
  }
});
