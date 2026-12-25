// physics.ts: server physics.

import { assert, assertEqual, assertNear } from "../support/assert.ts";
import type { GameModule } from "../../src/game-api/game_module.ts";
import type { Vec3Read } from "../../src/sim/mathlib.ts";
import { Edict } from "../../src/vm/edict_mem.ts";
import { prSetStringsData } from "../../src/vm/progs_strings.ts";
import { qcvm } from "../../src/vm/progs.ts";
import {
  svAddGravity,
  svCheckWater,
  svCheckWaterTransition,
  svFlyMove,
  svPhysics,
  svPhysicsClient,
  svPhysicsFollow,
  svPhysicsStep,
  svPhysicsToss,
  svWalkMove,
} from "../../src/server/physics.ts";
import { svPushEntity } from "../../src/server/phys_world.ts";
import {
  svPhysicsPusher,
  svPushMove,
  svPushRotate,
} from "../../src/server/push.ts";
import { svCheckVelocity } from "../../src/sim/check_velocity.ts";
import {
  sv_gameplayfix_maxvelocitylength,
  sv_gravity,
} from "../../src/sim/phys_cvars.ts";
import * as cvar from "../../src/console/cvar.ts";
import * as phys_cvars from "../../src/sim/phys_cvars.ts";
import * as server_cvars from "../../src/sim/server_cvars.ts";
import { setPhysicsSoundDefaults } from "../../src/sim/server_cvars.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { cmdExecuteString } from "../../src/console/cmd.ts";
import { srcCommand } from "../../src/console/cmd_state.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSet,
} from "../../src/console/cvar.ts";
import {
  DFunction,
  OFS_RETURN,
  OP_CALL0,
  OP_DONE,
} from "../../src/vm/opcodes.ts";
import { prAllocEdicts, prExtfuncs } from "../../src/vm/progs_init.ts";
import { prExtfields } from "../../src/vm/edict.ts";
import {
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_NOT,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../../src/sim/limits.ts";
import { pr_checkextension } from "../../src/vm/progs_init.ts";
import {
  Client,
  sv,
  sv as server_sv,
  svs,
  svs as server_svs,
  svUser,
} from "../../src/server/state.ts";
import {
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_BOUNCE,
  MOVETYPE_BOUNCEMISSILE,
  MOVETYPE_FLY,
  MOVETYPE_FLYMISSILE,
  MOVETYPE_FOLLOW,
  MOVETYPE_NONE,
  MOVETYPE_PUSH,
  MOVETYPE_STEP,
  MOVETYPE_TOSS,
  MOVETYPE_WALK,
  svMoveType,
} from "../../src/sim/edict_constants.ts";
import { SV_TestState, svLinkEdictDirect } from "../support/sv_test_state.ts";
import { serverState } from "../support/server_state.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { SizeBuf } from "../../src/net/sizebuf.ts";
import { svCheckMovevars } from "../../src/server/signon.ts";
import { svUpdateToReliableMessages } from "../../src/server/datagram.ts";
import { svc_stufftext } from "../../src/games/shared/protocol.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../src/sim/model/bspfile.ts";
import { Model } from "../../src/sim/model/types.ts";
import { Hull } from "../../src/sim/model/types_brush.ts";
import { Trace } from "../../src/sim/trace.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import { svClearWorld, svWorldTestHooks } from "../../src/sim/world.ts";
import {
  sv_edgefriction,
  sv_freezenonclients,
  sv_gameplayfix_bouncedownslopes,
  sv_gameplayfix_elevators,
  sv_gameplayfix_spawnbeforethinks,
} from "../../src/sim/server_cvars.ts";
import { makeHull } from "../support/hull.ts";
import { makeClient, withSavedServer } from "../support/sv_client_fixtures.ts";
import { statementCode } from "../support/synthetic_progs.ts";
import { zeroedGlobals } from "../support/vm_words.ts";

await import("../support/server_calls.ts");

/** A progs function, bound to builtin -firstStatement when that is negative */
function makeFunction(firstStatement: number): DFunction {
  return Object.assign(new DFunction(), { firstStatement });
}

/** What a test says of a trace: its plane by the normal alone */
type TraceFixture = Partial<Omit<Trace, "endpos" | "plane">> & {
  endpos: Vec3Read;
  normal?: Vec3Read;
};

/** A trace for a stub of svMoveInto to return */
function makeTrace({ endpos, normal, ...fields }: TraceFixture): Trace {
  const trace = Object.assign(new Trace(), fields);
  trace.endpos.set(endpos);
  if (normal !== undefined) trace.plane.normal.set(normal);
  return trace;
}

Deno.test("SV_AddGravity reads a custom gravity field", () => {
  const gravityFieldOffset = 105;
  const entity = new Edict(1, gravityFieldOffset + 1);
  const oldFrametime = hostTiming.hostFrametime;
  const oldGravityValue = sv_gravity.value;
  const oldOffset = prExtfields.gravity;

  try {
    prExtfields.gravity = gravityFieldOffset;
    sv_gravity.value = 800;
    hostTiming.hostFrametime = 0.01;

    entity._fieldAccessor.setFloat(gravityFieldOffset, 0.5);
    entity.v.velocity[2] = 0;
    svAddGravity(entity);
    assertNear(entity.v.velocity[2], -4, 0.00001, "half gravity velocity");

    entity._fieldAccessor.setFloat(gravityFieldOffset, 0);
    entity.v.velocity[2] = 0;
    svAddGravity(entity);
    assertNear(
      entity.v.velocity[2],
      -8,
      0.00001,
      "zero field default velocity",
    );

    prExtfields.gravity = -1;
    entity._fieldAccessor.setFloat(gravityFieldOffset, 0.5);
    entity.v.velocity[2] = 0;
    svAddGravity(entity);
    assertNear(
      entity.v.velocity[2],
      -8,
      0.00001,
      "missing field default velocity",
    );
  } finally {
    prExtfields.gravity = oldOffset;
    hostTiming.hostFrametime = oldFrametime;
    sv_gravity.value = oldGravityValue;
  }
});

Deno.test("edgefriction console cvar updates the movement setting", () => {
  const oldString = sv_edgefriction.string;
  const registered = cvarFindVar(sv_edgefriction.name);

  if (registered === null) {
    cvarRegisterVariable(sv_edgefriction);
  } else if (registered !== sv_edgefriction) {
    throw new Error("edgefriction name is owned by another cvar");
  }

  if (cvarFindVar("edgefriction") !== sv_edgefriction) {
    throw new Error("edgefriction is not the registered movement cvar");
  }

  try {
    if (cvarFindVar("sv_edgefriction") !== null) {
      throw new Error("obsolete sv_edgefriction cvar is still registered");
    }

    cmdExecuteString("edgefriction 1.25", srcCommand);
    if (sv_edgefriction.value !== 1.25) {
      throw new Error(
        `expected edge friction 1.25, got ${sv_edgefriction.value}`,
      );
    }
  } finally {
    cvarSet(sv_edgefriction.name, oldString);
  }
});

// sv_freezenonclients (Ironwail): SV_Physics runs only the world and the
// client slots, and sv.time stands still. Default 0 keeps id's behaviour.
const G_RECORD = 30;

// global holding the recorder builtin's function number

// Runs two frames: the first with the cvar off, the second with it on.
// Returns what each frame ran and the server time after it. Entity 2 gets
// otherMovetype.
function runFrames(
  otherMovetype: number = MOVETYPE_NONE,
  setup: (other: Edict, player: Edict) => void = () => {},
) {
  const saved = {
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
    prFunctions: qcvm.prFunctions,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prCode: qcvm.prCode,
    progs_sv: serverState.sv,
    progs_svs: serverState.svs,
    cvar: [sv_freezenonclients.string, sv_freezenonclients.value] as const,
  };

  const ran: number[] = [];
  const gs = Object.assign(zeroedGlobals(), {
    StartFrame: 1,
    PlayerPreThink: 1,
    PlayerPostThink: 1,
  });
  const edicts = prAllocEdicts(3, 105);

  // svLinkEdict is stubbed: there is no world to link into
  const restore = SV_TestState({
    sv: { edicts, numEdicts: 3, time: 1 },
    svs: { maxclients: 1, clients: [makeClient({ active: true })] },
    globals: gs,
    phys: { svLinkEdict: () => {} },
    frametime: 0.1,
  });
  const sv = server_sv;

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    qcvm.prGlobalsInt[G_RECORD] = 2;
    qcvm.prBuiltins = [() => {}, () => ran.push(gs.self)];
    qcvm.prNumbuiltins = 2;

    // function 1 calls builtin #1 (function 2), which records self
    qcvm.prFunctions = [new DFunction(), makeFunction(0), makeFunction(-1)];
    qcvm.prCode = statementCode([
      { op: OP_CALL0, a: G_RECORD, b: 0, c: 0 },
      { op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 },
    ]);

    serverState.sv = sv;
    serverState.svs = server_svs;

    // world (0) and a non-client (2) both think this frame; 1 is a live
    // client, whose PlayerPreThink and PlayerPostThink record it
    for (const e of [0, 1]) {
      edicts[e].v.movetype = MOVETYPE_NONE;
    }
    edicts[2].v.movetype = otherMovetype;
    setup(edicts[2], edicts[1]);
    const frames = [];

    for (const freeze of [0, 1]) {
      sv_freezenonclients.string = String(freeze);
      sv_freezenonclients.value = freeze;
      for (const e of [0, 2]) {
        edicts[e].v.think = 1;
        edicts[e].v.nextthink = sv.time + 0.05;
      }

      ran.length = 0;
      svPhysics();
      frames.push({
        ran: ran.join(" "),
        time: Math.round(sv.time * 1000) / 1000,
      });
    }

    return frames;
  } finally {
    qcvm.prBuiltins = saved.prBuiltins;
    qcvm.prNumbuiltins = saved.prNumbuiltins;
    qcvm.prFunctions = saved.prFunctions;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prCode = saved.prCode;
    serverState.sv = saved.progs_sv;
    serverState.svs = saved.progs_svs;
    restore();
    sv_freezenonclients.string = saved.cvar[0];
    sv_freezenonclients.value = saved.cvar[1];
  }
}

