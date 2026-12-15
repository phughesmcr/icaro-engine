// Check_Gamma (gl_vidnt.c) bakes pow( ( c + 1 ) / 256, vid_gamma ) into the
// palette. The gamma and contrast cvars are QuakeSpasm's post-process
// (gamma.ts): pow( colour * contrast, gamma ) on the finished view.
// @ts-nocheck: converted from JavaScript, not typed yet

// video.ts alone hits a pre-existing import cycle (refdef.ts VRect TDZ);
// load the renderer graph in its safe order first.
import { assertEqual } from "../../support/assert.ts";
await import("../../../src/render/world_surfaces.ts");

const { checkGamma, checkGammaPalette } = await import(
  "../../../src/platform/browser/video.ts"
);
const { vidSetTestRenderer } = await import(
  "../../../src/platform/browser/video.ts"
);
const {
  rContrastValue,
  rGammaActive,
  rGammaBeginView,
  rGammaCorrect,
  rGammaValue,
  rPostprocessWanted,
} = await import("../../../src/render/gamma.ts");
const {
  rPostprocessBeginView,
  rPostprocessContextRestored,
  rPostprocessEndView,
  rPostprocessPending,
  rPostprocessSource,
} = await import("../../../src/render/post_process.ts");
const { v_contrast } = await import("../../../src/client/view/view.ts");
const { r_waterwarp } = await import("../../../src/render/shared/cvars.ts");
const { threeTables } = await import("../../../src/render/scene_tables.ts");
const { gl_polyblend } = await import("../../../src/render/definitions.ts");
const { r_softemu } = await import("../../../src/render/software_emulation.ts");
// The renderer reads gamma and contrast from the view record, which
// renderView fills from the frame, which vRenderView fills from the cvars;
// these tests write the frame directly and fill the record (TR_FillView).
const { TR_BindClient, TR_FillView, clFrame } = await import(
  "../../support/render_bind.ts"
);
TR_BindClient();

// Straight transcription of the C loop, float maths and (unsigned char) cast.
function cCheckGamma(c, gamma) {
  const f = Math.pow((c + 1) / 256.0, gamma);
  let inf = f * 255 + 0.5;
  if (inf < 0) inf = 0;
  if (inf > 255) inf = 255;
  return Math.trunc(inf);
}

Deno.test("Check_Gamma_Palette matches the C formula at vid_gamma 0.7 and 1", () => {
  for (const gamma of [0.7, 1.0]) {
    const pal = new Uint8Array(768);
    for (let i = 0; i < 768; i++) pal[i] = i & 255;
    checkGammaPalette(pal, gamma);
    for (let i = 0; i < 768; i++) {
      assertEqual(pal[i], cCheckGamma(i & 255, gamma), `${gamma}: entry ${i}`);
    }
    if (gamma === 0.7) {
      // black lifts, mid-grey brightens, white stays white
      assertEqual(pal[0], 5, "black");
      assertEqual(pal[128], 158, "mid-grey");
      assertEqual(pal[255], 255, "white");
    }
  }
});

Deno.test("gamma pass: QuakeSpasm's uniforms and when it runs", () => {
  // GLSLGamma_GammaCorrect passes vidGamma as is
  assertEqual(rGammaValue(1), 1, "default");
  assertEqual(rGammaValue(0.6), 0.6, "gamma 0.6");
  assertEqual(rGammaValue(0), 1, "gamma 0 guarded");
  assertEqual(rGammaValue(-1), 1, "negative gamma guarded");
  assertEqual(rGammaValue(NaN), 1, "NaN guarded");
  // q_min( 2.0f, q_max( 1.0f, vid_contrast.value ) )
  assertEqual(rContrastValue(1), 1, "default contrast");
  assertEqual(rContrastValue(0.5), 1, "contrast can't darken");
  assertEqual(rContrastValue(1.5), 1.5, "contrast 1.5");
  assertEqual(rContrastValue(3), 2, "contrast capped at 2");
  assertEqual(rContrastValue(NaN), 1, "NaN contrast");
  // "if (vidGamma.value == 1 && vid_contrast.value == 1) return;"
  assertEqual(rGammaActive(1, 1), false, "off at the defaults");
  assertEqual(rGammaActive(0.7, 1), true, "gamma alone");
  assertEqual(rGammaActive(1, 1.4), true, "contrast alone");
  assertEqual(rGammaActive(1, 0.5), false, "clamped contrast is 1");
});

