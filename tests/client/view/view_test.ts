// view.ts and the view's neighbours: bobbing, stair smoothing, the gun and
// its kick, colour shifts and their percentages, the chase camera, efrags and
// the client's entity limits.

import { assertEqual, assertNear } from "../../support/assert.ts";
import type { ClientPic } from "../../../src/game-api/game_module.ts";
import type { Efrag } from "../../../src/sim/entity_types.ts";
import { STAT_HEALTH } from "../../../src/sim/limits.ts";
import { TURN_PORTAL } from "../../../src/sim/teleport_turn.ts";
import { angleVectors } from "../../../src/sim/mathlib.ts";
import { vCalcRoll } from "../../../src/sim/view_roll.ts";
import { sbarState } from "../../../src/games/quake/status_bar_state.ts";
import { TC_BindClient, TC_Set } from "../../support/client_bind.ts";
import { msgState } from "../../../src/net/msg_read.ts";
import { hullModel, makeHull } from "../../support/hull.ts";
import { NamedPic, picName } from "../../support/hud_fakes.ts";
import { required } from "../../support/required.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { makeBrushModel } from "../../support/brush_model.ts";

await import("../../support/server_calls.ts");
await import("../../support/client_calls.ts");

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const view = await import("../../../src/client/view/view.ts");
const { scr_viewsize } = await import("../../../src/client/cvars.ts");
const { chaseInit, chaseUpdate, chase_right } = await import(
  "../../../src/client/view/chase.ts"
);
const client = await import("../../../src/client/session.ts");
const engine_defs = await import("../../../src/sim/entity_types.ts");
const {
  vSetContentsColor,
  vCalcBlend,
  vInit,
  vAddPunchAngles,
  vUpdatePunchAngles,
  vResetPunchAngles,
  v_gunkick,
} = await import("../../../src/client/view/view.ts");
const { vBlend } = await import("../../../src/client/frame.ts");
const sbar = await import("../../../src/games/quake/status_bar.ts");
const { drawGetVirtualWidth, drawGetVirtualHeight } = await import(
  "../../../src/ui/canvas.ts"
);
const { CSHIFT_DAMAGE, CSHIFT_POWERUP, NUM_CSHIFTS } = await import(
  "../../../src/client/session.ts"
);
const { cvarSetValue, cvarRegisterVariable } = await import(
  "../../../src/console/cvar.ts"
);
const { clParseClientdata } = await import(
  "../../../src/client/net/parse/clientdata.ts"
);
const net_framing = await import("../../../src/net/framing.ts");
const common = await import("../../../src/net/msg_read.ts");
const { SU_PUNCH1 } = await import("../../../src/games/shared/protocol.ts");

const { cl, cls } = client;

const { hostTiming } = await import("../../../src/sim/frame_clock.ts");
const { clState } = await import("../../../src/client/client_state.ts");

const { rRefdef } = await import("../../../src/render/frontend/refdef.ts");

const { cvarFindVar, cvarSet } = await import(
  "../../../src/console/cvar.ts"
);

const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../../src/sim/model/bspfile.ts"
);

const { PF_NOCLIP } = await import("../../../src/games/shared/protocol.ts");

const {
  clGetPredictedPlayer,
  clResetPrediction,
  clSetPlayerInfo,
  clSimangles,
  clSimorg,
  clSimvel,
  clTeleportNote,
} = await import("../../../src/client/predict/prediction.ts");

const { rAddEfrags, rEfragInit } = await import(
  "../../../src/render/frontend/efrags.ts"
);

Deno.test("cl_bobcycle 0 does not bob", () => {
  if (cvarFindVar("cl_bobcycle") === null) {
    view.vInit();
  }

  const cycle = required(cvarFindVar("cl_bobcycle"), "cl_bobcycle");
  const saved = {
    cycle: cycle.string,
    demo: cls.demoplayback,
    time: cl.time,
    velocity: Float32Array.from(cl.velocity),
  };

  try {
    // V_UsePrediction() is false on a lockstep step: the WinQuake path
    hostTiming.hostStepped = true;
    cl.time = 1.25;
    cl.velocity[0] = 320;
    cl.velocity[1] = 0;

    cvarSet("cl_bobcycle", "0.6");
    const bob = view.vCalcBob(0.05);
    assertEqual(
      Number.isFinite(bob) && bob !== 0,
      true,
      "bob with cl_bobcycle 0.6",
    );

    cvarSet("cl_bobcycle", "0");
    assertEqual(view.vCalcBob(0.05), 0, "bob with cl_bobcycle 0");
  } finally {
    cvarSet("cl_bobcycle", saved.cycle);
    hostTiming.hostStepped = false;
    cls.demoplayback = saved.demo;
    cl.time = saved.time;
    cl.velocity.set(saved.velocity);
  }
});

