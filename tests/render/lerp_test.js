// r_lerpmodels and r_lerpmove: FitzQuake/QuakeSpasm interpolation of
// alias-model animation (R_SetupAliasFrame) and MOVETYPE_STEP movement
// (R_SetupEntityTransform), and the lerpflags the client sets for them.
import { assertEqual, assertNear } from "../support/assert.js";

// Bootstrap the client renderer graph in its established safe import order.
await import("../../src/render/gl_rsurf.ts");

const { R_SetupAliasFrame, R_SetupEntityTransform, lerpdata_t } = await import(
  "../../src/render/gl_mesh.ts"
);
const { CL_RelinkEntities } = await import("../../src/core/client/cl_main.ts");
const { cl, cls, cl_entities, entity_t } = await import(
  "../../src/core/client/client.ts"
);
const { sv } = await import("../../src/core/server/server.ts");
const { PS_NOLERP, PS_BOX } = await import(
  "../../src/games/shared/protocol.ts"
);
const {
  CL_ResetPrediction,
  CL_SetValidSequence,
  CL_SetServerSequence,
  CL_GetEntityFrame,
} = await import("../../src/core/client/cl_pred.ts");
const {
  r_lerpmodels,
  r_lerpmove,
  r_nolerp_list,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
} = await import("../../src/core/draw/render.ts");
const { MOD_NOLERP, mod_alias } = await import(
  "../../src/core/model/mod_types.ts"
);
const { Mod_SetExtraFlags, nameInList } = await import(
  "../../src/core/model/mod_alias.ts"
);
const { game_client_state, NO_CLIENT_ASSETS } = await import(
  "../../src/core/game/game_client.ts"
);
const { quakeClientAssets } = await import("../../src/games/quake/assets.ts");
const { TR_BindClient } = await import("../support/render_bind.js");
TR_BindClient();

function setCvar(cvar, value) {
  cvar.value = value;
  cvar.string = String(value);
}

// Runs fn with the lerp cvars and cl.time set, and restores them after.
function withLerp(models, move, fn) {
  const old = {
    models: r_lerpmodels.value,
    move: r_lerpmove.value,
    time: cl.time,
  };
  try {
    setCvar(r_lerpmodels, models);
    setCvar(r_lerpmove, move);
    fn();
  } finally {
    setCvar(r_lerpmodels, old.models);
    setCvar(r_lerpmove, old.move);
    cl.time = old.time;
  }
}

// frames 0 and 1: one pose each; frame 2: a two-pose group, 0.2 s per pose
function makeHdr() {
  return {
    numframes: 3,
    numposes: 4,
    frames: [
      { firstpose: 0, numposes: 1, interval: 0 },
      { firstpose: 1, numposes: 1, interval: 0 },
      { firstpose: 2, numposes: 2, interval: 0.2 },
    ],
  };
}

function makeEntity(name = "progs/ogre.mdl") {
  const e = new entity_t();
  e.model = { name, type: mod_alias, flags: 0, extraflags_list: null };
  return e;
}

function frame(e, hdr, f, time, ld) {
  cl.time = time;
  e.frame = f;
  R_SetupAliasFrame(e, hdr, f, ld);
}

Deno.test("R_SetupAliasFrame blends to a new pose over 0.1 s", () =>
  withLerp(1, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new lerpdata_t();

    // a new entity starts with LERP_RESETANIM: nothing to lerp from
    frame(e, hdr, 0, 10.0, ld);
    assertEqual(ld.pose1, 0, "first pose1");
    assertEqual(ld.pose2, 0, "first pose2");
    assertEqual(ld.blend, 1, "first blend");
    assertEqual(e.lerpflags & LERP_RESETANIM, 0, "reset flag cleared");

    frame(e, hdr, 1, 10.0, ld);
    assertEqual(ld.pose1, 0, "start pose1");
    assertEqual(ld.pose2, 1, "start pose2");
    assertNear(ld.blend, 0, 1e-4, "start blend");

    frame(e, hdr, 1, 10.05, ld);
    assertNear(ld.blend, 0.5, 1e-4, "halfway blend");

    frame(e, hdr, 1, 10.2, ld);
    assertEqual(ld.blend, 1, "finished blend");
    assertEqual(ld.pose1, 1, "finished lerp drops the old pose");

    // a pose group lerps over its own interval
    frame(e, hdr, 2, 10.0, ld); // pose 2 + ( 10.0 / 0.2 | 0 ) % 2 = 2
    assertEqual(ld.pose2, 2, "group pose");
    assertNear(e.lerptime, 0.2, 1e-4, "group lerptime");
    frame(e, hdr, 2, 10.1, ld);
    assertNear(ld.blend, 0.5, 1e-4, "group halfway");
  }));

