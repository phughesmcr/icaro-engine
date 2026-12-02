// Check_Gamma (gl_vidnt.c) bakes pow( ( c + 1 ) / 256, vid_gamma ) into the
// palette. The gamma and contrast cvars are QuakeSpasm's post-process
// (gl_gamma.ts): pow( colour * contrast, gamma ) on the finished view.

// vid.js alone hits a pre-existing import cycle (render.ts vrect_t TDZ);
// load the renderer graph in its safe order first.
await import("../src/render/gl_rsurf.ts");

const { Check_Gamma, Check_Gamma_Palette } = await import(
  "../src/platform/browser/vid.js"
);
const { VID_SetTestRenderer } = await import("../src/platform/browser/vid.js");
const {
  R_ContrastValue,
  R_GammaActive,
  R_GammaCorrect,
  R_GammaValue,
  R_PostprocessWanted,
} = await import("../src/render/gl_gamma.ts");
const {
  R_PostprocessBeginView,
  R_PostprocessContextRestored,
  R_PostprocessEndView,
  R_PostprocessPending,
  R_PostprocessSource,
} = await import("../src/render/gl_postprocess.ts");
const { v_contrast } = await import("../src/core/client/view.ts");
const { r_waterwarp } = await import("../src/render/glquake.ts");
// The renderer reads gamma and contrast from the frame, which V_RenderView
// fills from the cvars; these tests write the frame directly.
const { TR_BindClient, cl_frame } = await import("./render_bind.js");
TR_BindClient();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

// Straight transcription of the C loop, float maths and (unsigned char) cast.
function cCheckGamma(c, gamma) {
  const f = Math.pow((c + 1) / 256.0, gamma);
  let inf = f * 255 + 0.5;
  if (inf < 0) inf = 0;
  if (inf > 255) inf = 255;
  return Math.trunc(inf);
}

Deno.test("Check_Gamma_Palette matches the C formula at vid_gamma 0.7", () => {
  const pal = new Uint8Array(768);
  for (let i = 0; i < 768; i++) pal[i] = i & 255;
  Check_Gamma_Palette(pal, 0.7);

  for (let i = 0; i < 768; i++) {
    assertEqual(pal[i], cCheckGamma(i & 255, 0.7), `entry ${i}`);
  }

  // spot checks: black lifts, mid-grey brightens, white stays white
  assertEqual(cCheckGamma(0, 0.7), 5, "black");
  assertEqual(cCheckGamma(128, 0.7), 158, "mid-grey");
  assertEqual(cCheckGamma(255, 0.7), 255, "white");
});

Deno.test("Check_Gamma_Palette at vid_gamma 1 is the 3Dfx near-identity", () => {
  const pal = new Uint8Array(768);
  for (let i = 0; i < 768; i++) pal[i] = i & 255;
  Check_Gamma_Palette(pal, 1.0);
  for (let i = 0; i < 768; i++) {
    assertEqual(pal[i], cCheckGamma(i & 255, 1.0), `entry ${i}`);
  }
});

Deno.test("gamma pass: QuakeSpasm's uniforms and when it runs", () => {
  // GLSLGamma_GammaCorrect passes vid_gamma as is
  assertEqual(R_GammaValue(1), 1, "default");
  assertEqual(R_GammaValue(0.6), 0.6, "gamma 0.6");
  assertEqual(R_GammaValue(0), 1, "gamma 0 guarded");
  assertEqual(R_GammaValue(-1), 1, "negative gamma guarded");
  assertEqual(R_GammaValue(NaN), 1, "NaN guarded");
  // q_min( 2.0f, q_max( 1.0f, vid_contrast.value ) )
  assertEqual(R_ContrastValue(1), 1, "default contrast");
  assertEqual(R_ContrastValue(0.5), 1, "contrast can't darken");
  assertEqual(R_ContrastValue(1.5), 1.5, "contrast 1.5");
  assertEqual(R_ContrastValue(3), 2, "contrast capped at 2");
  assertEqual(R_ContrastValue(NaN), 1, "NaN contrast");
  // "if (vid_gamma.value == 1 && vid_contrast.value == 1) return;"
  assertEqual(R_GammaActive(1, 1), false, "off at the defaults");
  assertEqual(R_GammaActive(0.7, 1), true, "gamma alone");
  assertEqual(R_GammaActive(1, 1.4), true, "contrast alone");
  assertEqual(R_GammaActive(1, 0.5), false, "clamped contrast is 1");
});

Deno.test("contrast is QuakeSpasm's archived cvar, default 1", () => {
  assertEqual(v_contrast.name, "contrast", "name");
  assertEqual(v_contrast.string, "1", "default");
  assertEqual(v_contrast.archive, true, "archived");
});

Deno.test("Check_Gamma defaults to 0.7, honours -gamma, and corrects each palette once", () => {
  const pal = new Uint8Array([0, 128, 255]);
  Check_Gamma(pal);
  assertEqual(pal[1], cCheckGamma(128, 0.7), "default 0.7");
  Check_Gamma(pal);
  assertEqual(pal[1], cCheckGamma(128, 0.7), "not applied twice");

  const pal2 = new Uint8Array([0, 128, 255]);
  Check_Gamma(pal2, 1.0);
  assertEqual(pal2[1], cCheckGamma(128, 1.0), "-gamma 1 on a fresh palette");
});

/**
 * A renderer that records what R_GammaCorrect asks of it, and the render
 * target bound when it draws.
 */
