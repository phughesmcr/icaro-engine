// CSQC's input and player physics (input.ts): CSQC_Input_Frame
// changing the move that is sent, getinputstate, runstandardplayerphysics on
// the client's prediction, the cursor, the look's scale and the mouse's
// events. The programs are built by synthetic_progs.ts and the builtins are
// called through the client VM's table, as the interpreter does; the engine
// runs headless.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertJson } from "../../support/assert.ts";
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
import { clSendMove } from "../../../src/client/input.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import { quakeWeaponImpulseUsable } from "../../../src/games/quake/weapon_impulse.ts";
import {
  IT_NAILGUN,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SHELLS,
} from "../../../src/games/quake/constants.ts";
import {
  clGetEntityFrame,
  clGetFrame,
  clGetOutgoingSequence,
  clGetValidSequence,
  clSetValidSequence,
} from "../../../src/client/predict/prediction.ts";
import { PS_BOX } from "../../../src/net/protocol/protocol_defs.ts";
import { CONTENTS_LADDER } from "../../../src/sim/model/bspfile.ts";
import {
  clQcvm,
  prGlobalFloat,
  prGlobalInt,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSwitchQCVM,
} from "../../../src/vm/progs.ts";
import { prAppendString } from "../../../src/vm/progs_strings.ts";
import { cl, clEntities, cls } from "../../../src/client/session.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import { PROTOCOL_VERSION } from "../../../src/net/protocol/protocol_defs.ts";
import { drawGetVirtualWidth } from "../../../src/ui/canvas.ts";
import { MAX_NET_DRIVERS, netDrivers } from "../../../src/net/socket.ts";
import { inWebPort } from "../../../src/platform/ports/in_web_port.ts";
import { touchPort } from "../../../src/platform/ports/touch_port.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { key_game, key_menu } from "../../../src/platform/key_codes.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import {
  FL_ONGROUND,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_WALK,
} from "../../../src/sim/edict_constants.ts";
import { SOLID_BBOX, SOLID_NOT } from "../../../src/sim/limits.ts";
import {
  ev_float,
  ev_vector,
  OFS_PARM0,
  OFS_RETURN,
  OP_DONE,
  OP_RETURN,
  OP_STORE_F,
  OP_STORE_V,
} from "../../../src/vm/opcodes.ts";
import { EntityState } from "../../../src/sim/entity_types.ts";