Deno.test("R_SetupAliasFrame with r_lerpmodels 0 draws id's pose", () =>
  withLerp(0, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new lerpdata_t();
    frame(e, hdr, 0, 10.0, ld);
    frame(e, hdr, 1, 10.01, ld);
    assertEqual(ld.pose1, 1, "pose1");
    assertEqual(ld.pose2, 1, "pose2");
    assertEqual(ld.blend, 1, "blend");
    frame(e, hdr, 2, 10.3, ld); // 2 + ( 10.3 / 0.2 | 0 ) % 2 = 3
    assertEqual(ld.pose2, 3, "group pose");
    assertEqual(ld.pose1, 3, "group pose1");
  }));

Deno.test("LERP_RESETANIM, LERP_RESETANIM2 and model changes stop the blend", () =>
  withLerp(1, 0, () => {
    const hdr = makeHdr();
    const e = makeEntity();
    const ld = new lerpdata_t();
    frame(e, hdr, 0, 10.0, ld);

    e.lerpflags |= LERP_RESETANIM;
    frame(e, hdr, 1, 10.0, ld);
    assertEqual(ld.pose1, 1, "RESETANIM pose1");
    assertEqual(ld.blend, 1, "RESETANIM blend");

    // muzzle flash: no lerping for two frames
    e.lerpflags |= LERP_RESETANIM | LERP_RESETANIM2;
    frame(e, hdr, 0, 10.5, ld);
    assertEqual(ld.blend, 1, "first frame after flash");
    frame(e, hdr, 1, 10.5, ld);
    assertEqual(ld.pose1, 1, "second frame after flash pose1");
    assertEqual(ld.blend, 1, "second frame after flash");
    frame(e, hdr, 0, 11.0, ld);
    assertEqual(ld.pose1, 1, "third frame lerps from pose1");
    assertNear(ld.blend, 0, 1e-4, "third frame lerps");

    // a new model under the entity (view.ts, cl_tent.ts set e.model directly)
    const hdr2 = makeHdr();
    frame(e, hdr2, 1, 11.0, ld);
    assertEqual(ld.pose1, 1, "new model pose1");
    assertEqual(ld.blend, 1, "new model blend");
  }));

Deno.test("Mod_SetExtraFlags marks the game's double size and full light models", () => {
  const oldAssets = game_client_state.assets;
  const flags = (name) => {
    const mod = makeEntity(name).model;
    Mod_SetExtraFlags(mod);
    return [mod.doublesize, mod.fulllight].join();
  };
  try {
    game_client_state.assets = quakeClientAssets;
    assertEqual(flags("progs/eyes.mdl"), "true,false", "eyes");
    assertEqual(flags("progs/flame.mdl"), "false,true", "flame");
    assertEqual(flags("progs/flame2.mdl"), "false,true", "flame2");
    assertEqual(flags("progs/ogre.mdl"), "false,false", "ogre");
    game_client_state.assets = NO_CLIENT_ASSETS;
    assertEqual(flags("progs/eyes.mdl"), "false,false", "eyes, no game");
  } finally {
    game_client_state.assets = oldAssets;
  }
});

Deno.test("r_nolerp_list models (MOD_NOLERP) lerp only with r_lerpmodels 2", () => {
  const oldList = r_nolerp_list.string;
  try {
    r_nolerp_list.string = quakeClientAssets.noLerpModels.join(",");
    withLerp(1, 0, () => {
      const hdr = makeHdr();
      const e = makeEntity("progs/flame2.mdl");
      const ld = new lerpdata_t();
      frame(e, hdr, 0, 10.0, ld);
      frame(e, hdr, 1, 10.05, ld);
      if ((e.model.flags & MOD_NOLERP) === 0) {
        throw new Error("flame2 should get MOD_NOLERP");
      }
      assertEqual(ld.blend, 1, "nolerp model at 1");
      assertEqual(ld.pose1, 1, "nolerp model pose1");

      setCvar(r_lerpmodels, 2);
      frame(e, hdr, 0, 10.1, ld);
      assertEqual(ld.pose1, 1, "nolerp model at 2 pose1");
      assertNear(ld.blend, 0, 1e-4, "nolerp model at 2 lerps");

      // a changed list takes effect without a reload
      setCvar(r_lerpmodels, 1);
      r_nolerp_list.string = "progs/flame.mdl";
      frame(e, hdr, 1, 10.3, ld);
      assertEqual(
        e.model.flags & MOD_NOLERP,
        0,
        "flag cleared when list changes",
      );
      assertNear(ld.blend, 0, 1e-4, "lerps once off the list");
    });
  } finally {
    r_nolerp_list.string = oldList;
  }
});

