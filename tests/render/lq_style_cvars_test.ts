// Ironwail's r_scale, r_softemu, r_showtris and r_showbboxes, which
// LibreQuake's style_ironwail_*.cfg and dev.cfg set (see software_emulation.ts,
// debug_view.ts and video.ts vidSetScaleDivisor).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { vidState } from "../../src/platform/vid_state.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const { rCreateBrowserRenderer } = await import(
  "../../apps/web/src/render_browser.ts"
);
const { renderer } = rCreateBrowserRenderer();
const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const { cvarFindVar, cvarSet } = await import(
  "../../src/console/cvar.ts"
);
const vid = await import("../../src/platform/browser/video.ts");
const vid_state_ns = await import("../../src/platform/vid_state.ts");
const { rScaleDivisor, r_scale, vidDynResFrame, vid_dynres } = await import(
  "../../src/render/dynamic_resolution.ts"
);
const softemu = await import("../../src/render/software_emulation.ts");
const pp = await import("../../src/render/post_process.ts");
const { rBBoxColor, rShowTrisMode } = await import(
  "../../src/render/frontend/debug_view.ts"
);
const { rGammaCorrect, rPostprocessOwnsBlend, rPostprocessWanted } =
  await import(
    "../../src/render/gamma.ts"
  );
await import("../../src/client/view/view.ts");
const { gl_polyblend } = await import("../../src/render/definitions.ts");
const { mod_alias, mod_brush, mod_sprite } = await import(
  "../../src/sim/model/types.ts"
);
await import("../../src/server/spawn.ts");
await import(
  "../../src/server/physics.ts"
);
// The renderer reads the blend, gamma and contrast from the bound frame
const { TR_BindClient, TR_FillView, clFrame } = await import(
  "../support/render_bind.ts"
);
// The drivers this file loads, as a root's compose installs them
const { vidDriverInstall } = await import("../../src/platform/vid_state.ts");
const { videoDriver } = await import("../../src/platform/browser/video.ts");
vidDriverInstall(videoDriver);
TR_BindClient();
const vBlend = clFrame.vBlend;

function near(a, b) {
  return Math.abs(a - b) < 1e-9;
}

Deno.test("R_Init registers Ironwail's names, defaults and archive flags", () => {
  renderer.init();
  for (
    const [name, value, archive] of [
      ["r_scale", "1", true],
      ["r_softemu", "0", true],
      ["r_softemu_metric", "-1", true],
      ["r_showtris", "0", false],
      ["r_showbboxes", "0", false],
    ]
  ) {
    const cvar = cvarFindVar(name);
    if (cvar === null) throw new Error(name + " not registered");
    assertEqual(cvar.defaultString, value, name + " default");
    assertEqual(cvar.archive, archive, name + " archive");
  }
});

Deno.test("LibreQuake's style and dev cvars are known commands", () => {
  renderer.init();
  cmd.cbufInit();
  cmd.cmdInit();
  const printed = [];
  common.conSetPrintFunctions(
    (fmt, ...args) =>
      printed.push(
        args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
      ),
    () => {},
  );
  const names = [
    "r_softemu",
    "r_scale",
    "r_showbboxes",
    "r_showtris",
  ];
  const old = names.map((n) => cvarFindVar(n).string);
  try {
    cmd.cbufAddText(
      "r_softemu 3\nr_scale 4\ntoggle r_showbboxes\ntoggle r_showtris\n",
    );
    cmd.cbufExecute();
    const out = printed.join("");
    if (out.includes("Unknown command")) throw new Error(out);
    assertEqual(cvarFindVar("r_softemu").value, 3, "r_softemu set");
    assertEqual(cvarFindVar("r_scale").value, 4, "r_scale set");
    assertEqual(cvarFindVar("r_showbboxes").value, 1, "r_showbboxes on");
    assertEqual(cvarFindVar("r_showtris").value, 1, "r_showtris on");
  } finally {
    names.forEach((n, i) => cvarSet(n, old[i]));
    common.conSetPrintFunctions(null, null);
  }
});