// One plane at x = wallx: empty in front (x > wallx), solid behind.
function wallHull(wallx: number) {
  return makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [{
      planenum: 0,
      children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
    }],
    planes: [{ type: 0, dist: wallx, normal: new Float32Array([1, 0, 0]) }],
  });
}

Deno.test("Chase_Update stops the camera at a wall", () => {
  chaseInit();

  const saved = {
    worldmodel: cl.worldmodel,
    viewangles: Float32Array.from(cl.viewangles),
    vieworg: Float32Array.from(rRefdef.vieworg),
    refangles: Float32Array.from(rRefdef.viewangles),
  };

  try {
    // looking along +x, so chase_back 100 puts the camera at x = -100
    cl.viewangles.fill(0);

    cl.worldmodel = hullModel([wallHull(-1000)]);
    rRefdef.vieworg.fill(0);
    chaseUpdate();
    assertNear(rRefdef.vieworg[0], -100, 1e-4, "open camera x");
    assertNear(rRefdef.vieworg[2], 16, 1e-4, "open camera z");

    cl.worldmodel = hullModel([wallHull(-64)]);
    rRefdef.vieworg.fill(0);
    chaseUpdate();
    // svRecursiveHullCheck stops DIST_EPSILON in front of the plane
    assertNear(rRefdef.vieworg[0], -64 + 0.03125, 1e-3, "walled camera x");
    assertEqual(
      rRefdef.vieworg[2] > 0 && rRefdef.vieworg[2] < 16,
      true,
      "walled camera z on the trace",
    );
  } finally {
    cl.worldmodel = saved.worldmodel;
    cl.viewangles.set(saved.viewangles);
    rRefdef.vieworg.set(saved.vieworg);
    rRefdef.viewangles.set(saved.refangles);
  }
});

Deno.test("chase_right moves the chase camera to the player's right", () => {
  chaseInit();

  const saved = {
    chaseRight: chase_right.string,
    worldmodel: cl.worldmodel,
    viewangles: Float32Array.from(cl.viewangles),
    vieworg: Float32Array.from(rRefdef.vieworg),
    refangles: Float32Array.from(rRefdef.viewangles),
  };

  try {
    cvarSetValue("chase_right", 16);
    // looking along +x, where the player's right is -y
    cl.viewangles.fill(0);
    cl.worldmodel = null;
    rRefdef.vieworg.fill(0);
    chaseUpdate();
    assertNear(rRefdef.vieworg[1], -16, 1e-4, "camera y");
  } finally {
    cvarSetValue("chase_right", Number(saved.chaseRight));
    cl.worldmodel = saved.worldmodel;
    cl.viewangles.set(saved.viewangles);
    rRefdef.vieworg.set(saved.vieworg);
    rRefdef.viewangles.set(saved.refangles);
  }
});

/** How many efrags an entity's or the free chain holds */
function chainLength(ef: Efrag | null): number {
  let n = 0;
  for (; ef !== null; ef = ef.entnext) n++;
  return n;
}

Deno.test("efrags are allocated on demand once the pool is used up", () => {
  const saved = { free: cl.freeEfrags, worldmodel: cl.worldmodel };
  const worldmodel = makeBrushModel({ root: { contents: CONTENTS_EMPTY } });
  const ent = new engine_defs.Entity();
  ent.model = hullModel([], {
    mins: new Float32Array([-8, -8, -8]),
    maxs: new Float32Array([8, 8, 8]),
  });

  try {
    rEfragInit(cl);
    cl.worldmodel = worldmodel;
    cl.freeEfrags = null;

    rAddEfrags(ent);

    assertEqual(
      ent.efrag !== null && ent.efrag.entity === ent,
      true,
      "entity efrag",
    );
    assertEqual(worldmodel.leafs?.efrags?.[1], ent.efrag, "leaf efrag");
    assertEqual(
      chainLength(cl.freeEfrags),
      127,
      "efrags left from the new batch",
    );
  } finally {
    cl.freeEfrags = saved.free;
    cl.worldmodel = saved.worldmodel;
  }
});