Deno.test("SV_Physics freezes non-clients and time when sv_freezenonclients is set", () => {
  const [normal, frozen] = runFrames();

  // StartFrame (self 0), the world's think (0), client 1's pre- and
  // post-think, then entity 2's think
  assertEqual(normal.ran, "0 0 1 1 2", "cvar off: everything thinks");
  assertEqual(normal.time, 1.1, "cvar off: time advances");

  // StartFrame, the world and the client still run; entity 2 is past the cap
  assertEqual(frozen.ran, "0 0 1 1", "cvar on: only the world and clients");
  assertEqual(frozen.time, 1.1, "cvar on: time stands still");
});

Deno.test("sv_gameplayfix_bouncedownslopes keeps a grenade bouncing down a slope", () => {
  withSavedServer(() => {
    const ent = setupWorld(4)[1];
    const restore = SV_TestState({
      globals: zeroedGlobals(),
      frametime: 0,
      phys: {
        svMoveInto: (_world, start) =>
          makeTrace({
            fraction: 0.5,
            endpos: start,
            normal: [0.6, 0, 0.8],
            ent,
          }),
        svPointContents: () => CONTENTS_EMPTY,
      },
    });
    const saved = sv_gameplayfix_bouncedownslopes.value;
    try {
      for (const [cvar, grounded] of [[0, true], [1, false]] as const) {
        sv_gameplayfix_bouncedownslopes.value = cvar;
        setBox(ent, [0, 0, 0], 8);
        ent.v.movetype = MOVETYPE_BOUNCE;
        ent.v.flags = 0;
        ent.v.velocity[0] = 100;
        ent.v.velocity[2] = -300;
        svPhysicsToss(ent);
        assertEqual((ent.v.flags & FL_ONGROUND) !== 0, grounded, `${cvar}`);
      }
    } finally {
      sv_gameplayfix_bouncedownslopes.value = saved;
      restore();
    }
  });
});

// Tosses ent into a floor, or the surface with this normal, at each upward
// speed, and checks how fast it goes up after that
function checkBounces(
  cases: readonly (readonly [before: number, after: number])[],
  setup?: (ent: Edict) => void,
  normal: Vec3Read = [0, 0, 1],
) {
  withSavedServer(() => {
    const ent = setupWorld(4)[1];
    const restore = SV_TestState({
      globals: zeroedGlobals(),
      frametime: 0,
      phys: {
        svMoveInto: (_world, start) =>
          makeTrace({ fraction: 0.5, endpos: start, normal, ent }),
        svPointContents: () => CONTENTS_EMPTY,
      },
    });
    try {
      ent.v.movetype = MOVETYPE_BOUNCE;
      setup?.(ent);
      for (const [before, after] of cases) {
        setBox(ent, [0, 0, 0], 8);
        ent.v.flags = 0;
        ent.v.velocity[2] = before;
        svPhysicsToss(ent);
        assertEqual(ent.v.velocity[2], after, `from ${before}`);
      }
    } finally {
      restore();
    }
  });
}

// WinQuake sv_phys.c SV_Physics_Toss
Deno.test("a bounce that rises slower than 60 rests on the floor", () => {
  // half the speed it falls at comes back up
  checkBounces([[-119, 0], [-120, 60]]);
});

// FTEQW sv_phys.c WPhys_Physics_Toss
Deno.test(".bouncefactor and .bouncestop set what a bounce keeps and when it rests", () => {
  const { gravity, bouncefactor, bouncestop } = prExtfields;
  const oldGravity = sv_gravity.value;
  Object.assign(prExtfields, {
    gravity: 102,
    bouncefactor: 103,
    bouncestop: 104,
  });
  sv_gravity.value = 800;
  const fields = (factor: number, stop: number, own = 0) => (ent: Edict) => {
    ent._fieldAccessor.setFloat(102, own);
    ent._fieldAccessor.setFloat(103, factor);
    ent._fieldAccessor.setFloat(104, stop);
  };
  try {
    checkBounces([[-119, 0], [-120, 60]], fields(0, 0)); // id's
    checkBounces([[-79, 0], [-80, 60]], fields(0.75, 0));
    // an eighth of a second of gravity: 100, or 50 at half gravity
    checkBounces([[-199, 0], [-200, 100]], fields(0, 0.125));
    checkBounces([[-99, 0], [-100, 50]], fields(0, 0.125, 0.5));
    // only what bounces has a factor: a ceiling, since a toss rests on a floor
    const ceiling = [0, 0, -1];
    checkBounces([[100, -50]], fields(0.5, 0), ceiling);
    checkBounces(
      [[100, 0]],
      (ent) => {
        fields(0.5, 0)(ent);
        ent.v.movetype = MOVETYPE_TOSS;
      },
      ceiling,
    );
  } finally {
    Object.assign(prExtfields, { gravity, bouncefactor, bouncestop });
    sv_gravity.value = oldGravity;
  }
});

// As Quakespasm-Spiked; id's QUAKE2 code only adds v_angle to the origin
Deno.test("a MOVETYPE_FOLLOW entity turns with its aiment", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      const aiment = edicts[1];
      const ent = edicts[2];
      aiment.v.origin[0] = 100;
      ent.v.aiment = aiment.index;
      ent.v.view_ofs[0] = 16; // 16 ahead when attached
      ent.v.v_angle[1] = 5;

      svPhysicsFollow(ent);
      assertNear(ent.v.origin[0], 116, 0.001, "ahead");
      assertNear(ent.v.angles[1], 5, 0.001, "relative yaw");

      aiment.v.angles[1] = 90;
      svPhysicsFollow(ent);
      assertNear(ent.v.origin[0], 100, 0.001, "x after the turn");
      assertNear(ent.v.origin[1], 16, 0.001, "y after the turn");
      assertNear(ent.v.angles[1], 95, 0.001, "yaw after the turn");
    } finally {
      restore();
    }
  });
});

Deno.test("movetype 11 bounces off walls, but is tossed for the rerelease's progs", () => {
  withSavedServer(() => {
    const ent = setupWorld(4)[1];
    const restore = SV_TestState({
      globals: zeroedGlobals(),
      frametime: 0.1,
      phys: {
        svMoveInto: (_world, start) =>
          makeTrace({ fraction: 0.5, endpos: start, normal: [-1, 0, 0] }),
        svPointContents: () => CONTENTS_EMPTY,
      },
    });
    const qex = qcvm.qexProgs;
    const { bouncefactor } = prExtfields;
    prExtfields.bouncefactor = 104;
    try {
      for (
        const [rerelease, factor, speed] of [
          [false, 0, -100],
          [true, 0, 0],
          [false, 0.5, -50], // FTEQW sv_phys.c WPhys_Physics_Toss
        ] as const
      ) {
        qcvm.qexProgs = rerelease;
        ent._fieldAccessor.setFloat(104, factor);
        setBox(ent, [0, 0, 0], 8);
        ent.v.movetype = MOVETYPE_BOUNCEMISSILE;
        ent.v.velocity[0] = 100;
        svPhysicsToss(ent);
        assertNear(
          ent.v.velocity[0],
          speed,
          0.001,
          `rerelease ${rerelease}, factor ${factor}`,
        );
      }
    } finally {
      prExtfields.bouncefactor = bouncefactor;
      qcvm.qexProgs = qex;
      restore();
    }
  });
});

// Deviation from id's SV_Physics (FTEQW WPhys_RunEntity): a bad movetype
// skips the entity for the frame instead of ending the server
Deno.test("SV_Physics skips a non-client with a bad movetype", () => {
  const [normal] = runFrames(13);
  assertEqual(normal.ran, "0 0 1 1", "entity 2 neither moves nor thinks");
  assertEqual(normal.time, 1.1, "the frame finishes");
});

Deno.test("SV_Physics calls the progs' EndFrame after the entities, as world", () => {
  const old = prExtfuncs.EndFrame;
  try {
    prExtfuncs.EndFrame = 1; // the recording function
    const [normal] = runFrames(13);
    assertEqual(normal.ran, "0 0 1 1 0", "last, with self = world");
  } finally {
    prExtfuncs.EndFrame = old;
  }
});