Deno.test("nameInList matches whole comma-separated entries", () => {
  assertEqual(
    nameInList("progs/flame.mdl,progs/flame2.mdl", "progs/flame2.mdl"),
    true,
    "second entry",
  );
  assertEqual(
    nameInList("progs/flame.mdl,progs/flame2.mdl", "progs/flame.mdl"),
    true,
    "first entry",
  );
  assertEqual(
    nameInList("progs/flame2.mdl", "progs/flame.mdl"),
    false,
    "prefix",
  );
  assertEqual(
    nameInList("progs/flame.mdl,,progs/x.mdl", "progs/x.mdl"),
    true,
    "double comma",
  );
  assertEqual(nameInList("", "progs/x.mdl"), false, "empty list");
});

Deno.test("R_SetupEntityTransform slides MOVETYPE_STEP entities over 0.1 s", () =>
  withLerp(0, 1, () => {
    const e = makeEntity();
    const ld = new lerpdata_t();
    e.lerpflags |= LERP_MOVESTEP;
    e.origin[0] = 100;
    e.angles[1] = 350;
    cl.time = 5.0;
    R_SetupEntityTransform(e, ld); // LERP_RESETMOVE from the constructor
    assertEqual(e.lerpflags & LERP_RESETMOVE, 0, "reset flag cleared");
    assertNear(ld.origin[0], 100, 1e-4, "first origin");

    // the server moves it a step
    e.origin[0] = 108;
    e.angles[1] = 10;
    R_SetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 100, 1e-4, "start origin");
    cl.time = 5.05;
    R_SetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 104, 1e-4, "halfway origin");
    assertNear(ld.angles[1], 360, 1e-4, "halfway angle turns through 0");
    cl.time = 5.5;
    R_SetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 108, 1e-4, "finished origin");

    // a teleport (LERP_RESETMOVE) snaps
    e.origin[0] = 900;
    e.lerpflags |= LERP_RESETMOVE;
    R_SetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 900, 1e-4, "teleport snaps");
    assertNear(
      e.previousorigin[0],
      900,
      1e-4,
      "teleport resets previousorigin",
    );

    // r_lerpmove 0 draws the entity where it is
    e.origin[0] = 908;
    setCvar(r_lerpmove, 0);
    R_SetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 908, 1e-4, "r_lerpmove 0");

    // only MOVETYPE_STEP entities lerp, and never the gun
    setCvar(r_lerpmove, 1);
    e.lerpflags &= ~LERP_MOVESTEP;
    cl.time = 6.0;
    e.origin[0] = 916;
    R_SetupEntityTransform(e, ld);
    assertNear(ld.origin[0], 916, 1e-4, "not MOVESTEP");

    const oldViewent = cl.viewent;
    try {
      cl.viewent = e;
      e.lerpflags |= LERP_MOVESTEP;
      e.origin[0] = 924;
      R_SetupEntityTransform(e, ld);
      assertNear(ld.origin[0], 924, 1e-4, "viewent");
    } finally {
      cl.viewent = oldViewent;
    }
  }));

function sendPacket(seq, x, effects) {
  CL_SetServerSequence(seq);
  CL_SetValidSequence(seq);
  const pak = CL_GetEntityFrame(seq).packet_entities;
  pak.num_entities = 2;
  for (let i = 0; i < 2; i++) {
    const s = pak.state(i);
    s.number = 2 + i;
    s.modelindex = 1;
    s.origin[0] = x;
    s.angles[1] = 0;
    s.effects = effects;
    // entity 2 is a walking monster, entity 3 isn't
    s.solid = i === 0 ? PS_BOX | PS_NOLERP : PS_BOX;
  }
}