Deno.test("stair smoothing is skipped in noclip", () => {
  if (cvarFindVar("cl_bobcycle") === null) {
    view.vInit();
  }

  const ent = client.clEntities[1];
  const pplayer = clGetPredictedPlayer(0);
  const saved = {
    viewentity: cl.viewentity,
    onground: cl.onground,
    time: cl.time,
    oldtime: cl.oldtime,
    viewheight: cl.viewheight,
    origin: Float32Array.from(ent.origin),
    flags: pplayer !== null ? pplayer.flags : 0,
    vieworg: Float32Array.from(rRefdef.vieworg),
    refangles: Float32Array.from(rRefdef.viewangles),
  };
  const setNoclip = (flags: number) =>
    clSetPlayerInfo(
      0,
      ent.origin,
      cl.velocity,
      0,
      flags,
      0,
      0,
      0,
      0,
      null,
      0,
      0,
    );

  // Step up 10 units while on the ground; returns how far the view lags.
  const stepLag = () => {
    ent.origin.fill(0);
    cl.onground = false;
    view.vCalcRefdef(); // settles the smoothing at z 0
    ent.origin[2] = 10;
    cl.onground = true;
    view.vCalcRefdef();
    return 10 + cl.viewheight - rRefdef.vieworg[2];
  };

  try {
    hostTiming.hostStepped = true; // the WinQuake path: cl.onground and the entity origin
    cl.viewentity = 1;
    cl.viewheight = 22;
    cl.time = 2;
    cl.oldtime = 1.99;

    setNoclip(0);
    assertEqual(stepLag() > 9, true, "walking lags the view behind the step");

    setNoclip(PF_NOCLIP);
    assertNear(stepLag(), 0, 1, "noclip view lag");
  } finally {
    setNoclip(saved.flags);
    hostTiming.hostStepped = false;
    cl.viewentity = saved.viewentity;
    cl.onground = saved.onground;
    cl.time = saved.time;
    cl.oldtime = saved.oldtime;
    cl.viewheight = saved.viewheight;
    ent.origin.set(saved.origin);
    rRefdef.vieworg.set(saved.vieworg);
    rRefdef.viewangles.set(saved.refangles);
  }
});

Deno.test("QuakeSpasm r_viewmodel_quake 0 drops id's gun height fudge", () => {
  if (cvarFindVar("cl_bobcycle") === null) {
    view.vInit();
  }
  if (cvarFindVar("r_viewmodel_quake") === null) {
    throw new Error("V_Init did not register r_viewmodel_quake");
  }

  const ent = client.clEntities[1];
  const saved = {
    viewentity: cl.viewentity,
    onground: cl.onground,
    time: cl.time,
    oldtime: cl.oldtime,
    viewheight: cl.viewheight,
    origin: Float32Array.from(ent.origin),
    vieworg: Float32Array.from(rRefdef.vieworg),
    refangles: Float32Array.from(rRefdef.viewangles),
    viewsize: scr_viewsize.value,
  };

  const gunZ = () => {
    view.vCalcRefdef();
    return cl.viewent.origin[2] - rRefdef.vieworg[2];
  };

  try {
    hostTiming.hostStepped = true;
    cl.viewentity = 1;
    cl.viewheight = 22;
    cl.onground = false;
    cl.time = 2;
    cl.oldtime = 1.99;
    ent.origin.fill(0);
    scr_viewsize.value = 100;

    assertEqual(view.r_viewmodel_quake.string, "1", "default keeps id's view");
    const fudged = gunZ();
    cvarSet("r_viewmodel_quake", "0");
    assertNear(fudged - gunZ(), 2, 1e-4, "viewsize 100 raises the gun by 2");
  } finally {
    cvarSet("r_viewmodel_quake", "1");
    scr_viewsize.value = saved.viewsize;
    hostTiming.hostStepped = false;
    cl.viewentity = saved.viewentity;
    cl.onground = saved.onground;
    cl.time = saved.time;
    cl.oldtime = saved.oldtime;
    cl.viewheight = saved.viewheight;
    ent.origin.set(saved.origin);
    rRefdef.vieworg.set(saved.vieworg);
    rRefdef.viewangles.set(saved.refangles);
  }
});

