// status_hud.ts: the status bar lines and sbarDraw's tiles beside a scaled
// status bar (Ironwail scr_sbarscale).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
await import("../../../src/render/world_surfaces.ts");
globalThis.window = { devicePixelRatio: 1 }; // canvas.ts sizes the virtual screen from it

const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const hud = await import("../../../src/games/quake/status_hud.ts");
const { cl } = await import("../../../src/client/session.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.ts";

TC_BindClient();

// gl_draw's default video size is 640x480: the automatic UI scale is
// floor( 480 / 240 ) = 2, a 320x240 virtual screen.

// sbarDraw's drawTileClear calls. On the 320x240 virtual screen: the bar is
// 320 * scr_sbarscale physical pixels of 640 wide.
Deno.test("Sbar_Draw tiles beside a status bar narrower than the screen", () => {
  const restoreCl = TC_Set(cl, { intermission: 0, gametype: 0 });
  const savedScale = hud_cvars.scr_sbarscale.value;
  const savedAlpha = sbar_common.scr_sbaralpha.value;
  const savedStyle = sbar_common.scr_hudstyle.value;
  const strips = (size = 100) => {
    const lines = hud.scrHudLines(size, 2);
    const n = hud.scrSbarStrips();
    return `${lines}:${Array.from(hud.sbarStrips.subarray(0, n * 2))}`;
  };
  try {
    sbar_common.scr_hudstyle.value = 0;
    sbar_common.scr_sbaralpha.value = 1;
    hud_cvars.scr_sbarscale.value = 1; // 160 of 320 virtual pixels
    assertEqual(strips(100), "24:0,80,240,80", "viewsize 100");
    assertEqual(strips(110), "12:0,80,240,80", "viewsize 110");
    assertEqual(strips(120), "0:", "viewsize 120");

    cl.gametype = 1; // deathmatch: the bar is on the left
    assertEqual(strips(), "24:160,160", "deathmatch");
    cl.gametype = 0;

    cl.intermission = 1;
    assertEqual(strips(), "24:", "intermission");
    cl.intermission = 0;

    hud_cvars.scr_sbarscale.value = 0; // the bar is as wide as the screen
    assertEqual(strips(), "48:", "full-width bar");
    hud_cvars.scr_sbarscale.value = 1;

    // the view is under the bar
    for (const alpha of [0.75, 0]) {
      sbar_common.scr_sbaralpha.value = alpha;
      assertEqual(strips(), "0:", "scr_sbaralpha " + alpha);
    }
    sbar_common.scr_sbaralpha.value = 1;
    sbar_common.scr_hudstyle.value = 1;
    assertEqual(strips(), "0:", "modern HUD");
  } finally {
    hud_cvars.scr_sbarscale.value = savedScale;
    sbar_common.scr_sbaralpha.value = savedAlpha;
    sbar_common.scr_hudstyle.value = savedStyle;
    restoreCl();
  }
});
