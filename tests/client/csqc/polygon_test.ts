// CSQC's polygons, lines and turned pictures (polygon.ts): the builtins
// are called through the client VM's table, as the interpreter does, from a
// synthetic program; the engine runs headless and the 2D list and the scene's
// polygons are read back.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import {
  clLoadCSProgsFrom,
  clShutdownCSProgs,
} from "../../../src/client/csqc/program.ts";
import { csqcView } from "../../../src/client/csqc/view.ts";
import { cl, cls } from "../../../src/client/session.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import { PROTOCOL_VERSION } from "../../../src/net/protocol/protocol_defs.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { OFS_PARM0, OFS_RETURN, OP_DONE } from "../../../src/vm/opcodes.ts";
import {
  clQcvm,
  prGlobalFloat,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSwitchQCVM,
} from "../../../src/vm/progs.ts";
import { prAppendString, prGetString } from "../../../src/vm/progs_strings.ts";
import {
  D2D_B_BLEND,
  D2D_BATCH_INTS,
  d2dList,
} from "../../../src/ui/draw2d.ts";
import {
  D2D_BLEND_ADD,
  D2D_BLEND_ALPHA,
} from "../../../src/platform/ports/draw_flags.ts";
import { scenePolyClear } from "../../../src/render/frontend/scene_poly.ts";
import { scenePolyList } from "../../../src/render/shared/tables.ts";
import {
  SPR_BLEND,
  SPR_TWOSIDED,
} from "../../../src/platform/ports/scene_port.ts";

import {
  csqcFontClear,
  csqcFontLoad,
  csqcFontSetBackend,
} from "../../../src/client/csqc/font.ts";

await import("../../../src/render/world_surfaces.ts");
const pfDraw = await import("../../../src/client/csqc/draw.ts");
const { csqcDrawLoad } = pfDraw;
const { drawBeginFrame, drawGetUIScale } = await import(
  "../../../src/ui/canvas.ts"
);
const { drawFill } = await import("../../../src/ui/primitives.ts");
const { drawInit } = await import("../../../src/ui/draw_init.ts");
const pak = await import("../../../src/fs/game_files.ts");