function saveClient() {
  return {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    view: cl.viewentity,
    model: cl.model_precache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
}

function restoreClient(old) {
  CL_ResetPrediction();
  sv.active = old.active;
  cl.maxclients = old.maxclients;
  cl.num_entities = old.num;
  cl.viewentity = old.view;
  cl.model_precache[1] = old.model;
  cl.time = old.time;
  cl.mtime[0] = old.m0;
  cl.mtime[1] = old.m1;
  cls.demoplayback = old.demo;
  cls.timedemo = old.timedemo;
  for (let i = 2; i <= 3; i++) {
    cl_entities[i].model = null;
    cl_entities[i]._lastPESeq = 0;
    cl_entities[i].lerpflags = LERP_RESETMOVE | LERP_RESETANIM;
  }
}

Deno.test("CL_LinkPacketEntities sets lerpflags from the packet", () =>
  withLerp(1, 1, () => {
    const old = saveClient();
    try {
      CL_ResetPrediction();
      sv.active = false;
      cls.demoplayback = false;
      cls.timedemo = false;
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.num_entities = 4;
      cl.model_precache[1] = {
        name: "progs/ogre.mdl",
        type: mod_alias,
        flags: 0,
        synctype: 0,
      };
      cl_entities[2]._lastPESeq = 0;
      cl_entities[3]._lastPESeq = 0;

      cl.mtime[1] = 0.9;
      cl.mtime[0] = 1.0;
      cl.time = 1.0;
      sendPacket(1, 0, 0);
      cl_entities[2].lerpflags = 0;
      cl_entities[3].lerpflags = 0;
      CL_RelinkEntities();

      // first appearance: nothing to lerp from
      assertEqual(
        cl_entities[2].lerpflags & (LERP_RESETMOVE | LERP_RESETANIM),
        LERP_RESETMOVE | LERP_RESETANIM,
        "new entity resets",
      );
      assertEqual(
        cl_entities[2].lerpflags & LERP_MOVESTEP,
        LERP_MOVESTEP,
        "PS_NOLERP sets LERP_MOVESTEP",
      );
      assertEqual(
        cl_entities[3].lerpflags & LERP_MOVESTEP,
        0,
        "no PS_NOLERP, no LERP_MOVESTEP",
      );

      // a step, then a muzzle flash
      cl_entities[2].lerpflags &= ~(LERP_RESETMOVE | LERP_RESETANIM);
      cl.mtime[1] = 1.0;
      cl.mtime[0] = 1.1;
      cl.time = 1.1;
      sendPacket(2, 8, 0x0002); // EF_MUZZLEFLASH
      CL_RelinkEntities();
      assertEqual(
        cl_entities[2].lerpflags & LERP_RESETMOVE,
        0,
        "a step is not a teleport",
      );
      assertEqual(
        cl_entities[2].lerpflags & (LERP_RESETANIM | LERP_RESETANIM2),
        LERP_RESETANIM | LERP_RESETANIM2,
        "muzzle flash stops the anim lerp",
      );
      assertNear(
        cl_entities[2].origin[0],
        8,
        1e-4,
        "MOVESTEP still snaps for r_lerpmove",
      );

      // with r_lerpmodels 2 the flash doesn't
      setCvar(r_lerpmodels, 2);
      cl_entities[2].lerpflags &= ~(LERP_RESETANIM | LERP_RESETANIM2);
      cl.mtime[1] = 1.1;
      cl.mtime[0] = 1.2;
      cl.time = 1.2;
      sendPacket(3, 16, 0x0002);
      CL_RelinkEntities();
      assertEqual(
        cl_entities[2].lerpflags & LERP_RESETANIM2,
        0,
        "r_lerpmodels 2 ignores the flash",
      );
      // CL_RelinkEntities's NQ loop clears ent.model at every packet on
      // this path; that mustn't count as a model change or a removal
      assertEqual(
        cl_entities[2].lerpflags & (LERP_RESETANIM | LERP_RESETMOVE),
        0,
        "a new packet keeps the lerps",
      );

      // a jump of more than 100 units is a teleport
      cl.mtime[1] = 1.2;
      cl.mtime[0] = 1.3;
      cl.time = 1.3;
      sendPacket(4, 500, 0);
      CL_RelinkEntities();
      assertEqual(
        cl_entities[2].lerpflags & LERP_RESETMOVE,
        LERP_RESETMOVE,
        "teleport resets the move lerp",
      );
      assertEqual(
        cl_entities[3].lerpflags & LERP_RESETMOVE,
        LERP_RESETMOVE,
        "teleport (not MOVESTEP)",
      );
    } finally {
      restoreClient(old);
    }
  }));

Deno.test("CL_RelinkEntities (NQ) resets the lerp on teleport and removal", () =>
  withLerp(1, 1, () => {
    const old = saveClient();
    try {
      CL_ResetPrediction();
      CL_SetValidSequence(0); // NetQuake path
      sv.active = false;
      cls.demoplayback = false;
      cls.timedemo = false;
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.num_entities = 4;
      cl.mtime[1] = 1.0;
      cl.mtime[0] = 1.1;
      cl.time = 1.05;
      const model = {
        name: "progs/ogre.mdl",
        type: mod_alias,
        flags: 0,
        synctype: 0,
      };

      const e = cl_entities[2];
      e.model = model;
      e.msgtime = 1.1;
      e.forcelink = false;
      e.lerpflags = 0;
      e.msg_origins[1][0] = 0;
      e.msg_origins[0][0] = 500;
      CL_RelinkEntities();
      assertEqual(e.lerpflags & LERP_RESETMOVE, LERP_RESETMOVE, "teleport");
      assertNear(e.origin[0], 500, 1e-4, "teleport snaps");

      // a MOVETYPE_STEP entity isn't cl_lerped when r_lerpmove will lerp it
      e.lerpflags = LERP_MOVESTEP;
      e.msg_origins[1][0] = 0;
      e.msg_origins[0][0] = 8;
      CL_RelinkEntities();
      assertNear(e.origin[0], 8, 1e-4, "MOVESTEP not cl_lerped");
      e.lerpflags = 0;
      CL_RelinkEntities();
      assertNear(e.origin[0], 4, 1e-4, "others are cl_lerped");

      // left out of the last message: removed, and reset for the next user
      e.msgtime = 1.0;
      CL_RelinkEntities();
      assertEqual(e.model, null, "removed");
      assertEqual(
        e.lerpflags & (LERP_RESETMOVE | LERP_RESETANIM),
        LERP_RESETMOVE | LERP_RESETANIM,
        "removal resets",
      );
    } finally {
      restoreClient(old);
    }
  }));

Deno.test("CL_EntityNum and CL_NoLerpMuzzleFlash set the reset flags", async () => {
  const { CL_EntityNum } = await import("../../src/core/client/cl_parse.ts");
  const { CL_NoLerpMuzzleFlash } = await import(
    "../../src/core/client/cl_main.ts"
  );
  const old = saveClient();
  const oldView = cl.viewent.lerpflags;
  try {
    // A new slot starts with its lerps reset (CL_EntityNum, johnfitz).
    cl.num_entities = 2;
    cl_entities[2].lerpflags = 0;
    cl_entities[3].lerpflags = 0;
    CL_EntityNum(3);
    assertEqual(cl.num_entities, 4, "slots grow to the number");
    assertEqual(
      cl_entities[2].lerpflags,
      LERP_RESETMOVE | LERP_RESETANIM,
      "skipped slot reset",
    );
    assertEqual(
      cl_entities[3].lerpflags,
      LERP_RESETMOVE | LERP_RESETANIM,
      "new slot reset",
    );

    // An existing slot keeps its flags.
    cl_entities[3].lerpflags = LERP_MOVESTEP;
    CL_EntityNum(3);
    assertEqual(
      cl_entities[3].lerpflags,
      LERP_MOVESTEP,
      "existing slot untouched",
    );

    // The muzzle flash stops the lerp for two pose changes, on the gun
    // for the view entity and on the entity itself otherwise.
    cl.viewentity = 2;
    cl.viewent.lerpflags = 0;
    CL_NoLerpMuzzleFlash(2);
    assertEqual(
      cl.viewent.lerpflags,
      LERP_RESETANIM | LERP_RESETANIM2,
      "gun reset",
    );
    assertEqual(
      cl_entities[2].lerpflags & LERP_RESETANIM2,
      0,
      "view entity itself untouched",
    );
    CL_NoLerpMuzzleFlash(3);
    assertEqual(
      cl_entities[3].lerpflags,
      LERP_MOVESTEP | LERP_RESETANIM | LERP_RESETANIM2,
      "other entity reset",
    );
  } finally {
    cl.viewent.lerpflags = oldView;
    restoreClient(old);
  }
});

// U_LERPFINISH under PROTOCOL_ICARO (ICARO_EXT_LERPFINISH): the real server
// physics and datagram writers, then the client parser and relink.

// Runs one SV_Physics frame over thinking entities, writes the datagram the
// server would send, and has the client parse and link it, once for each
// entry of `optionals` (the hello's optional capability words). plans[num] is
// that entity's think: { interval, movetype }. Calls check(bytes) with the
// client state of each. staleFlags is the lerpflags the entities start with.
async function lerpFinishRoundTrip(
  plans,
  optionals,
  check,
  staleFlags = 0,
) {
  const { OFS_RETURN, OP_CALL0, OP_DONE } = await import(
    "../../src/core/progs/pr_comp.ts"
  );
  const { PR_AllocEdicts } = await import("../../src/core/progs/pr_edict.ts");
  const { PR_SetStatements } = await import("../../src/core/progs/progs.ts");
  const { qcvm } = await import("../../src/core/progs/progs_state.ts");
  const { server_context } = await import(
    "../../src/core/host/server_context.ts"
  );
  const { svs } = await import("../../src/core/server/server.ts");
  const { SV_Physics } = await import("../../src/core/server/sv_phys.ts");
  const { SV_WriteEntitiesToClient, SV_WritePlayersToClient } = await import(
    "../../src/core/server/sv_main.ts"
  );
  const { SV_TestState } = await import("../support/sv_test_state.js");
  const { CL_ParseServerMessage, CL_SetProtocol, cl_icaro } = await import(
    "../../src/core/client/cl_parse.ts"
  );
  const { cl_state } = await import("../../src/core/client/cl_state.ts");
  const common = await import("../../src/core/common/common.ts");
  const { msg_state } = await import("../../src/core/common/msg_state.ts");
  const net = await import("../../src/core/net/net.ts");
  const protocol = await import("../../src/games/shared/protocol.ts");
  const { packet_entities_t } = await import(
    "../../src/games/quake/quakedef.ts"
  );

  const G_THINK = 30; // global holding the think builtin's function number
  const count = Math.max(...Object.keys(plans).map(Number)) + 1;
  const saved = {
    builtins: qcvm.pr_builtins,
    numbuiltins: qcvm.pr_numbuiltins,
    functions: qcvm.pr_functions,
    floats: qcvm.pr_globals_float,
    ints: qcvm.pr_globals_int,
    strings: qcvm.pr_strings_data,
    stringsSize: qcvm.pr_strings_size,
    statements: qcvm.pr_statements,
    ctxSv: server_context.sv,
    ctxSvs: server_context.svs,
    msgData: net.net_message.data,
    msgMax: net.net_message.maxsize,
    msgSize: net.net_message.cursize,
    common: msg_state.net_message,
    optional: [...cl_icaro.optional],
    protocol: cl.protocol,
    signon: cls.signon,
    viewent: cl.viewent.lerpflags,
    playerindex: cl_state.cl_playerindex,
  };
  const old = saveClient();
  const edicts = PR_AllocEdicts(count, 105);
  const gs = {
    self: 0,
    other: 0,
    time: 0,
    StartFrame: 3,
    PlayerPreThink: 3,
    PlayerPostThink: 3,
    force_retouch: 0,
  };
  const restore = SV_TestState({
    sv: {
      edicts,
      num_edicts: count,
      max_edicts: count,
      time: 10,
      model_precache: ["", "progs/player.mdl"],
    },
    svs: {
      maxclients: 1,
      clients: [{
        active: true,
        spawned: true,
        edict: edicts[1],
        localtime: 0,
        lastcmd: {
          forwardmove: 0,
          sidemove: 0,
          upmove: 0,
          buttons: 0,
          impulse: 0,
        },
      }],
    },
    globals: gs,
    phys: { SV_LinkEdict: () => {}, SV_PointContents: () => -1 },
    frametime: 0.0125,
  });

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(buffer);
    qcvm.pr_globals_int = new Int32Array(buffer);
    qcvm.pr_globals_int[G_THINK] = 2;
    qcvm.pr_builtins = [null, () => {
      const e = edicts[gs.self];
      e.v.frame = e.v.frame + 1;
      e.v.nextthink = gs.time + plans[gs.self].interval;
    }];
    qcvm.pr_numbuiltins = 2;
    const fn = (first_statement) => ({
      first_statement,
      parm_start: 0,
      locals: 0,
      profile: 0,
      s_name: 0,
      numparms: 0,
      parm_size: [],
    });
    // 1: the think; 2: its builtin; 3: does nothing
    qcvm.pr_functions = [null, fn(0), fn(-1), fn(1)];
    PR_SetStatements([
      { op: OP_CALL0, a: G_THINK, b: 0, c: 0 },
      { op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 },
    ]);
    qcvm.pr_strings_data = new Uint8Array([0, 97, 0]); // v.model = 1: "a"
    qcvm.pr_strings_size = 3;
    server_context.sv = sv;
    server_context.svs = svs;

    for (let num = 0; num < count; num++) {
      const e = edicts[num];
      const plan = plans[num];
      e.v.movetype = plan?.movetype ?? 0; // MOVETYPE_NONE
      if (plan === undefined) continue;
      e.v.model = 1;
      e.v.modelindex = 1;
      e.v.health = 100;
      e.v.flags = 512; // FL_ONGROUND
      e.v.watertype = -1; // CONTENTS_EMPTY
      e.v.think = 1;
      e.v.nextthink = sv.time;
      e.num_leafs = 1;
      e.leafnums[0] = 0;
    }

    SV_Physics();

    const msg = new common.sizebuf_t();
    msg.data = new Uint8Array(4096);
    msg.maxsize = 4096;
    common.MSG_WriteByte(msg, protocol.svc_time);
    common.MSG_WriteFloat(msg, sv.time);
    common.MSG_WriteByte(msg, protocol.svc_serversequence);
    common.MSG_WriteLong(msg, 1);
    const client = {
      frames: Array.from(
        { length: 64 },
        () => ({ entities: new packet_entities_t() }),
      ),
      outgoing_sequence: 1,
      delta_sequence: -1,
      pe_cursor: 0,
    };
    const pvs = new Uint8Array([1]);
    SV_WritePlayersToClient(client, edicts[1], pvs, msg);
    SV_WriteEntitiesToClient(client, edicts[1], pvs, msg);
    const bytes = msg.data.slice(0, msg.cursize);

    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cls.signon = 4; // SIGNONS: no reply to the server
    cl.maxclients = 1;
    cl.viewentity = 1;
    cl.model_precache[1] = {
      name: "progs/ogre.mdl",
      type: mod_alias,
      flags: 0,
      synctype: 0,
    };
    msg_state.net_message = net.net_message;
    net.net_message.data = new Uint8Array(4096);
    net.net_message.maxsize = 4096;
    CL_SetProtocol(protocol.PROTOCOL_ICARO, 0);
    cl_state.cl_playerindex = 1; // progs/player.mdl, as the model list sets

    for (const optional of optionals) {
      CL_ResetPrediction();
      cl.num_entities = count;
      for (let num = 1; num < count; num++) {
        cl_entities[num].lerpflags = staleFlags;
        cl_entities[num].lerpfinish = 0;
        cl_entities[num]._lastPESeq = 0;
      }
      cl.mtime[0] = sv.time - 0.0125;
      cl_icaro.optional.length = 0;
      cl_icaro.optional.push(...optional);
      common.SZ_Clear(net.net_message);
      common.SZ_Write(net.net_message, bytes, bytes.length);
      CL_ParseServerMessage();
      assertEqual(
        msg_state.msg_readcount,
        bytes.length,
        "the client read the whole message",
      );
      cl.time = cl.mtime[0];
      CL_RelinkEntities();
      check(bytes, optional, protocol);
    }
  } finally {
    qcvm.pr_builtins = saved.builtins;
    qcvm.pr_numbuiltins = saved.numbuiltins;
    qcvm.pr_functions = saved.functions;
    qcvm.pr_globals_float = saved.floats;
    qcvm.pr_globals_int = saved.ints;
    qcvm.pr_strings_data = saved.strings;
    qcvm.pr_strings_size = saved.stringsSize;
    PR_SetStatements(saved.statements);
    server_context.sv = saved.ctxSv;
    server_context.svs = saved.ctxSvs;
    restore();
    net.net_message.data = saved.msgData;
    net.net_message.maxsize = saved.msgMax;
    net.net_message.cursize = saved.msgSize;
    msg_state.net_message = saved.common;
    cl_icaro.optional.length = 0;
    cl_icaro.optional.push(...saved.optional);
    cl.protocol = saved.protocol;
    cls.signon = saved.signon;
    cl.viewent.lerpflags = saved.viewent;
    cl_state.cl_playerindex = saved.playerindex;
    restoreClient(old);
    for (let num = 1; num < count; num++) cl_entities[num].model = null;
  }
}