// As Quakespasm-Spiked and FTEQW
Deno.test("an entity's .customphysics runs instead of its movetype", () => {
  const oldStrings = qcvm.prStringsData;
  const oldFields = qcvm.prFielddefs;
  const oldOffset = prExtfields.customphysics;
  try {
    prSetStringsData(new TextEncoder().encode("\0customphysics\0"));
    qcvm.prFielddefs = [{ type: 6, ofs: 104, sName: 1 }];
    // the progs loader's offset (progs_init.ts), which svPhysics reads
    prExtfields.customphysics = 104;
    // a movetype that is otherwise skipped
    const [normal] = runFrames(13, (ent) => {
      ent._fieldAccessor.setInt32(104, 1);
    });
    assertEqual(normal.ran, "0 0 1 1 2", "entity 2 ran it");
    // a client's runs between its PlayerPreThink and PlayerPostThink
    // (svPhysicsClientStep)
    const [client] = runFrames(MOVETYPE_NONE, (_ent, player) => {
      player._fieldAccessor.setInt32(104, 1);
    });
    assertEqual(client.ran, "0 0 1 1 1 2", "the client ran it");
  } finally {
    prSetStringsData(oldStrings);
    qcvm.prFielddefs = oldFields;
    prExtfields.customphysics = oldOffset;
  }
});

// As Quakespasm-Spiked and FTEQW; id's SV_Physics has no such case
Deno.test("a MOVETYPE_WALK non-client thinks, falls and moves", () => {
  const ends: number[] = [];
  const hooks = svWorldTestHooks({
    svMoveInto: (_world, _start, _mins, _maxs, end) => {
      ends.push(end[2]);
      return makeTrace({ fraction: 1, endpos: end });
    },
    svPointContents: () => CONTENTS_EMPTY,
    svTestEntityPosition: () => null,
  });
  try {
    const [normal] = runFrames(MOVETYPE_WALK);
    assertEqual(normal.ran, "0 0 1 1 2", "it thinks");
    assert(ends.length > 0 && ends[0] < 0, "moved, downwards");
  } finally {
    svWorldTestHooks(hooks);
  }
});

// Runs `seconds` of svPhysics frames of `step` with entity 2 thinking every
// 0.1 s, as a QuakeC `self.nextthink = time + 0.1` does. Returns each think's
// QuakeC time, and the server time of the frame it ran in.
function thinkTimes(step: number, seconds: number) {
  const saved = {
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
    prFunctions: qcvm.prFunctions,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prCode: qcvm.prCode,
    progs_sv: serverState.sv,
    progs_svs: serverState.svs,
  };
  const thinks: { time: number; sv: number }[] = [];
  const gs = Object.assign(zeroedGlobals(), {
    StartFrame: 3, // returns at once
  });
  const edicts = prAllocEdicts(3, 105);
  const restore = SV_TestState({
    sv: { edicts, numEdicts: 3, time: 1 },
    svs: { maxclients: 0, clients: [] },
    globals: gs,
    phys: { svLinkEdict: () => {} },
    frametime: step,
  });
  const sv = server_sv;
  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    qcvm.prGlobalsInt[G_RECORD] = 2;
    qcvm.prBuiltins = [() => {}, () => {
      thinks.push({ time: gs.time, sv: sv.time });
      edicts[2].v.nextthink = gs.time + 0.1;
    }];
    qcvm.prNumbuiltins = 2;
    qcvm.prFunctions = [
      new DFunction(),
      makeFunction(0),
      makeFunction(-1),
      makeFunction(1),
    ];
    qcvm.prCode = statementCode([
      { op: OP_CALL0, a: G_RECORD, b: 0, c: 0 },
      { op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 },
    ]);
    serverState.sv = sv;
    serverState.svs = server_svs;
    for (const e of [0, 1, 2]) edicts[e].v.movetype = MOVETYPE_NONE;
    edicts[2].v.think = 1;
    edicts[2].v.nextthink = 1.1;
    const frames = Math.round(seconds / step);
    for (let i = 0; i < frames; i++) svPhysics();
    return { thinks, time: sv.time };
  } finally {
    qcvm.prBuiltins = saved.prBuiltins;
    qcvm.prNumbuiltins = saved.prNumbuiltins;
    qcvm.prFunctions = saved.prFunctions;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prCode = saved.prCode;
    serverState.sv = saved.progs_sv;
    serverState.svs = saved.progs_svs;
    restore();
  }
}

Deno.test("a think every 0.1 s keeps its QuakeC times at a 60 Hz tick as at 20 Hz", () => {
  for (const step of [0.05, 1 / 60]) {
    const { thinks, time } = thinkTimes(step, 2);
    assertNear(time, 3, 1e-9, step + ": server time after 2 s");
    assertEqual(thinks.length, 20, step + ": thinks in 2 s");
    for (const [i, think] of thinks.entries()) {
      // QuakeC sees the time it asked for, whatever the tick
      assertNear(think.time, 1.1 + 0.1 * i, 1e-5, step + ": think " + i);
      // and the think runs in the tick that reaches it, never a later one
      assert(
        think.sv <= think.time + 1e-5 && think.time < think.sv + step + 1e-5,
        step + ": think " + i + " at " + think.time + " ran at " + think.sv,
      );
    }
  }
});

// Ironwail's forced underwater state, server half: SV_Physics_Client marks a
// player whose waterlevel PlayerPostThink raises to 3, and
// svWriteUnderwaterOverride stuffs "//v_water <n>" once per change.
const G_PRETHINK = 30;

// global holding builtin #1's function number
const G_POSTTHINK = 31;

// and builtin #2's

/** What withServer gives a test */
interface OneClientServer {
  client: Client;
  player: Edict;
  /** A physics frame whose thinks set these waterlevels; null sets none */
  frame: (pre: number | null, post: number | null) => void;
  /** What the reliable message has gained */
  flush: () => Uint8Array;
}

