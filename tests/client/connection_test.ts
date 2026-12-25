// connection.ts: demo commands, entity lerp and nolerp.

import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../support/assert.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";
import { makeModel } from "../support/render_fakes.ts";
import { required } from "../support/required.ts";
import { openSocket, useSockets } from "../support/net_sockets.ts";
import { timerId } from "../support/timer_id.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import {
  clState,
  DELTA_NOTRAILS,
  DELTA_TAKEN,
} from "../../src/client/client_state.ts";
import { msgState } from "../../src/net/msg_read.ts";
import type {
  DLight,
  Entity as EntityType,
} from "../../src/sim/entity_types.ts";
import type { Model } from "../../src/sim/model/types.ts";

await import("../support/server_calls.ts");

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const {
  clClearState,
  clInit,
  cl_nolerp,
  clLerpPoint,
  clReadFromServer,
  clRelinkEntities,
  clSendCmd,
  clDisconnect,
} = await import("../../src/client/connection.ts");
await import("../support/client_calls.ts");
const { mod_brush, mod_alias } = await import("../../src/sim/model/types.ts");
const { modFindName } = await import(
  "../../src/sim/model/known.ts"
);
const { sv } = await import("../../src/server/state.ts");
const { audioDriverInstall } = await import(
  "../../src/platform/ports/audio_port.ts"
);
const clientSession = await import("../../src/client/session.ts");
const { cls, cl, clEntities, clStaticEntities } = clientSession;
const limits = await import("../../src/sim/limits.ts");
const { setLocalServer } = await import("../../src/host/local_server.ts");
const { TC_BindClientHost } = await import("../support/client_host_bind.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const { HOST_NETINTERVAL } = await import("../../src/sim/frame_clock.ts");
const { Entity, EntityState } = await import(
  "../../src/sim/entity_types.ts"
);
const {
  clGetEntityFrame,
  clientMove,
  clResetPrediction,
  clSetPlayerInfo,
  clSetServerSequence,
  clSetValidSequence,
} = await import("../../src/client/predict/prediction.ts");
const { cvarFindVar, cvarRegisterVariable } = await import(
  "../../src/console/cvar.ts"
);
const { PS_NOLERP, PS_BOX } = await import(
  "../../src/games/shared/protocol.ts"
);
const { clrCancel, clrConnected, clrInit, clrPhase } = await import(
  "../../src/client/net/reconnect.ts"
);
const { clSetPrintHook } = await import(
  "../../src/client/net/parse/svc.ts"
);
const { HostEndGame } = await import("../../src/util/host_error.ts");
const view = await import("../../src/client/view/view.ts");
const cl_frame = await import("../../src/client/frame.ts");
const { clKeepaliveMessage } = await import(
  "../../src/client/net/parse/signon.ts"
);
const { clientEffects } = await import("../../src/client/effect_calls.ts");
const { clResetEntEffects, clSetEntityEffects } = await import(
  "../../src/client/slots.ts"
);

Deno.test("remote client state changes invalidate map-owned models", () => {
  const brush = modFindName("__test_remote_clear_brush.bsp");
  const alias = modFindName("__test_remote_clear_alias.mdl");
  const oldSignon = cls.signon;
  const oldBrushType = brush.type;
  const oldBrushNeedload = brush.needload;
  const oldAliasType = alias.type;
  const oldAliasNeedload = alias.needload;
  // hostClearMemory clears the signon of the client hostInit installs
  const unbind = TC_BindClientHost();

  try {
    brush.type = mod_brush;
    brush.needload = false;
    alias.type = mod_alias;
    alias.needload = false;
    cls.signon = 4;
    clientMove.physents[3].model = brush;
    clStaticEntities.push(new Entity());

    clClearState();
    assertEqual(clientMove.physents[3].model, null, "no move holds the map");
    assertEqual(clStaticEntities.length, 0, "nor does a static entity");
    assertEqual(brush.needload, true, "remote brush invalidation");
    assertEqual(alias.needload, false, "remote alias cache retention");
    assertEqual(cls.signon, 0, "remote host memory clear");
  } finally {
    unbind();
    cls.signon = oldSignon;
    brush.type = oldBrushType;
    brush.needload = oldBrushNeedload;
    alias.type = oldAliasType;
    alias.needload = oldAliasNeedload;
  }
});

Deno.test("CL_ClearState clears the custom stats a new map sends again", () => {
  // the //st and //sts stats (stufftext.ts); custom_stats_test sends them again
  const unbind = TC_BindClientHost();
  try {
    cl.stats[32] = 12;
    cl.statsf[32] = 12.5;
    cl.statsf[255] = -2.5;
    cl.statss[50] = "say 'hi'";
    cl.statss[255] = "x";

    clClearState();
    assertEqual(cl.stats[32], 0, "integer stat");
    assertEqual(cl.statsf[32], 0, "float stat");
    assertEqual(cl.statsf[255], 0, "last float stat");
    assertEqual(cl.statss[50], "", "string stat");
    assertEqual(cl.statss[255], "", "last string stat");
  } finally {
    unbind();
  }
});

Deno.test("client initialization registers all demo commands", () => {
  cmd.cbufInit();
  cmd.cmdInit();
  clInit();

  for (const command of ["record", "stop", "playdemo", "timedemo"]) {
    assertEqual(
      cmd.cmdExists(command),
      true,
      `${command} command registration`,
    );
  }
});

Deno.test("entities lists an entity with an unknown model index", () => {
  cmd.cbufInit();
  cmd.cmdInit();
  clInit();
  const saved = { num: cl.numEntities, model: clEntities[0].model };
  try {
    cl.numEntities = 1;
    // what cl.modelPrecache[n] gives for an index past its end: printed as
    // EMPTY, not read as a model
    clEntities[0].model = cl.modelPrecache[cl.modelPrecache.length];
    cmd.cmdExecuteString("entities", cmd_state.srcCommand);
  } finally {
    cl.numEntities = saved.num;
    clEntities[0].model = saved.model;
  }
});

// With renderer/network isolation (host_maxfps above 72 or 0) a local
// server's entities, and the camera, lerp between its 72 Hz ticks, as in
// Ironwail cl_main.c CL_LerpPoint / CL_RelinkEntities. In WinQuake's single
// loop they still snap to the newest message.

const SINGLE_PLAYER = {
  active: true,
  name: "test",
  maxClients: 1,
  spawnCount: 1,
  activeClients: 1,
};

function withClientState(fn: () => void) {
  const old = {
    interval: hostTiming.hostNetinterval,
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
    setLocalServer(null);
    hostTiming.hostStepped = false;
    hostTiming.hostNetinterval = old.interval;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
  }
}

Deno.test("CL_LerpPoint lerps a local server's entities as a remote one's", () => {
  withClientState(() => {
    setLocalServer(SINGLE_PLAYER);
    cl.mtime[1] = 1.0;
    cl.mtime[0] = 1.0 + HOST_NETINTERVAL;

    for (const interval of [0, HOST_NETINTERVAL]) {
      hostTiming.hostNetinterval = interval;
      cl.time = 1.0 + HOST_NETINTERVAL / 4;
      assertNear(clLerpPoint(), 0.25, 1e-4, "frac");
      assertNear(cl.time, 1.0 + HOST_NETINTERVAL / 4, 1e-4, "cl.time kept");
    }
  });
});

Deno.test("cl_nolerp snaps to the newest message without moving the clock", () => {
  withClientState(() => {
    const old = cl_nolerp.value;
    try {
      cl_nolerp.value = 1;
      cl.mtime[1] = 1.0;
      cl.mtime[0] = 1.1;
      cl.time = 1.025;
      assertEqual(clLerpPoint(), 1, "frac");
      // not pulled to mtime[0], which would read one demo message a frame
      assertNear(cl.time, 1.025, 1e-9, "cl.time kept");
      cl.time = 1.5; // far ahead: the clock is still pulled back
      assertEqual(clLerpPoint(), 1, "frac when behind");
      assertNear(cl.time, 1.1, 1e-9, "cl.time pulled to mtime[0]");
    } finally {
      cl_nolerp.value = old;
    }
  });
});

Deno.test("the camera lerps between a local server's ticks", () => {
  if (cvarFindVar("chase_active") === null) {
    cvarRegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    maxclients: cl.maxclients,
    num: cl.numEntities,
    view: cl.viewentity,
    player: cl.playerentity,
    model: cl.modelPrecache[1],
  };
  const ent = clEntities[1];
  const oldEnt = { model: ent.model, origin: Array.from(ent.origin) };
  const zero = new Float32Array(3);
  let seq = 0;

  // one server message: the player at x, mtime moved on by one tick
  function message(x: number) {
    seq++;
    cl.mtime[1] = cl.mtime[0];
    cl.mtime[0] += HOST_NETINTERVAL;
    clSetServerSequence(seq);
    clSetValidSequence(seq);
    clGetEntityFrame(seq).packetEntities.numEntities = 0;
    clSetPlayerInfo(0, [x, 0, 0], zero, 0, 0, 0, 0, 0, 0, null, 1, 0);
  }

  withClientState(() => {
    try {
      clResetPrediction();
      hostTiming.hostStepped = true; // no prediction: the camera is ent.origin
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.playerentity = 1;
      cl.numEntities = 2;
      cl.modelPrecache[1] = makeModel({ name: "progs/player.mdl" });
      cl.mtime[0] = 1.0;

      hostTiming.hostNetinterval = HOST_NETINTERVAL;
      message(100);
      message(110);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      clRelinkEntities();
      assertNear(ent.origin[0], 105, 1e-4, "isolated: halfway between ticks");

      cl.time = cl.mtime[0];
      clRelinkEntities();
      assertNear(ent.origin[0], 110, 1e-4, "isolated: at the newest tick");

      // a teleport doesn't lerp
      message(400);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      clRelinkEntities();
      assertNear(ent.origin[0], 400, 1e-4, "teleport");
    } finally {
      clResetPrediction();
      cl.maxclients = old.maxclients;
      cl.numEntities = old.num;
      cl.viewentity = old.view;
      cl.playerentity = old.player;
      cl.modelPrecache[1] = old.model;
      ent.model = oldEnt.model;
      ent.origin.set(oldEnt.origin);
    }
  });
});

// MP-5: MOVETYPE_STEP entities (PS_NOLERP) snap to each packet instead of
// lerping, like NQ's U_NOLERP.
function sendPacket(seq: number, x: number) {
  clSetServerSequence(seq);
  clSetValidSequence(seq);
  const pak = clGetEntityFrame(seq).packetEntities;
  pak.numEntities = 2;
  for (let i = 0; i < 2; i++) {
    const s = new EntityState();
    s.number = 2 + i;
    s.modelindex = 1;
    s.origin[0] = x;
    s.angles[1] = x;
    // entity 2 is a walking monster, entity 3 isn't
    s.solid = i === 0 ? PS_BOX | PS_NOLERP : PS_BOX;
    pak.store(i, s);
  }
}

Deno.test("CL_LinkPacketEntities snaps PS_NOLERP entities", () => {
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    model: cl.modelPrecache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };

  try {
    clResetPrediction();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.numEntities = 4;
    cl.modelPrecache[1] = makeModel({
      name: "progs/ogre.mdl",
    });

    cl.mtime[1] = 0.9;
    cl.mtime[0] = 1.0;
    cl.time = 0.95;
    sendPacket(1, 0);
    clRelinkEntities();

    cl.mtime[1] = 1.0;
    cl.mtime[0] = 1.1;
    cl.time = 1.05; // halfway between the two packets
    sendPacket(2, 10);
    clRelinkEntities();

    assertNear(clEntities[2].origin[0], 10, 1e-4, "nolerp origin");
    assertNear(clEntities[2].angles[1], 10, 1e-4, "nolerp angles");
    assertNear(clEntities[3].origin[0], 5, 1e-4, "lerped origin");
    assertNear(clEntities[3].angles[1], 5, 1e-4, "lerped angles");
  } finally {
    clResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.modelPrecache[1] = old.model;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
  }
});