const { CSHIFT_CONTENTS } = client;

const { CONTENTS_SKY, CONTENTS_WATER } = await import(
  "../../../src/sim/model/bspfile.ts"
);

Deno.test("sky contents give no colour shift", () => {
  const shift = cl.cshifts[CSHIFT_CONTENTS];
  vSetContentsColor(CONTENTS_WATER);
  assertEqual(shift.percent > 0, true, "water tints");
  vSetContentsColor(CONTENTS_SKY);
  assertEqual(shift.percent, 0, "sky does not");
  vSetContentsColor(CONTENTS_EMPTY);
});

Deno.test("intermission screen is centred and the status bar is hidden", () => {
  const pics: { x?: number; y?: number; name: string }[] = [];
  const record = (x: number, y: number, pic: ClientPic) =>
    pics.push({ x, y, name: picName(pic) });
  const fakeCl = {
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
    intermission: 1,
    completedTime: 75,
  };
  const hadWindow = "window" in globalThis; // gl_draw's virtual size reads it
  using _window = hadWindow ?
    null :
    stubGlobal("window", { devicePixelRatio: 1 });
  let restoreCl = () => {};
  try {
    restoreCl = TC_Set(cl, fakeCl);
    TC_BindClient({
      drawPic: record,
      drawTransPic: record,
      drawCharacter: () => pics.push({ name: "char" }),
      drawFill: () => pics.push({ name: "fill" }),
      drawCachePic: (name: string) => new NamedPic(name),
    });

    sbar.sbarIntermissionOverlay();
    const complete = required(
      pics.find((p) => p.name === "gfx/complete.lmp"),
      "gfx/complete.lmp drawn",
    );
    assertEqual(
      complete.x,
      ((drawGetVirtualWidth() - 320) >> 1) + 64,
      "complete.lmp x",
    );
    assertEqual(
      complete.y,
      ((drawGetVirtualHeight() - 200) >> 1) + 24,
      "complete.lmp y",
    );

    pics.length = 0;
    sbarState.sbLines = 48;
    sbar.sbarDraw();
    assertEqual(pics.length, 0, "Sbar_Draw draws nothing during intermission");
  } finally {
    sbarState.sbLines = 0;
    restoreCl();
    TC_BindClient();
  }
});

// QuakeSpasm's gl_cshiftpercent_contents/_damage/_bonus/_powerup scale each
// colour shift on top of gl_cshiftpercent.

if (cvarFindVar("gl_cshiftpercent_damage") === null) {
  vInit();
}

Deno.test("gl_cshiftpercent_* scale each colour shift", () => {
  const saved = cl.cshifts.map((c) => c.percent);
  try {
    for (let i = 0; i < NUM_CSHIFTS; i++) {
      cl.cshifts[i].percent = 0;
    }
    cl.cshifts[CSHIFT_DAMAGE].percent = 102;

    vCalcBlend();
    assertNear(vBlend[3], 102 / 255, 1e-5, "all at 100: id blend");

    cvarSetValue("gl_cshiftpercent_damage", 50);
    vCalcBlend();
    assertNear(vBlend[3], 51 / 255, 1e-5, "damage at 50%");

    cvarSetValue("gl_cshiftpercent", 50);
    vCalcBlend();
    assertNear(
      vBlend[3],
      25.5 / 255,
      1e-5,
      "multiplies with gl_cshiftpercent",
    );

    cvarSetValue("gl_cshiftpercent_contents", 0); // other types are unaffected
    vCalcBlend();
    assertNear(
      vBlend[3],
      25.5 / 255,
      1e-5,
      "contents cvar leaves damage alone",
    );

    cl.cshifts[CSHIFT_CONTENTS].percent = 128;
    vCalcBlend();
    assertNear(vBlend[3], 25.5 / 255, 1e-5, "contents at 0% adds nothing");
  } finally {
    for (
      const name of [
        "gl_cshiftpercent",
        "gl_cshiftpercent_contents",
        "gl_cshiftpercent_damage",
      ]
    ) {
      cvarSetValue(name, 100);
    }
    saved.forEach((p, i) => cl.cshifts[i].percent = p);
    vCalcBlend();
  }
});