// Runs fn with a one-client server whose PlayerPreThink and PlayerPostThink
// set the player's waterlevel from think.pre and think.post
function withServer(fn: (server: OneClientServer) => void) {
  const saved = {
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
    prFunctions: qcvm.prFunctions,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prCode: qcvm.prCode,
  };
  const rd = sv.reliableDatagram;
  const savedRd = { data: rd.data, maxsize: rd.maxsize, cursize: rd.cursize };

  const client = new Client();
  client.message = new SizeBuf();
  client.message.data = new Uint8Array(1024);
  client.message.maxsize = 1024;
  client.active = true;
  client.spawned = true;

  const edicts = prAllocEdicts(2, 105);
  const restore = SV_TestState({
    sv: { edicts, numEdicts: 2, time: 1 },
    svs: { maxclients: 1, clients: [client] },
    globals: Object.assign(zeroedGlobals(), {
      PlayerPreThink: 1,
      PlayerPostThink: 2,
    }),
    phys: { svLinkEdict: () => {} }, // there is no world to link into
    frametime: 0.1,
  });

  try {
    const player = edicts[1];
    player.v.movetype = MOVETYPE_NONE;
    client.edict = player;
    client.oldFrags = player.v.frags;

    const think: Record<"pre" | "post", number | null> = {
      pre: null,
      post: null,
    };
    const set = (level: number | null) => {
      if (level !== null) player.v.waterlevel = level;
    };

    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    qcvm.prGlobalsInt[G_PRETHINK] = 3;
    qcvm.prGlobalsInt[G_POSTTHINK] = 4;
    qcvm.prBuiltins = [() => {}, () => set(think.pre), () => set(think.post)];
    qcvm.prNumbuiltins = 3;

    // functions 1 and 2 are the thinks, which call builtins 3 and 4
    qcvm.prFunctions = [
      new DFunction(),
      makeFunction(0),
      makeFunction(2),
      makeFunction(-1),
      makeFunction(-2),
    ];
    qcvm.prCode = statementCode([
      { op: OP_CALL0, a: G_PRETHINK, b: 0, c: 0 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
      { op: OP_CALL0, a: G_POSTTHINK, b: 0, c: 0 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);

    rd.data = new Uint8Array(1024);
    rd.maxsize = 1024;
    svCheckMovevars(); // sync the snapshot so no _movevars is queued
    rd.cursize = 0;

    // One physics frame, then what the reliable message gained
    const frame = (pre: number | null, post: number | null) => {
      think.pre = pre;
      think.post = post;
      svPhysicsClient(player, 1);
    };
    const flush = () => {
      client.message.cursize = 0;
      svUpdateToReliableMessages();
      return client.message.data.slice(0, client.message.cursize);
    };

    fn({ client, player, frame, flush });
  } finally {
    Object.assign(qcvm, saved);
    qcvm.prCode = saved.prCode;
    rd.data = savedRd.data;
    rd.maxsize = savedRd.maxsize;
    rd.cursize = savedRd.cursize;
    restore();
  }
}

function stufftext(bytes: Uint8Array) {
  if (bytes.length === 0) return "";
  assertEqual(bytes[0], svc_stufftext, "svc");
  assertEqual(bytes[bytes.length - 1], 0, "terminator");
  return new TextDecoder().decode(bytes.subarray(1, -1));
}

Deno.test("a PostThink that raises waterlevel to 3 sends //v_water 1 then 0", () => {
  withServer(({ frame, flush }) => {
    frame(0, null);
    assertEqual(stufftext(flush()), "", "dry player");

    frame(1, 3);
    assertEqual(stufftext(flush()), "//v_water 1\n", "forced");
    assertEqual(stufftext(flush()), "", "sent once");

    // the mod keeps forcing it, from a waterlevel the engine reset
    frame(0, 3);
    assertEqual(stufftext(flush()), "", "unchanged");

    frame(0, null);
    assertEqual(stufftext(flush()), "//v_water 0\n", "cleared");
    assertEqual(stufftext(flush()), "", "sent once");
  });
});

Deno.test("a player already at waterlevel 3 before PostThink is not forced", () => {
  withServer(({ player, frame, flush }) => {
    frame(3, null);
    assertEqual(player.forcewater, false, "under real water");
    frame(3, 3);
    assertEqual(stufftext(flush()), "", "nothing sent");

    frame(0, 2);
    assertEqual(stufftext(flush()), "", "waist deep is not enough");
  });
});

Deno.test("sv_gameplayfix_spawnbeforethinks holds PreThink until the spawn", () => {
  withServer(({ client, player, frame }) => {
    const saved = sv_gameplayfix_spawnbeforethinks.value;
    try {
      for (
        const [cvar, known, level] of [[0, false, 3], [1, false, 0], [
          1,
          true,
          3,
        ]] as const
      ) {
        sv_gameplayfix_spawnbeforethinks.value = cvar;
        client.knowntoqc = known;
        player.v.waterlevel = 0;
        frame(3, null);
        assertEqual(player.v.waterlevel, level, `${cvar} ${known}`);
      }
    } finally {
      sv_gameplayfix_spawnbeforethinks.value = saved;
    }
  });
});

Deno.test("a player with movetype 11 is tossed, as in Ironwail", () => {
  withServer(({ player, frame }) => {
    const hooks = svWorldTestHooks({
      svMoveInto: (_world, _start, _mins, _maxs, end) =>
        makeTrace({ fraction: 1, endpos: end }),
    });
    try {
      player.v.movetype = MOVETYPE_BOUNCEMISSILE;
      player.v.velocity[0] = 100;
      frame(null, null);
      assertNear(player.v.origin[0], 10, 0.001, "moved");
      assert(player.v.velocity[2] < 0, "gravity");
    } finally {
      svWorldTestHooks(hooks);
    }
  });
});

Deno.test("a client with a bad movetype still runs PreThink and PostThink", () => {
  withServer(({ player, frame, flush }) => {
    player.v.movetype = MOVETYPE_PUSH; // not a client movetype
    frame(1, 3);
    assertEqual(stufftext(flush()), "//v_water 1\n", "PostThink ran");
  });
});

Deno.test('"//v_water" waits for the client to spawn', () => {
  withServer(({ client, player, frame, flush }) => {
    client.spawned = false;
    frame(0, 3);
    assertEqual(stufftext(flush()), "", "not before begin");
    assertEqual(player.sendforcewater, true, "still pending");

    client.spawned = true;
    assertEqual(stufftext(flush()), "//v_water 1\n", "after begin");
  });
});

// A world with no brushes, big enough to split into area nodes
function setupWorld(numEdicts: number): Edict[] {
  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  sv.edicts = prAllocEdicts(numEdicts, 105);
  sv.numEdicts = numEdicts;
  sv.maxEdicts = numEdicts;
  sv.models = new Array(256).fill(null);
  sv.models[1] = worldmodel;
  sv.worldmodel = worldmodel;
  sv.time = 1;
  serverState.sv = sv;
  svClearWorld(sv.world);
  return sv.edicts;
}

function setBox(ent: Edict, origin: Vec3Read, size: number) {
  for (let i = 0; i < 3; i++) {
    ent.v.origin[i] = origin[i];
    ent.v.mins[i] = -size;
    ent.v.maxs[i] = size;
  }
}

Deno.test("SV_PushMove and SV_PushRotate leave a pusher with its own solid", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    // the physics calls the real world; only the globals are a stub
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      const pusher = edicts[1];
      const rider = edicts[2];

      for (
        const [name, push] of [["SV_PushMove", svPushMove], [
          "SV_PushRotate",
          svPushRotate,
        ]] as const
      ) {
        for (
          const [solid, expectPushed] of [[SOLID_TRIGGER, false], [
            SOLID_NOT,
            false,
          ], [SOLID_BBOX, true]] as const
        ) {
          setBox(pusher, [0, 0, 0], 8);
          pusher.v.angles.fill(0);
          pusher.v.solid = solid;
          pusher.v.movetype = MOVETYPE_NONE; // not skipped as a pusher is
          pusher.v.velocity.fill(0);
          pusher.v.avelocity.fill(0);
          if (push === svPushMove) {
            pusher.v.velocity[0] = 100; // 10 units in x
          } else {
            pusher.v.avelocity[1] = 900; // 90 degrees of yaw
          }
          pusher.v.ltime = 0;
          svLinkEdictDirect(sv.world, pusher, false);

          // off the rotation axis, so a rotation moves it too
          setBox(rider, [20, 0, 40], 8);
          rider.v.solid = SOLID_SLIDEBOX;
          rider.v.movetype = MOVETYPE_WALK;
          rider.v.flags = FL_ONGROUND;
          rider.v.groundentity = pusher.index;
          svLinkEdictDirect(sv.world, rider, false);

          push(pusher, 0.1);

          const moved = Math.abs(rider.v.origin[0] - 20) > 1 ||
            Math.abs(rider.v.origin[1]) > 1;
          assert(
            pusher.v.solid === solid,
            `${name}: pusher solid ${solid} became ${pusher.v.solid}`,
          );
          assert(
            moved === expectPushed,
            `${name} solid ${solid}: rider at ${rider.v.origin[0]} ${
              rider.v.origin[1]
            }`,
          );
        }
      }
    } finally {
      restore();
    }
  });
});

// As Quakespasm-Spiked and FTEQW; id's QUAKE2 rotation ignores velocity
Deno.test("a rotating pusher with a velocity also travels, with its rider", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      const pusher = edicts[1];
      const rider = edicts[2];
      setBox(pusher, [0, 0, 0], 8);
      pusher.v.solid = SOLID_BBOX;
      pusher.v.movetype = MOVETYPE_NONE; // not skipped as a pusher is
      pusher.v.velocity[0] = 100;
      pusher.v.avelocity[1] = 900; // 90 degrees of yaw
      svLinkEdictDirect(sv.world, pusher, false);

      setBox(rider, [20, 0, 40], 8);
      rider.v.solid = SOLID_SLIDEBOX;
      rider.v.movetype = MOVETYPE_WALK;
      rider.v.flags = FL_ONGROUND;
      rider.v.groundentity = pusher.index;
      svLinkEdictDirect(sv.world, rider, false);

      svPushRotate(pusher, 0.1);

      assertNear(pusher.v.origin[0], 10, 0.001, "pusher");
      assertNear(rider.v.origin[0], 10, 0.001, "rider x");
      assertNear(rider.v.origin[1], 20, 0.001, "rider y");
    } finally {
      restore();
    }
  });
});

// Not as id's, which pushes riders in slot order: one that touches the rider
// ahead of it was stopped by them, and held a rising pusher for good
Deno.test("a rising pusher carries touching riders in any slot order, and a stuck one holds it", () => {
  withSavedServer(() => {
    const globals = zeroedGlobals();
    const restore = SV_TestState({ globals });
    const saved = {
      prFunctions: qcvm.prFunctions,
      prBuiltins: qcvm.prBuiltins,
      prNumbuiltins: qcvm.prNumbuiltins,
    };
    try {
      const blockedBy: number[] = [];
      // function and builtin 0 are none; function 1 is the blocked builtin
      qcvm.prFunctions = [new DFunction(), makeFunction(-1)];
      qcvm.prBuiltins = [() => {}, () => blockedBy.push(globals.other)];
      qcvm.prNumbuiltins = 2;

      // riders' places in the row by slot, 0 at the front, as close as a
      // trace leaves them; then the slot that a wall stops, if any
      for (
        const [places, stuck] of [
          [[0, 1], 0],
          [[1, 0], 0],
          [[2, 1, 0], 0],
          [[1, 2, 0], 0],
          [[0, 1], 1],
          [[1, 0], 2],
        ] as const
      ) {
        const name = `riders ${places}, stuck ${stuck}`;
        const xs = places.map((place) => 32 - 32.03125 * place);
        const edicts = setupWorld(8);
        const pusher = edicts[6];
        setBox(pusher, [0, 0, 0], 64);
        pusher.v.solid = SOLID_BBOX;
        pusher.v.movetype = MOVETYPE_PUSH;
        pusher.v.velocity.set([20, 0, 60]);
        pusher.v.blocked = 1;
        svLinkEdictDirect(sv.world, pusher, false);
        const wall = edicts[7];
        setBox(wall, [stuck > 0 ? 112 : 1000, 0, 128], 64);
        wall.v.solid = SOLID_BBOX;
        svLinkEdictDirect(sv.world, wall, false);
        xs.forEach((x, i) => {
          const rider = edicts[i + 1];
          setBox(rider, [x, 0, 80], 16);
          rider.v.solid = SOLID_SLIDEBOX;
          rider.v.movetype = MOVETYPE_WALK;
          rider.v.flags = FL_ONGROUND;
          rider.v.groundentity = pusher.index;
          svLinkEdictDirect(sv.world, rider, false);
        });
        blockedBy.length = 0;

        svPushMove(pusher, 0.1);

        const moved = stuck > 0 ? 0 : 0.1;
        assertNear(pusher.v.origin[2], 60 * moved, 0.001, `${name}: pusher`);
        assertNear(pusher.v.ltime, moved, 0.001, `${name}: ltime`);
        xs.forEach((x, i) => {
          const at = edicts[i + 1].v.origin;
          assertNear(at[0], x + 20 * moved, 0.001, `${name}: x of ${i + 1}`);
          assertNear(at[2], 80 + 60 * moved, 0.001, `${name}: z of ${i + 1}`);
        });
        assertEqual(blockedBy.join(), stuck > 0 ? `${stuck}` : "", name);
      }
    } finally {
      Object.assign(qcvm, saved);
      restore();
    }
  });
});