function gammaRenderer() {
  return {
    autoClear: true,
    target: null,
    renders: [],
    getRenderTarget() {
      return this.target;
    },
    setRenderTarget(target) {
      this.target = target;
    },
    render(scene, camera) {
      const mesh = scene.children[0];
      const u = mesh.material.userData.uniforms;
      this.renders.push({
        autoClear: this.autoClear,
        target: this.target,
        texture: u.gammaTexNode.value,
        gamma: u.uGammaValue.value,
        contrast: u.uContrastValue.value,
        camera,
      });
    },
  };
}

/** What R_RenderView does around the view: bind the target, then unbind. */
function renderView(r, width, height) {
  R_PostprocessBeginView(r, R_PostprocessWanted(), width, height);
  R_PostprocessEndView(r);
}

Deno.test("gamma pass: draws the view off-screen and back once a frame", () => {
  const oldGamma = cl_frame.v_gamma;
  const oldContrast = cl_frame.v_contrast;
  const oldWarp = r_waterwarp.value;
  const r = gammaRenderer();
  try {
    VID_SetTestRenderer(r, 1);
    r_waterwarp.value = 0;

    // QuakeSpasm skips the pass at gamma 1 and contrast 1
    cl_frame.v_gamma = 1;
    cl_frame.v_contrast = 1;
    assertEqual(R_PostprocessWanted(), false, "not wanted at the defaults");
    renderView(r, 150, 85);
    assertEqual(R_PostprocessPending(), false, "nothing pending");
    R_GammaCorrect();
    assertEqual(r.renders.length, 0, "off at the defaults");

    cl_frame.v_gamma = 0.7;
    cl_frame.v_contrast = 3;
    assertEqual(R_PostprocessWanted(), true, "wanted");
    R_PostprocessBeginView(r, true, 150, 85);
    const view = r.target;
    assertEqual(view !== null, true, "the view draws into a target");
    assertEqual(view.width, 150, "width");
    assertEqual(view.height, 85, "height");
    R_PostprocessEndView(r);
    assertEqual(r.target, null, "unbound after the view");
    assertEqual(R_PostprocessSource(), view.texture, "the view is the source");

    R_GammaCorrect();
    assertEqual(r.renders.length, 1, "one draw");
    const draw = r.renders[0];
    assertEqual(draw.target, null, "onto the canvas");
    assertEqual(draw.texture, view.texture, "draws the view");
    assertEqual(draw.gamma, 0.7, "GammaValue");
    assertEqual(draw.contrast, 2, "ContrastValue clamped");
    assertEqual(draw.autoClear, false, "draws over the canvas");
    assertEqual(r.autoClear, true, "autoClear restored");
    assertEqual(R_PostprocessPending(), false, "presented");

    // no new 3D view: nothing to correct
    R_GammaCorrect();
    assertEqual(r.renders.length, 1, "once per view");

    // same size: the target is kept
    renderView(r, 150, 85);
    R_GammaCorrect();
    assertEqual(r.renders[1].texture, view.texture, "target reused");

    // a new size makes a new one
    renderView(r, 160, 90);
    R_GammaCorrect();
    const resized = r.renders[2].texture;
    assertEqual(resized !== view.texture, true, "resized target");
    assertEqual(resized.image.width, 160, "resized width");

    // a context restore drops it, and the next view makes a new one
    renderView(r, 160, 90);
    R_PostprocessContextRestored();
    assertEqual(R_PostprocessPending(), false, "restore drops the view");
    R_GammaCorrect();
    assertEqual(r.renders.length, 3, "nothing to draw after a restore");
    renderView(r, 160, 90);
    R_GammaCorrect();
    assertEqual(r.renders[3].texture !== resized, true, "new target");
  } finally {
    VID_SetTestRenderer(null, 1);
    R_PostprocessContextRestored();
    cl_frame.v_gamma = oldGamma;
    cl_frame.v_contrast = oldContrast;
    r_waterwarp.value = oldWarp;
  }
});

Deno.test("gamma pass: r_waterwarp alone presents the view unchanged", () => {
  const oldGamma = cl_frame.v_gamma;
  const oldContrast = cl_frame.v_contrast;
  const oldWarp = r_waterwarp.value;
  const r = gammaRenderer();
  try {
    VID_SetTestRenderer(r, 1);
    cl_frame.v_gamma = 1;
    cl_frame.v_contrast = 1;
    r_waterwarp.value = 1;
    // the warp needs the view off-screen even out of a liquid
    assertEqual(R_PostprocessWanted(), true, "wanted for the warp");
    renderView(r, 64, 48);
    R_GammaCorrect();
    assertEqual(r.renders.length, 1, "drawn to the canvas");
    assertEqual(r.renders[0].gamma, 1, "gamma 1");
    assertEqual(r.renders[0].contrast, 1, "contrast 1");

    // Ironwail's r_waterwarp 2 warps the world's texture coordinates instead
    r_waterwarp.value = 2;
    assertEqual(R_PostprocessWanted(), false, "not for r_waterwarp 2");
  } finally {
    VID_SetTestRenderer(null, 1);
    R_PostprocessContextRestored();
    cl_frame.v_gamma = oldGamma;
    cl_frame.v_contrast = oldContrast;
    r_waterwarp.value = oldWarp;
  }
});

Deno.test("gamma pass: an empty view draws nothing", () => {
  const oldGamma = cl_frame.v_gamma;
  const r = gammaRenderer();
  try {
    VID_SetTestRenderer(r, 1);
    cl_frame.v_gamma = 0.7;
    renderView(r, 0, 48);
    assertEqual(r.target, null, "no target bound");
    R_GammaCorrect();
    assertEqual(r.renders.length, 0, "nothing drawn");
  } finally {
    VID_SetTestRenderer(null, 1);
    cl_frame.v_gamma = oldGamma;
  }
});