await TD_WithBasePak((pak0) =>
  headlessInit(contentGame, { pak: pak0, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);
globalThis.window ??= { devicePixelRatio: 1 };
drawInit();

/** A .lmp of w x h in the loose files */
function addPic(name, w, h) {
  const data = new Uint8Array(8 + w * h);
  const view = new DataView(data.buffer);
  view.setInt32(0, w, true);
  view.setInt32(4, h, true);
  pak.comAddVirtualFile(name, data);
}
addPic("gfx/poly.lmp", 16, 16);

const N = {
  R_BeginPolygon: 306,
  R_PolygonVertex: 307,
  R_EndPolygon: 308,
  drawline: 315,
  drawpic: 322,
  drawfill: 323,
  drawrotpic_dp: 329,
};
const BY_NAME = [
  "R_EndPolygonRibbon",
  "drawrotpic",
  "drawrotsubpic",
];

function load() {
  const w = new ProgsWriter();
  for (const name of BY_NAME) w.builtin(name, 0);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  const data = w.build({ crc: PROGHEADER_CRC });
  const saved = [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback];
  const protocol = cl.protocol;
  cls.demoplayback = true;
  cl.protocol = PROTOCOL_VERSION;
  try {
    assert(
      clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
  } finally {
    [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback] = saved;
    cl.protocol = protocol;
  }
}

function inVM(fn) {
  prSwitchQCVM(clQcvm);
  try {
    return fn();
  } finally {
    prSwitchQCVM(null);
  }
}

/** The number a by-name builtin (`= #0`) was bound to */
function byName(name) {
  const f = inVM(() =>
    clQcvm.prFunctions.find((f) => prGetString(f.sName) === name)
  );
  assert(f !== undefined && f.firstStatement < 0, name + " is bound");
  return -f.firstStatement;
}

/** Calls builtin num with parms: a number, { v } (vector) or { s } (string) */
function bi(num, ...parms) {
  return inVM(() => {
    parms.forEach((p, k) => {
      const ofs = OFS_PARM0 + k * 3;
      if (typeof p === "number") prSetGlobalFloat(ofs, p);
      else if ("v" in p) prGlobalVector(ofs).set(p.v);
      else prSetGlobalInt(ofs, prAppendString(p.s));
    });
    clQcvm.prArgc = parms.length;
    clQcvm.prBuiltins[num]();
    return prGlobalFloat(OFS_RETURN);
  });
}

function withProgram(fn) {
  load();
  scenePolyClear();
  try {
    return fn();
  } finally {
    clShutdownCSProgs();
    scenePolyClear();
  }
}

const quad = (q) => Array.from(d2dList.pos.subarray(q * 8, q * 8 + 8));
const blendOf = (b) => d2dList.batches[b * D2D_BATCH_INTS + D2D_B_BLEND];

/** One polygon of three vertices, the first at (x, y, z) */
function triangle(x, y, z, rgb = [1, 1, 1], alpha = 1) {
  bi(N.R_PolygonVertex, { v: [x, y, z] }, { v: [0, 0, 0] }, { v: rgb }, alpha);
  bi(
    N.R_PolygonVertex,
    { v: [x + 10, y, z] },
    { v: [1, 0, 0] },
    { v: rgb },
    alpha,
  );
  bi(
    N.R_PolygonVertex,
    { v: [x, y + 10, z] },
    { v: [0, 1, 0] },
    { v: rgb },
    alpha,
  );
}

Deno.test("a 2D polygon is drawn at once, in 2D when its flags say so or the third argument does", () =>
  withProgram(() => {
    drawBeginFrame();
    bi(N.R_BeginPolygon, { s: "gfx/poly.lmp" }, 4); // DRAWFLAG_2D
    triangle(10, 20, 0);
    bi(N.R_EndPolygon);
    assertEqual(d2dList.quads, 1, "a triangle");
    assertEqual(scenePolyList.verts, 0, "not in the scene");
    const s = drawGetUIScale();
    assertEqual(quad(0)[0], 10 * s, "x");
    assertEqual(quad(0)[1], 20 * s, "y");

    // the third argument decides, whatever the flags
    drawBeginFrame();
    bi(N.R_BeginPolygon, { s: "gfx/poly.lmp" }, 0, 1);
    triangle(0, 0, 0);
    bi(N.R_EndPolygon);
    assertEqual(d2dList.quads, 1, "is2d");

    // a polygon of two vertices, or of a picture that is not there, is nothing
    drawBeginFrame();
    bi(N.R_BeginPolygon, { s: "gfx/poly.lmp" }, 4);
    bi(
      N.R_PolygonVertex,
      { v: [0, 0, 0] },
      { v: [0, 0, 0] },
      { v: [1, 1, 1] },
      1,
    );
    bi(
      N.R_PolygonVertex,
      { v: [9, 0, 0] },
      { v: [1, 0, 0] },
      { v: [1, 1, 1] },
      1,
    );
    bi(N.R_EndPolygon);
    bi(N.R_BeginPolygon, { s: "gfx/nowhere.lmp" }, 4);
    triangle(0, 0, 0);
    bi(N.R_EndPolygon);
    assertEqual(d2dList.quads, 0);
  }));

Deno.test("flags pick additive or modulate blending, and a 3D polygon waits in the scene for renderscene", () =>
  withProgram(() => {
    drawBeginFrame();
    bi(N.R_BeginPolygon, { s: "" }, 4 | 1);
    triangle(0, 0, 0);
    bi(N.R_EndPolygon);
    assertEqual(blendOf(0), D2D_BLEND_ADD, "additive");
    bi(N.R_BeginPolygon, { s: "" }, 4 | 2);
    triangle(0, 0, 0);
    bi(N.R_EndPolygon);
    assertEqual(blendOf(1), 2, "modulate");
    bi(N.R_BeginPolygon, { s: "" }, 4 | 3);
    triangle(0, 0, 0);
    bi(N.R_EndPolygon);
    assertEqual(blendOf(2), D2D_BLEND_ALPHA, "3 is not a mode FTE draws");
    drawFill(0, 0, 1, 1, 0);
    assertEqual(blendOf(d2dList.batchCount - 1), D2D_BLEND_ALPHA, "reset");

    scenePolyClear();
    bi(N.R_BeginPolygon, { s: "gfx/poly.lmp" }, 0x400 | 1);
    triangle(100, 200, 300, [1, 0, 0], 0.5);
    bi(N.R_EndPolygon);
    assertEqual(scenePolyList.verts, 3);
    assertEqual(scenePolyList.runs[SPR_BLEND], D2D_BLEND_ADD);
    assertEqual(scenePolyList.runs[SPR_TWOSIDED], 1, "DRAWFLAG_TWOSIDED");
    assertEqual(scenePolyList.pos[0], 100);
    assertEqual(scenePolyList.pos[2], 300);
    assertEqual(scenePolyList.color[0], 255);
    assertEqual(scenePolyList.color[3], 128, "alpha");

    // clearscene empties them
    bi(300);
    assertEqual(scenePolyList.verts, 0, "gone with the scene");
  }));

Deno.test("a ribbon is a strip that faces the view", () =>
  withProgram(() => {
    csqcView.origin.set([0, 0, 0]);
    scenePolyClear();
    bi(N.R_BeginPolygon, { s: "" }, 0);
    // a line along y at x = 100: seen from the origin it is crossed by z
    for (const y of [0, 10, 20]) {
      bi(N.R_PolygonVertex, { v: [100, y, 0] }, { v: [0, 0, 0] }, {
        v: [1, 1, 1],
      }, 1);
    }
    bi(byName("R_EndPolygonRibbon"), 2, { v: [0.5, 0, 0] });
    assertEqual(scenePolyList.verts, 12, "two quads of two triangles");
    const z = [];
    for (let i = 0; i < 12; i++) z.push(scenePolyList.pos[i * 3 + 2]);
    assertEqual(
      z.every((v) => Math.abs(Math.abs(v) - 2) < 1e-4),
      true,
      "every vertex is a line vertex moved by the half width, across the view",
    );
    // a ribbon of one vertex draws nothing
    scenePolyClear();
    bi(N.R_BeginPolygon, { s: "" }, 0);
    bi(
      N.R_PolygonVertex,
      { v: [1, 2, 3] },
      { v: [0, 0, 0] },
      { v: [1, 1, 1] },
      1,
    );
    bi(byName("R_EndPolygonRibbon"), 2, { v: [0, 0, 0] });
    assertEqual(scenePolyList.verts, 0);
  }));

Deno.test("drawcolorcodedstring draws with its flag", () =>
  withProgram(() => {
    const { pfClDrawcolorcodedstring } = pfDraw;
    drawBeginFrame();
    const call = (...parms) =>
      inVM(() => {
        parms.forEach((p, k) => {
          const ofs = OFS_PARM0 + k * 3;
          if (typeof p === "number") prSetGlobalFloat(ofs, p);
          else if ("v" in p) prGlobalVector(ofs).set(p.v);
          else prSetGlobalInt(ofs, prAppendString(p.s));
        });
        clQcvm.prArgc = parms.length;
        pfClDrawcolorcodedstring();
        return prGlobalFloat(OFS_RETURN);
      });
    const args = (flag) => [
      { v: [10, 10, 0] },
      { s: "A^1B" },
      { v: [8, 8, 0] },
      { v: [1, 1, 1] },
      1,
      flag,
    ];
    assertEqual(call(...args(1)), 1);
    assertEqual(blendOf(0), D2D_BLEND_ADD, "additive");
    call(...args(0));
    assertEqual(blendOf(d2dList.batchCount - 1), D2D_BLEND_ALPHA, "plain");
    call(...args(2));
    assertEqual(
      blendOf(d2dList.batchCount - 1),
      D2D_BLEND_ALPHA,
      "modulate is plain text, as in FTEQW",
    );
    assertEqual(call(...args(4)), -2, "a flag out of range");
  }));

Deno.test("drawcolorcodedstring in a font skips a leading prefix as stringwidth does", async () => {
  load();
  let finish = null;
  csqcFontSetBackend({
    load: () => new Promise((resolve) => (finish = () => resolve(true))),
    glyph: (_family, px) => ({
      width: 4,
      height: 4,
      left: 0,
      top: 4,
      advance: px / 2,
      rgba: new Uint8Array(64),
    }),
    ascent: (_family, px) => px,
  });
  const kind = clQcvm.prHeaderKind;
  try {
    pak.comAddVirtualFile("fonts/poly.ttf", new Uint8Array([1, 2, 3]));
    const slot = csqcFontLoad("poly", "fonts/poly", "16", -1);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    const off = 3 * 40;
    csqcDrawLoad(off);
    clQcvm.prGlobalsFloat[off] = slot;
    clQcvm.prHeaderKind = "fte";
    drawBeginFrame();
    bi(326, { v: [0, 0, 0] }, { s: "\x01ab" }, { v: [16, 16, 0] }, 1, 0);
    assertEqual(d2dList.quads, 2, "a and b, no glyph for the prefix");
    assertEqual(bi(327, { s: "\x01ab" }, 1, { v: [16, 16, 0] }), 16, "as wide");
    assertEqual(
      bi(327, { s: "^1ab" }, 1, { v: [16, 16, 0] }),
      16,
      "codes left out",
    );
  } finally {
    clQcvm.prHeaderKind = kind;
    csqcDrawLoad(-1);
    csqcFontClear();
    csqcFontSetBackend(null);
    clShutdownCSProgs();
  }
});

Deno.test("drawline, the turned pictures and the drawflag argument draw into the 2D list", () =>
  withProgram(() => {
    const s = drawGetUIScale();
    drawBeginFrame();
    bi(
      N.drawline,
      2,
      { v: [10, 10, 0] },
      { v: [30, 10, 0] },
      { v: [1, 1, 1] },
      1,
    );
    assertEqual(d2dList.quads, 1);
    assertEqual(quad(0)[1], 11 * s, "a pixel under");
    assertEqual(quad(0)[3], 11 * s);
    assertEqual(blendOf(0), D2D_BLEND_ALPHA, "no flag argument");
    bi(
      N.drawline,
      2,
      { v: [10, 10, 0] },
      { v: [30, 10, 0] },
      { v: [1, 1, 1] },
      1,
      1,
    );
    assertEqual(blendOf(1), D2D_BLEND_ADD, "the flag argument");

    // drawrotpic: 90 degrees about the pivot turns the box a quarter
    drawBeginFrame();
    const r = bi(
      byName("drawrotpic"),
      { v: [50, 40, 0] },
      { v: [-4, -4, 0] },
      { v: [4, 4, 0] },
      { s: "gfx/poly.lmp" },
      { v: [1, 1, 1] },
      1,
      90,
    );
    assertEqual(r, 1);
    assertEqual(
      quad(0).map((x) => Math.round(x / s)).join(),
      [54, 36, 54, 44, 46, 44, 46, 36].join(),
    );

    // drawrotpic_dp: the picture's top left is org from the pivot
    drawBeginFrame();
    bi(
      N.drawrotpic_dp,
      { v: [50, 40, 0] },
      { s: "gfx/poly.lmp" },
      { v: [8, 8, 0] },
      { v: [4, 4, 0] },
      0,
      { v: [1, 1, 1] },
      1,
    );
    assertEqual(
      quad(0).map((x) => Math.round(x / s)).join(),
      [46, 36, 54, 36, 54, 44, 46, 44].join(),
      "not turned",
    );

    // drawrotsubpic: the last vector holds alpha, angle and flag
    drawBeginFrame();
    bi(
      byName("drawrotsubpic"),
      { v: [50, 40, 0] },
      { v: [-4, -4, 0] },
      { v: [4, 4, 0] },
      { s: "gfx/poly.lmp" },
      { v: [0.5, 0, 0] },
      { v: [0.5, 0.5, 0] },
      { v: [1, 1, 1] },
      { v: [0.25, 0, 1] },
    );
    assertEqual(d2dList.quads, 1);
    assertEqual(blendOf(0), D2D_BLEND_ADD);
    assertEqual(d2dList.color[3], 64, "alpha");

    // drawpic's sixth argument is a blend, and QSS's five make none
    drawBeginFrame();
    bi(
      N.drawpic,
      { v: [0, 0, 0] },
      { s: "gfx/poly.lmp" },
      { v: [8, 8, 0] },
      { v: [1, 1, 1] },
      1,
      1,
    );
    bi(N.drawpic, { v: [0, 0, 0] }, { s: "gfx/poly.lmp" }, { v: [8, 8, 0] }, {
      v: [1, 1, 1],
    }, 1);
    assertEqual(blendOf(0), D2D_BLEND_ADD, "with the flag");
    assertEqual(blendOf(1), D2D_BLEND_ALPHA, "without");
    bi(N.drawfill, { v: [0, 0, 0] }, { v: [8, 8, 0] }, { v: [1, 1, 1] }, 1, 1);
    assertEqual(blendOf(2), D2D_BLEND_ADD, "drawfill's fifth argument");
  }));