// As Quakespasm-Spiked; id's SV_PushMove clears it for riders too
Deno.test("a rider on a pusher keeps FL_ONGROUND unless pr_checkextension is 0", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    const saved = pr_checkextension.value;
    try {
      const pusher = edicts[1];
      const rider = edicts[2];
      for (const [cvar, kept] of [[1, FL_ONGROUND], [0, 0]] as const) {
        pr_checkextension.value = cvar;
        setBox(pusher, [0, 0, 0], 8);
        pusher.v.solid = SOLID_BBOX;
        pusher.v.movetype = MOVETYPE_NONE; // not skipped as a pusher is
        pusher.v.velocity[0] = 100;
        svLinkEdictDirect(sv.world, pusher, false);

        setBox(rider, [20, 0, 40], 8);
        rider.v.solid = SOLID_TRIGGER; // as an item
        rider.v.movetype = MOVETYPE_TOSS;
        rider.v.flags = FL_ONGROUND;
        rider.v.groundentity = pusher.index;
        svLinkEdictDirect(sv.world, rider, false);

        svPushMove(pusher, 0.1);

        assertNear(rider.v.origin[0], 30, 0.001, "carried");
        assertEqual(rider.v.flags & FL_ONGROUND, kept, `cvar ${cvar}`);
      }
    } finally {
      pr_checkextension.value = saved;
      restore();
    }
  });
});

Deno.test("a corpse caught in a door still lands on the floor", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      // brush entities without a model clip as their boxes
      const brush = (ent: Edict, origin: Vec3Read, size: number) => {
        setBox(ent, origin, size);
        ent.v.solid = SOLID_BSP;
        ent.v.movetype = MOVETYPE_PUSH;
        svLinkEdictDirect(sv.world, ent, false);
      };
      const corpse = edicts[1];
      setBox(corpse, [0, 0, 20], 8);
      corpse.v.solid = SOLID_NOT;
      corpse.v.movetype = MOVETYPE_TOSS;
      // the floor below it, and a door that the corpse overlaps
      brush(edicts[3], [0, 0, -4], 16);
      brush(edicts[2], [0, 0, 24], 12);

      const trace = svPushEntity(corpse, new Float32Array([0, 0, -30]));

      assert(trace.ent === edicts[3], "the floor");
      assert(corpse.v.origin[2] > 8, "stopped by the floor, not through it");
    } finally {
      restore();
    }
  });
});

// As Quakespasm-Spiked's SV_TestEntityPosition; id's tests an item against
// everything, so a player on the lift with it shrank its box to a point
Deno.test("an item on a lift with a player in it keeps its box", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      const pusher = edicts[5];
      setBox(pusher, [0, 0, 0], 32);
      pusher.v.solid = SOLID_BBOX;
      pusher.v.movetype = MOVETYPE_NONE; // not skipped as a pusher is
      pusher.v.velocity[2] = 100;
      svLinkEdictDirect(sv.world, pusher, false);
      const item = edicts[1];
      setBox(item, [0, 0, 40], 8);
      item.v.solid = SOLID_TRIGGER;
      item.v.movetype = MOVETYPE_TOSS;
      const player = edicts[2];
      setBox(player, [0, 0, 48], 16);
      player.v.solid = SOLID_SLIDEBOX;
      player.v.movetype = MOVETYPE_WALK;
      for (const rider of [item, player]) {
        rider.v.flags = FL_ONGROUND;
        rider.v.groundentity = pusher.index;
        svLinkEdictDirect(sv.world, rider, false);
      }

      svPushMove(pusher, 0.1);

      assertNear(pusher.v.origin[2], 10, 0.001, "the pusher moved");
      assertNear(item.v.origin[2], 50, 0.001, "the item rode");
      assertEqual(item.v.mins[0], -8, "its box is whole");
      assertEqual(item.v.maxs[0], 8, "its box is whole");
    } finally {
      restore();
    }
  });
});

// A rider that a wall stops while the pusher goes on is not carried: it must
// not stay in the air with FL_ONGROUND for good
Deno.test("a rider that a pusher leaves behind loses FL_ONGROUND, one it carries keeps it, as does one put back", () => {
  withSavedServer(() => {
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      const rise = (setup: (edicts: Edict[]) => void) => {
        const edicts = setupWorld(8);
        const pusher = edicts[1];
        setBox(pusher, [0, 0, 0], 8);
        pusher.v.solid = SOLID_BBOX;
        pusher.v.movetype = MOVETYPE_NONE; // not skipped as a pusher is
        pusher.v.blocked = 0;
        svLinkEdictDirect(sv.world, pusher, false);
        const rider = edicts[2];
        setBox(rider, [20, 0, 40], 8);
        rider.v.solid = SOLID_SLIDEBOX;
        rider.v.movetype = MOVETYPE_TOSS;
        rider.v.flags = FL_ONGROUND;
        rider.v.groundentity = pusher.index;
        svLinkEdictDirect(sv.world, rider, false);
        setup(edicts);
        pusher.v.velocity[0] = 100;
        svPushMove(pusher, 0.1);
        return rider;
      };
      const wall = (edicts: Edict[], x: number, y: number, z: number) => {
        const w = edicts[4];
        setBox(w, [x, y, z], 1);
        w.v.solid = SOLID_BBOX;
        svLinkEdictDirect(sv.world, w, false);
      };
      const carried = rise(() => {});
      assertEqual(carried.v.flags & FL_ONGROUND, FL_ONGROUND, "carried");

      const left = rise((edicts) => wall(edicts, 33, 0, 40));
      assert(Math.abs(left.v.origin[0] - 30) > 1, "the wall stopped it");
      assertEqual(left.v.flags & FL_ONGROUND, 0, "left behind");

      // a stuck mover puts everything back, so the rider stands on the pusher
      // again where it was, and must be grounded there
      const edicts = setupWorld(8);
      const pusher = edicts[1];
      setBox(pusher, [0, 0, 0], 8);
      pusher.v.solid = SOLID_BBOX;
      pusher.v.movetype = MOVETYPE_NONE;
      pusher.v.velocity[0] = 100;
      pusher.v.blocked = 0;
      svLinkEdictDirect(sv.world, pusher, false);
      const rider = edicts[2];
      setBox(rider, [20, 0, 40], 8);
      rider.v.solid = SOLID_SLIDEBOX;
      rider.v.movetype = MOVETYPE_TOSS;
      rider.v.flags = FL_ONGROUND;
      rider.v.groundentity = pusher.index;
      svLinkEdictDirect(sv.world, rider, false);
      const stuck = edicts[3];
      setBox(stuck, [10, 0, 0], 8);
      stuck.v.solid = SOLID_SLIDEBOX;
      stuck.v.movetype = MOVETYPE_TOSS;
      svLinkEdictDirect(sv.world, stuck, false);
      wall(edicts, 33, 0, 40);
      const behind = edicts[5];
      setBox(behind, [24, 0, 0], 4);
      behind.v.solid = SOLID_BBOX;
      svLinkEdictDirect(sv.world, behind, false);

      svPushMove(pusher, 0.1);

      assertNear(pusher.v.origin[0], 0, 0.001, "the pusher stayed");
      assertNear(rider.v.origin[0], 20, 0.001, "rider put back");
      assertEqual(
        rider.v.flags & FL_ONGROUND,
        FL_ONGROUND,
        "put back, grounded",
      );
    } finally {
      restore();
    }
  });
});

// Ironwail's SV_PushMove: a rider the pusher would block by a hair is nudged up
Deno.test("sv_gameplayfix_elevators nudges a rider that is blocked by its own pusher", () => {
  withSavedServer(() => {
    const edicts = setupWorld(8);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    const saved = sv_gameplayfix_elevators.value;
    try {
      assertEqual(sv_gameplayfix_elevators.string, "2", "Ironwail's default");
      const pusher = edicts[1];
      const rider = edicts[2];
      // [cvar, expected rider x]: 1 is clients only, and edict 2 is not one
      for (const [cvar, x] of [[0, 0], [1, 0], [2, 10]]) {
        sv_gameplayfix_elevators.value = cvar;
        setBox(pusher, [0, 0, 0], 8);
        pusher.v.solid = SOLID_BBOX;
        pusher.v.movetype = MOVETYPE_NONE;
        pusher.v.velocity[0] = 100;
        svLinkEdictDirect(sv.world, pusher, false);

        // 0.001 into the pusher's top, less than DIST_EPSILON
        setBox(rider, [0, 0, 15.999], 8);
        rider.v.solid = SOLID_SLIDEBOX;
        rider.v.movetype = MOVETYPE_WALK;
        rider.v.flags = FL_ONGROUND;
        rider.v.groundentity = pusher.index;
        svLinkEdictDirect(sv.world, rider, false);

        svPushMove(pusher, 0.1);

        assertNear(rider.v.origin[0], x, 0.001, `cvar ${cvar}`);
      }
    } finally {
      sv_gameplayfix_elevators.value = saved;
      restore();
    }
  });
});