// Whether the datagram has an svc_icaro_ext header for ICARO_EXT_LERPFINISH
function hasLerpFinishExt(bytes, protocol) {
  return bytes.some((b, i) =>
    b === protocol.svc_icaro_ext &&
    bytes[i + 1] === protocol.ICARO_EXT_LERPFINISH && bytes[i + 2] === 0
  );
}

const MOVETYPE_STEP = 4;

Deno.test("a 0.2 s think reaches the client as lerpfinish, if it has the capability", async () => {
  const { ICAP_OPT_ENTSCALE, ICAP_OPT_LERPFINISH } = await import(
    "../../src/games/shared/protocol.ts"
  );
  // 1: the player; 2: a walking monster; 3: an animating MOVETYPE_NONE
  const plans = {
    1: { interval: 0.2 },
    2: { interval: 0.2, movetype: MOVETYPE_STEP },
    3: { interval: 0.5 },
  };
  let runs = 0;
  await lerpFinishRoundTrip(
    plans,
    [[ICAP_OPT_LERPFINISH], [], [ICAP_OPT_ENTSCALE]],
    (bytes, optional, protocol) => {
      runs++;
      assertEqual(
        hasLerpFinishExt(bytes, protocol),
        true,
        "the escape is sent",
      );
      const known = ((optional[0] ?? 0) & ICAP_OPT_LERPFINISH) !== 0;
      for (const num of [1, 2, 3]) {
        const ent = cl_entities[num];
        assertEqual(
          (ent.lerpflags & LERP_FINISH) !== 0,
          known,
          `entity ${num} LERP_FINISH`,
        );
        if (!known) {
          assertEqual(ent.lerpfinish, 0, `entity ${num} lerpfinish untouched`);
          continue;
        }
        // thought at time 10, so the next one is due at 10 + interval;
        // the byte is in 1/255 s
        const error = Math.abs(ent.lerpfinish - (10 + plans[num].interval));
        assertEqual(error <= 0.5 / 255 + 1e-4, true, `entity ${num} time`);
      }
    },
  );
  assertEqual(runs, 3, "each client checked");
});