await TD_WithBasePak((pak) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

// builtin numbers, as the program binds them
const N = {
  setorigin: 2,
  setsize: 4,
  spawn: 14,
  setcursormode: 343,
  getinputstate: 345,
  setsensitivityscaler: 346,
  runstandardplayerphysics: 347,
};

const PMOVE_FLAGS = 119; // the program's field, past the stock entvars

/**
 * Loads a program, full unless full is false (then HUD-only: not the file the
 * server named): CSQC_Input_Frame sets the move to forward 100, buttons 5 and
 * impulse 7 and takes note of what it was given; CSQC_InputEvent keeps its
 * arguments and answers 1.
 */
function load({ full = true } = {}) {
  const w = new ProgsWriter();
  w.field("pmove_flags", ev_float, PMOVE_FLAGS);
  const vec = (a, b, c) => {
    const ofs = w.global(null, 0, 3);
    w.globals.push({ ofs, float: a }, { ofs: ofs + 1, float: b }, {
      ofs: ofs + 2,
      float: c,
    });
    return ofs;
  };
  const movevalues = w.global("input_movevalues", ev_vector, 3);
  const buttons = w.global("input_buttons", ev_float, 1);
  const impulse = w.global("input_impulse", ev_float, 1);
  const angles = w.global("input_angles", ev_vector, 3);
  const timelength = w.global("input_timelength", ev_float, 1);
  const seen = w.global("seen_sequence", ev_float, 1);
  const viewAngles = w.global("view_angles", ev_vector, 3);
  const seenView = w.global("seen_view", ev_vector, 3);
  w.global("input_sequence", ev_float, 1);
  const seenBy = w.global("input_servertime", ev_float, 1);
  const clientframe = w.global("clientcommandframe", ev_float, 1);
  const eventType = w.global("event_type", ev_float, 1);
  const eventPos = w.global("event_pos", ev_vector, 3);
  const eventDevice = w.global("event_device", ev_float, 1);
  const move = vec(100, 0, 0);
  const five = w.float(5);
  const seven = w.float(7);
  const one = w.float(1);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  w.function("CSQC_Input_Frame", {}, () => [
    [OP_STORE_V, move, movevalues],
    [OP_STORE_F, five, buttons],
    [OP_STORE_F, seven, impulse],
    [OP_STORE_F, clientframe, seen],
    [OP_STORE_V, viewAngles, seenView],
    [OP_STORE_F, seenBy, seenBy],
    [OP_DONE],
  ]);
  w.function("CSQC_InputEvent", {}, () => [
    [OP_STORE_F, OFS_PARM0, eventType],
    [OP_STORE_F, OFS_PARM0 + 3, eventPos],
    [OP_STORE_F, OFS_PARM0 + 6, eventPos + 1],
    [OP_STORE_F, OFS_PARM0 + 9, eventDevice],
    [OP_RETURN, one],
  ]);
  const data = w.build({ crc: PROGHEADER_CRC });
  const saved = [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback];
  const protocol = cl.protocol;
  // a demo's program is full; otherwise the server named another file
  cls.demoplayback = full;
  cl.protocol = PROTOCOL_VERSION;
  if (full === false) {
    clIcaro.csprogsHash = 1;
    clIcaro.csprogsSize = data.byteLength;
  }
  try {
    assert(
      clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
  } finally {
    [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback] = saved;
    cl.protocol = protocol;
  }
  const g = (ofs) => clQcvm.prGlobalsFloat[ofs];
  return {
    seenFrame: () => g(seen),
    seenView: () => inVM(() => Array.from(prGlobalVector(seenView))),
    viewAngles: () => inVM(() => Array.from(prGlobalVector(viewAngles))),
    eventType: () => g(eventType),
    eventPos: () => [g(eventPos), g(eventPos + 1)],
    eventDevice: () => g(eventDevice),
    buttons: () => g(buttons),
    movevalues: () => g(movevalues),
    angles: () => inVM(() => Array.from(prGlobalVector(angles))),
    /** the move runstandardplayerphysics runs */
    setInput: (move, buttonBits, view, seconds) =>
      inVM(() => {
        prGlobalVector(movevalues).set(move);
        clQcvm.prGlobalsFloat[buttons] = buttonBits;
        prGlobalVector(angles).set(view);
        clQcvm.prGlobalsFloat[timelength] = seconds;
      }),
  };
}

function inVM(fn) {
  prSwitchQCVM(clQcvm);
  try {
    return fn();
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * Calls builtin num with parms: a number (float), { i } (int or edict) or
 * { v } (vector). Returns the float and int return values.
 */
function bi(num, ...parms) {
  return inVM(() => {
    parms.forEach((p, k) => {
      const ofs = OFS_PARM0 + k * 3;
      if (typeof p === "number") prSetGlobalFloat(ofs, p);
      else if ("i" in p) prSetGlobalInt(ofs, p.i);
      else if ("v" in p) prGlobalVector(ofs).set(p.v);
      else prSetGlobalInt(ofs, prAppendString(p.s));
    });
    clQcvm.prArgc = parms.length;
    clQcvm.prBuiltins[num]();
    return { f: prGlobalFloat(OFS_RETURN), i: prGlobalInt(OFS_RETURN) };
  });
}

function withProgram(fn, options = {}) {
  const program = load(options);
  try {
    return fn(program);
  } finally {
    clShutdownCSProgs();
  }
}

/** Runs fn(sent) with clSendMove's message caught and no server to receive it */
function withSendMove(fn) {
  const DRIVER = MAX_NET_DRIVERS - 1;
  const oldDriver = netDrivers[DRIVER];
  const oldNetcon = cls.netcon;
  const oldDemo = cls.demoplayback;
  const oldMoves = cl.movemessages;
  try {
    netDrivers[DRIVER] = { sendUnreliableMessage: () => 1 };
    cls.netcon = { driver: DRIVER, disconnected: false, sendSequence: 0 };
    cls.demoplayback = false;
    cl.movemessages = 10;
    return fn();
  } finally {
    netDrivers[DRIVER] = oldDriver;
    cls.netcon = oldNetcon;
    cls.demoplayback = oldDemo;
    cl.movemessages = oldMoves;
  }
}

Deno.test("CSQC_Input_Frame changes the move that is sent and kept for prediction", () =>
  withProgram((program) =>
    withSendMove(() => {
      const seq = clGetOutgoingSequence();
      clSendMove({ forwardmove: 200, sidemove: -100, upmove: 0 });
      const frame = clGetFrame(seq);
      assertEqual(frame.sequence, seq);
      assertEqual(frame.cmd.forwardmove, 100, "the program's move");
      assertEqual(frame.cmd.sidemove, 0);
      assertEqual(frame.cmd.buttons, 5);
      assertEqual(frame.impulse, 7);
      assertEqual(frame.servertime, cl.time, "when it was made");
      assertEqual(program.seenFrame(), seq, "clientcommandframe is its own");
    })
  ));

Deno.test("view_angles is the client's view angles, pitch down positive, whenever the program runs", () =>
  withProgram((program) =>
    withSendMove(() => {
      const saved = Float32Array.from(cl.viewangles);
      try {
        cl.viewangles.set([12.5, 80, -3]);
        clSendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
        assertEqual(
          program.seenView().join(" "),
          "12.5 80 -3",
          "what CSQC_Input_Frame read",
        );
        assertEqual(program.viewAngles().join(" "), "12.5 80 -3");
      } finally {
        cl.viewangles.set(saved);
      }
    })
  ));

Deno.test("getinputstate gives a move that was sent, the one in the making, and refuses others", () =>
  withProgram((program) =>
    withSendMove(() => {
      const seq = clGetOutgoingSequence();
      clSendMove({ forwardmove: 200, sidemove: 0, upmove: 0 });
      assertEqual(bi(N.getinputstate, seq).f, 1, "a move that was sent");
      assertEqual(program.buttons(), 5);
      assertEqual(program.movevalues(), 100);
      assertEqual(
        bi(N.getinputstate, clGetOutgoingSequence()).f,
        1,
        "the move in the making",
      );
      assertEqual(bi(N.getinputstate, seq + 5).f, 0, "one not made yet");
      assertEqual(bi(N.getinputstate, seq - 70).f, 0, "one long gone");
    })
  ));

Deno.test("getinputstate gives a HUD-only program no input_* globals: not the player's aim", () => {
  const saved = Float32Array.from(cl.viewangles);
  // the move sent, then the one in the making, after the view has turned
  // (angles the wire's 16 bits carry exactly)
  const read = (program) => {
    const seq = clGetOutgoingSequence();
    cl.viewangles.set([22.5, 90, 0]);
    clSendMove({ forwardmove: 200, sidemove: 0, upmove: 0 });
    cl.viewangles.set([-45, 135, 0]);
    const seen = [];
    for (const s of [seq, clGetOutgoingSequence()]) {
      program.setInput([1, 2, 3], 9, [7, 7, 7], 0);
      assertEqual(bi(N.getinputstate, s).f, 1, `move ${s} is there`);
      seen.push([...program.angles(), program.movevalues(), program.buttons()]);
    }
    return seen.map((v) => v.join(" "));
  };
  try {
    assertJson(
      withProgram((program) => withSendMove(() => read(program))),
      ["22.5 90 0 100 5", "-45 135 0 100 5"],
      "a full program reads the move and the aim",
    );
    assertJson(
      withProgram((program) => withSendMove(() => read(program)), {
        full: false,
      }),
      ["7 7 7 1 9", "7 7 7 1 9"],
      "a HUD-only program's globals stay as it left them",
    );
  } finally {
    cl.viewangles.set(saved);
  }
});

Deno.test("setsensitivityscaler and setcursormode reach the platform, and go with the program", () => {
  withProgram(() => {
    assertEqual(inWebPort.csqcSensitivity(), 1);
    assertEqual(inWebPort.csqcCursor(), false);
    bi(N.setsensitivityscaler, 0.25);
    bi(N.setcursormode, 1);
    assertEqual(inWebPort.csqcSensitivity(), 0.25);
    assertEqual(inWebPort.csqcCursor(), true);
    // not a number: the look stays as it was
    bi(N.setsensitivityscaler, Infinity);
    assertEqual(inWebPort.csqcSensitivity(), 1);
    bi(N.setcursormode, 0);
    assertEqual(inWebPort.csqcCursor(), false);
    bi(N.setcursormode, 1);
  });
  assertEqual(inWebPort.csqcCursor(), false, "gone with the program");
  assertEqual(inWebPort.csqcSensitivity(), 1);
});

Deno.test("the mouse's events reach CSQC_InputEvent: its move, its cursor in 2D units, and a swallow", () =>
  withProgram((program) => {
    assertEqual(inWebPort.csqcMouse(2, 5, -3), true, "swallowed");
    assertEqual(program.eventType(), 2);
    assertEqual(program.eventPos().join(), "5,-3");

    const width = drawGetVirtualWidth();
    assertEqual(inWebPort.csqcMouse(3, 640, 360, 1280, 720), true);
    assertEqual(program.eventType(), 3);
    assertEqual(program.eventPos()[0], width / 2, "in the surface's units");
    assertEqual(program.eventDevice(), 0, "the mouse");
  }));

Deno.test("a finger reaches CSQC_InputEvent as a mouse of its own, for a full program that holds the cursor", () => {
  withProgram((program) => {
    const savedDest = keyState.keyDest;
    try {
      keyState.keyDest = key_game;
      assertEqual(touchPort.csqcCursor(), false, "not asked for");
      bi(N.setcursormode, 1);
      assertEqual(touchPort.csqcCursor(), true);

      touchPort.csqcPointer(2, 640, 360, 1280, 720);
      assertEqual(program.eventType(), 3);
      assertEqual(program.eventPos()[0], drawGetVirtualWidth() / 2);
      assertEqual(program.eventDevice(), 2);
      assertEqual(touchPort.csqcPress(true, 2), true, "swallowed");
      assertEqual(program.eventType(), 0, "a key down");
      assertEqual(program.eventPos()[0], 512, "K_MOUSE1");
      assertEqual(program.eventDevice(), 2);

      // outside the game only a release is offered, as for a key
      keyState.keyDest = key_menu;
      assertEqual(touchPort.csqcPress(true, 1), false);
      assertEqual(program.eventDevice(), 2, "not told of the press");
      touchPort.csqcPress(false, 2);
      assertEqual(program.eventType(), 1, "a key up");
    } finally {
      keyState.keyDest = savedDest;
    }
  });
  withProgram(() => {
    bi(N.setcursormode, 1);
    assertEqual(touchPort.csqcCursor(), false, "a HUD-only program");
  }, { full: false });
});

Deno.test("runstandardplayerphysics runs the client's physics on the entity and puts the state back", () =>
  withProgram((program) => {
    const start = Float32Array.from(clEntities[cl.viewentity].origin);
    start[2] += 120; // in the air
    const spawned = bi(N.spawn).i;
    const ed = inVM(() => {
      const e = clQcvm.edictTable.edicts[spawned];
      e.v.mins.set([-16, -16, -24]);
      e.v.maxs.set([16, 16, 32]);
      e.v.movetype = MOVETYPE_WALK;
      e.v.origin.set(start);
      e.v.velocity.fill(0);
      e.v.flags = 0;
      return e;
    });
    program.setInput([0, 0, 0], 0, [0, 0, 0], 0.05);
    for (let i = 0; i < 4; i++) bi(N.runstandardplayerphysics, { i: ed.index });
    assert(ed.v.velocity[2] < 0, "falls: " + ed.v.velocity[2]);
    assert(ed.v.origin[2] < start[2], "lower: " + ed.v.origin[2]);
    assertEqual((ed.v.flags | 0) & FL_ONGROUND, 0, "not on the ground");
    assertEqual(ed.v.origin[0], start[0], "straight down");

    // fall on to the floor, and stand there
    for (let i = 0; i < 200; i++) {
      bi(N.runstandardplayerphysics, { i: ed.index });
    }
    assert(((ed.v.flags | 0) & FL_ONGROUND) !== 0, "on the ground");
    assertEqual(ed.v.velocity[2], 0);
    assert(ed.v.origin[2] < start[2] - 60, "on the floor");

    // it runs on the move's keys
    const x = ed.v.origin[0];
    program.setInput([200, 0, 0], 0, [0, 0, 0], 0.05);
    for (let i = 0; i < 5; i++) bi(N.runstandardplayerphysics, { i: ed.index });
    assert(ed.v.origin[0] > x + 1, "runs along x: " + (ed.v.origin[0] - x));

    // other movetypes stay where they are
    ed.v.movetype = MOVETYPE_NONE;
    const was = Float32Array.from(ed.v.origin);
    bi(N.runstandardplayerphysics, { i: ed.index });
    assertEqual(ed.v.origin.join(), was.join());
  }));

Deno.test("runstandardplayerphysics keeps a held jump in .pmove_flags", () =>
  withProgram((program) => {
    const start = Float32Array.from(clEntities[cl.viewentity].origin);
    const spawned = bi(N.spawn).i;
    const ed = inVM(() => {
      const e = clQcvm.edictTable.edicts[spawned];
      e.v.mins.set([-16, -16, -24]);
      e.v.maxs.set([16, 16, 32]);
      e.v.movetype = MOVETYPE_WALK;
      e.v.origin.set(start);
      e.v.velocity.fill(0);
      e.v.flags = FL_ONGROUND;
      return e;
    });
    const flags = () => ed._floatView[PMOVE_FLAGS] | 0;
    program.setInput([0, 0, 0], 2, [0, 0, 0], 0.05);
    bi(N.runstandardplayerphysics, { i: ed.index });
    assert(ed.v.velocity[2] > 0, "jumps: " + ed.v.velocity[2]);
    assertEqual(flags() & 1, 1, "jump held");
    // let go
    program.setInput([0, 0, 0], 0, [0, 0, 0], 0.05);
    bi(N.runstandardplayerphysics, { i: ed.index });
    assertEqual(flags() & 1, 0, "jump let go");
  }));

Deno.test("runstandardplayerphysics writes back the ground entity, the water jump and the ladder as Quakespasm-Spiked does", () =>
  withProgram((program) => {
    const start = Float32Array.from(clEntities[cl.viewentity].origin);
    start[2] += 120; // in the air
    const spawned = bi(N.spawn).i;
    const ed = inVM(() => {
      const e = clQcvm.edictTable.edicts[spawned];
      e.v.mins.set([-16, -16, -24]);
      e.v.maxs.set([16, 16, 32]);
      e.v.movetype = MOVETYPE_WALK;
      e.v.origin.set(start);
      e.v.velocity.fill(0);
      e.v.flags = 0;
      e.v.groundentity = spawned;
      return e;
    });
    const time = () => inVM(() => prGlobalStruct().time);
    const flags = () => ed._floatView[PMOVE_FLAGS] | 0;
    const run = () => bi(N.runstandardplayerphysics, { i: ed.index });
    program.setInput([0, 0, 0], 0, [0, 0, 0], 0.04);

    // in the air: the ground is left as it was, and a water jump goes on
    ed.v.teleport_time = time() + 0.5;
    run();
    assertEqual(ed.v.groundentity, spawned, "the air keeps the ground");
    const left = ed.v.teleport_time - time();
    // the time is a float32: 0.5 later can round to a little more
    assert(left > 0 && left < 0.5001, "the water jump goes on: " + left);

    // landed: the ground is world (no server entity has a CSQC edict), and
    // the ground ends the water jump
    for (let i = 0; i < 200; i++) run();
    assert(((ed.v.flags | 0) & FL_ONGROUND) !== 0, "on the ground");
    assertEqual(ed.v.groundentity, 0, "world");
    assertEqual(ed.v.teleport_time, 0, "no water jump");
    // a teleporter's lock isn't a water jump: QSS clears it
    ed.v.teleport_time = time() + 5;
    run();
    assertEqual(ed.v.teleport_time, 0, "the lock cleared");

    // a ladder box around the entity, as the server sends one
    const sequence = clGetValidSequence();
    clSetValidSequence(1);
    const frame = clGetEntityFrame(1);
    const pak = frame.packetEntities;
    const [count, invalid] = [pak.numEntities, frame.invalid];
    frame.invalid = false;
    try {
      const ladder = new EntityState();
      ladder.number = 999;
      ladder.modelindex = 0;
      ladder.solid = PS_BOX;
      ladder.skin = CONTENTS_LADDER & 255; // the wire's byte
      ladder.origin.set(ed.v.origin);
      ladder.mins.set([-64, -64, -64]);
      ladder.maxs.set([64, 64, 64]);
      pak.store(pak.numEntities++, ladder);
      // and a wall 24 units ahead, which pmove's ladder needs
      const wall = new EntityState();
      wall.number = 998;
      wall.modelindex = 0;
      wall.solid = PS_BOX;
      wall.skin = 0;
      wall.origin.set(ed.v.origin);
      wall.origin[0] += 28;
      wall.mins.set([-8, -64, -64]);
      wall.maxs.set([8, 64, 64]);
      pak.store(pak.numEntities++, wall);
      ed._floatView[PMOVE_FLAGS] = 0;
      program.setInput([200, 0, 0], 0, [0, 0, 0], 0.05);
      run();
      assertEqual(flags() & 2, 2, "on the ladder");
      // NOCLIP's spectator move has no ladder, whatever the last step left
      inVM(() => ed.v.movetype = MOVETYPE_NOCLIP);
      run();
      assertEqual(flags() & 2, 0, "no ladder in NOCLIP");
      inVM(() => ed.v.movetype = MOVETYPE_WALK);
    } finally {
      pak.numEntities = count;
      frame.invalid = invalid;
      clSetValidSequence(sequence);
    }
    program.setInput([0, 0, 0], 0, [0, 0, 0], 0.05);
    run();
    assertEqual(flags() & 2, 0, "off it");
  }));

Deno.test("runstandardplayerphysics moves against the program's own solids and stands on them", () =>
  withProgram((program) => {
    const start = Float32Array.from(clEntities[cl.viewentity].origin);
    const spawned = bi(N.spawn).i;
    const ed = inVM(() => {
      const e = clQcvm.edictTable.edicts[spawned];
      e.v.mins.set([-16, -16, -24]);
      e.v.maxs.set([16, 16, 32]);
      e.v.movetype = MOVETYPE_WALK;
      e.v.origin.set(start);
      e.v.velocity.fill(0);
      e.v.flags = 0;
      return e;
    });
    const run = () => bi(N.runstandardplayerphysics, { i: ed.index });
    // a box of the program's, linked into its world
    const box = (origin, mins, maxs) => {
      const i = bi(N.spawn).i;
      inVM(() => clQcvm.edictTable.edicts[i].v.solid = SOLID_BBOX);
      bi(N.setsize, { i }, { v: mins }, { v: maxs });
      bi(N.setorigin, { i }, { v: origin });
      return inVM(() => clQcvm.edictTable.edicts[i]);
    };
    const unlink = (e) => {
      inVM(() => e.v.solid = SOLID_NOT);
      bi(N.setorigin, { i: e.index }, { v: e.v.origin });
    };
    program.setInput([0, 0, 0], 0, [0, 0, 0], 0.05);
    for (let i = 0; i < 200; i++) run();
    assert(((ed.v.flags | 0) & FL_ONGROUND) !== 0, "on the world");
    assertEqual(ed.v.groundentity, 0, "world");
    const feet = ed.v.origin[2] - 24;
    const [x, y] = [ed.v.origin[0], ed.v.origin[1]];

    // a step of 16 under the entity, which falls onto it
    const step = box([x, y, feet], [-32, -32, 0], [32, 32, 16]);
    assert(step.v.size[0] !== 0, "the box is sized");
    ed.v.origin[2] = feet + 24 + 40;
    for (let i = 0; i < 100; i++) run();
    assert(((ed.v.flags | 0) & FL_ONGROUND) !== 0, "on the step");
    assertEqual(ed.v.groundentity, step.index, "the program's own");
    assert(
      Math.abs(ed.v.origin[2] - (feet + 16 + 24)) < 0.1,
      "stood on its top: " + (ed.v.origin[2] - feet),
    );
    unlink(step);
    for (let i = 0; i < 100; i++) run();
    assertEqual(ed.v.groundentity, 0, "world again");

    // a wall 40 ahead stops a walk into it, searched for around the origin,
    // not the last link (the program moves it with setorigin, or not at all)
    bi(N.setorigin, { i: ed.index }, { v: [x + 2048, y, feet + 24] });
    ed.v.origin.set([x, y, feet + 24]);
    ed.v.velocity.fill(0);
    const wall = box([x + 40, y, feet], [-8, -64, 0], [8, 64, 128]);
    program.setInput([320, 0, 0], 0, [0, 0, 0], 0.05);
    for (let i = 0; i < 20; i++) run();
    const stop = ed.v.origin[0] - x;
    assert(stop > 0 && stop <= 40 - 8 - 16 + 0.1, "stopped at it: " + stop);
    // and without it the same walk goes further
    unlink(wall);
    for (let i = 0; i < 20; i++) run();
    assert(ed.v.origin[0] - x > stop + 1, "the wall stopped it");
  }));

Deno.test("impulse with several numbers sends the first listed weapon that is owned and has ammo", () => {
  const client = gameClientState.client;
  const items = cl.items;
  const stats = Array.from(cl.stats);
  const sent = (line) => {
    let impulse = -1;
    withSendMove(() => {
      cmdExecuteString(line);
      const seq = clGetOutgoingSequence();
      clSendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      impulse = clGetFrame(seq).impulse;
    });
    return impulse;
  };
  try {
    gameClientState.client = {
      ...client,
      weaponImpulseUsable: quakeWeaponImpulseUsable,
    };
    // a shotgun with shells, a nailgun with no nails, a rocket launcher with rockets
    cl.items = IT_SHOTGUN | IT_NAILGUN | IT_ROCKET_LAUNCHER;
    cl.stats[STAT_SHELLS] = 10;
    cl.stats[STAT_NAILS] = 0;
    cl.stats[STAT_ROCKETS] = 5;
    assertEqual(
      sent("impulse 8 7 5"),
      7,
      "no cells, no super nailgun: rockets",
    );
    assertEqual(sent("impulse 4 7 2"), 7, "the nailgun has no nails");
    assertEqual(sent("impulse 2 7"), 2, "the first listed wins");
    assertEqual(sent("impulse 7 2"), 7, "in the order given");
    assertEqual(sent("impulse 3 5 8"), 3, "none fits: the first number");
    assertEqual(
      sent("impulse 9 3"),
      9,
      "none fits: the first number, as typed",
    );
    assertEqual(sent("impulse 4"), 4, "one number is sent as it is");
    assertEqual(sent("impulse 7"), 7, "one number is sent as it is");
    cl.stats[STAT_NAILS] = 3;
    assertEqual(
      sent("impulse 5 4"),
      4,
      "the super nailgun needs two nails and is not owned",
    );
  } finally {
    gameClientState.client = client;
    cl.items = items;
    for (let i = 0; i < stats.length; i++) cl.stats[i] = stats[i];
  }
});