Deno.test("only the contents' colour shift applies during intermission", () => {
  const saved = cl.cshifts.map((c) => c.percent);
  const savedIntermission = cl.intermission;
  try {
    for (let i = 0; i < NUM_CSHIFTS; i++) {
      cl.cshifts[i].percent = 0;
    }
    cl.cshifts[CSHIFT_DAMAGE].percent = 102;
    cl.cshifts[CSHIFT_POWERUP].percent = 102;
    cl.intermission = 0;
    vCalcBlend();
    assertNear(vBlend[3], 1 - (1 - 0.4) ** 2, 1e-5, "in play both apply");

    cl.intermission = 1;
    vCalcBlend();
    assertNear(vBlend[3], 0, 1e-6, "no damage or powerup tint");

    cl.cshifts[CSHIFT_CONTENTS].percent = 128;
    vCalcBlend();
    assertNear(vBlend[3], 128 / 255, 1e-5, "contents still tints");
  } finally {
    cl.intermission = savedIntermission;
    saved.forEach((p, i) => cl.cshifts[i].percent = p);
    vCalcBlend();
  }
});

cvarRegisterVariable(v_gunkick);

function kick(mode: number) {
  cvarSetValue("v_gunkick", mode);
  const angles = new Float32Array(3);
  vAddPunchAngles(angles);
  return angles[0];
}

Deno.test("v_gunkick 0, 1 and 2", () => {
  const saved = { time: cl.time, punch: Float32Array.from(cl.punchangle) };
  try {
    vResetPunchAngles();
    cl.time = 5;
    cl.punchangle.set([-4, 0, 0]);
    vUpdatePunchAngles(); // a shot arrives at t = 5

    assertNear(kick(0), 0, 1e-4, "v_gunkick 0 has no kick");
    assertNear(kick(1), -4, 1e-4, "v_gunkick 1 adds the server punchangle");
    assertNear(kick(2), 0, 1e-4, "v_gunkick 2 starts from the previous punch");
    cl.time = 5.05;
    assertNear(kick(2), -2, 1e-4, "halfway through the lerp");
    cl.time = 5.2;
    assertNear(kick(2), -4, 1e-4, "lerp complete");

    cl.punchangle.set([-2, 0, 0]);
    vUpdatePunchAngles(); // decaying punch at t = 5.2
    assertNear(kick(2), -4, 1e-4, "next update starts from the last one");

    vUpdatePunchAngles(); // unchanged: the lerp time is kept
    cl.time = 5.3;
    assertNear(kick(2), -2, 1e-4, "unchanged punch does not restart the lerp");
  } finally {
    cvarSetValue("v_gunkick", 1);
    cl.time = saved.time;
    cl.punchangle.set(saved.punch);
    vResetPunchAngles();
  }
});

Deno.test("svc_clientdata feeds the lerped kick and V_ResetPunchAngles clears it", () => {
  const saved = {
    time: cl.time,
    items: cl.items,
    stats: Int32Array.from(cl.stats),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    onground: cl.onground,
    inwater: cl.inwater,
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };
  try {
    vResetPunchAngles();
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    // punchangle[0] = -4, then items, health, ammo, four ammo counts, weapon
    net_framing.netMessage.cursize = 17;
    net_framing.netMessage.data[0] = 256 - 4;
    common.msgBeginReading();
    cl.time = 7;
    clParseClientdata(SU_PUNCH1);

    cl.time = 7.1;
    assertNear(kick(2), -4, 1e-4, "parsed punch reaches v_gunkick 2");

    vResetPunchAngles(); // clClearState
    assertNear(kick(2), 0, 1e-4, "reset clears the previous and current punch");
  } finally {
    cvarSetValue("v_gunkick", 1);
    cl.time = saved.time;
    cl.items = saved.items;
    cl.stats.set(saved.stats);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.onground = saved.onground;
    cl.inwater = saved.inwater;
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
    vResetPunchAngles();
  }
});