// Runs fn with a packet-entity client: one player slot, entities 2 and 3 in
// the packets (sendPacket), the slots below numEntities.
function withPacketClient(
  fn: () => void,
  { numEntities = 4, model }: { numEntities?: number; model?: Model } = {},
) {
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    model: cl.modelPrecache[1],
    model2: cl.modelPrecache[2],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
  const saved = [2, 3].map((i) => ({
    model: clEntities[i].model,
    msgtime: clEntities[i]._lastPESeq,
    flags: clEntities[i].lerpflags,
  }));
  try {
    clResetPrediction();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.numEntities = numEntities;
    cl.modelPrecache[1] = model ??
      makeModel({ name: "progs/ogre.mdl" });
    for (const i of [2, 3]) {
      clEntities[i].model = null;
      clEntities[i]._lastPESeq = 0;
    }
    fn();
  } finally {
    clResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.modelPrecache[1] = old.model;
    cl.modelPrecache[2] = old.model2;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
    [2, 3].forEach((i, k) => {
      clEntities[i].model = saved[k].model;
      clEntities[i]._lastPESeq = saved[k].msgtime;
      clEntities[i].lerpflags = saved[k].flags;
    });
  }
}

function snapshot(seq: number, x: number) {
  cl.mtime[1] = cl.mtime[0];
  cl.mtime[0] = 1 + seq / 10;
  cl.time = cl.mtime[0] - 0.05;
  sendPacket(seq, x);
}

Deno.test("a packet entity is linked once a frame, with or without a new snapshot", () => {
  // slots 2 and 3 are below numEntities, as a baseline makes them
  withPacketClient(() => {
    snapshot(1, 0);
    clRelinkEntities();
    assertEqual(clState.clNumvisedicts, 2, "frame with a snapshot");
    clRelinkEntities();
    assertEqual(clState.clNumvisedicts, 2, "frame without one");
    clRelinkEntities();
    assertEqual(clState.clNumvisedicts, 2, "and another");
  }, { numEntities: 3 });
});