Deno.test("r_scale: Ironwail's CLAMP (1, (int)r_scale, vid.maxscale)", () => {
  for (
    const [value, max, expected] of [
      [1, 4, 1],
      [4, 4, 4],
      [3.9, 4, 3],
      [8, 4, 4],
      [8, 9, 8],
      [0, 4, 1],
      [-3, 4, 1],
      [NaN, 4, 1],
    ]
  ) {
    assertEqual(rScaleDivisor(value, max), expected, `r_scale ${value}`);
  }
  // gl_vidsdl.c: q_max (4, vid.height / 240)
  assertEqual(vid_state_ns.vidMaxScale(480), 4, "480p");
  assertEqual(vid_state_ns.vidMaxScale(1080), 4, "1080p");
  assertEqual(vid_state_ns.vidMaxScale(2160), 9, "2160p");
});

Deno.test("r_scale divides the 3D view with ?scale= and vid_dynres, not the canvas", () => {
  const hadWindow = "window" in globalThis;
  const oldWindow = globalThis.window;
  globalThis.window = { location: { search: "" }, devicePixelRatio: 2 };
  vid.vidResetPixelRatio();
  const calls = [];
  const r = {
    xr: { isPresenting: false },
    setPixelRatio: (pr) => calls.push(pr),
  };
  const oldScale = r_scale.value;
  const oldDynres = vid_dynres.value;
  const oldHeight = vid_state_ns.vid.height;
  try {
    vid.vidSetTestRenderer(r, 0.5);
    vid_state_ns.vid.height = 540; // 1080 device pixels: maxscale 4
    vid_dynres.value = 0;

    r_scale.value = 1;
    vidDynResFrame(72, false, 1);
    assertEqual(calls.length, 0, "r_scale 1 changes nothing");

    r_scale.value = 4;
    vidDynResFrame(72, false, 1);
    assertEqual(calls.length, 1, "resized once");
    if (!near(vidState.vidRenderScale, 0.125)) throw new Error("0.5 / 4");
    if (!near(calls[0], 2)) {
      throw new Error(`the canvas kept its size: ${calls}`);
    }
    vidDynResFrame(72, false, 1);
    assertEqual(calls.length, 1, "no resize while unchanged");

    vid.vidSetDynamicScale(0.5);
    if (!near(vidState.vidRenderScale, 0.0625)) {
      throw new Error("times dynres");
    }

    vid.vidSetDynamicScale(1);
    r_scale.value = 16; // clamped to maxscale
    vidDynResFrame(72, true, 1);
    if (!near(vidState.vidRenderScale, 0.125)) {
      throw new Error(`clamped: ${vidState.vidRenderScale}`);
    }
  } finally {
    vid.vidSetTestRenderer(null, 1);
    r_scale.value = oldScale;
    vid_dynres.value = oldDynres;
    vid_state_ns.vid.height = oldHeight;
    vid.vidResetPixelRatio();
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
});

Deno.test("r_softemu: mode and metric as Ironwail picks them", () => {
  for (
    const [value, mode] of [[0, 0], [1, 1], [2.5, 2], [3, 3], [7, 3], [-1, 0]]
  ) {
    assertEqual(softemu.rSoftEmuMode(value), mode, `r_softemu ${value}`);
  }
  const { rSoftEmuMetric } = softemu;
  // automatic: OKLab, but naive RGB for mode 3 in a map without a .lit
  assertEqual(rSoftEmuMetric(-1, 3, true), 0, "banded, no .lit");
  assertEqual(rSoftEmuMetric(-1, 3, false), 2, "banded, .lit or no map");
  assertEqual(rSoftEmuMetric(-1, 1, true), 2, "fine");
  assertEqual(rSoftEmuMetric(1, 3, true), 1, "explicit");
  assertEqual(rSoftEmuMetric(9, 3, true), 2, "clamped");
});

Deno.test("r_softemu: the Bayer matrix is Ironwail's bayer01", () => {
  // Ironwail's bit tricks, with bitfieldReverse done by hand
  function ironwail(x, y) {
    x &= 15;
    y = (y & 15) ^ x;
    let v = (y | (x << 8)) >>> 0;
    v = (v ^ (v << 2)) & 0x3333;
    v = (v ^ (v << 1)) & 0x5555;
    v |= v >> 7;
    let rev = 0;
    for (let i = 0; i < 32; i++) rev |= ((v >>> i) & 1) << (31 - i);
    return (rev >>> 24) / 256;
  }
  const seen = new Set();
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const b = softemu.rSoftEmuBayer(x, y);
      assertEqual(b, ironwail(x, y), `bayer ${x},${y}`);
      seen.add(b);
    }
  }
  assertEqual(seen.size, 256, "every level once");
  assertEqual(
    softemu.rSoftEmuBayer(16, 3),
    softemu.rSoftEmuBayer(0, 3),
    "tiles",
  );
});

