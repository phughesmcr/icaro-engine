// view.ts and the view's neighbours: bobbing, stair smoothing, the gun and
// its kick, colour shifts and their percentages, the chase camera, efrags and
// the client's entity limits.
import { assertEqual, assertNear } from "../../support/assert.js";
import { sbar_state } from "../../../src/games/quake/sbar_state.ts";
import { TC_BindClient, TC_Set } from "../../support/client_bind.js";
import { msgState } from "../../../src/core/common/msg_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const view = await import("../../../src/core/client/view.ts");
const { scr_viewsize } = await import("../../../src/core/draw/scr_state.ts");
const { chaseInit, chaseUpdate, chase_right } = await import(
  "../../../src/core/client/chase.ts"
);
const client = await import("../../../src/core/client/client.ts");
const engine_defs = await import("../../../src/core/common/engine_defs.ts");
const {
  vSetContentsColor,
  vCalcBlend,
  vInit,
  vAddPunchAngles,
  vUpdatePunchAngles,
  vResetPunchAngles,
  v_gunkick,
} = await import("../../../src/core/client/view.ts");
const { vBlend } = await import("../../../src/core/client/cl_frame.ts");
const sbar = await import("../../../src/games/quake/sbar.ts");
const { Draw_GetVirtualWidth, Draw_GetVirtualHeight } = await import(
  "../../../src/core/draw/gl_draw.ts"
);
const { CSHIFT_DAMAGE, NUM_CSHIFTS } = await import(
  "../../../src/core/client/client.ts"
);
const { cvarSetValue, cvarRegisterVariable } = await import(
  "../../../src/core/console/cvar.ts"
);
const { clParseClientdata } = await import(
  "../../../src/core/client/cl_parse.ts"
);
const net_framing = await import("../../../src/platform/net/net_framing.ts");
const common = await import("../../../src/core/common/common.ts");
const { SU_PUNCH1 } = await import("../../../src/games/shared/protocol.ts");

const { cl, cls } = client;

const { sv } = await import("../../../src/core/server/server.ts");

const { r_refdef } = await import("../../../src/core/draw/render.ts");

const { cvarFindVar, cvarSet } = await import(
  "../../../src/core/console/cvar.ts"
);

const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../../src/core/model/bspfile.ts"
);

const { PF_NOCLIP } = await import("../../../src/games/shared/protocol.ts");

const { clSetPlayerInfo, clGetPredictedPlayer } = await import(
  "../../../src/core/client/cl_pred.ts"
);

const { R_AddEfrags, R_Efrag_Init } = await import(
  "../../../src/core/draw/gl_refrag.ts"
);

Deno.test("cl_bobcycle 0 does not bob", () => {
  if (cvarFindVar("cl_bobcycle") === null) {
    view.vInit();
  }

  const cycle = cvarFindVar("cl_bobcycle");
  const saved = {
    cycle: cycle.string,
    active: sv.active,
    demo: cls.demoplayback,
    time: cl.time,
    velocity: Float32Array.from(cl.velocity),
  };

  try {
    // V_UsePrediction() is false with a local server: the WinQuake path
    sv.active = true;
    cl.time = 1.25;
    cl.velocity[0] = 320;
    cl.velocity[1] = 0;

    cvarSet("cl_bobcycle", "0.6");
    const bob = view.vCalcBob();
    assertEqual(
      Number.isFinite(bob) && bob !== 0,
      true,
      "bob with cl_bobcycle 0.6",
    );

    cvarSet("cl_bobcycle", "0");
    assertEqual(view.vCalcBob(), 0, "bob with cl_bobcycle 0");
  } finally {
    cvarSet("cl_bobcycle", saved.cycle);
    sv.active = saved.active;
    cls.demoplayback = saved.demo;
    cl.time = saved.time;
    cl.velocity.set(saved.velocity);
  }
});

// One plane at x = wallx: empty in front (x > wallx), solid behind.
function wallHull(wallx) {
  return {
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [{
      planenum: 0,
      children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
    }],
    planes: [{ type: 0, dist: wallx, normal: new Float32Array([1, 0, 0]) }],
  };
}