Deno.test("contrast is QuakeSpasm's archived cvar, default 1", () => {
  assertEqual(v_contrast.name, "contrast", "name");
  assertEqual(v_contrast.string, "1", "default");
  assertEqual(v_contrast.archive, true, "archived");
});

Deno.test("Check_Gamma defaults to 0.7, honours -gamma, and corrects each palette once", () => {
  const pal = new Uint8Array([0, 128, 255]);
  checkGamma(pal);
  assertEqual(pal[1], cCheckGamma(128, 0.7), "default 0.7");
  checkGamma(pal);
  assertEqual(pal[1], cCheckGamma(128, 0.7), "not applied twice");

  const pal2 = new Uint8Array([0, 128, 255]);
  checkGamma(pal2, 1.0);
  assertEqual(pal2[1], cCheckGamma(128, 1.0), "-gamma 1 on a fresh palette");
});

/**
 * A renderer that records what rGammaCorrect asks of it, and the render
 * target bound when it draws.
 */
function gammaRenderer() {
  return {
    autoClear: true,
    outputColorSpace: "srgb",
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
      // r_softemu's palette table bake is a render too, not a gamma pass
      if (u === undefined) return;
      this.renders.push({
        autoClear: this.autoClear,
        target: this.target,
        texture: u.gammaTexNode.value,
        gamma: u.uGammaValue.value,
        contrast: u.uContrastValue.value,
        blend: u.uBlendColor.value.toArray(),
        over: mesh.material.userData.over,
        colorSpace: this.outputColorSpace,
        camera,
      });
    },
  };
}

/** What the view pass does around the view: bind the target, then unbind. */
function renderView(r, width, height) {
  rPostprocessBeginView(r, rPostprocessWanted(), width, height);
  rPostprocessEndView(r);
}

Deno.test("gamma pass: draws the view off-screen and back once a frame", () => {
  const oldGamma = clFrame.v_gamma;
  const oldContrast = clFrame.v_contrast;
  const oldWarp = r_waterwarp.value;
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    r_waterwarp.value = 0;

    // QuakeSpasm skips the pass at gamma 1 and contrast 1
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    TR_FillView();
    assertEqual(rPostprocessWanted(), false, "not wanted at the defaults");
    renderView(r, 150, 85);
    assertEqual(rPostprocessPending(), false, "nothing pending");
    rGammaCorrect();
    assertEqual(r.renders.length, 0, "off at the defaults");

    clFrame.v_gamma = 0.7;
    clFrame.v_contrast = 3;
    TR_FillView();
    assertEqual(rPostprocessWanted(), true, "wanted");
    rPostprocessBeginView(r, true, 150, 85);
    const view = r.target;
    assertEqual(view !== null, true, "the view draws into a target");
    assertEqual(view.width, 150, "width");
    assertEqual(view.height, 85, "height");
    rPostprocessEndView(r);
    assertEqual(r.target, null, "unbound after the view");
    assertEqual(rPostprocessSource(), view.texture, "the view is the source");

    rGammaCorrect();
    assertEqual(r.renders.length, 1, "one draw");
    const draw = r.renders[0];
    assertEqual(draw.target, null, "onto the canvas");
    assertEqual(draw.texture, view.texture, "draws the view");
    assertEqual(draw.gamma, 0.7, "GammaValue");
    assertEqual(draw.contrast, 2, "ContrastValue clamped");
    assertEqual(draw.autoClear, false, "draws over the canvas");
    assertEqual(r.autoClear, true, "autoClear restored");
    assertEqual(rPostprocessPending(), false, "presented");

    // no new 3D view: nothing to correct
    rGammaCorrect();
    assertEqual(r.renders.length, 1, "once per view");

    // same size: the target is kept
    renderView(r, 150, 85);
    rGammaCorrect();
    assertEqual(r.renders[1].texture, view.texture, "target reused");

    // a new size makes a new one
    renderView(r, 160, 90);
    rGammaCorrect();
    const resized = r.renders[2].texture;
    assertEqual(resized !== view.texture, true, "resized target");
    assertEqual(resized.image.width, 160, "resized width");

    // a context restore drops it, and the next view makes a new one
    renderView(r, 160, 90);
    rPostprocessContextRestored();
    assertEqual(rPostprocessPending(), false, "restore drops the view");
    rGammaCorrect();
    assertEqual(r.renders.length, 3, "nothing to draw after a restore");
    renderView(r, 160, 90);
    rGammaCorrect();
    assertEqual(r.renders[3].texture !== resized, true, "new target");
  } finally {
    vidSetTestRenderer(null, 1);
    rPostprocessContextRestored();
    clFrame.v_gamma = oldGamma;
    clFrame.v_contrast = oldContrast;
    TR_FillView();
    r_waterwarp.value = oldWarp;
  }
});

