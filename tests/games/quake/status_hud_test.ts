// status_hud.ts: the status bar lines and sbarDraw's tiles beside a scaled
// status bar (Ironwail scr_sbarscale).

import type { ClientServices } from "../../../src/game-api/game_module.ts";
import { assertEqual } from "../../support/assert.ts";
import { makeScore } from "../../support/hud_fakes.ts";
import { stubWindow } from "../../support/stub_window.ts";
await import("../../../src/render/world_surfaces.ts");
stubWindow({ devicePixelRatio: 1 }); // canvas.ts sizes the virtual screen from it

const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const hud_cvars = await import("../../../src/games/shared/hud_cvars.ts");
const hud = await import("../../../src/games/quake/status_hud.ts");
const sbar = await import("../../../src/games/quake/status_bar.ts");
const { qcServices } = await import("../../../src/games/shared/qc_services.ts");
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

// More than 16 players: two columns, and with the longest names (15
// characters) every character stays on the 320 wide canvas, and no name
// runs under the other column's own-row marker.
Deno.test("two-column scoreboard fits 15-character names in 320 pixels", () => {
  const scores = [];
  for (let i = 0; i < 24; i++) {
    scores.push(makeScore({
      name: String.fromCharCode(65 + (i % 26)).repeat(15),
      colors: 0x12,
      frags: 100 - i,
    }));
  }
  const restoreCl = TC_Set(cl, {
    scores,
    maxclients: 24,
    viewentity: 24, // slot 23: the last row, in the right column
    gametype: 1,
  });
  const saved = { ...qcServices };
  const chars: [x: number, y: number, code: number][] = [];
  const fills: [x: number, y: number, width: number][] = [];
  Object.assign(
    qcServices,
    {
      drawCachePic: () => null,
      drawPic: () => {},
      drawFill: (x, y, w) => fills.push([x, y, w]),
      drawCharacter: (x, y, c) => chars.push([x, y, c]),
    } satisfies Partial<ClientServices>,
  );
  try {
    sbar.sbarDeathmatchOverlay();
    let maxX = 0;
    for (const [x] of chars) maxX = Math.max(maxX, x + 8);
    assertEqual(maxX <= 320, true, "the right column ends at " + maxX);
    for (const [x, , w] of fills) {
      assertEqual(x + w <= 320, true, "a box ends on the canvas");
    }
    const marker = chars.filter(([, , c]) => c === 12);
    assertEqual(marker.length, 1, "one own-row marker");
    const [mx, my] = marker[0];
    for (const [x, y, c] of chars) {
      if (y === my && c !== 12 && x < mx) {
        assertEqual(x + 8 <= mx || x + 8 <= 160, true, "name under the marker");
      }
    }
    // the left column's names end before the right column's boxes start
    let leftEnd = 0;
    for (const [x] of chars) if (x < 160) leftEnd = Math.max(leftEnd, x + 8);
    const rightStart = Math.min(
      ...fills.filter(([x]) => x >= 160).map(([x]) => x),
    );
    assertEqual(leftEnd <= rightStart, true, "columns don't touch");
  } finally {
    Object.assign(qcServices, saved);
    restoreCl();
  }
});
