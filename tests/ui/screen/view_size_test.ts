// view_size.ts: the status bar lines scrCalcRefdef leaves for the scaled
// status bar (Ironwail scr_sbarscale).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
await import("../../../src/render/world_surfaces.ts");
globalThis.window = { devicePixelRatio: 1 }; // canvas.ts sizes the virtual screen from it

const { scrCalcRefdef } = await import("../../../src/ui/screen/view_size.ts");
const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const { cl } = await import("../../../src/client/session.ts");
const { rRefdef } = await import("../../../src/render/frontend/refresh.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.ts";

// scrCalcRefdef asks the GameClient for the status bar lines
TC_BindClient();

// gl_draw's default video size is 640x480: the automatic UI scale is
// floor( 480 / 240 ) = 2, a 320x240 virtual screen.

Deno.test("SCR_CalcRefdef leaves room for the scaled status bar", () => {
  const restoreCl = TC_Set(cl, {
    intermission: 0,
    paused: 0,
    worldmodel: null,
    time: 0,
  });
  const restoreRefdef = TC_Set(rRefdef, { vrectScale: 1 });

  const saved = hud_cvars.scr_sbarscale.value;
  const savedAlpha = sbar_common.scr_sbaralpha.value;
  try {
    sbar_common.scr_sbaralpha.value = 1; // an opaque bar takes lines from the view
    // viewsize 100: a 48-line status bar, in 2x UI units
    for (
      const [value, height] of [[0, 240 - 48], [1, 240 - 24], [1.5, 240 - 36], [
        2,
        240 - 48,
      ], [4, 240 - 48]]
    ) {
      hud_cvars.scr_sbarscale.value = value;
      scrCalcRefdef();
      assertEqual(
        rRefdef.vrect.height,
        height,
        "view height at scr_sbarscale " + value,
      );
    }

    // A translucent status bar or the intermission takes no lines at any scale
    hud_cvars.scr_sbarscale.value = 1;
    sbar_common.scr_sbaralpha.value = 0.5;
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240, "translucent status bar");
    sbar_common.scr_sbaralpha.value = 1;

    cl.intermission = 1;
    scrCalcRefdef();
    assertEqual(rRefdef.vrect.height, 240, "intermission");
  } finally {
    hud_cvars.scr_sbarscale.value = saved;
    sbar_common.scr_sbaralpha.value = savedAlpha;
    restoreRefdef();
    restoreCl();
  }
});