Deno.test("a slot whose entity left the packet is emptied", () => {
  withPacketClient(() => {
    snapshot(1, 0);
    clRelinkEntities();
    assert(clEntities[3].model !== null, "linked");
    snapshot(2, 0);
    clGetEntityFrame(2).packetEntities.numEntities = 1; // 3 is gone
    clRelinkEntities();
    assertEqual(clState.clNumvisedicts, 1);
    assertEqual(clEntities[3].model, null, "emptied");
    assert(clEntities[2].model !== null, "the other stays");
  });
});

Deno.test("an ST_FRAMETIME model restarts its animation at a new frame or model", () => {
  withPacketClient(() => {
    snapshot(1, 0);
    clRelinkEntities();
    assertEqual(clEntities[2].syncbase, -cl.time, "starts with its model");
    const started = clEntities[2].syncbase;
    snapshot(2, 10);
    clRelinkEntities();
    assertEqual(clEntities[2].syncbase, started, "same frame, same start");
    snapshot(3, 20);
    clGetEntityFrame(3).packetEntities.frame[0] = 5;
    clRelinkEntities();
    assertEqual(clEntities[2].frame, 5);
    assertEqual(clEntities[2].syncbase, -cl.time, "a new frame restarts it");
  }, { model: makeModel({ name: "progs/a.iqm", synctype: 2 }) });
});

Deno.test("a sprite keeps its random phase until its model changes", () => {
  withPacketClient(() => {
    const { LERP_RESETANIM } = limits;
    cl.modelPrecache[2] = makeModel({
      name: "progs/other.mdl",
      synctype: 1,
    });
    snapshot(1, 0);
    clRelinkEntities();
    const phase = clEntities[2].syncbase;
    for (let n = 2; n < 8; n++) {
      snapshot(n, 10 * n);
      clRelinkEntities();
      clRelinkEntities();
    }
    assertEqual(clEntities[2].syncbase, phase, "phase kept");

    // a real change of model rolls a phase and resets the animation lerp
    const pak = clGetEntityFrame(8).packetEntities;
    snapshot(8, 80);
    clEntities[2].lerpflags &= ~LERP_RESETANIM;
    pak.modelindex[0] = 2;
    clRelinkEntities();
    assertEqual(clEntities[2].model, cl.modelPrecache[2]);
    assert((clEntities[2].lerpflags & LERP_RESETANIM) !== 0, "anim reset");
  }, { model: makeModel({ name: "progs/spr.mdl", synctype: 1 }) });
});

Deno.test("a packet entity's lights are where its model is drawn", () => {
  withPacketClient(() => {
    const { clDlights } = clientSession;
    for (const effect of [0x0004, 0x0008]) {
      clResetPrediction();
      clEntities[3].model = null;
      clEntities[3]._lastPESeq = 0;
      snapshot(1, 0);
      clRelinkEntities();
      for (const dl of clDlights) dl.die = 0;
      cl.mtime[1] = 1.1;
      cl.mtime[0] = 1.2;
      cl.time = 1.15; // halfway between the snapshots
      sendPacket(2, 10);
      clGetEntityFrame(2).packetEntities.effects[1] = effect;
      clRelinkEntities();
      const lit = clDlights.find((dl) => dl.key === 3 && dl.die >= cl.time);
      assertExists(lit, "light " + effect);
      assertNear(lit.origin[0], clEntities[3].origin[0], 1e-3, "origin");
      assertNear(clEntities[3].origin[0], 5, 1e-3, "lerped");
    }
  });
});

// Slot 3 on the NetQuake path (no valid sequence), at rest at the origin in
// this message; slots 1 and 2 are empty
function withNqEntity(fn: (ent: EntityType) => void, model?: Model) {
  const saved = [1, 2, 3].map((i) => ({
    model: clEntities[i].model,
    msgtime: clEntities[i].msgtime,
    effects: clEntities[i].effects,
    forcelink: clEntities[i].forcelink,
    flags: clEntities[i].lerpflags,
  }));
  const old = {
    num: cl.numEntities,
    view: cl.viewentity,
    precache: cl.particlePrecache,
    hook: clState.csqcDeltaUpdate,
    effects: { ...clientEffects },
    rocketTrail: cl_frame.clParticles.rocketTrail,
  };
  const ent = clEntities[3];
  withClientState(() => {
    try {
      clResetPrediction();
      clSetValidSequence(0);
      clResetEntEffects();
      cl.numEntities = 4;
      cl.viewentity = 1;
      cl.mtime[1] = 0.9;
      cl.mtime[0] = 1;
      cl.time = 1;
      clEntities[1].model = null;
      clEntities[2].model = null;
      ent.model = model ??
        makeModel({ name: "progs/ogre.mdl" });
      ent.msgtime = cl.mtime[0];
      ent.forcelink = true;
      ent.effects = 0;
      for (const v of [...ent.msgOrigins, ...ent.msgAngles]) v.fill(0);
      for (const dl of clientSession.clDlights) {
        dl.die = 0;
        dl.key = 0;
      }
      fn(ent);
    } finally {
      clResetPrediction();
      clResetEntEffects();
      cl.numEntities = old.num;
      cl.viewentity = old.view;
      cl.particlePrecache = old.precache;
      clState.csqcDeltaUpdate = old.hook;
      Object.assign(clientEffects, old.effects);
      cl_frame.clParticles.rocketTrail = old.rocketTrail;
      [1, 2, 3].forEach((i, k) => {
        Object.assign(clEntities[i], {
          model: saved[k].model,
          msgtime: saved[k].msgtime,
          effects: saved[k].effects,
          forcelink: saved[k].forcelink,
          lerpflags: saved[k].flags,
        });
      });
    }
  });
}

/** Slot 3's light this frame */
function light3() {
  return clientSession.clDlights.find((dl) =>
    dl.key === 3 && dl.die >= cl.time
  );
}

Deno.test("an entity keeps the same light on the NetQuake and packet paths", () => {
  // WinQuake cl_main.c CL_RelinkEntities: muzzle, bright, dim, each taking
  // the entity's slot, so the last one set stays
  const cases: [effects: number, kept: (dl: DLight) => boolean][] = [
    [0x0002 | 0x0004, (dl) => dl.radius >= 400 && dl.minlight === 0],
    [0x0002 | 0x0008, (dl) => dl.radius < 400 && dl.minlight === 0],
    [0x0004 | 0x0008, (dl) => dl.radius < 400 && dl.origin[2] === 0],
    [0x0002, (dl) => dl.minlight === 32],
  ];
  for (const [effects, kept] of cases) {
    withNqEntity((ent) => {
      ent.effects = effects;
      clRelinkEntities();
      const dl = light3();
      assert(dl !== undefined && kept(dl), "NetQuake path " + effects);
    });
    withPacketClient(() => {
      for (const dl of clientSession.clDlights) dl.die = 0;
      snapshot(1, 0);
      clGetEntityFrame(1).packetEntities.effects[1] = effects;
      clRelinkEntities();
      const dl = light3();
      assert(dl !== undefined && kept(dl), "packet path " + effects);
    });
  }
});