Deno.test("a 0.1 s think sends nothing", async () => {
  const { ICAP_OPT_LERPFINISH } = await import(
    "../../src/games/shared/protocol.ts"
  );
  await lerpFinishRoundTrip(
    {
      1: { interval: 0.1 },
      2: { interval: 0.1, movetype: MOVETYPE_STEP },
      3: { interval: 0.1 },
      4: { interval: 2 }, // too long for the byte
    },
    [[ICAP_OPT_LERPFINISH]],
    (bytes, _optional, protocol) => {
      assertEqual(hasLerpFinishExt(bytes, protocol), false, "no escape");
      for (const num of [1, 2, 3, 4]) {
        assertEqual(
          cl_entities[num].lerpflags & LERP_FINISH,
          0,
          `entity ${num} LERP_FINISH`,
        );
      }
    },
  );
});

Deno.test("an entity whose think interval returns to 0.1 s loses LERP_FINISH", async () => {
  const { ICAP_OPT_LERPFINISH } = await import(
    "../../src/games/shared/protocol.ts"
  );
  await lerpFinishRoundTrip(
    { 1: { interval: 0.1 }, 2: { interval: 0.2 } },
    [[ICAP_OPT_LERPFINISH]],
    () => {
      assertEqual(cl_entities[2].lerpflags & LERP_FINISH, LERP_FINISH, "set");
    },
  );
  await lerpFinishRoundTrip(
    { 1: { interval: 0.1 }, 2: { interval: 0.1 } },
    [[ICAP_OPT_LERPFINISH]],
    () => {
      assertEqual(cl_entities[2].lerpflags & LERP_FINISH, 0, "cleared");
    },
    LERP_FINISH,
  );
});

