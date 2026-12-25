// Port-inventory gap G5: GLQuake's crosshair (gl_screen.c SCR_UpdateScreen)
// is drawn at the centre of scrVrect, and shows
// during demo playback.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { TD_MountBase } from "../../support/test_data.ts";
await import("../../../src/render/world_surfaces.ts");
stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the virtual screen from it

const { drawBeginFrame, drawGetVirtualWidth } = await import(
  "../../../src/ui/canvas.ts"
);

const { drawInit } = await import("../../../src/ui/draw_init.ts");
const { scr_crosshairscale } = await import("../../../src/ui/screen/cvars.ts");
const { scrCalcRefdef } = await import("../../../src/ui/screen/view_size.ts");
const { scrDrawCrosshair } = await import(
  "../../../src/ui/screen/crosshair.ts"
);
const clCvars = await import("../../../src/client/cvars.ts");
const view = await import("../../../src/client/view/view.ts");
const cvar = await import("../../../src/console/cvar.ts");
const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const client = await import("../../../src/client/session.ts");
const pak = await import("../../../src/fs/game_files.ts");
const wad = await import("../../../src/fs/wad.ts");
const { d2dList } = await import("../../../src/ui/draw2d.ts");
const { rRefdef } = await import("../../../src/render/frontend/refdef.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.ts";

// scrCalcRefdef asks the GameClient for the status bar lines
TC_BindClient();

await TD_MountBase();
const gfxWad = pak.comFindFile("gfx.wad");
assertExists(gfxWad);
wad.wLoadWadFile(gfxWad.data.slice().buffer);
drawInit();

if (cvar.cvarFindVar("crosshair") === null) {
  cvar.cvarRegisterVariable(view.crosshair);
}

// Draws the crosshair with these fields of client.ts's cl and cls
function crosshairAt(
  cl: Partial<typeof client.cl>,
  cls: Partial<typeof client.cls>,
): string {
  const restoreCl = TC_Set(client.cl, cl);
  const restoreCls = TC_Set(client.cls, cls);
  try {
    drawBeginFrame();
    scrDrawCrosshair();
  } finally {
    restoreCls();
    restoreCl();
  }
  // each glyph's top left, in physical pixels
  const round = (v: number) => Math.round(v * 100) / 100;
  const out = [];
  for (let q = 0; q < d2dList.quads; q++) {
    out.push(
      "+@" + round(d2dList.pos[q * 8]) + "," + round(d2dList.pos[q * 8 + 1]),
    );
  }
  return out.join(" ");
}

Deno.test("the crosshair is centred on scr_vrect and shows in demos", () => {
  const cl = { intermission: 0, paused: 0, worldmodel: null, time: 0 };
  const cls = { state: 2, signon: 4, demoplayback: false };
  const restoreCl = TC_Set(client.cl, cl);
  const restoreRefdef = TC_Set(rRefdef, { vrectScale: 1 });

  const old = view.crosshair.string;
  const oldAlpha = sbar_common.scr_sbaralpha.value;
  const oldStyle = sbar_common.scr_hudstyle.value;
  sbar_common.scr_sbaralpha.value = 1; // an opaque bar takes lines from the view
  sbar_common.scr_hudstyle.value = 0; // the classic bar
  try {
    cvar.cvarSet("crosshair", "0");
    assertEqual(crosshairAt(cl, cls), "", "crosshair 0 draws nothing");

    // The default viewsize 100 on the 320x240 virtual screen: the 48-line status bar
    // leaves a 320x192 view, centred at ( 160, 96 )
    cvar.cvarSet("crosshair", "1");
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 192, "test setup: view height");
    assertEqual(crosshairAt(cl, cls), "+@312,184", "centre of scr_vrect");

    assertEqual(
      crosshairAt(cl, { ...cls, demoplayback: true }),
      "+@312,184",
      "drawn during demo playback",
    );

    // viewsize 60: a 192x144 view at ( 64, 24 ), still centred on ( 160, 96 )
    const oldViewsize = clCvars.scr_viewsize.value;
    try {
      clCvars.scr_viewsize.value = 60;
      scrCalcRefdef();
      assertEqual(
        rRefdef.vrect.x + "," + rRefdef.vrect.y + " " + rRefdef.vrect.width +
          "x" + rRefdef.vrect.height,
        "64,24 192x144",
        "test setup: viewsize 60 view",
      );
      assertEqual(
        crosshairAt(cl, cls),
        "+@312,184",
        "offset by scr_vrect.x and .y",
      );
    } finally {
      clCvars.scr_viewsize.value = oldViewsize;
      scrCalcRefdef();
    }

    assertEqual(
      crosshairAt({ ...cl, intermission: 3 }, cls),
      "",
      "hidden during intermission (FitzQuake)",
    );
  } finally {
    sbar_common.scr_sbaralpha.value = oldAlpha;
    sbar_common.scr_hudstyle.value = oldStyle;
    cvar.cvarSet("crosshair", old);
    restoreRefdef();
    restoreCl();
  }
});

Deno.test("Ironwail scr_crosshairscale draws on its own canvas, centred as before", () => {
  const cl = { intermission: 0, paused: 0, worldmodel: null, time: 0 };
  const cls = { state: 2, signon: 4, demoplayback: false };
  const restoreCl = TC_Set(client.cl, cl);
  const restoreRefdef = TC_Set(rRefdef, { vrectScale: 1 });
  if (cvar.cvarFindVar("scr_crosshairscale") === null) {
    cvar.cvarRegisterVariable(scr_crosshairscale);
  }

  const oldCrosshair = view.crosshair.string;
  const oldAlpha = sbar_common.scr_sbaralpha.value;
  const oldStyle = sbar_common.scr_hudstyle.value;
  sbar_common.scr_sbaralpha.value = 1; // an opaque bar takes lines from the view
  sbar_common.scr_hudstyle.value = 0; // the classic bar
  try {
    cvar.cvarSet("crosshair", "1");
    scrCalcRefdef();
    assertEqual(scr_crosshairscale.string, "0", "default: the UI scale");
    assertEqual(crosshairAt(cl, cls), "+@312,184", "UI scale (2)");

    // The centre ( 160, 96 ) is ( 320, 192 ) physical pixels on 640x480
    cvar.cvarSet("scr_crosshairscale", "1");
    assertEqual(crosshairAt(cl, cls), "+@316,188", "scale 1");
    cvar.cvarSet("scr_crosshairscale", "1.6");
    assertEqual(crosshairAt(cl, cls), "+@313.6,185.6", "scale 1.6");
    // Clamped to width / 320, as the other canvas scales are
    cvar.cvarSet("scr_crosshairscale", "3");
    assertEqual(crosshairAt(cl, cls), "+@312,184", "scale 3 clamps to 2");
    assertEqual(drawGetVirtualWidth(), 320, "canvas scale reset");
  } finally {
    sbar_common.scr_sbaralpha.value = oldAlpha;
    sbar_common.scr_hudstyle.value = oldStyle;
    cvar.cvarSet("scr_crosshairscale", "0");
    cvar.cvarSet("crosshair", oldCrosshair);
    restoreRefdef();
    restoreCl();
  }
});