Deno.test("r_softemu: each metric maps a palette colour to itself", () => {
  const palette = [
    [0, 0, 0],
    [255, 255, 255],
    [143, 0, 0],
    [0, 107, 31],
    [35, 35, 179],
    [231, 199, 75],
    [127, 127, 127],
  ];
  const out = new Float64Array(palette.length * 3);
  const target = new Float64Array(3);
  for (const metric of [0, 1, 2]) {
    palette.forEach((c, i) =>
      softemu.rSoftEmuNormalize(c[0], c[1], c[2], metric, out, i * 3)
    );
    palette.forEach((c, i) => {
      softemu.rSoftEmuNormalize(c[0], c[1], c[2], metric, target, 0);
      let best = -1;
      let bestDist = Infinity;
      for (let j = 0; j < palette.length; j++) {
        const d = softemu.rSoftEmuDistance(target, 0, out, j * 3, metric);
        if (d < bestDist) {
          bestDist = d;
          best = j;
        }
      }
      assertEqual(best, i, `metric ${metric}, colour ${i}`);
    });
  }
  // OKLab: white is lightness 1, no chroma
  softemu.rSoftEmuNormalize(255, 255, 255, 2, target, 0);
  if (Math.abs(target[0] - 1) > 1e-4 || Math.abs(target[1]) > 1e-4) {
    throw new Error(`white in OKLab: ${target}`);
  }
});

Deno.test("r_showtris and r_showbboxes: Ironwail's modes and colours", () => {
  assertEqual(rShowTrisMode(0, 1), 0, "off");
  assertEqual(rShowTrisMode(1, 1), 1, "through walls");
  assertEqual(rShowTrisMode(2, 1), 2, "depth tested");
  assertEqual(rShowTrisMode(1.5, 1), 2, "between: depth tested, as != 1");
  assertEqual(rShowTrisMode(3, 1), 0, "out of range");
  assertEqual(rShowTrisMode(1, 2), 0, "never in multiplayer");

  // little-endian RGBA: red in the low byte
  assertEqual(rBBoxColor(1, mod_brush, 0), 0x7fff8080, "brush: light blue");
  assertEqual(rBBoxColor(1, mod_alias, 0), 0x7f408080, "alias");
  assertEqual(rBBoxColor(1, mod_sprite, 0), 0x7f4040ff, "sprite: red");
  assertEqual(rBBoxColor(1, -1, 0), 0x7f800080, "no model");
  assertEqual(rBBoxColor(1, mod_brush, 50), 0x7f0000ff, "alive: red");
  assertEqual(rBBoxColor(-1, mod_brush, 50), 0x7fffffff, "negative: white");
});