// Quakespasm-Spiked's SV_PushMove: avelocity turns a pusher only for a progs
// that asked checkextension for DP_SV_ROTATINGBMODEL (qcvm.rotatingBmodel);
// otherwise it is ignored, with one warning, and the pusher moves as id's.
Deno.test("a pusher's avelocity turns it only once the progs asked for DP_SV_ROTATINGBMODEL", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    const printed: string[] = [];
    conSetPrintFunctions((fmt, ...args) => {
      printed.push(args.length > 0 ? fmt.replace("%s", String(args[0])) : fmt);
    }, null);
    const old = {
      frametime: hostTiming.hostFrametime,
      rotating: qcvm.rotatingBmodel,
      warned: qcvm.warnedRotatingBmodel,
    };
    try {
      hostTiming.hostFrametime = 0.1;
      const pusher = edicts[1];
      pusher.v.classname = 0;
      // turn and slide for one 0.1 s frame
      const run = () => {
        setBox(pusher, [0, 0, 0], 8);
        pusher.v.angles.fill(0);
        pusher.v.solid = SOLID_BSP;
        pusher.v.movetype = MOVETYPE_PUSH;
        pusher.v.velocity.set([100, 0, 0]);
        pusher.v.avelocity.set([0, 900, 0]);
        pusher.v.ltime = 0;
        pusher.v.nextthink = 100;
        svLinkEdictDirect(sv.world, pusher, false);
        svPhysicsPusher(pusher);
        return [pusher.v.angles[1], pusher.v.origin[0], pusher.v.ltime];
      };

      qcvm.rotatingBmodel = false;
      qcvm.warnedRotatingBmodel = false;
      let [yaw, x, ltime] = run();
      assertEqual(yaw, 0, "not asked: avelocity ignored");
      assertNear(x, 10, 1e-4, "not asked: the linear move still runs");
      assertNear(ltime, 0.1, 1e-6, "not asked: ltime advances");
      assertEqual(printed.length, 2, "one warning (prefix and message)");
      assertEqual(
        printed[1],
        'MOVETYPE_PUSH("") has avelocity, but DP_SV_ROTATINGBMODEL is not enabled\n',
        "warning text",
      );
      run();
      assertEqual(printed.length, 2, "warned once per progs");

      // origin is not checked: svPushRotate still drops the linear move
      // (fidelity audit V1, a separate fix)
      qcvm.rotatingBmodel = true;
      [yaw, , ltime] = run();
      assertNear(yaw, 90, 1e-4, "asked: the pusher turns");
      assertNear(ltime, 0.1, 1e-6, "asked: ltime advances");
    } finally {
      hostTiming.hostFrametime = old.frametime;
      qcvm.rotatingBmodel = old.rotating;
      qcvm.warnedRotatingBmodel = old.warned;
      conSetPrintFunctions(null, null);
      restore();
    }
  });
});

// PE_PUSHSTOP: a pusher whose think leaves it moving on is sent
// uncapped; one that stops, or starts from still, at its think keeps its stop
Deno.test("a pusher's think marks it moving on only if it moved before and after", async () => {
  const { svPusherMovesOn } = await import(
    "../../src/server/pusher_stop.ts"
  );
  await withSavedServer(() => {
    const edicts = setupWorld(4);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    const saved = {
      frametime: hostTiming.hostFrametime,
      prFunctions: qcvm.prFunctions,
      prBuiltins: qcvm.prBuiltins,
      prNumbuiltins: qcvm.prNumbuiltins,
    };
    try {
      hostTiming.hostFrametime = 0.1;
      const pusher = edicts[1];
      // the think, a builtin-bound function, sets the velocity it is given
      let next = [0, 0, 0];
      // function and builtin 0 are none
      qcvm.prFunctions = saved.prFunctions.length > 0 ?
        [...saved.prFunctions] :
        [new DFunction()];
      qcvm.prBuiltins = saved.prBuiltins.length > 0 ?
        [...saved.prBuiltins] :
        [() => {}];
      qcvm.prBuiltins.push(() => pusher.v.velocity.set(next));
      qcvm.prFunctions.push(makeFunction(-(qcvm.prBuiltins.length - 1)));
      qcvm.prNumbuiltins = qcvm.prBuiltins.length;
      const think = qcvm.prFunctions.length - 1;
      const run = (velocity: number[], after: number[]) => {
        setBox(pusher, [0, 0, 0], 8);
        pusher.v.solid = SOLID_BSP;
        pusher.v.movetype = MOVETYPE_PUSH;
        pusher.v.velocity.set(velocity);
        pusher.v.avelocity.fill(0);
        pusher.v.ltime = 0;
        pusher.v.nextthink = 0.05;
        pusher.v.think = think;
        next = after;
        svLinkEdictDirect(sv.world, pusher, false);
        svPhysicsPusher(pusher);
        return svPusherMovesOn(pusher);
      };
      assertEqual(run([0, 0, 40], [0, 0, -40]), true, "a bobber moves on");
      assertEqual(run([0, 0, 40], [0, 0, 0]), false, "a lift stops");
      assertEqual(run([0, 0, 0], [100, 0, 0]), false, "a train starts");
      run([0, 0, 40], [0, 0, -40]);
      pusher.freetime += 1; // freed and reused
      assertEqual(svPusherMovesOn(pusher), false, "a reused slot");
    } finally {
      hostTiming.hostFrametime = saved.frametime;
      qcvm.prFunctions = saved.prFunctions;
      qcvm.prBuiltins = saved.prBuiltins;
      qcvm.prNumbuiltins = saved.prNumbuiltins;
      restore();
    }
  });
});

// The precache number of each svc_sound that `fn` writes, with sounds 1 and 2
// precached. A sound here is 17 bytes: no optional fields, 3 int32 coords.
function soundsOf(game: GameModule, fn: () => void) {
  const old = {
    game: serverState.game,
    precache: sv.soundPrecache,
    data: sv.datagram.data,
    maxsize: sv.datagram.maxsize,
    cursize: sv.datagram.cursize,
  };
  try {
    serverState.game = game;
    setPhysicsSoundDefaults(game.manifest.physicsSounds);
    sv.soundPrecache = ["", "demon/dland2.wav", "misc/h2ohit1.wav", null];
    sv.datagram.data = new Uint8Array(1024);
    sv.datagram.maxsize = 1024;
    sv.datagram.cursize = 0;
    fn();
    const sounds = [];
    for (let i = 0; i < sv.datagram.cursize; i += 17) {
      sounds.push(sv.datagram.data[i + 4]);
    }
    return sounds.join();
  } finally {
    serverState.game = old.game;
    setPhysicsSoundDefaults(null);
    sv.soundPrecache = old.precache;
    sv.datagram.data = old.data;
    sv.datagram.maxsize = old.maxsize;
    sv.datagram.cursize = old.cursize;
  }
}

Deno.test("physics plays the game's landing and splash sounds, or none", () => {
  const silent = {
    ...quakeGame,
    manifest: {
      ...quakeGame.manifest,
      physicsSounds: { landSound: null, splashSound: null },
    },
  };
  withSavedServer(() => {
    const [world, ent] = setupWorld(2);
    const oldGlobals = qcvm.prGlobalStruct;
    qcvm.prGlobalStruct = zeroedGlobals(); // svImpact
    let contents = CONTENTS_EMPTY;
    const prev = svWorldTestHooks({
      svPointContents: () => contents,
      svLinkEdict: () => {},
      // a floor under the entity
      svMoveInto: (_world, start) =>
        makeTrace({
          inopen: true,
          fraction: 0,
          endpos: start,
          normal: [0, 0, 1],
          ent: world,
        }),
    });
    const splash = () => {
      ent.v.watertype = CONTENTS_EMPTY;
      contents = CONTENTS_WATER;
      svCheckWaterTransition(ent); // in
      contents = CONTENTS_EMPTY;
      svCheckWaterTransition(ent); // out
    };
    const land = () => {
      ent.v.flags = 0;
      ent.v.watertype = CONTENTS_EMPTY;
      ent.v.velocity[2] = -400;
      svPhysicsStep(ent);
    };
    try {
      world.v.solid = SOLID_BSP;
      assertEqual(soundsOf(quakeGame, splash), "2,2", "Quake's splashes");
      assertEqual(soundsOf(quakeGame, land), "1", "Quake's landing");
      assertEqual(soundsOf(silent, splash), "", "no splash sound");
      assertEqual(soundsOf(silent, land), "", "no landing sound");
      assert((ent.v.flags & FL_ONGROUND) !== 0, "it still lands");
    } finally {
      qcvm.prGlobalStruct = oldGlobals;
      svWorldTestHooks(prev);
    }
  });
});

Deno.test("SV_MoveType truncates a QuakeC movetype as C's (int) does", () => {
  assertEqual(svMoveType(MOVETYPE_WALK), MOVETYPE_WALK, "walk");
  assertEqual(svMoveType(3.9), MOVETYPE_WALK, "3.9");
  assertEqual(svMoveType(-0.5), MOVETYPE_NONE, "-0.5");
  assertEqual(svMoveType(MOVETYPE_FOLLOW), MOVETYPE_FOLLOW, "follow");
  assertEqual(svMoveType(13), -1, "13");
  assertEqual(svMoveType(-1), -1, "-1");
});

