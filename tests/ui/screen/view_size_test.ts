// view_size.ts: the status bar lines scrCalcRefdef leaves for the scaled
// status bar (Ironwail scr_sbarscale).

import { assert, assertEqual } from "../../support/assert.ts";
import { stubGlobal } from "../../support/stub_global.ts";
await import("../../../src/render/world_surfaces.ts");
stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the virtual screen from it

const { scrCalcRefdef } = await import("../../../src/ui/screen/view_size.ts");
const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const { cl } = await import("../../../src/client/session.ts");
const { rRefdef } = await import("../../../src/render/frontend/refdef.ts");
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
  const savedStyle = sbar_common.scr_hudstyle.value;
  try {
    sbar_common.scr_hudstyle.value = 0; // the classic bar's 48 lines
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
    sbar_common.scr_hudstyle.value = savedStyle;
    restoreRefdef();
    restoreCl();
  }
});

const { scrViewWiden, scrFovScale } = await import(
  "../../../src/ui/screen/view_size.ts"
);
const { touchArea } = await import("../../../src/platform/ports/touch_port.ts");
const { scr_fov } = await import("../../../src/ui/screen/cvars.ts");

// The angles a width x height view shows, as scrCalcRefdef makes them
function angles(width: number, height: number) {
  const tanY = Math.tan(scr_fov.value * Math.PI / 360) * 3 / 4 *
    scrViewWiden(width, height);
  return {
    across: Math.atan(tanY * width / height) * 360 / Math.PI,
    up: Math.atan(tanY) * 360 / Math.PI,
  };
}

Deno.test("an upright view played by touch is widened; others are the reference's", () => {
  const active = touchArea.active;
  const fov = scr_fov.value;
  try {
    scr_fov.value = 90;
    touchArea.active = false;
    assertEqual(scrViewWiden(375, 812), 1, "with a mouse, upright");

    touchArea.active = true;
    for (const [w, h] of [[812, 375], [740, 360], [600, 600], [780, 1000]]) {
      assertEqual(scrViewWiden(w, h), 1, `${w}x${h} is left alone`);
    }
    // it grows smoothly as the window narrows
    let last = 1;
    for (let w = 1000; w >= 400; w -= 2) {
      const widen = scrViewWiden(w, 1000);
      assert(widen >= last && widen - last < 0.01, "no jump at " + w);
      last = widen;
    }
    for (const [w, h] of [[375, 812], [360, 740], [320, 568]]) {
      const a = angles(w, h);
      assert(Math.abs(a.across - 60) < 0.01, `${w}x${h} across ${a.across}`);
      assert(a.up <= 105, `${w}x${h} up ${a.up}`);
    }
    const narrow = angles(300, 900);
    assert(Math.abs(narrow.up - 105) < 0.01, "no further up and down than 105");

    scr_fov.value = 70;
    const low = angles(375, 812);
    assert(low.across < 50 && low.across > 40, "a low fov stays narrower");
    scr_fov.value = 150;
    assertEqual(scrViewWiden(375, 812), 1, "a huge fov is never narrowed");

    // +zoom doesn't change the widening, so it magnifies as scrFovScale says
    scr_fov.value = 90;
    const restore = TC_Set(cl, { zoom: 0 });
    try {
      const unzoomed = scrViewWiden(375, 812);
      cl.zoom = 1;
      assertEqual(scrViewWiden(375, 812), unzoomed, "zoomed");
      assert(scrFovScale() < 1, "look speed still slows");
    } finally {
      restore();
    }
  } finally {
    touchArea.active = active;
    scr_fov.value = fov;
  }
});

const { drawSetExternals } = await import("../../../src/ui/canvas.ts");

Deno.test("SCR_CalcRefdef widens an upright view, zoomed or not", () => {
  const restore = [
    TC_Set(cl, { intermission: 0, zoom: 0 }),
    TC_Set(rRefdef, { vrectScale: 1 }),
    TC_Set(touchArea, { active: true }),
    TC_Set(hud_cvars.scr_sbarscale, { value: 0 }),
    TC_Set(sbar_common.scr_sbaralpha, { value: 0.5 }), // takes no lines
  ];
  drawSetExternals({ vid: { width: 375, height: 812 } });
  try {
    scrCalcRefdef();
    const { fovX, fovY, viewWiden } = rRefdef;
    assert(viewWiden > 1.6, "widened " + viewWiden);
    assert(Math.abs(fovX - 60) < 0.5, "across " + fovX);
    assert(fovY > 100 && fovY < 105, "up " + fovY);

    cl.zoom = 1;
    scrCalcRefdef();
    assertEqual(rRefdef.viewWiden, viewWiden, "zoomed, widened alike");
    assert(rRefdef.fovX < fovX && rRefdef.fovY < fovY, "and magnified");

    cl.zoom = 0;
    touchArea.active = false;
    scrCalcRefdef();
    assertEqual(rRefdef.viewWiden, 1, "with a mouse");
    assert(rRefdef.fovX < 40, "the reference's view " + rRefdef.fovX);
  } finally {
    for (const undo of restore.reverse()) undo();
    drawSetExternals({ vid: { width: 640, height: 480 } });
  }
});