Deno.test("Chase_Update stops the camera at a wall", () => {
  chaseInit();

  const saved = {
    worldmodel: cl.worldmodel,
    viewangles: Float32Array.from(cl.viewangles),
    vieworg: Float32Array.from(r_refdef.vieworg),
    refangles: Float32Array.from(r_refdef.viewangles),
  };

  try {
    // looking along +x, so chase_back 100 puts the camera at x = -100
    cl.viewangles.fill(0);

    cl.worldmodel = { hulls: [wallHull(-1000)] };
    r_refdef.vieworg.fill(0);
    chaseUpdate();
    assertNear(r_refdef.vieworg[0], -100, 1e-4, "open camera x");
    assertNear(r_refdef.vieworg[2], 16, 1e-4, "open camera z");

    cl.worldmodel = { hulls: [wallHull(-64)] };
    r_refdef.vieworg.fill(0);
    chaseUpdate();
    // svRecursiveHullCheck stops DIST_EPSILON in front of the plane
    assertNear(r_refdef.vieworg[0], -64 + 0.03125, 1e-3, "walled camera x");
    assertEqual(
      r_refdef.vieworg[2] > 0 && r_refdef.vieworg[2] < 16,
      true,
      "walled camera z on the trace",
    );
  } finally {
    cl.worldmodel = saved.worldmodel;
    cl.viewangles.set(saved.viewangles);
    r_refdef.vieworg.set(saved.vieworg);
    r_refdef.viewangles.set(saved.refangles);
  }
});

Deno.test("chase_right moves the chase camera to the player's right", () => {
  chaseInit();

  const saved = {
    chaseRight: chase_right.string,
    worldmodel: cl.worldmodel,
    viewangles: Float32Array.from(cl.viewangles),
    vieworg: Float32Array.from(r_refdef.vieworg),
    refangles: Float32Array.from(r_refdef.viewangles),
  };

  try {
    cvarSetValue("chase_right", 16);
    // looking along +x, where the player's right is -y
    cl.viewangles.fill(0);
    cl.worldmodel = null;
    r_refdef.vieworg.fill(0);
    chaseUpdate();
    assertNear(r_refdef.vieworg[1], -16, 1e-4, "camera y");
  } finally {
    cvarSetValue("chase_right", Number(saved.chaseRight));
    cl.worldmodel = saved.worldmodel;
    cl.viewangles.set(saved.viewangles);
    r_refdef.vieworg.set(saved.vieworg);
    r_refdef.viewangles.set(saved.refangles);
  }
});