/** The next frame, 0.05 seconds on, with `views` views of the player */
function playerViews(views: number): { eye: number; pitch: number }[] {
  hostTiming.hostFramecount++;
  cl.oldtime = cl.time;
  cl.time += 0.05;
  return Array.from({ length: views }, () => {
    view.vCalcViewRefdef(false);
    return { eye: rRefdef.vieworg[2], pitch: rRefdef.viewangles[0] };
  });
}

/**
 * Runs fn as the predicted player of a remote server, standing at the origin
 * on the ground in a running game, 0.05 seconds a frame
 */
function predicted(fn: () => void): void {
  if (cvarFindVar("cl_bobcycle") === null) view.vInit();
  const undo = [
    TC_Set(cl, {
      paused: 0,
      intermission: 0,
      viewentity: 1,
      playerentity: 1,
      viewheight: 22,
      time: 2,
      oldtime: 1.95,
      onground: false,
      nodrift: false,
      idealpitch: 0,
      pitchvel: 0,
    }),
    TC_Set(cls, { demoplayback: false }),
    // hostFramecount isn't put back: the next test's first frame is a new one
    TC_Set(hostTiming, { hostStepped: false, hostFrametime: 0.05 }),
    TC_Set(clState, { clPredictionActive: true, clSimonground: 0 }),
  ];
  const vectors = [
    clSimorg,
    clSimvel,
    cl.viewangles,
    rRefdef.vieworg,
    rRefdef.viewangles,
  ];
  const values = vectors.map((v) => Float32Array.from(v));
  try {
    clSimorg.fill(0);
    clSimvel.fill(0);
    cl.viewangles.fill(0);
    fn();
  } finally {
    vectors.forEach((v, i) => v.set(values[i]));
    for (const restore of undo.reverse()) restore();
  }
}

Deno.test("a predicted player's bob stands still while paused", () => {
  predicted(() => {
    clSimvel[0] = 100; // slow enough for no limit on the bob
    const eye = () => {
      hostTiming.hostFramecount++;
      view.vCalcViewRefdef(false);
      return rRefdef.vieworg[2];
    };
    const first = eye();
    const running = eye();
    assertEqual(running !== first, true, "it bobs while running");
    cl.paused = 1;
    for (let i = 0; i < 3; i++) {
      assertEqual(eye(), running, "paused frame " + i);
    }
  });
});

Deno.test("a frame's second view of a running player bobs no further", () => {
  predicted(() => {
    clSimvel[0] = 100; // slow enough for no limit on the bob
    const [one, two] = playerViews(2);
    assertEqual(two.eye, one.eye, "the same eye");
    assertEqual(playerViews(1)[0].eye !== one.eye, true, "the next frame's");
  });
});

Deno.test("a frame's second view climbs a stair no further", () => {
  predicted(() => {
    playerViews(1); // settles the smoothing at z 0
    const start = rRefdef.vieworg[2];
    clSimorg[2] = 10;
    // 80 units a second
    for (const climbed of [4, 8]) {
      for (const { eye } of playerViews(2)) {
        assertNear(eye - start, climbed, 1e-3, "climbed");
      }
    }
  });
});

Deno.test("a frame's second view drifts the pitch no further", () => {
  predicted(() => {
    cl.onground = true;
    cl.idealpitch = -20;
    cl.pitchvel = 100;
    const [one, two] = playerViews(2);
    assertNear(one.pitch, -5, 1e-3, "one frame's drift");
    assertEqual(two.pitch, one.pitch, "the same pitch");
    assertEqual(playerViews(1)[0].pitch < one.pitch, true, "the next frame's");
  });
});