Deno.test("gamma pass: r_waterwarp alone presents the view unchanged", () => {
  const oldGamma = clFrame.v_gamma;
  const oldContrast = clFrame.v_contrast;
  const oldWarp = r_waterwarp.value;
  const oldLiquid = threeTables.view.inLiquid;
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    TR_FillView();
    r_waterwarp.value = 1;
    // the warp needs the view off-screen only while the eye is in a liquid
    // (Ironwail's water_warp), so r_waterwarp 1 by default costs nothing in air
    threeTables.view.inLiquid = false;
    rGammaBeginView(threeTables.view);
    assertEqual(rPostprocessWanted(), false, "not wanted in air");
    threeTables.view.inLiquid = true;
    rGammaBeginView(threeTables.view);
    assertEqual(rPostprocessWanted(), true, "wanted for the warp");
    renderView(r, 64, 48);
    rGammaCorrect();
    assertEqual(r.renders.length, 1, "drawn to the canvas");
    assertEqual(r.renders[0].gamma, 1, "gamma 1");
    assertEqual(r.renders[0].contrast, 1, "contrast 1");

    // r_waterwarp 2 wobbles the FOV instead (scene_passes.ts rSetupFrame)
    r_waterwarp.value = 2;
    assertEqual(rPostprocessWanted(), false, "not for r_waterwarp 2");
  } finally {
    vidSetTestRenderer(null, 1);
    rPostprocessContextRestored();
    clFrame.v_gamma = oldGamma;
    clFrame.v_contrast = oldContrast;
    TR_FillView();
    r_waterwarp.value = oldWarp;
    threeTables.view.inLiquid = oldLiquid;
  }
});

Deno.test("gamma pass: an empty view draws nothing", () => {
  const oldGamma = clFrame.v_gamma;
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 0.7;
    TR_FillView();
    renderView(r, 0, 48);
    assertEqual(r.target, null, "no target bound");
    rGammaCorrect();
    assertEqual(r.renders.length, 0, "nothing drawn");
  } finally {
    vidSetTestRenderer(null, 1);
    clFrame.v_gamma = oldGamma;
    TR_FillView();
  }
});

Deno.test("a view without the world is blended over the canvas, with no blend or warp of its own", async () => {
  const { rWarpWanted } = await import("../../../src/render/screen_warp.ts");
  const view = threeTables.view;
  const old = [clFrame.v_gamma, clFrame.v_contrast, r_waterwarp.value];
  const oldPolyblend = gl_polyblend.value;
  const oldLiquid = view.inLiquid;
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    TR_FillView();
    r_waterwarp.value = 1;
    gl_polyblend.value = 0;
    // its eye is in a light and under a liquid
    view.drawworld = false;
    view.inLiquid = true;
    view.vBlend.set([1, 0.5, 0, 0.2]);
    rGammaBeginView(view);
    assertEqual(rPostprocessWanted(), true, "off-screen at gamma 1 too");
    assertEqual(rWarpWanted(), false, "no water warp");
    renderView(r, 64, 48);
    view.drawworld = true; // the next view's record
    rGammaCorrect();
    assertEqual(r.renders.length, 1, "drawn to the canvas");
    assertEqual(r.renders[0].over, true, "over what it holds");
    assertEqual(r.renders[0].colorSpace, "srgb-linear", "not by three's copy");
    assertEqual(r.renders[0].blend[3], 0, "no view blend");
    assertEqual(r.outputColorSpace, "srgb", "put back");

    view.inLiquid = false;
    view.vBlend.fill(0);
    clFrame.v_gamma = 0.8;
    TR_FillView();
    renderView(r, 64, 48);
    rGammaCorrect();
    assertEqual(r.renders[1].over, false, "a view with the world covers it");
    assertEqual(r.renders[1].colorSpace, "srgb", "through three's output");
  } finally {
    vidSetTestRenderer(null, 1);
    rPostprocessContextRestored();
    clFrame.v_gamma = old[0];
    clFrame.v_contrast = old[1];
    view.drawworld = true;
    view.inLiquid = oldLiquid;
    TR_FillView();
    r_waterwarp.value = old[2];
    gl_polyblend.value = oldPolyblend;
  }
});

