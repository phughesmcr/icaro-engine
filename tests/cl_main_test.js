// cl_main.ts: demo commands, entity lerp and nolerp.
import { assertEqual } from "./assert.js";
import { host_timing } from "../src/core/host_state.ts";
import { cl_state } from "../src/core/client/cl_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const { CL_ClearState, CL_Init, CL_LerpPoint, CL_RelinkEntities } =
  await import("../src/core/client/cl_main.ts");
const { Mod_FindName, mod_brush, mod_alias } = await import(
  "../src/core/gl_model.ts"
);
const { sv } = await import("../src/core/server/server.ts");
const { cls, cl, cl_entities } = await import("../src/core/client/client.ts");
const { TC_BindClientHost } = await import("./client_host_bind.js");
const cmd = await import("../src/core/cmd.ts");
const { HOST_NETINTERVAL } = await import("../src/core/host.ts");
const {
  CL_GetEntityFrame,
  CL_ResetPrediction,
  CL_SetPlayerInfo,
  CL_SetServerSequence,
  CL_SetValidSequence,
} = await import("../src/core/client/cl_pred.ts");
const { Cvar_FindVar, Cvar_RegisterVariable } = await import(
  "../src/core/cvar.ts"
);
const { PS_NOLERP, PS_BOX } = await import("../src/games/quake/protocol.ts");

// Bootstrap the client renderer graph in its established safe import order.
Deno.test("remote client state changes invalidate map-owned models", () => {
  const brush = Mod_FindName("__test_remote_clear_brush.bsp");
  const alias = Mod_FindName("__test_remote_clear_alias.mdl");
  const oldActive = sv.active;
  const oldSignon = cls.signon;
  const oldBrushType = brush.type;
  const oldBrushNeedload = brush.needload;
  const oldAliasType = alias.type;
  const oldAliasNeedload = alias.needload;
  // Host_ClearMemory clears the signon of the client Host_Init installs
  const unbind = TC_BindClientHost();

  try {
    brush.type = mod_brush;
    brush.needload = false;
    alias.type = mod_alias;
    alias.needload = false;
    sv.active = false;
    cls.signon = 4;

    CL_ClearState();
    assertEqual(brush.needload, true, "remote brush invalidation");
    assertEqual(alias.needload, false, "remote alias cache retention");
    assertEqual(cls.signon, 0, "remote host memory clear");

    brush.needload = false;
    sv.active = true;
    cls.signon = 3;

    CL_ClearState();
    assertEqual(brush.needload, false, "local brush cache retention");
    assertEqual(cls.signon, 3, "local host memory retention");
  } finally {
    unbind();
    sv.active = oldActive;
    cls.signon = oldSignon;
    brush.type = oldBrushType;
    brush.needload = oldBrushNeedload;
    alias.type = oldAliasType;
    alias.needload = oldAliasNeedload;
  }
});

Deno.test("client initialization registers all demo commands", () => {
  cmd.Cbuf_Init();
  cmd.Cmd_Init();
  CL_Init();

  for (const command of ["record", "stop", "playdemo", "timedemo"]) {
    assertEqual(
      cmd.Cmd_Exists(command),
      true,
      `${command} command registration`,
    );
  }
});

// With renderer/network isolation (host_maxfps above 72 or 0) a local
// server's entities, and the camera, lerp between its 72 Hz ticks, as in
// Ironwail cl_main.c CL_LerpPoint / CL_RelinkEntities. In WinQuake's single
// loop they still snap to the newest message.