Deno.test("a frame's second view levels a portal's roll no further", () => {
  predicted(() => {
    clResetPrediction();
    const health = cl.stats[STAT_HEALTH];
    cl.stats[STAT_HEALTH] = 100;
    const half = Math.PI / 9; // a crossing that rolls the view 40 degrees
    const turn = [Math.sin(half), 0, 0, Math.cos(half)];
    clTeleportNote(1, 1, [TURN_PORTAL], [0], turn, null);
    const ease = Math.exp(-0.05 / 0.12);
    const roll = (views: number) => {
      playerViews(views);
      return rRefdef.viewangles[2];
    };
    try {
      const one = roll(1);
      assertNear(Math.abs(one), 40 * ease, 0.05, "eased");
      assertNear(roll(2), one * ease, 0.05, "two views, one step");
      assertNear(roll(1), one * ease * ease, 0.05, "the next frame's");
    } finally {
      clResetPrediction();
      cl.stats[STAT_HEALTH] = health;
    }
  });
});

Deno.test("a draw with no time leaves the step to the frame", () => {
  predicted(() => {
    cl.onground = true;
    cl.idealpitch = -20;
    cl.pitchvel = 100;
    // as a dev session's frozen draw: after the last frame's count went up
    hostTiming.hostFramecount++;
    hostTiming.hostFrametime = 0;
    view.vCalcViewRefdef(false);
    assertNear(rRefdef.viewangles[0], 0, 1e-3, "the frozen draw");
    hostTiming.hostFrametime = 0.05;
    view.vCalcViewRefdef(false);
    assertNear(rRefdef.viewangles[0], -5, 1e-3, "the frame's drift");
  });
});

Deno.test("the engine's own view is frozen while paused, and only then", () => {
  predicted(() => {
    const eyeX = (x: number) => {
      clSimorg[0] = x;
      view.vRenderView();
      return rRefdef.vieworg[0];
    };
    assertNear(eyeX(100), 100, 0.1, "running");
    cl.paused = 1;
    assertNear(eyeX(200), 100, 0.1, "paused");
    cl.paused = 0;
    assertNear(eyeX(200), 200, 0.1, "running again");
  });
});

Deno.test("the player's body pitches a third of the view, and the view the whole", () => {
  if (cvarFindVar("cl_bobcycle") === null) view.vInit();
  const ent = client.clEntities[1];
  const undo = [
    TC_Set(cl, {
      paused: 0,
      viewentity: 1,
      playerentity: 1,
      viewheight: 22,
      onground: false,
      time: 2,
      oldtime: 1.99,
    }),
    TC_Set(hostTiming, { hostStepped: true }), // unpredicted, as id's view
  ];
  const vectors = [
    cl.viewangles,
    cl.velocity,
    ent.angles,
    ent.origin,
    rRefdef.vieworg,
    rRefdef.viewangles,
  ];
  const values = vectors.map((v) => Float32Array.from(v));
  const health = cl.stats[STAT_HEALTH];
  try {
    cl.stats[STAT_HEALTH] = 100;
    cl.velocity.set([150, -100, 0]);
    ent.origin.fill(0);
    for (const pitch of [60, -60]) {
      cl.viewangles.set([pitch, 70, 20]); // rolled, or the pitch has no part
      ent.angles.set([0, 0, 8]); // the relink's lean
      cvarSet("scr_ofsx", "0");
      view.vCalcRefdef();
      assertNear(ent.angles[0], -pitch / 3, 1e-4, "the body's pitch");
      assertEqual(ent.angles[1], 70, "its yaw");
      assertEqual(ent.angles[2], 8, "its lean");
      assertNear(rRefdef.viewangles[0], pitch, 1e-4, "the view's pitch");
      // the view rolls by its own angles, not the body's
      const roll = 20 + vCalcRoll([pitch, 70, 20], cl.velocity);
      assertNear(rRefdef.viewangles[2], roll, 1e-4, "the view's roll");
      // an offset along the view goes by its whole pitch
      const height = rRefdef.vieworg[2];
      cvarSet("scr_ofsx", "4");
      view.vCalcRefdef();
      const down = 4 * Math.sin(pitch * Math.PI / 180);
      assertNear(height - rRefdef.vieworg[2], down, 1e-3, "scr_ofsx");
    }
  } finally {
    cvarSet("scr_ofsx", "0");
    cl.stats[STAT_HEALTH] = health;
    vectors.forEach((v, i) => v.set(values[i]));
    for (const restore of undo.reverse()) restore();
  }
});