Deno.test("an FTE delta's trail and emit effects are drawn on the NetQuake path", () => {
  // QSS cl_main.c CL_RelinkEntities: the entity's traileffectnum stands in
  // for its model's trail and rocket light; emiteffectnum is drawn too
  const rocket = makeModel({
    name: "progs/missile.mdl",
    flags: 1,
  });
  withNqEntity(() => {
    const trails: string[] = [];
    const emits: string[] = [];
    let rockets = 0;
    cl.particlePrecache = ["", "te_trail", "te_emit"];
    clientEffects.pscriptTrail = (_w, name) => (trails.push(name), true);
    clientEffects.pscriptEmit = (_w, name) => (emits.push(name), true);
    cl_frame.clParticles.rocketTrail = () => rockets++;
    clSetEntityEffects(3, 1, 2);
    clRelinkEntities();
    assertEqual(trails.join(), "te_trail", "trail effect");
    assertEqual(emits.join(), "te_emit", "emit effect");
    assertEqual(rockets, 0, "no rocket trail");
    assert(light3() === undefined, "no rocket light");
    assertEqual(clState.clNumvisedicts, 1, "still drawn");
  }, rocket);
});

Deno.test("deltalisten takes a NetQuake entity before its lights and keeps its trail unless RSES_NOTRAILS", () => {
  const rocket = makeModel({
    name: "progs/missile.mdl",
    flags: 1,
  });
  // [what the hook answers, lights, rocket trails, entities drawn]
  const cases = [
    [0, 1, 1, 1], // not taken: as before, the dim light, trail and rocket light
    [DELTA_TAKEN, 0, 1, 0], // taken: no engine lights, the trail stays
    [DELTA_TAKEN | DELTA_NOTRAILS, 0, 0, 0],
  ];
  for (const [answer, lights, trails, drawn] of cases) {
    withNqEntity((ent) => {
      const offered: number[] = [];
      let rockets = 0;
      cl_frame.clParticles.rocketTrail = () => rockets++;
      clState.csqcDeltaUpdate = (_e, num) => (offered.push(num), answer);
      ent.effects = 0x0008; // EF_DIMLIGHT
      clRelinkEntities();
      assertEqual(offered.join(), "3", "offered");
      const dl = light3();
      assertEqual(dl !== undefined, lights === 1, "a light for " + answer);
      if (lights === 1) {
        // the rocket's own light (radius 200) is the last one set
        assertEqual(dl?.radius, 200, "the rocket's light, as before");
      }
      assertEqual(rockets, trails, "trail for " + answer);
      assertEqual(clState.clNumvisedicts, drawn, "drawn for " + answer);
    }, rocket);
  }
});

Deno.test("deltalisten takes a packet entity before its lights and keeps its trail unless RSES_NOTRAILS", () => {
  const rocket = makeModel({
    name: "progs/missile.mdl",
    flags: 1,
  });
  const hook = clState.csqcDeltaUpdate;
  const rocketTrail = cl_frame.clParticles.rocketTrail;
  const cases = [
    [0, 1, 1],
    [DELTA_TAKEN, 0, 1],
    [DELTA_TAKEN | DELTA_NOTRAILS, 0, 0],
  ];
  try {
    for (const [answer, lights, trails] of cases) {
      withPacketClient(() => {
        for (const dl of clientSession.clDlights) dl.die = 0;
        let rockets = 0;
        cl_frame.clParticles.rocketTrail = () => rockets++;
        clState.csqcDeltaUpdate = () => answer;
        snapshot(1, 0);
        clGetEntityFrame(1).packetEntities.effects[1] = 0x0008;
        clRelinkEntities();
        assertEqual(light3() !== undefined, lights === 1, "light " + answer);
        // both packet entities have the rocket model
        assertEqual(rockets, trails * 2, "trail " + answer);
      }, { model: rocket });
    }
  } finally {
    clState.csqcDeltaUpdate = hook;
    cl_frame.clParticles.rocketTrail = rocketTrail;
  }
});

// A packet of the entities `list`
function sendEntities(
  seq: number,
  list: [num: number, x: number, modelindex?: number][],
) {
  clSetServerSequence(seq);
  clSetValidSequence(seq);
  const pak = clGetEntityFrame(seq).packetEntities;
  pak.numEntities = list.length;
  list.forEach(([num, x, modelindex], i) => {
    const s = new EntityState();
    s.number = num;
    s.modelindex = modelindex ?? 1;
    s.origin[0] = x;
    s.solid = PS_BOX;
    pak.store(i, s);
  });
}

Deno.test("a slot above cl.numEntities is emptied when its entity is gone", () => {
  // missiles and gibs: packet parsing doesn't raise numEntities for them
  withPacketClient(() => {
    const ent = clEntities[6];
    const saved = { model: ent.model, last: ent._lastPESeq };
    try {
      ent.model = null;
      ent._lastPESeq = 0;
      cl.modelPrecache[2] = makeModel({
        name: "progs/spr.spr",
        synctype: 1,
      });
      snapshot(1, 0);
      sendEntities(1, [[6, 0, 2]]);
      clRelinkEntities();
      assert(ent.model !== null, "linked");
      const phase = ent.syncbase;
      snapshot(2, 0);
      sendEntities(2, []);
      clRelinkEntities();
      assertEqual(ent.model, null, "emptied");
      snapshot(3, 0);
      sendEntities(3, [[6, 0, 2]]);
      clRelinkEntities();
      assert(ent.syncbase !== phase, "a new entity in the slot, a new phase");
    } finally {
      ent.model = saved.model;
      ent._lastPESeq = saved.last;
    }
  }, { numEntities: 3 });
});