Deno.test("a render scale below 1 draws the view into a smaller target, sampled with Nearest", () => {
  const oldGamma = clFrame.v_gamma;
  const oldContrast = clFrame.v_contrast;
  const oldSoftemu = softemu.r_softemu.value;
  const r = { setRenderTarget() {} };
  try {
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    softemu.r_softemu.value = 0;
    vid.vidSetTestRenderer(r, 1);
    assertEqual(rPostprocessWanted(), false, "full scale, nothing to run");
    vid.vidSetTestRenderer(r, 0.5);
    assertEqual(rPostprocessWanted(), true, "scaled: the stretch is a pass");

    pp.rPostprocessBeginView(r, true, 32, 24, true);
    const scaled = pp.rPostprocessSource();
    assertEqual(scaled.magFilter, 1003, "NearestFilter");
    pp.rPostprocessEndView(r);
    pp.rPostprocessPresented();
    pp.rPostprocessBeginView(r, true, 64, 48, false);
    assertEqual(pp.rPostprocessSource().magFilter, 1006, "LinearFilter");
  } finally {
    vid.vidSetTestRenderer(null, 1);
    pp.rPostprocessContextRestored();
    softemu.r_softemu.value = oldSoftemu;
    clFrame.v_gamma = oldGamma;
    clFrame.v_contrast = oldContrast;
  }
});

Deno.test("r_softemu: the pass palettizes and takes over the view blend", () => {
  const oldSoftemu = softemu.r_softemu.value;
  const oldGamma = clFrame.v_gamma;
  const oldContrast = clFrame.v_contrast;
  const oldBlend = Array.from(vBlend);
  const oldPolyblend = gl_polyblend.value;
  const renders = [];
  let target = null;
  const r = {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget(t) {
      target = t;
    },
    render(scene) {
      const material = scene.children[0].material;
      renders.push({
        target,
        palettize: material.userData?.palettize,
        uniforms: material.userData?.uniforms,
      });
    },
  };
  try {
    vid.vidSetTestRenderer(r, 1);
    clFrame.v_gamma = 1;
    clFrame.v_contrast = 1;
    softemu.r_softemu.value = 0;
    assertEqual(rPostprocessOwnsBlend(), false, "off: R_PolyBlend draws");

    softemu.r_softemu.value = 3;
    assertEqual(rPostprocessOwnsBlend(), true, "on: the pass blends");
    vBlend.set([1, 0.5, 0, 0.25]);
    TR_FillView();
    gl_polyblend.value = 1;
    pp.rPostprocessBeginView(r, true, 64, 48);
    pp.rPostprocessEndView(r);
    rGammaCorrect();
    // the lookup table is drawn into its target first, then the view
    assertEqual(renders.length, 2, "table then pass");
    assertEqual(renders[0].target !== null, true, "table into a target");
    assertEqual(renders[1].target, null, "pass onto the canvas");
    assertEqual(renders[1].palettize, 2, "banded variant");
    const u = renders[1].uniforms;
    assertEqual(u.uDither.value, 0, "no dither");
    assertEqual(u.uBlendColor.value.w, 0.25, "blend alpha");
    assertEqual(
      u.paletteLutTexNode.value,
      renders[0].target.texture,
      "the table",
    );

    // same palette: the table is kept
    softemu.r_softemu.value = 1;
    pp.rPostprocessBeginView(r, true, 64, 48);
    pp.rPostprocessEndView(r);
    rGammaCorrect();
    assertEqual(renders.length, 3, "no rebuild");
    assertEqual(renders[2].palettize, 1, "dithered variant");
    assertEqual(u.uDither.value, softemu.SOFTEMU_NOISESCALE, "dither amount");
  } finally {
    vid.vidSetTestRenderer(null, 1);
    pp.rPostprocessContextRestored();
    softemu.r_softemu.value = oldSoftemu;
    clFrame.v_gamma = oldGamma;
    clFrame.v_contrast = oldContrast;
    vBlend.set(oldBlend);
    gl_polyblend.value = oldPolyblend;
  }
});
