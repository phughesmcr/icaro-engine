// Dynamic light rendering under gl_flashblend 1 uses lightweight additive
// corona Sprites capped by gl_dlightcap, with zero PointLights and zero
// shader-bucket padding.

await import("../src/render/gl_rsurf.ts");

const glquake = await import("../src/render/glquake.ts");
const gl_rmain = await import("../src/render/gl_rmain.ts");
const gl_rlight = await import("../src/render/gl_rlight.ts");
const THREE = await import("three");
const { cl, cl_dlights } = await import("../src/core/client/client.ts");
const { TR_BindClient, cl_frame } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("R_DlightCap clamps gl_dlightcap between 1 and MAX_DLIGHTS", () => {
  const oldCap = gl_rmain.gl_dlightcap.value;
  try {
    for (
      const [val, expected] of [
        [0, 1],
        [-5, 1],
        [1, 1],
        [4, 4],
        [10, 10],
        [64, 64],
        [500, 64],
      ]
    ) {
      gl_rmain.gl_dlightcap.value = val;
      assertEqual(gl_rmain.R_DlightCap(), expected, "cap for " + val);
    }
  } finally {
    gl_rmain.gl_dlightcap.value = oldCap;
  }
});

Deno.test("R_RenderDlights uses additive coronas with zero PointLights and no filler buckets", () => {
  const oldFlashblend = glquake.gl_flashblend.value;
  const oldTime = cl.time;
  const oldLights = cl_dlights.map((light) => ({
    die: light.die,
    radius: light.radius,
    minlight: light.minlight,
    origin: new Float32Array(light.origin),
  }));
  const scene = new THREE.Scene();

  function render(active) {
    for (let i = 0; i < cl_dlights.length; i++) {
      const light = cl_dlights[i];
      light.die = i < active ? 11 : 0;
      light.radius = i < active ? 200 : 0;
      light.minlight = 0;
      light.origin.set([1000, 1000, 1000]);
    }

    gl_rlight.R_RenderDlights(cl_frame, scene);

    let sprites = 0;
    let pointLights = 0;
    for (const child of scene.children) {
      if (child instanceof THREE.Sprite) sprites++;
      if (child instanceof THREE.PointLight) pointLights++;
    }

    return { total: scene.children.length, sprites, pointLights };
  }

  try {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;

    for (const active of [0, 1, 3, 5, 20, 64, 2, 0]) {
      const result = render(active);
      assertEqual(result.pointLights, 0, "zero PointLights for " + active);
      assertEqual(result.sprites, active, "exact corona count for " + active);
      assertEqual(result.total, active, "no filler lights for " + active);
    }

    // A light that has died is not counted
    render(2);
    cl_dlights[1].die = 9;
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(scene.children.length, 1, "dead corona detached");
    assertEqual(gl_rmain.R_CountRenderedDlights(), 1, "dead light not counted");

    // gl_flashblend 0 draws no coronas
    glquake.gl_flashblend.value = 0;
    assertEqual(
      gl_rmain.R_CountRenderedDlights(),
      0,
      "no count without flashblend",
    );
    gl_rlight.R_RenderDlights(cl_frame, scene);
    assertEqual(scene.children.length, 0, "coronas removed without flashblend");
  } finally {
    glquake.gl_flashblend.value = 1;
    cl.time = 10;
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