Deno.test("gl_polyblend 0 applies the view blend in the gamma pass", () => {
  const old = [clFrame.v_gamma, clFrame.v_contrast, r_waterwarp.value];
  const oldPolyblend = gl_polyblend.value;
  const oldBlend = Array.from(clFrame.vBlend);
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    TR_FillView();
    r_waterwarp.value = 0;
    clFrame.vBlend.set([1, 0, 0, 0.5]);
    TR_FillView();

    // the quad draws it (rPolyBlend), so the view stays on the canvas
    gl_polyblend.value = 1;
    assertEqual(rPostprocessWanted(), false, "gl_polyblend 1: no pass");

    gl_polyblend.value = 0;
    assertEqual(rPostprocessWanted(), true, "gl_polyblend 0: the pass");
    renderView(r, 64, 48);
    // the next view's record is filled before this one is presented
    threeTables.view.vBlend.set([0, 1, 0, 0]);
    rGammaCorrect();
    assertEqual(r.renders.length, 1, "drawn to the canvas");
    assertEqual(r.renders[0].blend.join(), "1,0,0,0.5", "the blend");

    // nothing to blend, nothing to draw off-screen
    clFrame.vBlend.set([1, 0, 0, 0]);
    TR_FillView();
    assertEqual(rPostprocessWanted(), false, "no blend");
  } finally {
    vidSetTestRenderer(null, 1);
    rPostprocessContextRestored();
    clFrame.v_gamma = old[0];
    clFrame.v_contrast = old[1];
    TR_FillView();
    r_waterwarp.value = old[2];
    gl_polyblend.value = oldPolyblend;
    clFrame.vBlend.set(oldBlend);
  }
});

Deno.test("r_softemu applies the view blend in the palette pass whatever gl_polyblend is", () => {
  const old = [clFrame.v_gamma, clFrame.v_contrast, r_waterwarp.value];
  const oldPolyblend = gl_polyblend.value;
  const oldSoftemu = r_softemu.value;
  const oldBlend = Array.from(clFrame.vBlend);
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    TR_FillView();
    r_waterwarp.value = 0;
    r_softemu.value = 1;
    clFrame.vBlend.set([0, 1, 0, 0.25]);
    TR_FillView();

    // Ironwail blends only with gl_polyblend 1; Icaro's pass also does for 0
    for (const polyblend of [1, 0]) {
      gl_polyblend.value = polyblend;
      assertEqual(
        rPostprocessWanted(),
        true,
        `gl_polyblend ${polyblend}: pass`,
      );
      renderView(r, 64, 48);
      const before = r.renders.length;
      rGammaCorrect();
      assertEqual(
        r.renders.length,
        before + 1,
        `gl_polyblend ${polyblend}: drawn`,
      );
      assertEqual(
        r.renders[before].blend.join(),
        "0,1,0,0.25",
        `gl_polyblend ${polyblend}: the blend`,
      );
    }
  } finally {
    vidSetTestRenderer(null, 1);
    rPostprocessContextRestored();
    clFrame.v_gamma = old[0];
    clFrame.v_contrast = old[1];
    TR_FillView();
    r_waterwarp.value = old[2];
    gl_polyblend.value = oldPolyblend;
    r_softemu.value = oldSoftemu;
    clFrame.vBlend.set(oldBlend);
  }
});

Deno.test("with every tint off (blend alpha 0) gl_polyblend 0 needs no off-screen pass", () => {
  const old = [clFrame.v_gamma, clFrame.v_contrast, r_waterwarp.value];
  const oldPolyblend = gl_polyblend.value;
  const oldSoftemu = r_softemu.value;
  const oldBlend = Array.from(clFrame.vBlend);
  const r = gammaRenderer();
  try {
    vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    TR_FillView();
    r_waterwarp.value = 0;
    r_softemu.value = 0;
    gl_polyblend.value = 0;
    // gl_cshiftpercent 0 gives vBlend[3] 0 (view.ts)
    clFrame.vBlend.set([1, 0, 0, 0]);
    TR_FillView();
    assertEqual(rPostprocessWanted(), false, "no pass");
  } finally {
    vidSetTestRenderer(null, 1);
    rPostprocessContextRestored();
    clFrame.v_gamma = old[0];
    clFrame.v_contrast = old[1];
    TR_FillView();
    r_waterwarp.value = old[2];
    gl_polyblend.value = oldPolyblend;
    r_softemu.value = oldSoftemu;
    clFrame.vBlend.set(oldBlend);
  }
});
