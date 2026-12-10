// Port-inventory gap G5: GLQuake's crosshair (gl_screen.c SCR_UpdateScreen)
// is drawn at the centre of scr_vrect, ignores cl_crossx/cl_crossy and shows
// during demo playback.

import { assertEqual } from "../../support/assert.js";
await import("../../../src/render/gl_rsurf.ts");
globalThis.window = { devicePixelRatio: 1 }; // gl_draw.ts sizes the virtual screen from it

const draw = await import("../../../src/core/draw/gl_draw.ts");
const scr = await import("../../../src/core/draw/gl_screen.ts");
const scr_state = await import("../../../src/core/draw/scr_state.ts");
const view = await import("../../../src/core/client/view.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
const sbar_common = await import("../../../src/games/quake/sbar_common.ts");
const client = await import("../../../src/core/client/client.ts");
const { r_refdef } = await import("../../../src/core/draw/render.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.js";

// SCR_CalcRefdef asks the GameClient for the status bar lines
TC_BindClient();

// With no WAD loaded, Draw_Character falls back to fillText at ( x, y )
const drawn = [];
const ctx = {
  setTransform: () => {},
  clearRect: () => {},
  drawImage: () => {},
  fillRect: () => {},
  fillText: (text, x, y) => drawn.push([text, x, y]),
};
try {
  draw.Draw_Init({ width: 640, height: 480, getContext: () => ctx });
} catch {
  // no WAD in tests; only the overlay context matters here
}

for (const v of [view.crosshair, view.cl_crossx, view.cl_crossy]) {
  if (cvar.cvarFindVar(v.name) === null) cvar.cvarRegisterVariable(v);
}

// Draws the crosshair with these fields of client.ts's cl and cls
function crosshairAt(cl, cls) {
  const restoreCl = TC_Set(client.cl, cl);
  const restoreCls = TC_Set(client.cls, cls);
  try {
    drawn.length = 0;
    scr.SCR_DrawCrosshair();
  } finally {
    restoreCls();
    restoreCl();
  }
  return drawn.map(([text, x, y]) => text + "@" + x + "," + y).join(" ");
}

Deno.test("the crosshair is centred on scr_vrect, ignores cl_crossx/y and shows in demos", () => {
  const cl = { intermission: 0, paused: false, worldmodel: null, time: 0 };
  const cls = { state: 2, signon: 4, demoplayback: false };
  const restoreCl = TC_Set(client.cl, cl);
  const restoreRefdef = TC_Set(r_refdef, { vrectScale: 1 });

  const old = [view.crosshair, view.cl_crossx, view.cl_crossy].map((v) =>
    v.string
  );
  const oldAlpha = sbar_common.scr_sbaralpha.value;
  sbar_common.scr_sbaralpha.value = 1; // an opaque bar takes lines from the view
  try {
    cvar.cvarSet("crosshair", "0");
    assertEqual(crosshairAt(cl, cls), "", "crosshair 0 draws nothing");

    // The default viewsize 100 on the 320x240 virtual screen: the 48-line status bar
    // leaves a 320x192 view, centred at ( 160, 96 )
    cvar.cvarSet("crosshair", "1");
    scr.SCR_CalcRefdef();
    assertEqual(r_refdef.vrect.height, 192, "test setup: view height");
    assertEqual(crosshairAt(cl, cls), "+@156,92", "centre of scr_vrect");

    cvar.cvarSet("cl_crossx", "20");
    cvar.cvarSet("cl_crossy", "-10");
    assertEqual(
      crosshairAt(cl, cls),
      "+@156,92",
      "cl_crossx/y are software-only",
    );

    assertEqual(
      crosshairAt(cl, { ...cls, demoplayback: true }),
      "+@156,92",
      "drawn during demo playback",
    );

    // viewsize 60: a 192x144 view at ( 64, 24 ), still centred on ( 160, 96 )
    const oldViewsize = scr_state.scr_viewsize.value;
    try {
      scr_state.scr_viewsize.value = 60;
      scr.SCR_CalcRefdef();
      assertEqual(
        r_refdef.vrect.x + "," + r_refdef.vrect.y + " " + r_refdef.vrect.width +
          "x" + r_refdef.vrect.height,
        "64,24 192x144",
        "test setup: viewsize 60 view",
      );
      assertEqual(
        crosshairAt(cl, cls),
        "+@156,92",
        "offset by scr_vrect.x and .y",
      );
    } finally {
      scr_state.scr_viewsize.value = oldViewsize;
      scr.SCR_CalcRefdef();
    }

    assertEqual(
      crosshairAt({ ...cl, intermission: 3 }, cls),
      "",
      "hidden during intermission (FitzQuake)",
    );
  } finally {
    sbar_common.scr_sbaralpha.value = oldAlpha;
    cvar.cvarSet("crosshair", old[0]);
    cvar.cvarSet("cl_crossx", old[1]);
    cvar.cvarSet("cl_crossy", old[2]);
    restoreRefdef();
    restoreCl();
  }
});

Deno.test("Ironwail scr_crosshairscale draws on its own canvas, centred as before", () => {
  const cl = { intermission: 0, paused: false, worldmodel: null, time: 0 };
  const cls = { state: 2, signon: 4, demoplayback: false };
  const restoreCl = TC_Set(client.cl, cl);
  const restoreRefdef = TC_Set(r_refdef, { vrectScale: 1 });
  if (cvar.cvarFindVar("scr_crosshairscale") === null) {
    cvar.cvarRegisterVariable(scr.scr_crosshairscale);
  }

  const oldCrosshair = view.crosshair.string;
  const oldAlpha = sbar_common.scr_sbaralpha.value;
  sbar_common.scr_sbaralpha.value = 1; // an opaque bar takes lines from the view
  try {
    cvar.cvarSet("crosshair", "1");
    scr.SCR_CalcRefdef();
    assertEqual(scr.scr_crosshairscale.string, "0", "default: the UI scale");
    assertEqual(crosshairAt(cl, cls), "+@156,92", "UI scale (2)");

    // The centre ( 160, 96 ) is ( 320, 192 ) physical pixels on 640x480
    cvar.cvarSet("scr_crosshairscale", "1");
    assertEqual(crosshairAt(cl, cls), "+@316,188", "scale 1");
    cvar.cvarSet("scr_crosshairscale", "1.6");
    assertEqual(crosshairAt(cl, cls), "+@196,116", "scale 1.6");
    // Clamped to width / 320, as the other canvas scales are
    cvar.cvarSet("scr_crosshairscale", "3");
    assertEqual(crosshairAt(cl, cls), "+@156,92", "scale 3 clamps to 2");
    assertEqual(draw.Draw_GetVirtualWidth(), 320, "canvas scale reset");
  } finally {
    sbar_common.scr_sbaralpha.value = oldAlpha;
    cvar.cvarSet("scr_crosshairscale", "0");
    cvar.cvarSet("crosshair", oldCrosshair);
    restoreRefdef();
    restoreCl();
  }
});
