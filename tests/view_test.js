// view.ts and the view's neighbours: bobbing, stair smoothing, the gun,
// colour shifts, the chase camera, efrags and the client's entity limits.
import { assertEqual, assertNear } from "./assert.js";
import { sbar_state } from "../src/games/quake/sbar_state.ts";
import { TC_BindClient, TC_Set } from "./client_bind.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const view = await import("../src/core/client/view.ts");
const { scr_viewsize } = await import("../src/core/client/gl_screen.ts");
const { Chase_Init, Chase_Update } = await import(
  "../src/core/client/chase.ts"
);
const client = await import("../src/core/client/client.ts");
const { V_SetContentsColor } = await import("../src/core/client/view.ts");
const sbar = await import("../src/games/quake/sbar.ts");
const { Draw_GetVirtualWidth, Draw_GetVirtualHeight } = await import(
  "../src/core/gl_draw.ts"
);

const { cl, cls } = client;

const { sv } = await import("../src/core/server/server.ts");

const { r_refdef } = await import("../src/core/render.ts");

const { Cvar_FindVar, Cvar_Set } = await import("../src/core/cvar.ts");

const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../src/core/bspfile.ts"
);

const gl_rmain = await import("../src/render/gl_rmain.ts");

const gl_rlight = await import("../src/render/gl_rlight.ts");

const { PF_NOCLIP } = await import("../src/games/quake/protocol.ts");

const { CL_SetPlayerInfo, CL_GetPredictedPlayer } = await import(
  "../src/core/client/cl_pred.ts"
);

const { R_AddEfrags, R_Efrag_SetExternals } = await import(
  "../src/core/gl_refrag.ts"
);

Deno.test("MAX_DLIGHTS and MAX_VISEDICTS have one definition", () => {
  assertEqual(gl_rmain.MAX_DLIGHTS, client.MAX_DLIGHTS, "gl_rmain MAX_DLIGHTS");
  assertEqual(
    gl_rlight.MAX_DLIGHTS,
    client.MAX_DLIGHTS,
    "gl_rlight MAX_DLIGHTS",
  );
  assertEqual(
    gl_rmain.MAX_VISEDICTS,
    client.MAX_VISEDICTS,
    "gl_rmain MAX_VISEDICTS",
  );
  assertEqual(client.cl_dlights.length, client.MAX_DLIGHTS, "cl_dlights size");
  assertEqual(
    client.cl_visedicts.length,
    client.MAX_VISEDICTS,
    "cl_visedicts size",
  );
  assertEqual(
    client.cl_static_entities.length,
    client.MAX_STATIC_ENTITIES,
    "cl_static_entities size",
  );
});

Deno.test("cl_bobcycle 0 does not bob", () => {
  if (Cvar_FindVar("cl_bobcycle") === null) {
    view.V_Init();
  }

  const cycle = Cvar_FindVar("cl_bobcycle");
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

    Cvar_Set("cl_bobcycle", "0.6");
    const bob = view.V_CalcBob();
    assertEqual(
      Number.isFinite(bob) && bob !== 0,
      true,
      "bob with cl_bobcycle 0.6",
    );

    Cvar_Set("cl_bobcycle", "0");
    assertEqual(view.V_CalcBob(), 0, "bob with cl_bobcycle 0");
  } finally {
    Cvar_Set("cl_bobcycle", saved.cycle);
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
  Chase_Init();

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
    Chase_Update();
    assertNear(r_refdef.vieworg[0], -100, 1e-4, "open camera x");
    assertNear(r_refdef.vieworg[2], 16, 1e-4, "open camera z");

    cl.worldmodel = { hulls: [wallHull(-64)] };
    r_refdef.vieworg.fill(0);
    Chase_Update();
    // SV_RecursiveHullCheck stops DIST_EPSILON in front of the plane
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

Deno.test("efrags are allocated on demand once the pool is used up", () => {
  const saved = { free: cl.free_efrags, worldmodel: cl.worldmodel };
  const leaf = { contents: CONTENTS_EMPTY, efrags: null };
  const ent = new client.entity_t();
  ent.model = {
    mins: new Float32Array([-8, -8, -8]),
    maxs: new Float32Array([8, 8, 8]),
  };

  try {
    R_Efrag_SetExternals({ cl });
    cl.worldmodel = { nodes: [leaf] };
    cl.free_efrags = null;

    R_AddEfrags(ent);

    assertEqual(
      ent.efrag !== null && ent.efrag.entity === ent,
      true,
      "entity efrag",
    );
    assertEqual(leaf.efrags, ent.efrag, "leaf efrag");
    let free = 0;
    for (let ef = cl.free_efrags; ef !== null; ef = ef.entnext) {
      free++;
    }
    assertEqual(free, 127, "efrags left from the new batch");
  } finally {
    cl.free_efrags = saved.free;
    cl.worldmodel = saved.worldmodel;
  }
});

Deno.test("stair smoothing is skipped in noclip", () => {
  if (Cvar_FindVar("cl_bobcycle") === null) {
    view.V_Init();
  }

  const ent = client.cl_entities[1];
  const pplayer = CL_GetPredictedPlayer(0);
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
    CL_SetPlayerInfo(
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
    view.V_CalcRefdef(); // settles the smoothing at z 0
    ent.origin[2] = 10;
    cl.onground = true;
    view.V_CalcRefdef();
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
  if (Cvar_FindVar("cl_bobcycle") === null) {
    view.V_Init();
  }
  if (Cvar_FindVar("r_viewmodel_quake") === null) {
    throw new Error("V_Init did not register r_viewmodel_quake");
  }

  const ent = client.cl_entities[1];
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
    view.V_CalcRefdef();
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
    Cvar_Set("r_viewmodel_quake", "0");
    assertNear(fudged - gunZ(), 2, 1e-4, "viewsize 100 raises the gun by 2");
  } finally {
    Cvar_Set("r_viewmodel_quake", "1");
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

const { CONTENTS_SKY, CONTENTS_WATER } = await import("../src/core/bspfile.ts");

Deno.test("sky contents give no colour shift", () => {
  const shift = cl.cshifts[CSHIFT_CONTENTS];
  V_SetContentsColor(CONTENTS_WATER);
  assertEqual(shift.percent > 0, true, "water tints");
  V_SetContentsColor(CONTENTS_SKY);
  assertEqual(shift.percent, 0, "sky does not");
  V_SetContentsColor(CONTENTS_EMPTY);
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
    item_gettime: new Float32Array(32),
    viewentity: 0,
    intermission: 1,
    completed_time: 75,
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
