// Tests for the scoreboards and intermission figures in status_bar.ts. The solo
// scoreboard has the Ironwail layout: kills and secrets either side, the skill
// between them, and the level title centred above, scrolling when it is wider
// than the bar.

import type { ClientServices } from "../../../src/game-api/game_module.ts";
import { assert, assertEqual } from "../../support/assert.ts";
import { makeScore, NamedPic, picName } from "../../support/hud_fakes.ts";
import { stubWindow } from "../../support/stub_window.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
await import("../../../src/render/world_surfaces.ts");
stubWindow({ devicePixelRatio: 1 }); // canvas.ts sizes the virtual screen from it

const sbar = await import("../../../src/games/quake/status_bar.ts");
const common = await import("../../../src/games/quake/status_bar_common.ts");
const { sbarSortFrags, fragsort } = common;
const { sbarState } = await import(
  "../../../src/games/quake/status_bar_state.ts"
);
const { scrDrawSbar } = await import(
  "../../../src/games/quake/status_hud.ts"
);
const { scr_sbarscale } = await import(
  "../../../src/games/shared/hud_cvars.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const { makeModel } = await import("../../support/render_fakes.ts");
import { TC_BindClient, TC_StateTest } from "../../support/client_bind.ts";
import { Model } from "../../../src/sim/model/types.ts";
import type { GLPic } from "../../../src/platform/ports/draw2d_port.ts";
await import("../../../src/host/startup.ts");
const { _hostFilterTime } = await import("../../../src/host/frame.ts");
const server = await import("../../../src/sim/rules_cvars.ts");
const { drawGetVirtualWidth, drawGetVirtualHeight, drawSetExternals } =
  await import(
    "../../../src/ui/canvas.ts"
  );
const { STAT_MONSTERS, STAT_TOTALMONSTERS, STAT_SECRETS, STAT_TOTALSECRETS } =
  await import("../../../src/games/quake/constants.ts");

// Characters drawn, keyed by screen y then x
const drawn: { x: number; y: number; c: number }[] = [];
const FILE_STATE = {
  cl: {
    stats: new Int32Array(32),
    items: 0,
    gametype: 0,
    scores: [],
    time: 0,
    faceanimtime: 0,
    maxclients: 1,
    levelname: "",
    itemGettime: new Float32Array(32),
    viewentity: 0,
    worldmodel: null,
  },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name: string, fn: () => void | Promise<void>) =>
  TC_StateTest(name, FILE_STATE, fn);
// A test can ask to be told of each character, to see the state it is drawn in
let onCharacter: (() => void) | null = null;
const services: Partial<ClientServices> = {
  drawCharacter: (x, y, c) => {
    drawn.push({ x, y, c });
    if (onCharacter !== null) onCharacter();
  },
};
TC_BindClient(services);

const XOFS = (drawGetVirtualWidth() - 320) >> 1;
const YOFS = drawGetVirtualHeight() - 24; // SBAR_HEIGHT

// The text drawn on sbar row y, with the bar-relative x of its first character
function row(y: number): { x: number | null; text: string } {
  const chars = drawn.filter((d) => d.y === YOFS + y).sort((a, b) => a.x - b.x);
  if (chars.length === 0) return { x: null, text: "" };
  let text = "";
  let next = chars[0].x;
  for (const d of chars) {
    while (next < d.x) {
      text += " ";
      next += 8;
    }

    text += String.fromCharCode(d.c);
    next = d.x + 8;
  }

  return { x: chars[0].x - XOFS, text };
}

stateTest("Sbar_SoloScoreboard draws the Ironwail layout", () => {
  const savedSkill = server.skill.value;
  try {
    server.skill.value = 2;
    cl.stats[STAT_MONSTERS] = 5;
    cl.stats[STAT_TOTALMONSTERS] = 12;
    cl.stats[STAT_SECRETS] = 1;
    cl.stats[STAT_TOTALSECRETS] = 3;
    cl.levelname = "the  Slipgate\nComplex ";
    cl.worldmodel = makeModel({ name: "maps/e1m1.bsp" });

    drawn.length = 0;
    sbar.sbarSoloScoreboard();

    // "Kills: 5/12" at 8 (ends at 96); "Secrets: 1/3" ends at 312 (starts at 216);
    // "skill 2" centred between them: ( 96 + 216 ) / 2 - 7 * 4 = 128
    const bottom = row(12);
    assertEqual(bottom.x, 8, "kills x");
    assertEqual(
      bottom.text,
      "Kills: 5/12" + " ".repeat(4) + "skill 2" + " ".repeat(4) +
        "Secrets: 1/3",
      "bottom row",
    );

    // Sanitized level name and map name, centred at 160
    const title = "the Slipgate Complex (e1m1)";
    const top = row(4);
    assertEqual(top.text, title, "title");
    assertEqual(top.x, 160 - title.length * 4, "title x");

    // Rebuilt when the stats change
    cl.stats[STAT_MONSTERS] = 6;
    drawn.length = 0;
    sbar.sbarSoloScoreboard();
    assertEqual(row(12).text.startsWith("Kills: 6/12"), true, "kills updated");
  } finally {
    server.skill.value = savedSkill;
  }
});

stateTest(
  "Sbar_SoloScoreboard falls back to the map name and scrolls long titles",
  () => {
    cl.levelname = "";
    cl.worldmodel = makeModel({ name: "maps/start.bsp" });
    drawn.length = 0;
    sbar.sbarSoloScoreboard();
    assertEqual(row(4).text, "start", "map name only");

    // Over 40 characters: drawn twice with '///' between, offset by realtime.
    // Advance realtime so the offset isn't 0 (stays below len, so one wrap at most)
    const { realtime } = hostTiming;
    try {
      _hostFilterTime(3.4 - hostTiming.realtime);
      const name = "An extremely long level name for scrolling";
      cl.levelname = name;
      drawn.length = 0;
      sbar.sbarSoloScoreboard();
      const str = name + " (start)";
      const len = str.length * 8 + 40;
      const ofs = Math.floor(hostTiming.realtime * 30) % len;
      const top = row(4);
      if (ofs === 0) {
        throw new Error("test setup: realtime gave no scroll offset");
      }
      assertEqual(top.x, -ofs, "scroll start");
      assertEqual(top.text, str + " /// " + str, "scrolled text");
    } finally {
      hostTiming.realtime = realtime;
    }
  },
);

stateTest(
  "Sbar_DrawScrollString clips to the bar and a reset ends the clip",
  async () => {
    const {
      drawBeginFrame,
      drawGetUIScale,
      drawResetClipping,
      drawSetClipRect,
    } = await import("../../../src/ui/canvas.ts");
    const { drawFill } = await import("../../../src/ui/primitives.ts");
    const {
      d2dList,
      D2D_B_CH,
      D2D_B_CLIP,
      D2D_B_CW,
      D2D_B_CX,
      D2D_B_CY,
      D2D_BATCH_INTS,
    } = await import("../../../src/ui/draw2d.ts");

    // The clip rectangle of each batch, in virtual pixels; null if unclipped
    const clips = () => {
      const scale = drawGetUIScale();
      const out = [];
      for (let b = 0; b < d2dList.batchCount; b++) {
        const o = b * D2D_BATCH_INTS;
        const batch = d2dList.batches;
        out.push(
          batch[o + D2D_B_CLIP] === 0 ? null : [
            batch[o + D2D_B_CX] / scale,
            batch[o + D2D_B_CY] / scale,
            batch[o + D2D_B_CW] / scale,
            batch[o + D2D_B_CH] / scale,
          ],
        );
      }
      return out;
    };

    // A second clip replaces the first; a reset with no clip does nothing
    drawBeginFrame();
    drawSetClipRect(0, 0, 10, 10);
    drawFill(0, 0, 1, 1, 0);
    drawSetClipRect(5, 5, 10, 10);
    drawFill(0, 0, 1, 1, 0);
    drawResetClipping();
    drawResetClipping();
    drawFill(0, 0, 1, 1, 0);
    assertEqual(
      JSON.stringify(clips()),
      "[[0,0,10,10],[5,5,10,10],null]",
      "clip rectangles",
    );

    cl.levelname = "An extremely long level name for scrolling";
    cl.worldmodel = makeModel({ name: "maps/start.bsp" });
    // a fill where each character goes puts the clip in force into the list
    onCharacter = () => drawFill(0, 0, 1, 1, 0);
    try {
      for (const gametype of [0, 1]) {
        cl.gametype = gametype;
        drawBeginFrame();
        sbar.sbarSoloScoreboard();
        const xofs = gametype === 1 ? 0 : (drawGetVirtualWidth() - 320) >> 1;
        const scroll = clips().filter((c) => c !== null);
        assertEqual(
          JSON.stringify(scroll),
          JSON.stringify([[xofs, 0, 320, drawGetVirtualHeight()]]),
          "scroll clip, gametype " + gametype,
        );
        drawFill(0, 0, 1, 1, 0);
        assertEqual(clips().at(-1), null, "the clip ended with the string");
      }
    } finally {
      onCharacter = null;
      cl.gametype = 0;
    }
  },
);

stateTest("the deathmatch ranking title sits above its rows", () => {
  const pics: { x: number; y: number; name: string }[] = [];
  TC_BindClient(
    {
      ...services,
      drawCachePic: (name) => new NamedPic(name, 192, 24),
      drawPic: (x, y, pic) => pics.push({ x, y, name: picName(pic) }),
    } satisfies Partial<ClientServices>,
  );
  try {
    cl.gametype = 1;
    sbar.sbarIntermissionOverlay();
    // WinQuake sbar.c Sbar_DeathmatchOverlay: title at y 8, rows from y 40
    assertEqual(
      JSON.stringify(pics),
      JSON.stringify([{ x: 64 + XOFS, y: 8, name: "gfx/ranking.lmp" }]),
      "title",
    );
  } finally {
    cl.gametype = 0;
    TC_BindClient(services);
  }
});

stateTest(
  "a full room's rows fit a phone held sideways at any scr_sbarscale",
  () => {
    const rows = new Set<number>();
    let height = 0;
    TC_BindClient(
      {
        drawCharacter: (_x, y, c) => {
          if (c !== 35) return; // '#', each player's name
          rows.add(y);
          height = drawGetVirtualHeight();
        },
      } satisfies Partial<ClientServices>,
    );
    try {
      drawSetExternals({ vid: { width: 844, height: 390 } });
      scr_sbarscale.value = 3;
      sbarState.sbShowscores = true;
      cl.gametype = 1;
      cl.maxclients = 16;
      cl.scores = Array.from(
        { length: 16 },
        () => makeScore({ name: "#" }),
      );
      // scrDrawSbar draws on scr_sbarscale's canvas
      for (const draw of [scrDrawSbar, sbar.sbarIntermissionOverlay]) {
        rows.clear();
        draw();
        assertEqual(rows.size, 16, draw.name + ": rows");
        assert(Math.max(...rows) + 8 <= height, draw.name + ": on screen");
      }
    } finally {
      TC_BindClient(services);
      sbarState.sbShowscores = false;
      scr_sbarscale.value = 0;
      drawSetExternals({ vid: { width: 640, height: 480 } });
    }
  },
);

stateTest(
  "the deathmatch overlay shows 24 players in 200 lines, and the player's own row at any count",
  () => {
    const names = new Set<string>(); // "x,y" of each name's first character
    const markers: number[] = [];
    let height = 0;
    TC_BindClient(
      {
        drawCharacter: (x, y, c) => {
          if (c !== 35) {
            if (c === 12) markers.push(y);
            return;
          }
          height = drawGetVirtualHeight();
          names.add(x + "," + y);
        },
      } satisfies Partial<ClientServices>,
    );
    try {
      drawSetExternals({ vid: { width: 844, height: 390 } });
      scr_sbarscale.value = 3;
      sbarState.sbShowscores = true;
      cl.gametype = 1;
      for (
        const [count, own, expected] of [[16, 15, 16], [24, 23, 24], [
          40,
          39,
          32,
        ]]
      ) {
        cl.maxclients = count;
        cl.viewentity = own + 1;
        // the player's own row has the fewest frags: the last to be drawn
        cl.scores = Array.from(
          { length: count },
          (_, i) => makeScore({ name: "#", frags: count - i }),
        );
        for (const draw of [scrDrawSbar, sbar.sbarIntermissionOverlay]) {
          names.clear();
          markers.length = 0;
          draw();
          const what = count + " players, " + draw.name;
          assertEqual(names.size, expected, what + ": rows");
          assertEqual(markers.length, 1, what + ": the own row is marked");
          const rows = [...names].map((n) => Number(n.split(",")[1]));
          assert(Math.max(...rows) + 8 <= height, what + ": on screen");
        }
      }
    } finally {
      TC_BindClient(services);
      sbarState.sbShowscores = false;
      scr_sbarscale.value = 0;
      cl.viewentity = 0;
      drawSetExternals({ vid: { width: 640, height: 480 } });
    }
  },
);

stateTest("a negative intermission count keeps its minus sign", async () => {
  const { sbNums } = await import(
    "../../../src/games/quake/status_bar_common.ts"
  );
  const saved = sbNums[0].slice();
  const figures: { x: number; y: number; name: string | null }[] = [];
  TC_BindClient(
    {
      ...services,
      drawCachePic: () => null,
      drawTransPic: (x, y, pic) =>
        figures.push({ x, y, name: pic === null ? null : picName(pic) }),
    } satisfies Partial<ClientServices>,
  );
  try {
    for (let i = 0; i <= 10; i++) sbNums[0][i] = new NamedPic("num" + i);
    cl.stats[STAT_SECRETS] = -3;
    sbar.sbarIntermissionOverlay();

    const yofs = (drawGetVirtualHeight() - 200) >> 1;
    const secrets = figures.filter((f) =>
      f.y === yofs + 104 && f.x < XOFS + 232
    );
    // right-aligned in three 24-pixel places: "-" then "3"
    assertEqual(
      secrets.map((f) => f.name).join(","),
      "num10,num3",
      "secrets found",
    );
  } finally {
    sbNums[0].length = 0;
    sbNums[0].push(...saved);
    TC_BindClient(services);
  }
});

stateTest("Sbar_SortFrags sorts more than 16 players", () => {
  cl.maxclients = 255;
  cl.scores = Array.from(
    { length: 255 },
    (_, i) => makeScore({ name: "p" + i, frags: i }),
  );

  sbarSortFrags();
  const rows = common.scoreboardlines; // a live binding
  assertEqual(rows, 255, "rows");
  assertEqual(fragsort[0], 254, "most frags first");
  assertEqual(fragsort[254], 0, "fewest last");
});

// Ironwail sbar.c Sbar_SoloScoreboard; Icaro has the map from the world model
stateTest(
  "the solo scoreboard's title follows the map under one level name",
  () => {
    cl.levelname = "Arena";
    for (const map of ["one", "two"]) {
      cl.worldmodel = Object.assign(new Model(), { name: `maps/${map}.bsp` });
      drawn.length = 0;
      sbar.sbarSoloScoreboard();
      assertEqual(row(4).text, `Arena (${map})`, "title");
    }
  },
);

// WinQuake sbar.c Sbar_Init
stateTest("Sbar_Init loads each colour's minus sign after its digits", () => {
  const { sbNums } = common;
  const saved = sbNums.map((nums) => nums.slice());
  const loaded = new Map<string, GLPic>();
  TC_BindClient({
    drawPicFromWad(name) {
      const pic = { width: 24, height: 24 };
      loaded.set(name, pic);
      return pic;
    },
  });
  try {
    sbar.sbarInit();
    for (const [i, name] of ["num_minus", "anum_minus"].entries()) {
      assert(loaded.has(name), name + " is loaded");
      assert(sbNums[i][10] === loaded.get(name), name + "'s place");
    }
  } finally {
    saved.forEach((nums, i) => sbNums[i].splice(0, Infinity, ...nums));
    TC_BindClient();
  }
});