// Bootstrap the client renderer graph in its established safe import order.
function assertNear(actual, expected, message) {
  if (Math.abs(actual - expected) > 1e-4) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function withClientState(fn) {
  const old = {
    active: sv.active,
    interval: host_timing.host_netinterval,
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
  try {
    cls.demoplayback = false;
    cls.timedemo = false;
    fn();
  } finally {
    sv.active = old.active;
    host_timing.host_netinterval = old.interval;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
  }
}

Deno.test("CL_LerpPoint lerps a local server only under isolation", () => {
  withClientState(() => {
    sv.active = true;
    cl.mtime[1] = 1.0;
    cl.mtime[0] = 1.0 + HOST_NETINTERVAL;

    host_timing.host_netinterval = 0;
    cl.time = 1.0 + HOST_NETINTERVAL / 2;
    assertNear(CL_LerpPoint(), 1, "single loop frac");
    assertNear(cl.time, cl.mtime[0], "single loop snaps cl.time");

    host_timing.host_netinterval = HOST_NETINTERVAL;
    cl.time = 1.0 + HOST_NETINTERVAL / 4;
    assertNear(CL_LerpPoint(), 0.25, "isolated frac");
    assertNear(cl.time, 1.0 + HOST_NETINTERVAL / 4, "cl.time kept");
  });
});

Deno.test("the camera lerps between a local server's ticks under isolation", () => {
  if (Cvar_FindVar("chase_active") === null) {
    Cvar_RegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    maxclients: cl.maxclients,
    num: cl.num_entities,
    view: cl.viewentity,
    model: cl.model_precache[1],
  };
  const ent = cl_entities[1];
  const oldEnt = { model: ent.model, origin: Array.from(ent.origin) };
  const zero = new Float32Array(3);
  let seq = 0;

  // one server message: the player at x, mtime moved on by one tick
  function message(x) {
    seq++;
    cl.mtime[1] = cl.mtime[0];
    cl.mtime[0] += HOST_NETINTERVAL;
    CL_SetServerSequence(seq);
    CL_SetValidSequence(seq);
    CL_GetEntityFrame(seq).packet_entities.num_entities = 0;
    CL_SetPlayerInfo(0, [x, 0, 0], zero, 0, 0, 0, 0, 0, 0, null, 1, 0);
  }

  withClientState(() => {
    try {
      CL_ResetPrediction();
      sv.active = true; // no client prediction: the camera is ent.origin
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.num_entities = 2;
      cl.model_precache[1] = { name: "progs/player.mdl", flags: 0 };
      cl.mtime[0] = 1.0;

      host_timing.host_netinterval = HOST_NETINTERVAL;
      message(100);
      message(110);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      CL_RelinkEntities();
      assertNear(ent.origin[0], 105, "isolated: halfway between ticks");

      cl.time = cl.mtime[0];
      CL_RelinkEntities();
      assertNear(ent.origin[0], 110, "isolated: at the newest tick");

      // a teleport doesn't lerp
      message(400);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      CL_RelinkEntities();
      assertNear(ent.origin[0], 400, "teleport");

      // WinQuake's single loop: the newest server origin, as before
      host_timing.host_netinterval = 0;
      message(410);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      CL_RelinkEntities();
      assertNear(ent.origin[0], 410, "single loop");
    } finally {
      CL_ResetPrediction();
      cl.maxclients = old.maxclients;
      cl.num_entities = old.num;
      cl.viewentity = old.view;
      cl.model_precache[1] = old.model;
      ent.model = oldEnt.model;
      ent.origin.set(oldEnt.origin);
    }
  });
});

// MP-5: MOVETYPE_STEP entities (PS_NOLERP) snap to each packet instead of
// lerping, like NQ's U_NOLERP.
function sendPacket(seq, x) {
  CL_SetServerSequence(seq);
  CL_SetValidSequence(seq);
  const pak = CL_GetEntityFrame(seq).packet_entities;
  pak.num_entities = 2;
  for (let i = 0; i < 2; i++) {
    const s = pak.state(i);
    s.number = 2 + i;
    s.modelindex = 1;
    s.origin[0] = x;
    s.angles[1] = x;
    // entity 2 is a walking monster, entity 3 isn't
    s.solid = i === 0 ? PS_BOX | PS_NOLERP : PS_BOX;
  }
}

Deno.test("CL_LinkPacketEntities snaps PS_NOLERP entities", () => {
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    model: cl.model_precache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };

  try {
    CL_ResetPrediction();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.num_entities = 4;
    cl.model_precache[1] = { name: "progs/ogre.mdl", flags: 0, synctype: 0 };

    cl.mtime[1] = 0.9;
    cl.mtime[0] = 1.0;
    cl.time = 0.95;
    sendPacket(1, 0);
    CL_RelinkEntities();

    cl.mtime[1] = 1.0;
    cl.mtime[0] = 1.1;
    cl.time = 1.05; // halfway between the two packets
    sendPacket(2, 10);
    CL_RelinkEntities();

    assertNear(cl_entities[2].origin[0], 10, "nolerp origin");
    assertNear(cl_entities[2].angles[1], 10, "nolerp angles");
    assertNear(cl_entities[3].origin[0], 5, "lerped origin");
    assertNear(cl_entities[3].angles[1], 5, "lerped angles");
  } finally {
    CL_ResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.num_entities = old.num;
    cl.model_precache[1] = old.model;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
  }
});

// R_Mirror draws cl_entities[cl.viewentity] in reflections, so CL_LinkPlayers
// fills it in from svc_playerinfo even though it doesn't add it to the
// visedicts list (cl_main.c CL_RelinkEntities does the same).
Deno.test("CL_LinkPlayers fills in the view entity without drawing it", async () => {
  const client = await import("../src/core/client/client.ts");
  const { CL_SetPlayerInfo, CL_SetServerState, CL_PredictMove, cl_simorg } =
    await import("../src/core/client/cl_pred.ts");
  const { Cvar_RegisterVariable, Cvar_Set, Cvar_FindVar } = await import(
    "../src/core/cvar.ts"
  );
  if (Cvar_FindVar("chase_active") === null) {
    Cvar_RegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    view: cl.viewentity,
    model: cl.model_precache[1],
    m0: cl.mtime[0],
    demo: cls.demoplayback,
    chase: Cvar_FindVar("chase_active").string,
  };
  const ent = cl_entities[1];
  const oldEnt = {
    model: ent.model,
    frame: ent.frame,
    origin: Array.from(ent.origin),
  };
  const zero = new Float32Array(3);

  function serverFrame(seq, modelindex) {
    CL_SetServerSequence(seq);
    CL_SetValidSequence(seq);
    CL_GetEntityFrame(seq).packet_entities.num_entities = 0;
    CL_SetPlayerInfo(
      0,
      [100, 0, 0],
      zero,
      3,
      0,
      0,
      0,
      0,
      0,
      null,
      modelindex,
      0,
    );
  }

  try {
    CL_ResetPrediction();
    cls.demoplayback = false;
    cl.maxclients = 1;
    cl.viewentity = 1;
    cl.num_entities = 2;
    cl.mtime[0] = 1.0;
    const player = { name: "progs/player.mdl", flags: 0, synctype: 0 };
    cl.model_precache[1] = player;

    // predicted origin (50) differs from the server's (100)
    CL_SetServerState([50, 0, 0], zero, true);
    sv.active = true; // CL_PredictMove copies the server state, no pmove
    CL_PredictMove();
    sv.active = false;
    if (cl_simorg[0] !== 50) {
      throw new Error(`cl_simorg: expected 50, got ${cl_simorg[0]}`);
    }

    serverFrame(1, 1);
    CL_RelinkEntities();

    if (ent.model !== player) throw new Error("view entity model not set");
    if (ent.frame !== 3) {
      throw new Error(`view entity frame: expected 3, got ${ent.frame}`);
    }
    if (ent.origin[0] !== 100) {
      throw new Error(
        `view entity origin: expected the server's 100, got ${ent.origin[0]}`,
      );
    }
    if (cl_state.cl_numvisedicts !== 0) {
      throw new Error("view entity added to cl_visedicts");
    }

    // chase camera: drawn, at the predicted origin
    Cvar_Set("chase_active", "1");
    serverFrame(2, 1);
    CL_RelinkEntities();
    Cvar_Set("chase_active", "0");
    if (cl_state.cl_numvisedicts !== 1 || client.cl_visedicts[0] !== ent) {
      throw new Error("chase: view entity not in cl_visedicts");
    }
    if (ent.origin[0] !== 50) {
      throw new Error(
        `chase: expected the predicted origin 50, got ${ent.origin[0]}`,
      );
    }

    // no model, then not in the server frame at all
    serverFrame(3, 0);
    ent.model = player;
    CL_RelinkEntities();
    if (ent.model !== null) {
      throw new Error("view entity model kept after modelindex 0");
    }

    serverFrame(4, 1);
    CL_SetServerSequence(5);
    CL_SetValidSequence(5);
    CL_GetEntityFrame(5).packet_entities.num_entities = 0;
    ent.model = player;
    CL_RelinkEntities();
    if (ent.model !== null) {
      throw new Error("view entity model kept while the player is inactive");
    }
  } finally {
    CL_ResetPrediction();
    Cvar_Set("chase_active", old.chase);
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.num_entities = old.num;
    cl.viewentity = old.view;
    cl.model_precache[1] = old.model;
    cl.mtime[0] = old.m0;
    cls.demoplayback = old.demo;
    ent.model = oldEnt.model;
    ent.frame = oldEnt.frame;
    ent.origin.set(oldEnt.origin);
  }
});