Deno.test("R_SetupAliasFrame blends over the time to lerpfinish", () =>
  withLerp(1, 1, () => {
    const e = makeEntity();
    const hdr = makeHdr();
    const ld = new lerpdata_t();
    frame(e, hdr, 0, 1.0, ld);
    e.lerpflags |= LERP_FINISH;
    e.lerpfinish = 1.2;
    frame(e, hdr, 1, 1.0, ld);
    frame(e, hdr, 1, 1.1, ld);
    assertNear(ld.blend, 0.5, 1e-4, "half way through a 0.2 s interval");
  }));

// QuakeSpasm view.c V_CalcRefdef: the gun takes the player's LERP_FINISH and
// lerpfinish, so its frames blend over the player's think interval.
Deno.test("the view weapon blends over the time to the player's lerpfinish", async () => {
  const { ICAP_OPT_LERPFINISH } = await import(
    "../../src/games/shared/protocol.ts"
  );
  const { V_CalcRefdef } = await import("../../src/core/client/view.ts");
  const { r_refdef } = await import("../../src/core/draw/render.ts");
  const { STAT_WEAPON, STAT_WEAPONFRAME } = await import(
    "../../src/games/quake/quakedef.ts"
  );

  let runs = 0;
  await lerpFinishRoundTrip(
    { 1: { interval: 0.2 } },
    [[ICAP_OPT_LERPFINISH], []],
    (_bytes, optional) =>
      withLerp(1, 1, () => {
        runs++;
        const known = optional.length !== 0;
        const old = {
          viewent: cl.viewent,
          weapon: cl.stats[STAT_WEAPON],
          weaponframe: cl.stats[STAT_WEAPONFRAME],
          vieworg: Float32Array.from(r_refdef.vieworg),
          viewangles: Float32Array.from(r_refdef.viewangles),
        };
        try {
          const view = cl.viewent = new entity_t();
          // a stale flag, and the reset flags the gun must keep
          view.lerpflags = LERP_FINISH | LERP_RESETANIM2;
          const hdr = makeHdr();
          const ld = new lerpdata_t();
          const t0 = cl.time;
          cl.stats[STAT_WEAPON] = 1;
          cl.stats[STAT_WEAPONFRAME] = 0;
          V_CalcRefdef();
          assertEqual(
            view.lerpflags,
            known ? LERP_FINISH | LERP_RESETANIM2 : LERP_RESETANIM2,
            "gun lerpflags",
          );
          if (known) {
            assertEqual(
              view.lerpfinish,
              cl_entities[1].lerpfinish,
              "lerpfinish",
            );
          }

          view.lerpflags &= ~LERP_RESETANIM2;
          view.lerpflags |= LERP_RESETANIM;
          R_SetupAliasFrame(view, hdr, view.frame, ld);
          cl.stats[STAT_WEAPONFRAME] = 1;
          V_CalcRefdef();
          R_SetupAliasFrame(view, hdr, view.frame, ld); // the blend starts
          cl.time = t0 + 0.1;
          R_SetupAliasFrame(view, hdr, view.frame, ld);
          // The player thought one server frame before this datagram, so
          // 0.19 s of the 0.2 s are left; without lerpfinish it is 0.1 s.
          assertNear(
            ld.blend,
            known ? 0.1 / (cl_entities[1].lerpfinish - t0) : 1,
            1e-4,
            "gun blend 0.1 s after the frame change",
          );
          assertEqual(
            known && ld.blend > 0.6,
            false,
            "slower than 0.1 s frames",
          );
        } finally {
          cl.viewent = old.viewent;
          cl.stats[STAT_WEAPON] = old.weapon;
          cl.stats[STAT_WEAPONFRAME] = old.weaponframe;
          r_refdef.vieworg.set(old.vieworg);
          r_refdef.viewangles.set(old.viewangles);
        }
      }),
  );
  assertEqual(runs, 2, "both clients checked");
});