Deno.test("efrags are allocated on demand once the pool is used up", () => {
  const saved = { free: cl.freeEfrags, worldmodel: cl.worldmodel };
  const leaf = { contents: CONTENTS_EMPTY, efrags: null };
  const ent = new engine_defs.Entity();
  ent.model = {
    mins: new Float32Array([-8, -8, -8]),
    maxs: new Float32Array([8, 8, 8]),
  };

  try {
    R_Efrag_Init(cl);
    cl.worldmodel = { nodes: [leaf] };
    cl.freeEfrags = null;

    R_AddEfrags(ent);

    assertEqual(
      ent.efrag !== null && ent.efrag.entity === ent,
      true,
      "entity efrag",
    );
    assertEqual(leaf.efrags, ent.efrag, "leaf efrag");
    let free = 0;
    for (let ef = cl.freeEfrags; ef !== null; ef = ef.entnext) {
      free++;
    }
    assertEqual(free, 127, "efrags left from the new batch");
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
    active: sv.active,
    viewentity: cl.viewentity,
    onground: cl.onground,
    time: cl.time,
    oldtime: cl.oldtime,
    viewheight: cl.viewheight,
    origin: Float32Array.from(ent.origin),
    flags: pplayer !== null ? pplayer.flags : 0,
    vieworg: Float32Array.from(r_refdef.vieworg),
    refangles: Float32Array.from(r_refdef.viewangles),
  };
  const setNoclip = (flags) =>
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
    return 10 + cl.viewheight - r_refdef.vieworg[2];
  };

  try {
    sv.active = true; // the WinQuake path: cl.onground and the entity origin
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
    sv.active = saved.active;
    cl.viewentity = saved.viewentity;
    cl.onground = saved.onground;
    cl.time = saved.time;
    cl.oldtime = saved.oldtime;
    cl.viewheight = saved.viewheight;
    ent.origin.set(saved.origin);
    r_refdef.vieworg.set(saved.vieworg);
    r_refdef.viewangles.set(saved.refangles);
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
    active: sv.active,
    viewentity: cl.viewentity,
    onground: cl.onground,
    time: cl.time,
    oldtime: cl.oldtime,
    viewheight: cl.viewheight,
    origin: Float32Array.from(ent.origin),
    vieworg: Float32Array.from(r_refdef.vieworg),
    refangles: Float32Array.from(r_refdef.viewangles),
    viewsize: scr_viewsize.value,
  };

  const gunZ = () => {
    view.vCalcRefdef();
    return cl.viewent.origin[2] - r_refdef.vieworg[2];
  };

  try {
    sv.active = true;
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
    sv.active = saved.active;
    cl.viewentity = saved.viewentity;
    cl.onground = saved.onground;
    cl.time = saved.time;
    cl.oldtime = saved.oldtime;
    cl.viewheight = saved.viewheight;
    ent.origin.set(saved.origin);
    r_refdef.vieworg.set(saved.vieworg);
    r_refdef.viewangles.set(saved.refangles);
  }
});

const { CSHIFT_CONTENTS } = client;

const { CONTENTS_SKY, CONTENTS_WATER } = await import(
  "../../../src/core/model/bspfile.ts"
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
  const pics = [];
  const record = (x, y, pic) => pics.push({ x, y, name: pic.name });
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
  if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };
  let restoreCl = () => {};
  try {
    restoreCl = TC_Set(cl, fakeCl);
    TC_BindClient({
      Draw_Pic: record,
      Draw_TransPic: record,
      Draw_Character: () => pics.push({ name: "char" }),
      Draw_Fill: () => pics.push({ name: "fill" }),
      Draw_CachePic: (name) => ({ name, width: 0, height: 0 }),
    });

    sbar.Sbar_IntermissionOverlay();
    const complete = pics.find((p) => p.name === "gfx/complete.lmp");
    assertEqual(
      complete.x,
      ((Draw_GetVirtualWidth() - 320) >> 1) + 64,
      "complete.lmp x",
    );
    assertEqual(
      complete.y,
      ((Draw_GetVirtualHeight() - 200) >> 1) + 24,
      "complete.lmp y",
    );

    pics.length = 0;
    sbar_state.sb_lines = 48;
    sbar.Sbar_Draw();
    assertEqual(pics.length, 0, "Sbar_Draw draws nothing during intermission");
  } finally {
    sbar_state.sb_lines = 0;
    restoreCl();
    TC_BindClient();
    if (!hadWindow) delete globalThis.window;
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

cvarRegisterVariable(v_gunkick);

function kick(mode) {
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
      data: net_framing.net_message.data,
      maxsize: net_framing.net_message.maxsize,
      cursize: net_framing.net_message.cursize,
    },
    commonMessage: msgState.net_message,
  };
  try {
    vResetPunchAngles();
    msgState.net_message = net_framing.net_message;
    net_framing.net_message.data = new Uint8Array(64);
    net_framing.net_message.maxsize = 64;
    // punchangle[0] = -4, then items, health, ammo, four ammo counts, weapon
    net_framing.net_message.cursize = 17;
    net_framing.net_message.data[0] = 256 - 4;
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
    net_framing.net_message.data = saved.message.data;
    net_framing.net_message.maxsize = saved.message.maxsize;
    net_framing.net_message.cursize = saved.message.cursize;
    msgState.net_message = saved.commonMessage;
    vResetPunchAngles();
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