Deno.test("svc_setview onto a packet entity doesn't draw it unless chasing", async () => {
  const { cvarSet, cvarRegisterVariable } = await import(
    "../../src/console/cvar.ts"
  );
  if (cvarFindVar("chase_active") === null) {
    cvarRegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const view = cl.viewentity;
  const chase = required(cvarFindVar("chase_active")).string;
  try {
    withPacketClient(() => {
      cl.viewentity = 3;
      snapshot(1, 0);
      clRelinkEntities();
      assertEqual(clState.clNumvisedicts, 1, "the other entity only");
      assert(clEntities[3].model !== null, "still filled in");
      cvarSet("chase_active", "1");
      clRelinkEntities();
      assertEqual(clState.clNumvisedicts, 2, "chasing draws it");
    });
  } finally {
    cl.viewentity = view;
    cvarSet("chase_active", chase);
  }
});

Deno.test("a new packet entity's first trail starts where it is first drawn", async () => {
  const lerp = await import("../../src/client/lerp.ts");
  const { clParticles } = await import("../../src/client/frame.ts");
  const realtime = hostTiming.realtime;
  const frametime = hostTiming.hostFrametime;
  const rocketTrail = clParticles.rocketTrail;
  const segments: [from: number, to: number][] = [];
  try {
    withPacketClient(() => {
      lerp.clLerpReset();
      hostTiming.hostFrametime = 0.1;
      cl.modelPrecache[2] = makeModel({
        name: "progs/missile.mdl",
        flags: 1,
      });
      clParticles.rocketTrail = (a, b) => segments.push([a[0], b[0]]);
      let appeared = -1;
      // snapshot n is at server time 1 + n / 10; the missile is in the
      // snapshots from the 4th, 10 further on in each, and two arrive in a
      // frame, so the newest is ahead of the render time
      const frames = [[1], [2], [3], [4, 5], [6], [7], [8], [9]];
      for (let f = 0; f < frames.length && appeared < 0; f++) {
        hostTiming.realtime = (f + 1) / 10;
        for (const n of frames[f]) {
          cl.mtime[1] = cl.mtime[0];
          cl.mtime[0] = 1 + n / 10;
          sendEntities(n, n < 4 ? [[2, 0]] : [[2, 0], [3, 10 * n, 2]]);
          clGetEntityFrame(n).serverSequence = n;
          clGetEntityFrame(n).invalid = false;
          lerp.clLerpAddSnapshot(n, cl.mtime[0]);
        }
        segments.length = 0;
        clRelinkEntities();
        if (clEntities[3].model !== null) appeared = required(frames[f].at(-1));
      }
      assert(appeared > 0, "never drawn");
      assert(clEntities[3].origin[0] < 10 * appeared, "drawn in the past");
      assert(segments.length > 0, "a trail");
      for (const [from, to] of segments) {
        assertNear(from, to, 1e-3, "no segment to the newest origin");
      }
    });
  } finally {
    clParticles.rocketTrail = rocketTrail;
    lerp.clLerpReset();
    hostTiming.realtime = realtime;
    hostTiming.hostFrametime = frametime;
  }
});

Deno.test("the view entity leans with the velocity when there is no prediction", async () => {
  const { clSetPlayerInfo, clResetPrediction } = await import(
    "../../src/client/predict/prediction.ts"
  );
  const { cvarSet, cvarRegisterVariable } = await import(
    "../../src/console/cvar.ts"
  );
  if (cvarFindVar("chase_active") === null) {
    cvarRegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    maxclients: cl.maxclients,
    num: cl.numEntities,
    view: cl.viewentity,
    player: cl.playerentity,
    model: cl.modelPrecache[1],
    m0: cl.mtime[0],
    yaw: cl.viewangles[1],
    vel: Array.from(cl.velocity),
    demo: cls.demoplayback,
    chase: required(cvarFindVar("chase_active")).string,
    angle: clEntities[1].angles[2],
    model1: clEntities[1].model,
  };
  try {
    clResetPrediction();
    cls.demoplayback = true; // nothing is predicted
    cl.maxclients = 1;
    cl.numEntities = 2;
    cl.viewentity = 1;
    cl.playerentity = 1;
    cl.mtime[0] = 1.0;
    cl.viewangles[1] = 0;
    cl.modelPrecache[1] = makeModel({
      name: "progs/player.mdl",
    });
    cvarSet("chase_active", "0");
    const frame = (seq: number, modelindex: number, velocity: number[]) => {
      clSetServerSequence(seq);
      clSetValidSequence(seq);
      clGetEntityFrame(seq).packetEntities.numEntities = 0;
      clSetPlayerInfo(
        0,
        [0, 0, 0],
        velocity,
        0,
        0,
        0,
        0,
        0,
        0,
        null,
        modelindex,
        0,
      );
    };
    frame(1, 1, [0, 300, 0]);
    clRelinkEntities();
    assertEqual(clEntities[1].angles[2], -8, "with a model");

    // QuakeC took the model away: the lean follows the velocity still
    cl.mvelocity[0].set([0, -300, 0]);
    cl.mvelocity[1].set([0, -300, 0]);
    frame(2, 0, [0, -300, 0]);
    clEntities[1].angles[2] = 0;
    clRelinkEntities();
    assertEqual(clEntities[1].angles[2], 8, "without one");

    // a camera on another player who has no state: level, not the last lean
    cl.playerentity = 2;
    cl.maxclients = 2;
    cl.numEntities = 3;
    clEntities[1].angles[2] = 5;
    frame(3, 0, [0, 300, 0]);
    clRelinkEntities();
    assertEqual(clEntities[1].angles[2], 0, "camera without a player");
  } finally {
    clResetPrediction();
    cvarSet("chase_active", old.chase);
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.viewentity = old.view;
    cl.playerentity = old.player;
    cl.modelPrecache[1] = old.model;
    cl.mtime[0] = old.m0;
    cl.viewangles[1] = old.yaw;
    cl.velocity.set(old.vel);
    cls.demoplayback = old.demo;
    clEntities[1].angles[2] = old.angle;
    clEntities[1].model = old.model1;
  }
});

Deno.test("CL_LinkPlayers rolls a strafing player and the beam and model follow this frame's prediction", async () => {
  const { clPredictMove, clSetServerState, clSimorg, clSimsmooth } =
    await import(
      "../../src/client/predict/prediction.ts"
    );
  const { cvarSet, cvarRegisterVariable } = await import(
    "../../src/console/cvar.ts"
  );
  if (cvarFindVar("chase_active") === null) {
    cvarRegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const { gameClientState } = await import("../../src/host/game_client.ts");
  const { quakeTempEntities } = await import(
    "../../src/games/shared/temp_entities.ts"
  );
  const { STAT_HEALTH } = limits;
  const old = {
    maxclients: cl.maxclients,
    num: cl.numEntities,
    view: cl.viewentity,
    player: cl.playerentity,
    model: cl.modelPrecache[1],
    m0: cl.mtime[0],
    health: cl.stats[STAT_HEALTH],
    chase: cvarFindVar("chase_active")?.string ?? "0",
    te: gameClientState.tempEntities,
    yaw: cl.viewangles[1],
    sv: sv.active,
  };
  const beam = clientSession.clBeams[0];
  const oldBeam = {
    model: beam.model,
    entity: beam.entity,
    endtime: beam.endtime,
  };
  const zero = new Float32Array(3);
  const players = [1, 2].map((i) => ({
    ent: clEntities[i],
    model: clEntities[i].model,
  }));
  try {
    clResetPrediction();
    sv.active = false;
    cl.maxclients = 2;
    cl.numEntities = 3;
    cl.viewentity = 1;
    cl.playerentity = 1;
    cl.mtime[0] = 1.0;
    cl.viewangles[1] = 0;
    cl.modelPrecache[1] = makeModel({
      name: "progs/player.mdl",
    });
    cl.stats[STAT_HEALTH] = 0; // clPredictMove takes the server's state
    cvarSet("chase_active", "1");
    gameClientState.tempEntities = quakeTempEntities;
    beam.model = makeModel({ name: "progs/bolt.mdl" });
    beam.entity = 1;
    beam.endtime = cl.time + 100;
    beam.end.set([0, 0, 500]);
    cvarSet("cl_nopred", "0");

    const strafe = [0, 300, 0]; // right of a player facing +x is -y
    clSetServerSequence(1);
    clSetValidSequence(1);
    clGetEntityFrame(1).packetEntities.numEntities = 0;
    for (const [num, x] of [[0, 100], [1, 200]]) {
      clSetPlayerInfo(num, [x, 0, 0], strafe, 3, 0, 0, 0, 0, 0, null, 1, 0);
    }
    clSetServerState([50, 0, 0], zero, true);
    clPredictMove();
    assertEqual(clSimorg[0], 50);
    // this frame the prediction moves on
    clSetServerState([70, 0, 0], strafe, true);
    withFakeServer([], () => {
      clReadFromServer();
    });
    assertEqual(clSimorg[0], 70, "predicted this frame");
    const expected = 70 + clSimsmooth[0];
    assertNear(clEntities[1].origin[0], expected, 1e-3, "chase model");
    assertNear(beam.start[0], expected, 1e-3, "beam");
    assertNear(clEntities[1].angles[2], -8, 1e-3, "local roll");
    assertNear(clEntities[2].angles[2], -8, 1e-3, "other player's roll");

    // out of the chase camera the beam still starts at the prediction, not
    // at the server's origin that the view entity keeps
    cvarSet("chase_active", "0");
    clEntities[1].origin[0] = 100; // the server's, as clSetPlayerInfo keeps it
    clSetServerState([80, 0, 0], strafe, true);
    withFakeServer([], () => {
      clReadFromServer();
    });
    assertNear(beam.start[0], 80 + clSimsmooth[0], 1e-3, "beam, not chasing");
    cvarSet("chase_active", "1");

    // no roll standing still
    clSetServerState([70, 0, 0], zero, true);
    clSetPlayerInfo(1, [200, 0, 0], zero, 3, 0, 0, 0, 0, 0, null, 1, 0);
    withFakeServer([], () => {
      clReadFromServer();
    });
    assertEqual(clEntities[2].angles[2], 0, "level");

    // a player who loses their model is not a parent for attached entities
    assert(clEntities[2].model !== null, "has a model");
    clSetPlayerInfo(1, [200, 0, 0], zero, 3, 0, 0, 0, 0, 0, null, 0, 0);
    withFakeServer([], () => {
      clReadFromServer();
    });
    assertEqual(clEntities[2].model, null, "no model");
  } finally {
    clResetPrediction();
    cvarSet("chase_active", old.chase);
    gameClientState.tempEntities = old.te;
    sv.active = old.sv;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.viewentity = old.view;
    cl.playerentity = old.player;
    cl.modelPrecache[1] = old.model;
    cl.mtime[0] = old.m0;
    cl.stats[STAT_HEALTH] = old.health;
    cl.viewangles[1] = old.yaw;
    beam.model = oldBeam.model;
    beam.entity = oldBeam.entity;
    beam.endtime = oldBeam.endtime;
    for (const { ent, model } of players) ent.model = model;
  }
});

// lerp.ts: against a remote PROTOCOL_ICARO server, packet entities are
// drawn at the render time, between the snapshots each side of it, even when
// a frame parses several.
Deno.test("packet entities are drawn where their snapshots put them at the render time", async () => {
  const lerp = await import("../../src/client/lerp.ts");
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    model: cl.modelPrecache[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
    realtime: hostTiming.realtime,
    frametime: hostTiming.hostFrametime,
  };
  try {
    clResetPrediction();
    lerp.clLerpReset();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.numEntities = 4;
    cl.modelPrecache[1] = makeModel({
      name: "progs/ogre.mdl",
    });
    hostTiming.hostFrametime = 0.1;

    // snapshot n at server time 1 + n / 10 puts both entities at 10 n. It
    // arrives at realtime n / 10, except that from the 20th two come in each
    // frame
    const frames: [realtime: number, packets: number[]][] = [];
    for (let n = 1; n < 20; n++) frames.push([n / 10, [n]]);
    for (let n = 20; n < 30; n += 2) frames.push([(n + 1) / 10, [n, n + 1]]);
    for (const [frame, packets] of frames) {
      hostTiming.realtime = frame;
      for (const n of packets) {
        cl.mtime[1] = cl.mtime[0];
        cl.mtime[0] = 1 + n / 10;
        sendPacket(n, 10 * n);
        clGetEntityFrame(n).serverSequence = n; // as parsed
        clGetEntityFrame(n).invalid = false;
        lerp.clLerpAddSnapshot(n, cl.mtime[0]);
      }
      clRelinkEntities();
      // no earlier than the first snapshot
      const time = Math.max(lerp.clLerpTime(), 1.1);
      assertNear(
        clEntities[3].origin[0],
        100 * (time - 1),
        1e-3,
        "at " + time,
      );
      const to = lerp.clLerpToSequence();
      assertEqual(clEntities[2].origin[0], 10 * to, "nolerp");
    }
    assertEqual(
      lerp.clLerpToSequence() - lerp.clLerpFromSequence(),
      1,
      "not between two snapshots in a row",
    );
    const frac = lerp.clLerpFrac();
    assert(frac > 0 && frac < 1, "not between them: " + frac);
  } finally {
    clResetPrediction();
    lerp.clLerpReset();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.modelPrecache[1] = old.model;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
    hostTiming.realtime = old.realtime;
    hostTiming.hostFrametime = old.frametime;
  }
});

Deno.test("an attached entity's tag comes from the snapshot its origin does", async () => {
  const lerp = await import("../../src/client/lerp.ts");
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    model: cl.modelPrecache[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
    realtime: hostTiming.realtime,
    frametime: hostTiming.hostFrametime,
  };
  try {
    clResetPrediction();
    lerp.clLerpReset();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.numEntities = 4;
    cl.modelPrecache[1] = makeModel({
      name: "progs/ogre.mdl",
    });
    hostTiming.hostFrametime = 0.1;
    // entity 3 is in the world at 10 n, except that from snapshot 15 to 24
    // it is attached to 2 at an offset of 5
    let wrong = 0;
    let slid = 0; // tag changes drawn with a slide (r_lerpmove) from the old place
    let prevTag = 0;
    // two snapshots come in each frame, so the render time is behind the
    // newest one
    for (let n = 1; n < 40; n += 2) {
      hostTiming.realtime = (n + 1) / 10;
      for (const m of [n, n + 1]) {
        cl.mtime[1] = cl.mtime[0];
        cl.mtime[0] = 1 + m / 10;
        sendPacket(m, 10 * m);
        const attached = m >= 16 && m < 26;
        const s = new EntityState();
        s.number = 3;
        s.modelindex = 1;
        s.solid = PS_BOX;
        s.origin[0] = attached ? 5 : 10 * m;
        s.tagEntity = attached ? 2 : 0;
        clGetEntityFrame(m).packetEntities.store(1, s);
        clGetEntityFrame(m).serverSequence = m;
        clGetEntityFrame(m).invalid = false;
        lerp.clLerpAddSnapshot(m, cl.mtime[0]);
      }
      for (let sub = 0; sub < 2; sub++) {
        hostTiming.realtime = (n + 1) / 10 + sub / 20;
        clRelinkEntities();
        const ent = clEntities[3];
        // attached or detached: the renderer must not slide it from the old
        // place (LERP_RESETMOVE), which it clears once drawn
        if (
          ent.tagEntity !== prevTag &&
          (ent.lerpflags & limits.LERP_RESETMOVE) === 0
        ) slid++;
        prevTag = ent.tagEntity;
        ent.lerpflags &= ~limits.LERP_RESETMOVE;
        const time = Math.max(lerp.clLerpTime(), 1.1);
        if (ent.tagEntity !== 0) {
          if (ent.origin[0] !== 5) wrong++;
        } else if (Math.abs(ent.origin[0] - 100 * (time - 1)) > 10.01) {
          wrong++; // not a snap to the new place either
        }
      }
    }
    assertEqual(wrong, 0, "frames with an offset taken for a place or back");
    assertEqual(slid, 0, "tag changes that would slide under r_lerpmove");
  } finally {
    clResetPrediction();
    lerp.clLerpReset();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.modelPrecache[1] = old.model;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
    hostTiming.realtime = old.realtime;
    hostTiming.hostFrametime = old.frametime;
  }
});

// svc_setview onto another player's edict (a spectator or chase mod): only
// the local player's entity is written by clSetPlayerInfo, so clLinkPlayers
// gives the camera its origin.
Deno.test("CL_LinkPlayers gives a camera on another player its origin", async () => {
  const { clSetPlayerInfo } = await import(
    "../../src/client/predict/prediction.ts"
  );
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    view: cl.viewentity,
    player: cl.playerentity,
    model: cl.modelPrecache[1],
    m0: cl.mtime[0],
    demo: cls.demoplayback,
  };
  const other = clEntities[2];
  const oldEnt = { model: other.model, origin: Array.from(other.origin) };
  const zero = new Float32Array(3);

  try {
    clResetPrediction();
    cls.demoplayback = false;
    sv.active = false;
    cl.maxclients = 2;
    cl.viewentity = 2; // the camera is on the other player
    cl.playerentity = 1;
    cl.numEntities = 3;
    cl.mtime[0] = 1.0;
    cl.modelPrecache[1] = makeModel({
      name: "progs/player.mdl",
    });
    other.origin.fill(0);

    clSetServerSequence(1);
    clSetValidSequence(1);
    clGetEntityFrame(1).packetEntities.numEntities = 0;
    for (const [num, x] of [[0, 100], [1, 300]]) {
      clSetPlayerInfo(num, [x, 0, 0], zero, 3, 0, 0, 0, 0, 0, null, 1, 0);
    }
    clRelinkEntities();

    assertNear(other.origin[0], 300, 1e-3, "the camera's origin");
  } finally {
    clResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.viewentity = old.view;
    cl.playerentity = old.player;
    cl.modelPrecache[1] = old.model;
    cl.mtime[0] = old.m0;
    cls.demoplayback = old.demo;
    other.model = oldEnt.model;
    other.origin.set(oldEnt.origin);
  }
});

// rMirror draws clEntities[cl.viewentity] in reflections, so clLinkPlayers
// fills it in from svc_playerinfo even though it doesn't add it to the
// visedicts list (cl_main.c CL_RelinkEntities does the same).
Deno.test("CL_LinkPlayers fills in the view entity without drawing it", async () => {
  const client = await import("../../src/client/session.ts");
  const { clSetPlayerInfo, clSetServerState, clPredictMove, clSimorg } =
    await import("../../src/client/predict/prediction.ts");
  const { cvarRegisterVariable, cvarSet, cvarFindVar } = await import(
    "../../src/console/cvar.ts"
  );
  if (cvarFindVar("chase_active") === null) {
    cvarRegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.numEntities,
    view: cl.viewentity,
    player: cl.playerentity,
    model: cl.modelPrecache[1],
    m0: cl.mtime[0],
    demo: cls.demoplayback,
    chase: required(cvarFindVar("chase_active")).string,
  };
  const ent = clEntities[1];
  const oldEnt = {
    model: ent.model,
    frame: ent.frame,
    origin: Array.from(ent.origin),
  };
  const zero = new Float32Array(3);

  function serverFrame(seq: number, modelindex: number) {
    clSetServerSequence(seq);
    clSetValidSequence(seq);
    clGetEntityFrame(seq).packetEntities.numEntities = 0;
    clSetPlayerInfo(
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
    clResetPrediction();
    cls.demoplayback = false;
    cl.maxclients = 1;
    cl.viewentity = 1;
    cl.playerentity = 1;
    cl.numEntities = 2;
    cl.mtime[0] = 1.0;
    const player = makeModel({
      name: "progs/player.mdl",
    });
    cl.modelPrecache[1] = player;

    // predicted origin (50) differs from the server's (100)
    clSetServerState([50, 0, 0], zero, true);
    hostTiming.hostStepped = true; // clPredictMove copies, no pmove
    clPredictMove();
    hostTiming.hostStepped = false;
    assertEqual(clSimorg[0], 50, "cl_simorg");

    serverFrame(1, 1);
    clRelinkEntities();

    assertEqual(ent.model, player, "view entity model");
    assertEqual(ent.frame, 3, "view entity frame");
    assertEqual(ent.origin[0], 100, "view entity at the server's origin");
    assertEqual(clState.clNumvisedicts, 0, "view entity not in cl_visedicts");

    // chase camera: drawn, at the predicted origin
    cvarSet("chase_active", "1");
    serverFrame(2, 1);
    clRelinkEntities();
    cvarSet("chase_active", "0");
    assertEqual(clState.clNumvisedicts, 1, "chase: one entity drawn");
    assertEqual(client.clVisedicts[0], ent, "chase: the view entity");
    assertEqual(ent.origin[0], 50, "chase: at the predicted origin");

    // no model, then not in the server frame at all
    serverFrame(3, 0);
    ent.model = player;
    clRelinkEntities();
    assertEqual(ent.model, null, "no view entity model after modelindex 0");

    serverFrame(4, 1);
    clSetServerSequence(5);
    clSetValidSequence(5);
    clGetEntityFrame(5).packetEntities.numEntities = 0;
    ent.model = player;
    clRelinkEntities();
    assertEqual(ent.model, null, "nor while the player is inactive");
  } finally {
    clResetPrediction();
    cvarSet("chase_active", old.chase);
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.numEntities = old.num;
    cl.viewentity = old.view;
    cl.playerentity = old.player;
    cl.modelPrecache[1] = old.model;
    cl.mtime[0] = old.m0;
    cls.demoplayback = old.demo;
    ent.model = oldEnt.model;
    ent.frame = oldEnt.frame;
    ent.origin.set(oldEnt.origin);
  }
});

const { ca_connected, ca_disconnected, SIGNONS } = await import(
  "../../src/host/client_port.ts"
);

const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");

const { szAlloc, szClear, szWrite } = await import(
  "../../src/net/sizebuf.ts"
);

const { svc_disconnect, svc_nop, svc_time, svc_print, clc_nop } = await import(
  "../../src/games/shared/protocol.ts"
);

Deno.test("CL_Disconnect clears the intermission and colour shifts", () => {
  const saved = {
    state: cls.state,
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
    signon: cls.signon,
    intermission: cl.intermission,
    cshift: view.cshiftEmpty.percent,
    blend: Float32Array.from(cl_frame.vBlend),
  };

  try {
    cls.state = ca_disconnected;
    cls.demoplayback = false;
    cl.intermission = 2;
    view.cshiftEmpty.percent = 50;
    cl_frame.vBlend.set([1, 0.5, 0.25, 0.75]);

    clDisconnect();

    assertEqual(cl.intermission, 0, "intermission");
    assertEqual(view.cshiftEmpty.percent, 0, "v_cshift percent");
    for (let i = 0; i < 4; i++) {
      assertEqual(cl_frame.vBlend[i], 0, "v_blend[" + i + "]");
    }
  } finally {
    cls.state = saved.state;
    cls.demoplayback = saved.demo;
    cls.timedemo = saved.timedemo;
    cls.signon = saved.signon;
    cl.intermission = saved.intermission;
    view.cshiftEmpty.percent = saved.cshift;
    cl_frame.vBlend.set(saved.blend);
  }
});

interface ServerMessage {
  reliable: boolean;
  bytes: Uint8Array;
}

// Runs fn connected to a fake net driver whose queue holds the given server
// messages. Returns what the client sent reliably. With
// `closed`, the server has closed the connection after sending them: reads
// return what is queued and then fail, and sends fail at once, as in the
// browser transports.
function withFakeServer(
  queue: ServerMessage[],
  fn: () => void,
  closed = false,
): number[][] {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  const restoreSockets = useSockets(1);
  const saved = {
    state: cls.state,
    netcon: cls.netcon,
    demoplayback: cls.demoplayback,
    demonum: cls.demonum,
    svactive: sv.active,
  };
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedClientMessage = {
    data: cls.message.data,
    maxsize: cls.message.maxsize,
  };
  const savedNow = performance.now;

  const sent: number[][] = [];
  net.netDrivers[FAKE_DRIVER] = fakeNetDriver({
    qGetMessage(_sock) {
      const msg = queue.shift();
      if (msg === undefined) return closed ? -1 : 0;
      szClear(net_framing.netMessage);
      szWrite(net_framing.netMessage, msg.bytes, msg.bytes.length);
      return msg.reliable ? 1 : 2;
    },
    qSendMessage(_sock, data) {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    sendUnreliableMessage() {
      return closed ? -1 : 1;
    },
    isDead: () => closed,
    close() {},
  });

  try {
    // more than 5 s after the last keepalive
    performance.now = () => 1e9;

    const sock = openSocket({ driver: FAKE_DRIVER, lastMessageTime: 1e9 });

    cls.state = ca_connected;
    cls.netcon = sock;
    cls.demoplayback = false;
    cls.demonum = -1;
    sv.active = false;
    szAlloc(cls.message, 1024);

    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(1024);
    net_framing.netMessage.maxsize = 1024;

    fn();
    return sent;
  } finally {
    performance.now = savedNow;
    net.netDrivers[FAKE_DRIVER] = savedDriver;
    restoreSockets();
    cls.state = saved.state;
    cls.netcon = saved.netcon;
    cls.demoplayback = saved.demoplayback;
    cls.demonum = saved.demonum;
    sv.active = saved.svactive;
    cls.message.data = savedClientMessage.data;
    cls.message.maxsize = savedClientMessage.maxsize;
    szClear(cls.message);
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
  }
}

Deno.test("CL_KeepaliveMessage reads queued datagrams and sends a nop", () => {
  const queue = [
    { reliable: false, bytes: new Uint8Array([svc_nop]) },
    // a stale entity update from before a level change
    { reliable: false, bytes: new Uint8Array([svc_time, 1, 2, 3, 4]) },
  ];

  const sent = withFakeServer(queue, () => {
    // the message being parsed (clParseServerInfo's)
    szClear(net_framing.netMessage);
    szWrite(net_framing.netMessage, new Uint8Array([9, 8, 7]), 3);

    clKeepaliveMessage();

    assertEqual(queue.length, 0, "queued messages read");
    assertEqual(
      net_framing.netMessage.cursize,
      3,
      "net_message size restored",
    );
    assertEqual(
      Array.from(net_framing.netMessage.data.subarray(0, 3)).join(","),
      "9,8,7",
      "net_message data restored",
    );
    assertEqual(cls.message.cursize, 0, "cls.message cleared");
  });

  assertEqual(sent.length, 1, "reliable messages sent");
  assertEqual(sent[0].join(","), String(clc_nop), "clc_nop sent");
});

Deno.test("CL_KeepaliveMessage errors on a reliable message", () => {
  const queue = [{ reliable: true, bytes: new Uint8Array([svc_print, 0]) }];

  // hostError disconnects through the ClientHost hostInit installs
  const unbind = TC_BindClientHost({ clDisconnect });
  withFakeServer(queue, () => {
    szClear(net_framing.netMessage);
    let thrown: unknown = null;
    try {
      clKeepaliveMessage();
    } catch (e) {
      thrown = e;
    } finally {
      unbind();
    }

    assertEqual(
      thrown instanceof Error &&
        thrown.message.startsWith(
          "Host_Error: CL_KeepaliveMessage: received a message",
        ),
      true,
      "Host_Error",
    );
    assertEqual(cls.state, ca_disconnected, "disconnected");
  });
});

Deno.test("CL_Disconnect stops the music (QuakeSpasm CL_Disconnect)", () => {
  let stops = 0;
  const state = cls.state;
  audioDriverInstall({
    play() {},
    pause() {},
    resume() {},
    stop: () => stops++,
  });
  try {
    cls.state = ca_disconnected;
    clDisconnect();
    assertEqual(stops, 1, "stopped");
  } finally {
    cls.state = state;
  }
});

// One client frame, sends before reads as in hostFrame, on a connection the
// server has closed with `queue` still unread. Returns what the player is told
// and what the automatic reconnect (reconnect.ts) is doing.
function frameAfterClose(queue: ServerMessage[]) {
  const printed: string[] = [];
  const saved = { signon: cls.signon, movemessages: cl.movemessages };
  const unbind = TC_BindClientHost({ clDisconnect });
  clrInit({
    connect: () => Promise.resolve(false),
    canReconnect: () => true,
    isHidden: () => false,
    print: () => {},
    notify: () => {},
    giveUp: () => {},
    now: () => 0,
    setTimer: () => timerId(),
    clearTimer: () => {},
  });
  clSetPrintHook((str) => printed.push(str));
  try {
    withFakeServer(queue, () => {
      clrConnected("rtc:ABCD2345");
      cls.signon = SIGNONS;
      cl.movemessages = 2; // clSendMove drops the first two
      try {
        clSendCmd();
        if (cls.state === ca_connected) clReadFromServer();
      } catch (e) {
        if (!(e instanceof HostEndGame)) throw e;
      }
      assertEqual(cls.state, ca_disconnected, "disconnected");
    }, true);
    return { printed: printed.join(""), phase: clrPhase() };
  } finally {
    clrCancel();
    clSetPrintHook(null);
    unbind();
    cls.signon = saved.signon;
    cl.movemessages = saved.movemessages;
  }
}

Deno.test("a kick still unread when the connection closes is read, and not retried", () => {
  const text = new TextEncoder().encode("Kicked by host\n");
  const kick = new Uint8Array([svc_print, ...text, 0, svc_disconnect]);
  const { printed, phase } = frameAfterClose([{ reliable: true, bytes: kick }]);
  assertEqual(printed, "Kicked by host\n", "the player sees the kick");
  assertEqual(phase, "idle", "no reconnect");
});

Deno.test("a connection that closes without svc_disconnect is retried", () => {
  assertEqual(frameAfterClose([]).phase, "waiting", "nothing unread");
  const nop = new Uint8Array([svc_nop]);
  const { phase } = frameAfterClose([{ reliable: false, bytes: nop }]);
  assertEqual(phase, "waiting", "other messages unread");
});