Deno.test("a hit kicks by the view's own angles, a camera's and a predicted player's too", () => {
  if (cvarFindVar("cl_bobcycle") === null) view.vInit();
  const [, player, camera] = client.clEntities;
  const undo = [
    TC_Set(cl, { paused: 0, viewentity: 1, playerentity: 1, protocol: 15 }),
    TC_Set(cls, { demoplayback: false }),
    TC_Set(clState, { clPredictionActive: true }),
    TC_Set(hostTiming, { hostStepped: true }), // unpredicted
    TC_Set(msgState, {
      netMessage: net_framing.netMessage,
      msgCoordMode: common.MSG_COORD_16,
    }),
    TC_Set(net_framing.netMessage, {
      data: new Uint8Array(64),
      maxsize: 64,
      cursize: 8,
    }),
  ];
  const vectors = [
    cl.viewangles,
    cl.velocity,
    player.angles,
    player.origin,
    camera.angles,
    camera.origin,
    clSimangles,
    clSimorg,
    clSimvel,
    rRefdef.vieworg,
    rRefdef.viewangles,
  ];
  const values = vectors.map((v) => Float32Array.from(v));
  const health = cl.stats[STAT_HEALTH];
  const flash = cl.cshifts[CSHIFT_DAMAGE].percent;
  const forward = new Float32Array(3);
  const right = new Float32Array(3);
  const up = new Float32Array(3);
  const draw = () => {
    hostTiming.hostFramecount++;
    view.vCalcRefdef();
    return Float32Array.from(rRefdef.viewangles);
  };
  try {
    cl.stats[STAT_HEALTH] = 100;
    cl.velocity.fill(0);
    cl.viewangles.set([60, 30, 0]);
    for (const ent of [player, camera]) ent.origin.fill(0);
    player.angles.set([0, 0, 8]); // its lean isn't the view's
    camera.angles.set([10, 200, 8]); // its own, until it has had a view
    // what prediction has of the player, apart from the rest
    clSimangles.set([-40, 100, 0]);
    clSimorg.set([64, 0, 0]);
    clSimvel.set([100, 0, 0]); // to the right of the predicted view
    for (const name of ["the player", "a camera", "a predicted player"]) {
      const predicts = name === "a predicted player";
      const num = name === "a camera" ? 2 : 1;
      hostTiming.hostStepped = predicts === false;
      angleVectors(
        predicts ? clSimangles : cl.viewangles,
        forward,
        right,
        up,
      );
      view.vResetEffects();
      cl.viewentity = 1;
      const still = draw();
      const roll = predicts ? vCalcRoll(clSimangles, clSimvel) : 0;
      assertEqual(roll !== 0, predicts, name + " strafes");
      assertNear(still[2], roll, 1e-4, name + ": the still view's roll");
      cl.viewentity = num;
      // 20 of armour and 40 of blood, from (32, 0, 24): 0.8, 0, 0.6 away, or
      // -0.8, 0, 0.6 from where the player is predicted
      const x = predicts ? -0.8 : 0.8;
      net_framing.netMessage.data.set([20, 40, 0, 1, 0, 0, 192, 0]);
      common.msgBeginReading();
      view.vParseDamage();
      const hit = draw();
      const kick = (axis: Float32Array) =>
        30 * 0.6 * (x * axis[0] + 0.6 * axis[2]);
      assertNear(hit[0] - still[0], kick(forward), 1e-3, name + ": pitch");
      assertNear(hit[2] - still[2], kick(right), 1e-3, name + ": roll");
    }
  } finally {
    view.vResetEffects();
    cl.cshifts[CSHIFT_DAMAGE].percent = flash;
    cl.stats[STAT_HEALTH] = health;
    vectors.forEach((v, i) => v.set(values[i]));
    for (const restore of undo.reverse()) restore();
  }
});

Deno.test("the view cvars Ironwail archives are saved in config.cfg", () => {
  view.vInit();
  for (
    const name of [
      "cl_bob",
      "cl_rollangle",
      "gl_cshiftpercent",
      "gl_cshiftpercent_contents",
      "gl_cshiftpercent_damage",
      "gl_cshiftpercent_bonus",
      "gl_cshiftpercent_powerup",
    ]
  ) {
    assertEqual(cvarFindVar(name)?.archive, true, name);
  }
});