// Quakespasm-Spiked's SV_WalkMove tests the walker's own FL_WATERJUMP, where
// id's tests sv_player, the last client svRunClients ran
Deno.test("SV_WalkMove's water jump is the walker's own, with or without an sv_player", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const walker = edicts[1];
    const other = edicts[2];
    const step = edicts[3];

    // a 10-unit step from x = 30 on, under the walker's feet at z = -24
    step.v.solid = SOLID_BBOX;
    step.v.origin.set([65, 0, -19]);
    step.v.mins.set([-35, -64, -5]);
    step.v.maxs.set([35, 64, 5]);
    svLinkEdictDirect(sv.world, step, false);

    const walk = (flags: number, player: Edict | null) => {
      walker.v.origin.set([0, 0, 0]);
      walker.v.velocity.set([320, 0, 0]);
      walker.v.mins.set([-16, -16, -24]);
      walker.v.maxs.set([16, 16, 32]);
      walker.v.solid = SOLID_SLIDEBOX;
      walker.v.movetype = MOVETYPE_WALK;
      walker.v.flags = FL_ONGROUND | flags;
      svLinkEdictDirect(sv.world, walker, false);
      const restore = SV_TestState({
        globals: zeroedGlobals(),
        frametime: 0.1,
      });
      svUser.svPlayer = player; // restore puts the old one back
      try {
        svWalkMove(walker);
      } finally {
        restore();
      }
      return walker.v.origin[2] > 5 ? "stepped" : "blocked";
    };

    assertEqual(walk(0, null), "stepped", "no sv_player: steps up");
    assertEqual(
      walk(FL_WATERJUMP, null),
      "blocked",
      "no sv_player: water jump",
    );
    other.v.flags = 0;
    assertEqual(
      walk(FL_WATERJUMP, other),
      "blocked",
      "another client without the flag doesn't lift the walker's",
    );
    other.v.flags = FL_WATERJUMP;
    assertEqual(
      walk(0, other),
      "stepped",
      "another client's water jump doesn't stop the walker's step",
    );
  });
});

// A brush entity solid throughout its box, with the contents of skin
function brushVolume(
  ent: Edict,
  origin: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  skin: number,
) {
  const hull = makeHull({
    firstclipnode: CONTENTS_SOLID,
    lastclipnode: CONTENTS_SOLID,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  sv.models[2] = Object.assign(new Model(), {
    type: 0,
    hulls: [hull, hull, hull],
  });
  ent.v.origin.set(origin);
  ent.v.mins.set(mins);
  ent.v.maxs.set(maxs);
  ent.v.solid = SOLID_BSP;
  ent.v.modelindex = 2;
  ent.v.skin = skin;
  svLinkEdictDirect(sv.world, ent, false);
}

Deno.test("a water brush entity is swum in, and a ladder one with a wall ahead stops gravity", () => {
  withSavedServer(() => {
    withServer(({ client }) => {
      const edicts = setupWorld(4);
      const player = edicts[1];
      client.edict = player;
      edicts[0].v.solid = SOLID_BSP; // or traces hit a box at the origin
      edicts[0].v.modelindex = 1;
      // the world has no brushes to look a point up in
      const hooks = svWorldTestHooks({
        svPointContents: () => CONTENTS_EMPTY,
      });
      try {
        player.v.movetype = MOVETYPE_WALK;
        player.v.mins.set([-16, -16, -24]);
        player.v.maxs.set([16, 16, 32]);
        player.v.view_ofs.set([0, 0, 22]);

        brushVolume(edicts[2], [0, 0, 0], [-64, -64, -64], [20, 64, 64], -3);
        assert(svCheckWater(player), "swimming");
        assertEqual(player.v.waterlevel, 3, "waterlevel");
        assertEqual(player.v.watertype, CONTENTS_WATER, "watertype");
        assert(!client.pmove.onladder, "water is no ladder");

        edicts[2].v.skin = -16; // CONTENTS_LADDER
        assert(!svCheckWater(player), "a ladder is not water");
        assert(!client.pmove.onladder, "nothing ahead");

        // a wall: a brush solid from x = 20 for a player's hull
        const wall = edicts[3];
        sv.models[3] = Object.assign(new Model(), {
          type: 0,
          hulls: [
            new Hull(),
            makeHull({
              firstclipnode: 0,
              lastclipnode: 0,
              clipnodes: [{
                planenum: 0,
                children: new Int16Array([CONTENTS_SOLID, CONTENTS_EMPTY]),
              }],
              planes: [{ type: 0, dist: -10, normal: [1, 0, 0] }],
              clipMins: new Float32Array([-16, -16, -24]),
            }),
          ],
        });
        wall.v.origin.set([30, 0, 0]);
        wall.v.mins.set([-10, -64, -64]);
        wall.v.maxs.set([10, 64, 64]);
        wall.v.solid = SOLID_BSP;
        wall.v.modelindex = 3;
        svLinkEdictDirect(sv.world, wall, false);
        player.v.velocity.fill(0);
        svPhysicsClient(player, 1);
        assert(client.pmove.onladder, "a wall ahead");
        assertEqual(player.v.velocity[2], 0, "no gravity");

        edicts[2].v.skin = -3;
        edicts[2].v.solid = SOLID_NOT;
        svLinkEdictDirect(sv.world, edicts[2], false);
        player.v.velocity.fill(0);
        svPhysicsClient(player, 1);
        assert(player.v.velocity[2] < 0, "falls without the ladder");
      } finally {
        svWorldTestHooks(hooks);
      }
    });
  });
});

Deno.test("a moving water brush carries the swimmer inside it", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      const water = edicts[1];
      const swimmer = edicts[2];
      brushVolume(water, [0, 0, 0], [-64, -64, -64], [64, 64, 64], -3);
      water.v.movetype = MOVETYPE_PUSH;
      water.v.velocity.set([100, 0, 0]);
      water.v.ltime = 0;
      setBox(swimmer, [0, 0, 0], 8);
      swimmer.v.solid = SOLID_SLIDEBOX;
      swimmer.v.movetype = MOVETYPE_WALK;
      svLinkEdictDirect(sv.world, swimmer, false);

      svPushMove(water, 0.1);

      assertNear(swimmer.v.origin[0], 10, 0.001, "carried");
      assertNear(water.v.origin[0], 10, 0.001, "not blocked");
      assertEqual(water.v.solid, SOLID_BSP, "solid restored");
    } finally {
      restore();
    }
  });
});

Deno.test("sv_gameplayfix_maxvelocitylength clamps the velocity vector, not each component", () => {
  const ent = new Edict(1, 106);
  const saved = sv_gameplayfix_maxvelocitylength.value;
  try {
    for (
      const [cvar, expected] of [[0, [2000, 0, 2000]], [1, [
        1200,
        0,
        1600,
      ]]] as const
    ) {
      sv_gameplayfix_maxvelocitylength.value = cvar;
      ent.v.velocity.set([3000, 0, 4000]);
      svCheckVelocity(ent);
      for (let i = 0; i < 3; i++) {
        assertNear(ent.v.velocity[i], expected[i], 0.01, `${cvar} [${i}]`);
      }
    }
    // under the limit nothing changes, whichever way it is clamped
    ent.v.velocity.set([1000, 1000, 1000]);
    svCheckVelocity(ent);
    assertEqual(ent.v.velocity[0], 1000, "under the limit x");
  } finally {
    sv_gameplayfix_maxvelocitylength.value = saved;
  }
});

Deno.test("svCheckVelocity clears each NaN and names it, velocity before origin per axis", () => {
  const ent = new Edict(1, 106);
  const printed: string[] = [];
  conSetPrintFunctions(
    (fmt) => printed.push(String(fmt).split(" on ")[0]),
    null,
  );
  try {
    ent.v.velocity.set([10, 0, NaN]);
    ent.v.origin.set([NaN, 5, 0]);
    svCheckVelocity(ent);
    assertEqual(
      printed.join(","),
      "Got a NaN origin,Got a NaN velocity",
      "the prints",
    );
    assertEqual(ent.v.velocity[2], 0, "velocity cleared");
    assertEqual(ent.v.origin[0], 0, "origin cleared");
    assertEqual(ent.v.velocity[0], 10, "the rest kept");
    printed.length = 0;
    ent.v.velocity.set([NaN, NaN, 0]);
    ent.v.origin.set([NaN, 0, 0]);
    svCheckVelocity(ent);
    assertEqual(
      printed.join(","),
      "Got a NaN velocity,Got a NaN origin,Got a NaN velocity",
      "x's velocity, x's origin, then y's velocity",
    );
  } finally {
    conSetPrintFunctions(null, null);
  }
});

Deno.test("a player is grounded by a monster or box, not only by a SOLID_BSP; a monster only by a brush", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const player = edicts[1];
    const box = edicts[2];
    box.v.solid = SOLID_SLIDEBOX;
    player.v.movetype = MOVETYPE_WALK;
    svs.maxclients = 1; // edict 1 is a client
    let free = false;
    const restore = SV_TestState({
      globals: zeroedGlobals(),
      frametime: 0.1,
      phys: {
        svMoveInto: (_world, start, _mins, _maxs, end) =>
          free ? makeTrace({ fraction: 1, endpos: end }) : makeTrace({
            fraction: 0.5,
            endpos: start,
            normal: [0, 0, 1],
            ent: box,
          }),
        svLinkEdict: () => {},
        svPointContents: () => CONTENTS_EMPTY,
      },
    });
    try {
      for (const solid of [SOLID_SLIDEBOX, SOLID_BBOX, SOLID_BSP]) {
        box.v.solid = solid;
        setBox(player, [0, 0, 0], 8);
        player.v.flags = 0;
        player.v.velocity.set([0, 0, -100]);
        svFlyMove(player, 0.1);
        assert((player.v.flags & FL_ONGROUND) !== 0, `solid ${solid}`);
      }

      // a client is grounded whatever its movetype, as pmove's NetQuake arm
      // predicts it (a flying player)
      player.v.movetype = MOVETYPE_FLY;
      box.v.solid = SOLID_SLIDEBOX;
      setBox(player, [0, 0, 0], 8);
      player.v.flags = 0;
      player.v.velocity.set([0, 0, -100]);
      svFlyMove(player, 0.1);
      assert((player.v.flags & FL_ONGROUND) !== 0, "a MOVETYPE_FLY client");

      // id's and QuakeWorld's servers ground a monster only on a brush: one
      // grounded on a player would hang there when the player walked off
      const monster = edicts[3];
      monster.v.movetype = MOVETYPE_STEP;
      for (
        const [solid, grounded] of [[SOLID_SLIDEBOX, false], [
          SOLID_BSP,
          true,
        ]] as const
      ) {
        box.v.solid = solid;
        setBox(monster, [0, 0, 0], 8);
        monster.v.flags = 0;
        monster.v.velocity.set([0, 0, -100]);
        svFlyMove(monster, 0.1);
        assertEqual(
          (monster.v.flags & FL_ONGROUND) !== 0,
          grounded,
          `monster on ${solid}`,
        );
      }

      // and once the player is gone it falls
      box.v.solid = SOLID_SLIDEBOX;
      monster.v.flags = 0;
      monster.v.velocity.set([0, 0, 0]);
      svFlyMove(monster, 0.1);
      free = true;
      const z = monster.v.origin[2];
      svPhysicsStep(monster);
      assert(monster.v.origin[2] < z, "it falls");
    } finally {
      restore();
    }
  });
});

// The crease of two planes: SV_FlyMove slides along their cross product, and
// DarkPlaces normalises it where id's doesn't (a 135 degree corner halved the
// speed, so a walking player barely fell)
Deno.test("SV_FlyMove keeps its speed sliding along the crease of two planes", () => {
  withSavedServer(() => {
    const edicts = setupWorld(4);
    const player = edicts[1];
    const box = edicts[2];
    box.v.solid = SOLID_BSP;
    const normals = [[0, 0, 1], [Math.SQRT1_2, 0, Math.SQRT1_2]];
    let calls = 0;
    const restore = SV_TestState({
      globals: zeroedGlobals(),
      frametime: 0.1,
      phys: {
        svMoveInto: (_world, start) => {
          const normal = normals[calls++];
          return makeTrace({
            // the second plane is met at once, with the floor still under it
            fraction: normal === undefined ? 1 : calls === 1 ? 0.5 : 0,
            endpos: start,
            normal,
            ent: normal === undefined ? null : box,
          });
        },
        svLinkEdict: () => {},
      },
    });
    try {
      setBox(player, [0, 0, 0], 8);
      player.v.velocity.set([-50, 50, -100]);
      svFlyMove(player, 0.1);
      assertNear(player.v.velocity[1], 50, 0.01, "the crease speed along y");
    } finally {
      restore();
    }
  });
});

Deno.test("a grenade splashes when it crosses the waterline in flight", () => {
  withSavedServer(() => {
    const ent = setupWorld(2)[1];
    const oldFrametime = hostTiming.hostFrametime;
    let contents = CONTENTS_EMPTY;
    const prev = svWorldTestHooks({
      svPointContents: () => contents,
      svLinkEdict: () => {},
      // nothing in the way
      svMoveInto: (_world, _start, _mins, _maxs, end) =>
        makeTrace({ inopen: true, fraction: 1, endpos: end }),
    });
    // a grenade falls in, then rises out again, without touching anything
    const flight = () => {
      hostTiming.hostFrametime = 0.1;
      ent.v.movetype = MOVETYPE_BOUNCE;
      ent.v.flags = 0;
      ent.v.watertype = CONTENTS_EMPTY;
      ent.v.velocity.set([0, 0, -10]);
      contents = CONTENTS_EMPTY;
      svPhysicsToss(ent);
      contents = CONTENTS_WATER;
      svPhysicsToss(ent); // in
      svPhysicsToss(ent); // still in
      contents = CONTENTS_EMPTY;
      svPhysicsToss(ent); // out
    };
    try {
      assertEqual(soundsOf(quakeGame, flight), "2,2", "in and out");
      // a rocket or a nail never splashed
      const rocket = () => {
        flight();
        ent.v.movetype = MOVETYPE_FLYMISSILE;
        ent.v.watertype = CONTENTS_EMPTY;
        contents = CONTENTS_WATER;
        svPhysicsToss(ent);
      };
      assertEqual(soundsOf(quakeGame, rocket), "2,2", "flight, then a rocket");
    } finally {
      hostTiming.hostFrametime = oldFrametime;
      svWorldTestHooks(prev);
    }
  });
});

Deno.test("sv_gravity, sv_friction and sv_maxspeed are server cvars and announce changes", () => {
  const announced: string[] = [];
  const vars = [
    phys_cvars.sv_gravity,
    server_cvars.sv_friction,
    server_cvars.sv_maxspeed,
  ];
  const old = vars.map((v) => v.string);
  try {
    for (const v of vars) {
      assertEqual(v.server, true, v.name + " server flag");
      if (cvar.cvarFindVar(v.name) === null) cvar.cvarRegisterVariable(v);
    }

    cvar.cvarSetServerBroadcast((msg) => announced.push(msg));
    cvar.cvarSet("sv_gravity", "200");
    cvar.cvarSet("sv_gravity", "200"); // unchanged: no second message
    assertEqual(
      announced.join(""),
      '"sv_gravity" changed to "200"\n',
      "cvar.c Cvar_Set broadcast",
    );
  } finally {
    cvar.cvarSetServerBroadcast(null);
    vars.forEach((v, i) => cvar.cvarSet(v.name, old[i]));
  }
});

Deno.test("a push inside another's touch leaves the outer push its own trace", () => {
  withSavedServer(() => {
    const [, mover, wall, other, otherWall] = setupWorld(5);
    for (const [ent, x, y] of [[wall, 100, 0], [otherWall, 40, 500]] as const) {
      setBox(ent, [x, y, 0], 8);
      ent.v.solid = SOLID_BBOX;
      svLinkEdictDirect(sv.world, ent, false);
    }
    for (const [ent, y] of [[mover, 0], [other, 500]] as const) {
      setBox(ent, [0, y, 0], 8);
      ent.v.solid = SOLID_BBOX;
      svLinkEdictDirect(sv.world, ent, false);
    }
    const nested: Trace[] = [];
    const restore = SV_TestState({
      globals: zeroedGlobals(),
      phys: {
        // where a trigger's touch function runs, and could push something
        svLinkEdict: (world, ent, touchTriggers) => {
          svLinkEdictDirect(world, ent, false);
          if (ent === mover && touchTriggers) {
            nested.push(svPushEntity(other, new Float32Array([200, 0, 0])));
          }
        },
      },
    });
    try {
      const outer = svPushEntity(mover, new Float32Array([200, 0, 0]));
      assertEqual(nested.length, 1, "nested pushes");
      const [inner] = nested;
      assert(outer !== inner, "shared trace");
      assert(outer.ent === wall, "outer hit");
      assert(inner.ent === otherWall, "inner hit");
      assertNear(outer.endpos[0], 100 - 16, 0.1);
      assertNear(inner.endpos[0], 40 - 16, 0.1);
    } finally {
      restore();
    }
  });
});

Deno.test("a slide inside another's touch leaves the outer slide its own trace", () => {
  withSavedServer(() => {
    const [, mover, wall, other] = setupWorld(4);
    for (
      const [ent, x, y] of [
        [mover, 0, 0],
        [wall, 100, 0],
        [other, 0, 500],
      ] as const
    ) {
      setBox(ent, [x, y, 0], 8);
      ent.v.solid = SOLID_BBOX;
      // both at one velocity: nqFlyMove's scratch isn't kept through a touch
      if (ent !== wall) ent.v.velocity[0] = 200;
      svLinkEdictDirect(sv.world, ent, false);
    }
    wall.v.touch = 1;
    const { prFunctions, prBuiltins, prNumbuiltins } = qcvm;
    const restore = SV_TestState({ globals: zeroedGlobals() });
    try {
      qcvm.prFunctions = [new DFunction(), makeFunction(-1)];
      qcvm.prBuiltins = [() => {}, () => svFlyMove(other, 1)];
      qcvm.prNumbuiltins = 2;
      svFlyMove(mover, 1);
      assertNear(other.v.origin[0], 200, 0.1, "the inner slide's way is clear");
      assertEqual(mover.v.velocity[0], 0, "the outer one stops at the wall");
    } finally {
      restore();
      Object.assign(qcvm, { prFunctions, prBuiltins, prNumbuiltins });
    }
  });
});
