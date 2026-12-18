// prediction.ts: client prediction, ping and msec timing.
// @ts-nocheck: converted from JavaScript, not typed yet

import {
  assert,
  assertEqual,
  assertJson,
  assertNear,
} from "../../support/assert.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import { cl, clEntities, cls } from "../../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../../src/host/client_port.ts";
import {
  playerMove,
  pmGetOnLadder,
  pmGetWaterType,
  pmPlayerMove,
  pmTestPlayerPosition,
} from "../../../src/sim/pmove/pmove.ts";
import {
  momentToWire,
  PacketEntities,
  PF_FLY,
  PF_NOCLIP,
  PF_NOPREDICT,
  PROTOCOL_ICARO,
  PS_BOX,
  PS_BSP,
  PS_NOLERP,
  PUSHSTOP_NONE,
  PUSHSTOP_STILL,
  PUSHSTOP_UNCAPPED,
  svc_stufftext,
} from "../../../src/games/shared/protocol.ts";
import { SizeBuf, szClear } from "../../../src/net/sizebuf.ts";
import { svWriteMovevars } from "../../../src/server/signon.ts";

import {
  NQFIX_MAXVELOCITY_LENGTH,
  sv_gameplayfix_maxvelocitylength,
} from "../../../src/sim/phys_cvars.ts";

import {
  cl_nopred,
  cl_predict_players,
  clAckedSequences,
  clAcknowledgeCommand,
  clAcknowledgeMove,
  clCalcPing,
  clGetDisplayPing,
  clGetEntityFrame,
  clGetFrame,
  clGetIncomingSequence,
  clGetOutgoingSequence,
  clGetPredictedPlayer,
  clientMove,
  clientMovevars,
  clInitPrediction,
  clNetStats,
  clPlayermoves,
  clPrederrors,
  clPredictMove,
  clPredictUsercmd,
  clQuantizeAngle,
  clResetPrediction,
  clRotateMoves,
  clRunPlayerPhysics,
  clSetPlayerInfo,
  clSetServerSequence,
  clSetServerState,
  clSetUpPlayerPrediction,
  clSetValidSequence,
  clSimorg,
  clSimsmooth,
  clStoreCommand,
  clTakeAckedSequences,
  clViewcorrections,
  PlayerState,
} from "../../../src/client/predict/prediction.ts";
import { vUsePrediction } from "../../../src/client/view/view.ts";
import { read as readNetplay } from "../../../apps/headless/dev/netplay.ts";
import { _hostFilterTime, _hostNetFrame } from "../../../src/host/frame.ts";
import { host_maxfps } from "../../../src/sim/rules_cvars.ts";
import { host_timescale } from "../../../src/host/frame_cvars.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import {
  key_console,
  key_game,
  key_menu,
} from "../../../src/platform/key_codes.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import { netDiagIncoming } from "../../../src/net/diagnostics.ts";
import { clSendCmd } from "../../../src/client/connection.ts";
import { clSendMove } from "../../../src/client/input.ts";
import {
  clLerpAddSnapshot,
  clLerpReset,
  clLerpTime,
  clLerpUpdate,
} from "../../../src/client/lerp.ts";
import { TC_BindClientHost } from "../../support/client_host_bind.ts";
import { setLocalServer } from "../../../src/host/local_server.ts";
import { msgBeginReading, msgReadAngle16 } from "../../../src/net/msg_read.ts";
import { msgWriteAngle16 } from "../../../src/net/msg_write.ts";
import {
  clPublishEntityExt,
  clResetEntityExt,
} from "../../../src/client/net/parse/entity_ext.ts";
import { msgState } from "../../../src/net/msg_state.ts";
import {
  pm_bunnyspeedcap,
  sv_altnoclip,
} from "../../../src/sim/server_cvars.ts";
import { makeHull, portalWorld } from "../../support/hull.ts";
import { clTeleportNote } from "../../../src/client/predict/prediction.ts";
import { clAddPortals } from "../../../src/client/predict/portals.ts";
import {
  quatThen,
  TURN_PORTAL,
  TURN_SET,
  turnView,
  viewTurn,
} from "../../../src/sim/teleport_turn.ts";
import { mod_sprite, SPR_ORIENTED } from "../../../src/sim/model/types.ts";
import { EntityState } from "../../../src/sim/entity_types.ts";

await import("../../support/client_calls.ts");

// clPredictMove / clSetUpPlayerPrediction state handling (PRED-1, -4, -5)
// Floor with its top at z = 0 (hull 1: origin z >= 24)
function floorHull(z) {
  return makeHull({
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [{
      planenum: 0,
      children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
    }],
    planes: [{
      type: 2,
      dist: z,
      normal: new Float32Array([0, 0, 1]),
      signbits: 0,
    }],
  });
}

const worldmodel = {
  name: "maps/test.bsp",
  hulls: [floorHull(0), floorHull(24)],
};

function idleCmd() {
  return {
    msec: 0,
    angles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
    impulse: 0,
  };
}

function withClient(fn) {
  const oldWorld = cl.worldmodel;
  const oldPrecache = cl.modelPrecache.slice();
  const oldTime = cl.time;
  const oldView = cl.viewentity;
  const oldPlayer = cl.playerentity;
  const oldHealth = cl.stats[0];
  try {
    clResetPrediction();
    cl.worldmodel = worldmodel;
    cl.viewentity = 1;
    cl.playerentity = 1;
    fn();
  } finally {
    clResetPrediction();
    cl.worldmodel = oldWorld;
    for (let i = 0; i < oldPrecache.length; i++) {
      cl.modelPrecache[i] = oldPrecache[i];
    }
    cl.time = oldTime;
    cl.viewentity = oldView;
    cl.playerentity = oldPlayer;
    cl.stats[0] = oldHealth;
  }
}

let initialised = false;

function init() {
  if (initialised) {
    return;
  }
  initialised = true;
  try {
    clInitPrediction();
  } catch (e) {
    // cvar / command registration may already have happened in this isolate
    void e;
  }
}

/** Runs fn with cl_predict_players at value */
function withPredictPlayers(value, fn) {
  const saved = cl_predict_players.value;
  try {
    cl_predict_players.value = value;
    fn();
  } finally {
    cl_predict_players.value = saved;
  }
}

/**
 * Player 2's svc_playerinfo in a message of server time `time`, after the one
 * of time `previous`
 */
function snapshot(previous, time, origin, yaw = 0) {
  const cmd = idleCmd();
  cmd.angles[1] = yaw;
  cl.mtime[1] = previous;
  cl.mtime[0] = time;
  clSetPlayerInfo(1, origin, [0, 0, 0], 0, 0, 0, 0, 0, 0, cmd, 1, 0);
}

Deno.test("other players are drawn between the last two snapshots by default", () => {
  assertEqual(cl_predict_players.string, "0", "default");
  withClient(() => {
    const oldMtime = cl.mtime.slice();
    const draw = (frac) => {
      clSetUpPlayerPrediction(true, frac);
      return clGetPredictedPlayer(1);
    };
    try {
      snapshot(0.95, 1, [0, 0, 500], 350);
      assertEqual(draw(0).origin[0], 0, "first sight is not lerped");

      snapshot(1, 1.05, [20, 0, 500], 10);
      assertNear(draw(0).origin[0], 0, 0, "start of the interval");
      assertNear(draw(0.25).origin[0], 5, 1e-5, "a quarter in");
      assertNear(draw(0.25).angles[1], 355, 1e-5, "yaw, the short way");
      assertNear(draw(1).origin[0], 20, 0, "the newest snapshot");
      assertEqual(
        clGetPredictedPlayer(1).stateOrigin[0],
        20,
        "state_origin stays the server's",
      );

      // demo playback passes dopred false: not extrapolated, but still lerped
      clSetUpPlayerPrediction(false, 0.25);
      assertNear(clGetPredictedPlayer(1).origin[0], 5, 1e-5, "in demos");
      assertNear(clGetPredictedPlayer(1).angles[1], 355, 1e-5, "demo yaw");

      // the same server time again (paused) keeps what it lerps from
      snapshot(1.05, 1.05, [20, 0, 500], 10);
      assertNear(draw(0.5).origin[0], 10, 1e-5, "repeated message");

      // over 100 units on an axis is a teleport
      snapshot(1.05, 1.1, [20, 101, 500]);
      assertEqual(draw(0).origin[1], 101, "teleport snaps");

      // not in the previous message: nothing to lerp from
      snapshot(1.15, 1.2, [40, 101, 500]);
      assertEqual(draw(0).origin[0], 40, "reappearance snaps");
    } finally {
      cl.mtime[0] = oldMtime[0];
      cl.mtime[1] = oldMtime[1];
    }
  });
});

Deno.test("a snapshot is stamped with the acknowledged command's send time", () => {
  withClient(() => {
    const oldRealtime = hostTiming.realtime;
    try {
      hostTiming.realtime = 9.9;
      const sequence = forwardCommand(9.9);
      hostTiming.realtime = 10; // 100 ms round trip
      clAcknowledgeCommand(sequence);
      clSetPlayerInfo(
        1,
        [0, 0, 500],
        [300, 0, 0],
        0,
        0,
        0,
        0,
        0,
        30,
        null,
        1,
        0,
      );
      assertNear(
        clGetPredictedPlayer(1).msgtime,
        9.87,
        1e-9,
        "send time less msec",
      );
      withPredictPlayers(1, () => {
        clSetUpPlayerPrediction(true);
        // half of the 50 ms since then, less latency, plus QW's 20 ms
        assert(
          clGetPredictedPlayer(1).origin[0] > 0,
          "extrapolated at latency",
        );
      });
    } finally {
      hostTiming.realtime = oldRealtime;
    }
  });
});

Deno.test("CL_SetUpPlayerPrediction extrapolates from the server state every call", () => {
  init();
  withClient(() =>
    withPredictPlayers(1, () => {
      const cmd = idleCmd();
      cmd.forwardmove = 0;
      // player 2, in the air moving +x, last update 100 ms ago
      clSetPlayerInfo(
        1,
        new Float32Array([0, 0, 500]),
        new Float32Array([300, 0, 0]),
        0,
        0,
        0,
        0,
        0,
        100,
        cmd,
        1,
      );

      clSetUpPlayerPrediction(true);
      const first = clGetPredictedPlayer(1).origin.slice();
      clSetUpPlayerPrediction(true);
      clSetUpPlayerPrediction(true);
      const third = clGetPredictedPlayer(1).origin;

      if (first[0] <= 0) {
        throw new Error(`expected forward extrapolation, got x ${first[0]}`);
      }
      for (let i = 0; i < 3; i++) {
        assertNear(third[i], first[i], 0, `repeat call axis ${i}`);
      }

      // dopred = false gives back the server position
      clSetUpPlayerPrediction(false);
      assertNear(clGetPredictedPlayer(1).origin[0], 0, 0, "unpredicted x");
    })
  );
});

Deno.test("CL_PredictMove leaves cl.time alone and survives a full physents list", () => {
  init();
  withClient(() => {
    // solid brush entities: more than clientMove.physents can hold
    const brush = { name: "*1", hulls: [floorHull(-1000), floorHull(-1000)] };
    cl.modelPrecache[1] = brush;
    clSetValidSequence(1);
    const pak = clGetEntityFrame(1).packetEntities;
    const count = clientMove.physents.length + 10;
    pak.numEntities = count;
    for (let i = 0; i < count; i++) {
      const s = new EntityState();
      s.number = i + 2;
      s.modelindex = 1;
      s.solid = PS_BSP;
      pak.store(i, s);
    }

    // other players, so clSetSolidPlayers runs with the list full
    for (let p = 1; p < 6; p++) {
      clSetPlayerInfo(
        p,
        new Float32Array([p * 100, 0, 24]),
        new Float32Array(3),
        0,
        0,
        0,
        0,
        0,
        0,
        null,
        1,
      );
    }

    cl.stats[0] = 100; // STAT_HEALTH
    clSetServerState(new Float32Array([0, 0, 24]), new Float32Array(3), true);
    // sequence 0 is the acknowledged frame; sequence 1 gets predicted
    const cmd = idleCmd();
    cmd.msec = 13;
    cmd.forwardmove = 200;
    clStoreCommand(cmd, -1);
    clStoreCommand(cmd, -0.5);

    cl.time = 1234.5;
    clPredictMove();

    if (cl.time !== 1234.5) {
      throw new Error(`cl.time changed to ${cl.time}`);
    }
    if (clientMove.numphysent > clientMove.physents.length) {
      throw new Error(`numphysent ${clientMove.numphysent} past the array`);
    }
    if (clSimorg[0] <= 0) {
      throw new Error(
        `expected the player to move forward, got ${clSimorg[0]}`,
      );
    }
  });
});

Deno.test("CL_ResetPrediction clears carried player state", () => {
  init();
  withClient(() => {
    const ps = clGetFrame(0).playerstate;
    ps.oldbuttons = 2;
    ps.onground = true;
    ps.waterjumptime = 1;
    ps.waterlevel = 3;
    clSetPlayerInfo(
      1,
      new Float32Array([1, 2, 3]),
      new Float32Array(3),
      0,
      0,
      0,
      0,
      0,
      0,
      null,
      1,
    );

    clResetPrediction();

    if (
      ps.oldbuttons !== 0 || ps.onground !== false || ps.waterjumptime !== 0 ||
      ps.waterlevel !== -1
    ) {
      throw new Error("frame player state survived the reset");
    }

    // serverSequence is 0 again; the old player must not match it
    clSetUpPlayerPrediction(false);
    if (clGetPredictedPlayer(1) !== null) {
      throw new Error("predicted player survived the reset");
    }
  });
});

Deno.test("CL_SetSolidEntities uses the PE_SOLID info, brush entities first", () => {
  init();
  withClient(() => {
    // an inline submodel: hull 1 has a non-zero headnode
    const node = { planenum: 0, children: [CONTENTS_EMPTY, CONTENTS_SOLID] };
    const doorHull = makeHull({
      firstclipnode: 1,
      lastclipnode: 1,
      clipnodes: [node, node],
      planes: [{ type: 2, dist: -1000, normal: [0, 0, 1] }],
    });
    const door = { name: "*1", hulls: [floorHull(-1000), doorHull] };
    const monster = { name: "progs/ogre.mdl" }; // alias model: no hulls
    cl.modelPrecache[1] = monster;
    cl.modelPrecache[2] = door;
    clSetValidSequence(1);
    const pak = clGetEntityFrame(1).packetEntities;

    // a corpse, then more live monsters than physents, then a door last
    const monsters = clientMove.physents.length + 5;
    pak.numEntities = 0;
    const add = (number, modelindex, solid) => {
      const s = new EntityState();
      s.number = number;
      s.modelindex = modelindex;
      s.solid = solid;
      s.origin.fill(0);
      s.origin[0] = number * 100;
      s.mins.fill(-32);
      s.mins[2] = -24;
      s.maxs.fill(32);
      s.maxs[2] = 64;
      pak.store(pak.numEntities++, s);
    };

    add(10, 1, PS_NOLERP); // corpse: model, but not solid
    for (let i = 0; i < monsters; i++) {
      add(11 + i, 1, PS_BOX | PS_NOLERP);
    }
    add(11 + monsters, 2, PS_BSP);

    cl.stats[0] = 100; // STAT_HEALTH
    clSetServerState(new Float32Array([0, 0, 24]), new Float32Array(3), true);
    const cmd = idleCmd();
    cmd.msec = 13;
    clStoreCommand(cmd, -1);
    clStoreCommand(cmd, -0.5);
    clPredictMove();

    const ents = clientMove.physents.slice(1, clientMove.numphysent);
    if (ents[0].info !== 11 + monsters || ents[0].model !== door) {
      throw new Error(`expected the door first, got entity ${ents[0].info}`);
    }
    if (ents.some((pe) => pe.info === 10)) {
      throw new Error("the corpse is solid");
    }
    const ogre = ents.find((pe) => pe.info === 11);
    if (
      ogre === undefined || ogre.model !== null || ogre.mins[0] !== -32 ||
      ogre.maxs[2] !== 64 ||
      ogre.origin[0] !== 1100
    ) {
      throw new Error("monster box missing or wrong");
    }
    if (clientMove.numphysent !== clientMove.physents.length) {
      throw new Error(
        `expected a full physents list, got ${clientMove.numphysent}`,
      );
    }
  });
});

Deno.test("the view player's PF_FLY / PF_NOCLIP select the predicted movetype", () => {
  init();
  const predictFrom = (origin, flags, move) => {
    clResetPrediction();
    cl.worldmodel = worldmodel;
    cl.stats[0] = 100; // STAT_HEALTH
    // the view player is player 0 (cl.viewentity 1)
    clSetPlayerInfo(
      0,
      new Float32Array(origin),
      new Float32Array(3),
      0,
      flags,
      0,
      0,
      0,
      0,
      null,
      1,
    );
    const cmd = idleCmd();
    cmd.msec = 50;
    cmd.forwardmove = move[0];
    cmd.upmove = move[2];
    for (let i = 0; i < 4; i++) {
      clStoreCommand(cmd, -1 + i * 0.05);
    }
    clPredictMove();
    return clSimorg.slice();
  };

  withClient(() => {
    const fly = predictFrom([0, 0, 500], PF_FLY, [0, 0, 200]);
    if (fly[2] <= 500) {
      throw new Error(`flying player should rise, z ${fly[2]}`);
    }
    assertEqual(
      clientMove.nqphysics,
      true,
      "a FLY player flies by NetQuake's arm",
    );

    const walk = predictFrom([0, 0, 500], 0, [0, 0, 200]);
    if (walk[2] >= 500) {
      throw new Error(`walking player should fall, z ${walk[2]}`);
    }

    // noclip moves through the floor
    const noclip = predictFrom([0, 0, -50], PF_NOCLIP, [200, 0, 0]);
    if (noclip[0] <= 0) {
      throw new Error(
        `noclip player should move inside the floor, x ${noclip[0]}`,
      );
    }
  });
});

Deno.test("PF_NOPREDICT, from the extension byte, gives the view player the server's position and leaves another player unextrapolated", () => {
  init();
  // svc_playerinfo's flags with PF_EXTEND's byte, which clParsePlayerInfo adds
  const flag = PF_NOPREDICT;
  assert(flag > 0xFFFF, "a bit of the extension byte");
  const viewFrom = (flags, health = 100) => {
    clResetPrediction();
    cl.worldmodel = worldmodel;
    cl.stats[0] = health; // STAT_HEALTH
    clSetPlayerInfo(
      0,
      new Float32Array([0, 0, 500]),
      new Float32Array(3),
      0,
      flags,
      0,
      0,
      0,
      0,
      null,
      1,
    );
    const cmd = idleCmd();
    cmd.msec = 50;
    cmd.forwardmove = 400;
    for (let i = 0; i < 4; i++) {
      clStoreCommand(cmd, -1 + i * 0.05);
    }
    clPredictMove();
    return clSimorg.slice();
  };
  withClient(() => {
    const walk = viewFrom(0);
    assert(walk[0] > 0, "predicted: moved forward, x " + walk[0]);
    const held = viewFrom(flag);
    assertJson(held, viewFrom(0, 0), "the server's position, as a dead one");
    assert(held[0] === 0 && held[2] === 500, "unmoved: " + held);
    // a dead player gets the server's position on every arm now
    assert(viewFrom(PF_FLY, 0)[2] === 500, "dead and flying: unpredicted");

    withPredictPlayers(1, () => {
      const other = (flags) => {
        const cmd = idleCmd();
        clSetPlayerInfo(
          1,
          new Float32Array([0, 0, 500]),
          new Float32Array([300, 0, 0]),
          0,
          flags,
          0,
          0,
          0,
          100,
          cmd,
          1,
        );
        clSetUpPlayerPrediction(true);
        return clGetPredictedPlayer(1).origin[0];
      };
      assert(other(0) > 0, "another player extrapolated");
      assertEqual(other(flag), 0, "PF_NOPREDICT: where the server put it");
    });
  });
});

Deno.test("a program's #347 runs pmove's own arm for walk and fly, NetQuake's for noclip", () => {
  init();
  withClient(() => {
    const from = new PlayerState();
    from.origin.set([0, 0, 500]);
    const to = new PlayerState();
    const cmd = idleCmd();
    cmd.msec = 20;
    for (const [movetype, nq] of [[3, false], [5, false], [8, true]]) {
      clRunPlayerPhysics(from, to, cmd, movetype, false, null);
      assertEqual(clientMove.nqphysics, nq, "movetype " + movetype);
    }
  });
});

Deno.test("a camera set by svc_setview leaves the player predicted and the view on the camera", () => {
  init();
  const setPlayer = (origin) =>
    clSetPlayerInfo(
      0,
      new Float32Array(origin),
      new Float32Array(3),
      0,
      0,
      0,
      0,
      0,
      0,
      null,
      1,
    );
  withClient(() => {
    clResetPrediction();
    cl.worldmodel = worldmodel;
    cl.stats[0] = 100; // STAT_HEALTH
    const saved = cl_nopred.value;
    try {
      cl_nopred.value = 0;
      setPlayer([0, 0, 500]);
      const cmd = idleCmd();
      cmd.msec = 50;
      for (let i = 0; i < 4; i++) {
        clStoreCommand(cmd, -1 + i * 0.05);
      }

      // the view on the player draws the prediction
      clPredictMove();
      assert(clSimorg[2] < 500, "player falls: " + clSimorg[2]);
      assertEqual(vUsePrediction(), true, "view on the player");

      // a camera: the player is still the one predicted (its entity is
      // never the solid box it collides with), the view is not
      cl.viewentity = 5;
      const before = clSimorg.slice();
      setPlayer([0, 0, 500]);
      clPredictMove();
      assert(clSimorg[2] < 500, "player still predicted: " + clSimorg[2]);
      assertNear(clSimorg[2], before[2], 0.01, "same prediction");
      assertEqual(vUsePrediction(), false, "view on a camera");
      assertEqual(clGetPredictedPlayer(0).serverSequence >= 0, true, "player");

      // back on the player
      cl.viewentity = 1;
      assertEqual(vUsePrediction(), true, "view back on the player");
    } finally {
      cl_nopred.value = saved;
    }
  });
});

// HUD ping measured on the client (clCalcPing / clGetDisplayPing), the
// QW way: senttime of a command to the arrival of the server's ack for it.
function idleCmdClPing() {
  return {
    msec: 0,
    angles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
  };
}

Deno.test("CL_CalcPing: averages senttime to ack, QW SV_CalcPing style", () => {
  clResetPrediction();
  try {
    const cmd = idleCmdClPing();
    // realtime is the ack's arrival time
    clStoreCommand(cmd, hostTiming.realtime - 0.050); // sequence 0
    clStoreCommand(cmd, hostTiming.realtime - 0.040); // sequence 1
    clStoreCommand(cmd, hostTiming.realtime - 0.030); // sequence 2
    assertEqual(clCalcPing(), -1, "no ack yet");

    // The ack names move 1, so move 0 is never stamped
    clAcknowledgeMove(1);
    assertEqual(
      clGetFrame(0).receivedtime,
      -1,
      "command 0 was superseded, never stamped",
    );
    assertEqual(
      clGetFrame(1).receivedtime,
      hostTiming.realtime,
      "command 1 stamped",
    );
    assertEqual(clCalcPing(), 40, "one sample");

    // A later datagram acking the same move doesn't restamp it
    clGetFrame(1).receivedtime = hostTiming.realtime - 0.001;
    clAcknowledgeMove(1);
    assertEqual(
      clGetFrame(1).receivedtime,
      hostTiming.realtime - 0.001,
      "not restamped",
    );
    clGetFrame(1).receivedtime = hostTiming.realtime;

    clAcknowledgeMove(2);
    assertEqual(clCalcPing(), 35, "average of 40 and 30 ms");
  } finally {
    clResetPrediction();
  }
});

Deno.test("CL_CalcPing: QW odd-latency samples are ignored", () => {
  clResetPrediction();
  try {
    const cmd = idleCmdClPing();
    clStoreCommand(cmd, hostTiming.realtime - 2); // sequence 0 counts as acknowledged
    clStoreCommand(cmd, hostTiming.realtime - 1.5);
    clAcknowledgeMove(1);
    assertEqual(clGetFrame(1).receivedtime, hostTiming.realtime, "stamped");
    assertEqual(clCalcPing(), -1, "over 1 s is dropped");

    clStoreCommand(cmd, hostTiming.realtime - 0.020);
    clAcknowledgeMove(2);
    assertEqual(clCalcPing(), 20, "only the sane sample");
  } finally {
    clResetPrediction();
  }
});

Deno.test("CL_ResetPrediction clears the measurement and the HUD value", () => {
  clResetPrediction();
  try {
    // sequence 0 counts as acknowledged from the start
    clStoreCommand(idleCmdClPing(), hostTiming.realtime - 0.025);
    clStoreCommand(idleCmdClPing(), hostTiming.realtime - 0.025);
    clAcknowledgeMove(1);
    assertEqual(clGetDisplayPing(10), 25, "measured");

    clResetPrediction();
    assertEqual(clCalcPing(), -1, "CL_CalcPing after reset");
    assertEqual(
      clGetDisplayPing(10.5),
      -1,
      "display after reset, inside the old 2 s window",
    );
  } finally {
    clResetPrediction();
  }
});

// The reported case: a dedicated server at sys_ticrate 0.05 acks the newest
// command that arrived before each tick; the client sends at 72 Hz and reads
// replies once per 60 Hz frame, over a 30 ms link with +-4 ms of jitter.
// The old NQ sample (sv.time minus the echoed svc_time) is 0 or 50 ms here,
// so the readout jumped between ~0 and ~45.
Deno.test("CL_GetDisplayPing: steady on a 30 ms link with a 20 Hz server", () => {
  clResetPrediction();
  try {
    const rtt = 0.030;
    const sendInterval = 1 / 72;
    const readInterval = 1 / 60;
    const tick = 0.05;
    const cmd = idleCmdClPing();

    // +-4 ms of jitter each way, from a fixed-seed LCG
    let seed = 12345;
    const jitter = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed / 0x100000000 - 0.5) * 0.008;
    };

    // Packets sent, one move each, as [ move, arrival at the server ]
    const sent = [];
    let nextSend = 0;
    let nextTick = 0.0123; // server tick phase is arbitrary
    const replies = []; // [ move ack, arrival at the client ]
    let acked = -1;
    const shown = [];

    for (let now = 0; now < 20; now += readInterval) {
      // client reads replies that have arrived (once per frame)
      while (replies.length > 0 && replies[0][1] <= now) {
        clAcknowledgeMove(replies.shift()[0], now);
      }

      if (now > 4) {
        shown.push(clGetDisplayPing(now));
      }

      // client sends its moves for this frame
      while (nextSend <= now) {
        const move = sent.length;
        clStoreCommand(cmd, nextSend);
        sent.push([move, nextSend + rtt / 2 + jitter()]);
        nextSend += sendInterval;
      }

      // server ticks: ack the newest packet that has arrived
      while (nextTick <= now) {
        for (const [move, arrival] of sent) {
          if (arrival <= nextTick && move > acked) {
            acked = move;
          }
        }
        replies.push([acked, nextTick + rtt / 2 + jitter()]);
        replies.sort((a, b) => a[1] - b[1]);
        nextTick += tick;
      }
    }

    let min = Infinity;
    let max = -Infinity;
    let changes = 0;
    for (let i = 0; i < shown.length; i++) {
      min = Math.min(min, shown[i]);
      max = Math.max(max, shown[i]);
      if (i > 0 && shown[i] !== shown[i - 1]) {
        changes++;
      }
    }

    // 30 ms of network plus the wait for the tick (up to one 72 Hz send
    // interval) and for the next 60 Hz frame: about 42 ms (40-44 here)
    if (min < 36 || max > 46) {
      throw new Error(`readout out of range: ${min}..${max}`);
    }
    if (max - min > 6) {
      throw new Error(`readout not steady: ${min}..${max}`);
    }
    // 16 s shown, refreshed every 2 s
    if (changes > 8) {
      throw new Error(`readout changed ${changes} times`);
    }
  } finally {
    clResetPrediction();
  }
});

// clSendMove stores the tick's full length for prediction, past QW's
// 255 ms byte, so prediction runs the same time host_timescale gives the
// server after a hitch.
function setCvar(v, value) {
  v.string = String(value);
  v.value = value;
}

// Runs one network frame of dt real seconds and returns the stored msec
function sendFrame(dt) {
  _hostFilterTime(dt);
  cl.movemessages = 0; // clSendMove drops the first two: nothing is sent
  const before = clGetOutgoingSequence();
  _hostNetFrame();
  if (clGetOutgoingSequence() === before) {
    throw new Error("no command stored");
  }
  return clGetFrame(clGetOutgoingSequence() - 1).cmd.msec;
}

function withConnected(fn) {
  const old = {
    state: cls.state,
    signon: cls.signon,
    moves: cl.movemessages,
    cmd: cl.cmd,
    maxfps: host_maxfps.string,
    timescale: host_timescale.string,
  };
  // _Host_NetFrame sends the command through the ClientHost
  const unbind = TC_BindClientHost({ sendCmd: clSendCmd });
  try {
    cls.state = ca_connected;
    cls.signon = SIGNONS;
    setCvar(host_maxfps, 0);
    _hostFilterTime(1);
    fn();
  } finally {
    cls.state = old.state;
    cls.signon = old.signon;
    cl.movemessages = old.moves;
    cl.cmd = old.cmd;
    setCvar(host_maxfps, Number(old.maxfps));
    setCvar(host_timescale, Number(old.timescale));
    _hostFilterTime(1);
    unbind();
  }
}

Deno.test("a timescaled hitch is predicted for its whole length, past 255 ms", () => {
  withConnected(() => {
    setCvar(host_timescale, 4);
    const msec = sendFrame(0.25); // Ironwail adds at most 0.2 real seconds
    if (hostTiming.hostNetframetime <= 0.5) {
      throw new Error(
        `tick ${hostTiming.hostNetframetime}: expected a long scaled tick`,
      );
    }
    // as the float the server reads (revision 5)
    assertNear(
      msec,
      Math.fround(hostTiming.hostNetframetime * 1000),
      0,
      "prediction runs the tick the server runs",
    );
  });
});

Deno.test("the predicted command holds the move shorts the server reads", () => {
  withConnected(() => {
    cl.movemessages = 0; // clSendMove drops the first two: nothing is sent
    clSendMove({ forwardmove: 200.7, sidemove: -100.6, upmove: 40000.5 });
    const cmd = clGetFrame(clGetOutgoingSequence() - 1).cmd;
    // msgWriteShort truncates toward zero and keeps 16 bits
    assertJson(
      [cmd.forwardmove, cmd.sidemove, cmd.upmove],
      [200, -100, 40000 - 65536],
      "moves",
    );
  });
});

Deno.test("a command keeps the time its frame drew the others at, or -1", () => {
  withConnected(() => {
    const realtime = hostTiming.realtime;
    try {
      clLerpReset();
      cl.movemessages = 0;
      clSendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      const none = clGetFrame(clGetOutgoingSequence() - 1).viewtime;
      assertEqual(none, -1, "not drawn at a render time");

      for (let n = 1; n <= 8; n++) {
        hostTiming.realtime = n / 60;
        clLerpAddSnapshot(n, 10 + n / 60);
      }
      assertEqual(clLerpUpdate(true), true, "drawn at a render time");
      const drawn = clLerpTime();
      assert(drawn > 10 && drawn < 10 + 8 / 60, "render time " + drawn);
      cl.movemessages = 0;
      clSendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      const frame = clGetFrame(clGetOutgoingSequence() - 1);
      assertEqual(frame.viewtime, drawn, "the frame's render time");
    } finally {
      hostTiming.realtime = realtime;
      clLerpReset();
    }
  });
});

Deno.test("unscaled ticks still cap at 100 ms", () => {
  withConnected(() => {
    assertNear(sendFrame(0.25), 100, 1e-6, "msec");
  });
});

// Netcode metrics (Phase 9 step 9.3)

/** A svc_playerinfo, as clParsePlayerInfo hands it over */
function playerInfo(playernum, origin) {
  const zero = [0, 0, 0];
  clSetPlayerInfo(playernum, origin, zero, 0, 0, 0, 0, 0, 0, null, 1, 0);
}

/**
 * One server datagram acknowledging a command, in parse/message.ts's order:
 * clientdata (the ack, then clSetServerState with the previous origin), then
 * the view player's playerinfo.
 */
function serverAck(sequence, previous, origin) {
  clAcknowledgeCommand(sequence);
  clSetServerState(previous, [0, 0, 0], true);
  playerInfo(0, origin);
}

function forwardCommand(senttime) {
  const cmd = idleCmd();
  cmd.msec = 14;
  cmd.forwardmove = 200;
  return clStoreCommand(cmd, senttime);
}

Deno.test("an acknowledged move records predicted against server origin", () => {
  withClient(() => {
    const oldRealtime = hostTiming.realtime;
    try {
      hostTiming.realtime = 100;
      cl.stats[0] = 100; // STAT_HEALTH: the dead aren't predicted
      const since = readNetplay().next;
      const start = [0, 0, 24];
      clSetServerState(start, [0, 0, 0], true);
      for (let i = 0; i < 3; i++) {
        forwardCommand(99 + i * 0.01);
      }
      // sequence 0 is the baseline's own slot, so 1 and 2 are predicted
      clPredictMove();
      const first = Array.from(clGetFrame(1).playerstate.origin);
      assert(first[0] > 0, "the command moved the player");

      serverAck(1, start, first); // an exact replay
      clPredictMove();
      const second = Array.from(clGetFrame(2).playerstate.origin);
      const off = [second[0] + 3, second[1] + 4, second[2]];
      serverAck(2, first, off);
      // the same move acknowledged again: no new record
      serverAck(2, off, off);

      const { errors, moves, next } = readNetplay(since);
      assertEqual(errors.length, 2);
      assertEqual(moves.length, 0);
      assertEqual(next.errors, since.errors + 2);
      assertEqual(errors[0].sequence, 1);
      assertEqual(errors[0].time, 100);
      assertEqual(errors[0].error, 0);
      assertEqual(errors[1].sequence, 2);
      assertJson(errors[1].predicted, second);
      assertNear(errors[1].error, 5, 1e-4);
    } finally {
      hostTiming.realtime = oldRealtime;
    }
  });
});

Deno.test("a move that was never predicted records no error", () => {
  withClient(() => {
    cl.stats[0] = 100;
    const since = readNetplay().next;
    const start = [0, 0, 24];
    clSetServerState(start, [0, 0, 0], true);
    forwardCommand(1);
    forwardCommand(1.01);
    serverAck(1, start, [50, 0, 24]); // acknowledged before clPredictMove

    // a slot predicted before a reset doesn't count for the new sequence
    forwardCommand(1.02);
    clPredictMove();
    assert(clGetFrame(2).playerstate.origin[0] > 0, "slot 2 was predicted");
    clResetPrediction();
    clSetServerState(start, [0, 0, 0], true);
    for (let i = 0; i < 3; i++) {
      forwardCommand(2 + i * 0.01);
    }
    serverAck(2, start, [50, 0, 24]);

    assertEqual(readNetplay(since).errors.length, 0);
  });
});

Deno.test("a snapshot records how far each other player moved", () => {
  withClient(() => {
    const since = readNetplay().next;
    const snapshot = (sequence, x, y) => {
      clSetServerSequence(sequence);
      playerInfo(0, [x, y, 24]); // the view player: not a remote move
      playerInfo(2, [x, y, 24]);
    };

    snapshot(10, 0, 0); // first sight: nothing to measure from
    snapshot(11, 3, 4);
    snapshot(14, 3, 4); // missed two snapshots, did not move
    const { moves, errors } = readNetplay(since);
    assertEqual(errors.length, 0);
    assertJson(
      moves.map((m) => [m.player, m.serverSequence, m.gap, m.distance]),
      [[2, 11, 1, 5], [2, 14, 3, 0]],
    );

    clResetPrediction();
    snapshot(1, 100, 0); // a new level's first sight
    assertEqual(readNetplay(since).moves.length, 2);
  });
});

Deno.test("the metric rings keep the newest records in the same buffers", () => {
  withClient(() => {
    const buffers = [clPrederrors.data, clPlayermoves.data];
    const since = readNetplay().next;
    const count = clPlayermoves.capacity + 5;
    for (let i = 0; i <= count; i++) {
      clSetServerSequence(i + 1);
      playerInfo(2, [i, 0, 24]);
    }

    const { moves, dropped, next } = readNetplay(since);
    assertEqual(moves.length, clPlayermoves.capacity);
    assertEqual(dropped.moves, 5);
    assertEqual(moves[0].serverSequence, 7);
    assertEqual(moves.at(-1).serverSequence, count + 1);
    assertEqual(next.moves, since.moves + count);
    assertEqual(readNetplay(next).moves.length, 0);
    assert(clPrederrors.data === buffers[0], "no new error buffer");
    assert(clPlayermoves.data === buffers[1], "no new move buffer");
  });
});

/** Empties the three rings, then fills each from [time, value] pairs */
function fillRings(errors, corrections, moves) {
  const fill = (ring, records, write) => {
    ring.total = 0;
    for (const [time, value] of records) {
      write(ring.data, ring.next(), time, value);
    }
  };
  fill(clPrederrors, errors, (data, at, time, value) => {
    // predicted (1, 2, 3), the server's value units away along x
    data.set([0, time, 1, 2, 3, 1 + value, 2, 3], at);
  });
  fill(clViewcorrections, corrections, (data, at, time, value) => {
    data.set([time, value, 1000], at); // the replay's figure isn't summed
  });
  fill(clPlayermoves, moves, (data, at, time, value) => {
    data.set([1, 0, time, 1, value], at);
  });
}

/** The pairs [i, i] for i from 1 to count, newest first */
function ramp(count) {
  return Array.from({ length: count }, (_, i) => [count - i, count - i]);
}

Deno.test("netstats gives count, mean, p95 and span of each ring", () => {
  withClient(() => {
    fillRings([], [], []);
    const buffer = clNetStats();
    assertJson([...buffer], new Array(12).fill(0));

    // wrapped: the first 5 moves are overwritten
    const capacity = clPlayermoves.capacity;
    const moves = Array.from(
      { length: capacity + 5 },
      (_, i) => [i, i < 5 ? 1e6 : 2],
    );
    fillRings(ramp(20), [[10, 4]], moves);
    const stats = clNetStats();
    assert(stats === buffer, "no new buffer");
    assertJson([...stats], [
      ...[20, 10.5, 19, 19],
      ...[1, 4, 4, 0],
      ...[capacity, 2, 2, capacity - 1],
    ]);

    // fewer records than last time: nothing is left over from them
    fillRings(ramp(2), [], []);
    assertJson([...clNetStats().slice(0, 4)], [2, 1.5, 2, 1]);
  });
});

/** What the netstats command prints */
function runNetStats() {
  const printed = [];
  conSetPrintFunctions(
    (fmt, ...args) =>
      printed.push(args.length === 0 ? fmt : sprintf(fmt, ...args)),
    null,
  );
  try {
    cmdExecuteString("netstats", srcCommand);
  } finally {
    conSetPrintFunctions(null, null);
  }
  return printed.join("");
}

Deno.test("netstats prints a line per metric", () => {
  withClient(() => {
    init();
    fillRings(ramp(20), [[10, 0.25]], []);
    assertEqual(
      runNetStats(),
      "netcode, in units\n" +
        "            count   mean    p95  secs\n" +
        "pred error     20  10.50  19.00    19\n" +
        "view corr       1   0.25   0.25     0\n" +
        "remote step     0\n",
    );
  });
});

Deno.test("netstats adds loss and choke on a remote connection only", () => {
  withClient(() => {
    init();
    const state = cls.state;
    const netcon = cls.netcon;
    try {
      cls.state = ca_connected;
      cls.netcon = { driver: 0 }; // loopback
      assert(!runNetStats().includes("loss"), "nothing on loopback");

      cls.netcon = { driver: 1, connecttime: 1 };
      for (const sequence of [1, 2, 4]) { // 3 never arrives
        cls.netcon.unreliableReceiveSequence = sequence;
        netDiagIncoming(cls.netcon, 2, 8);
      }
      assert(
        runNetStats().endsWith("loss 25%, choked 0%\n"),
        "loss and choke, and no ping without a sample",
      );
    } finally {
      cls.state = state;
      cls.netcon = netcon;
    }
  });
});

Deno.test("netstats leaves out what is recorded behind the console", () => {
  withClient(() => {
    const dest = keyState.keyDest;
    try {
      fillRings([], [], []);
      let sequence = 10;
      const move = (x) => {
        clSetServerSequence(sequence++);
        playerInfo(2, [x, 0, 24]);
      };
      const moves = () => [...clNetStats().slice(8, 10)];

      keyState.keyDest = key_game;
      move(0); // first sight
      move(8);
      move(16);
      keyState.keyDest = key_console;
      assertJson(moves(), [2, 8]); // nothing recorded behind it yet
      move(16);
      move(16);
      assertJson(moves(), [2, 8]);

      keyState.keyDest = key_game; // a bound key reads the rings as they are
      assertJson(moves(), [4, 4]);
      move(16);
      assertJson(moves(), [5, 3.2]);
    } finally {
      keyState.keyDest = dest;
    }
  });
});

// Server frames: against a slow server that runs the newest move once a frame
// (revisions 3 and 4, before svRunCmd), the replay moves once per server
// frame, as WinQuake's SV_RunClients and SV_Physics do

const START = [0, 0, 24];

/** Runs fn with the acknowledged state at START, from a server snapshot */
function withSnapshot(fn) {
  withClient(() => {
    const oldRealtime = hostTiming.realtime;
    const oldAccum = hostTiming.hostNetaccum;
    const oldInterval = hostTiming.hostNetinterval;
    try {
      hostTiming.realtime = 100;
      hostTiming.hostNetinterval = 0;
      cl.stats[0] = 100;
      clSetServerState(START, [0, 0, 0], true);
      clStoreCommand(idleCmd(), 98); // the baseline's own slot
      fn();
    } finally {
      hostTiming.realtime = oldRealtime;
      hostTiming.hostNetaccum = oldAccum;
      hostTiming.hostNetinterval = oldInterval;
    }
  });
}

function runMove(msec = 1000 / 72, buttons = 0) {
  const cmd = idleCmd();
  cmd.msec = msec;
  cmd.forwardmove = 200;
  cmd.buttons = buttons;
  return clStoreCommand(cmd, 99);
}

/** The state after moving forward through moves of these lengths */
function moved(...lengths) {
  let state = new PlayerState();
  state.origin.set(START);
  state.onground = true;
  state.waterlevel = -1;
  for (const msec of lengths) {
    const cmd = idleCmd();
    cmd.msec = msec;
    cmd.forwardmove = 200;
    const to = new PlayerState();
    clPredictUsercmd(state, to, cmd, false, false);
    state = to;
  }
  return state;
}

/** One clPredictUsercmd of msec, forward from START, and the end origin */
function predictOnce(msec, spectator) {
  const from = new PlayerState();
  from.origin.set(START);
  from.onground = true;
  from.waterlevel = -1;
  const cmd = idleCmd();
  cmd.msec = msec;
  cmd.forwardmove = 200;
  const to = new PlayerState();
  clPredictUsercmd(from, to, cmd, spectator, false);
  return Array.from(to.origin);
}

Deno.test("a move longer than a second is predicted as one second, not halved forever", () => {
  withClient(() => {
    // false: NetQuake's fractional halves; true: QW's whole-msec ones
    for (const spectator of [false, true]) {
      const second = predictOnce(1000, spectator);
      assert(second[0] !== START[0], "the second's move goes somewhere");
      for (const msec of [Infinity, 1e12, 1001]) {
        assertJson(predictOnce(msec, spectator), second, `${msec} ms`);
      }
      // shorter moves still run their whole length
      assert(
        predictOnce(800, spectator)[0] !== second[0],
        "800 ms is not clamped",
      );
    }
  });
});

/**
 * The end origin of moves of the given lengths, each one clPredictUsercmd,
 * forward from START
 */
function predictChain(lengths, spectator) {
  // the world to walk on, as clPredictMove sets it: clPredictUsercmd doesn't,
  // so run alone the player fell, and 60 ms matched two of 30 in the air
  clientMove.physents[0].model = cl.worldmodel;
  clientMove.physents[0].origin.fill(0);
  clientMove.physents[0].contents = 0;
  clientMove.numphysent = 1;
  let from = new PlayerState();
  from.origin.set(START);
  from.onground = true;
  from.waterlevel = -1;
  for (const msec of lengths) {
    const cmd = idleCmd();
    cmd.msec = msec;
    cmd.forwardmove = 200;
    const to = new PlayerState();
    clPredictUsercmd(from, to, cmd, spectator, false);
    from = to;
  }
  return Array.from(from.origin);
}

Deno.test("both modes cut a 60 ms and a 120 ms move into the server's steps", () => {
  withClient(() => {
    // false: NetQuake's prediction; true: QW's, which halved over 50 ms
    for (const spectator of [false, true]) {
      const mode = spectator ? "QW" : "NQ";
      // 60 ms is one step: not the two 30 ms steps QW's rule ran
      const sixty = predictChain([60], spectator);
      assert(
        sixty[0] !== predictChain([30, 30], spectator)[0],
        `${mode}: 60 ms ran as halves`,
      );
      // 120 ms is two of 60 ms, as svRunCmd runs it
      assertJson(
        predictChain([120], spectator),
        predictChain([60, 60], spectator),
        `${mode}: 120 ms`,
      );
    }
  });
});

Deno.test("QW prediction keeps jump held as pmove leaves it, so a jump held while falling jumps on landing", () => {
  withClient(() => {
    // 16 units above the floor, falling, jump held from the first command
    let from = new PlayerState();
    from.origin.set([START[0], START[1], START[2] + 16]);
    from.waterlevel = -1;
    let landed = false;
    let rose = false;
    for (let i = 0; i < 30; i++) {
      const cmd = idleCmd();
      cmd.msec = 20;
      cmd.buttons = 2;
      const to = new PlayerState();
      // on the test world's floor, as prediction runs it (walk is 3)
      clRunPlayerPhysics(from, to, cmd, 3, false, null);
      if (landed && to.velocity[2] > 0) rose = true;
      if (to.onground) landed = true;
      from = to;
    }
    assert(landed, "the player lands");
    assert(
      rose,
      "the held jump jumps once on the floor, as the server's FL_JUMPRELEASED does",
    );
  });
});

Deno.test("QW prediction carries the teleporter lock it counted down", () => {
  withClient(() => {
    const from = new PlayerState();
    from.origin.set(START);
    from.onground = true;
    from.waterlevel = -1;
    from.teleporttime = 0.05;
    const cmd = idleCmd();
    cmd.msec = 20;
    cmd.forwardmove = -400;
    const to = new PlayerState();
    clRunPlayerPhysics(from, to, cmd, 3, false, null);
    assertEqual(to.velocity[0], 0, "locked");
    assert(
      Math.abs(to.teleporttime - 0.03) < 1e-6,
      `left ${to.teleporttime}`,
    );
  });
});

function originOf(sequence) {
  return Array.from(clGetFrame(sequence).playerstate.origin);
}

Deno.test("each move replays for its own length", () => {
  withSnapshot(() => {
    for (let i = 0; i < 4; i++) {
      runMove();
    }
    runMove(150);
    clPredictMove();
    const t = 1000 / 72;
    // the replay starts 1/32 off the floor, as the server's origin was before
    // the wire rounded it (pmUnroundOrigin); moved() starts on it. Neither is
    // stuck, so neither snaps (nudgePosition)
    const expected = (...lengths) => {
      const origin = Array.from(moved(...lengths).origin);
      origin[2] = START[2] + 1 / 32;
      return origin;
    };
    assertJson(originOf(1), expected(t));
    assertJson(originOf(4), expected(t, t, t, t));
    assertJson(originOf(5), expected(t, t, t, t, 150));
  });
});

Deno.test("a move acknowledgement names the move by its low 16 bits", () => {
  withClient(() => {
    // across the 16-bit wrap: moves 0 to 65539
    for (let i = 0; i < 65540; i++) {
      clStoreCommand(idleCmd(), 99);
    }
    clAcknowledgeMove(65534, 100);
    assertEqual(clGetIncomingSequence(), 65534, "before the wrap");
    clAcknowledgeMove(2, 100);
    assertEqual(clGetIncomingSequence(), 65538, "past the wrap");
    assertEqual(clGetFrame(65538).receivedtime, 100, "stamped");
    // an older one, and one from before a level change, change nothing
    clAcknowledgeMove(65535, 101);
    clAcknowledgeMove(400, 101);
    assertEqual(clGetIncomingSequence(), 65538, "stale");
  });
});

/** Predicts three moves, then hands back a state off to the side by y */
function corrected(y, fn) {
  withSnapshot(() => {
    for (let i = 0; i < 3; i++) {
      runMove();
    }
    clPredictMove();
    const since = readNetplay().next;
    clSetServerState([START[0], START[1] + y, START[2]], [0, 0, 0], true);
    clPredictMove();
    fn(() => readNetplay(since).corrections);
  });
}

Deno.test("a correction decays in the view instead of snapping", () => {
  corrected(4, (records) => {
    // the prediction takes it at once, the drawn view not yet
    assertNear(clSimorg[1], START[1] + 4, 1e-3);
    assertNear(clSimsmooth[1], -4, 1e-3);
    assertNear(records()[0].replay, 4, 1e-3);
    assertNear(records()[0].distance, 0, 1e-3);

    hostTiming.realtime += 0.1; // one time constant
    clPredictMove();
    assertNear(clSimsmooth[1], -4 / Math.E, 1e-3);
    assertNear(records()[1].replay, 0, 1e-3);
    assertNear(records()[1].distance, 4 - 4 / Math.E, 1e-3);
  });
});

Deno.test("a correction too large to smooth snaps", () => {
  corrected(100, (records) => {
    assertEqual(clSimsmooth[1], 0, "no offset");
    assertNear(records()[0].distance, 100, 1e-3);
  });
});

Deno.test("a reset or a dead player leaves no view offset", () => {
  corrected(4, () => {
    cl.stats[0] = 0;
    clPredictMove();
    assertEqual(clSimsmooth[1], 0, "dead");
  });
  corrected(4, () => {
    clResetPrediction();
    assertEqual(clSimsmooth[1], 0, "reset");
  });
});

// A brush entity solid on the low side of a plane across axis: a lift's floor
// (axis 2) or a door's face (axis 0), at its origin (hull 1: reach further)
function brushModel(axis, reach) {
  const hull = (dist) => {
    const normal = new Float32Array(3);
    normal[axis] = 1;
    return makeHull({
      clipnodes: [{ planenum: 0, children: [CONTENTS_EMPTY, CONTENTS_SOLID] }],
      planes: [{ type: axis, dist, normal }],
    });
  };
  return { name: "*1", clipbox: true, hulls: [hull(0), hull(reach)] };
}

/**
 * One server message in parse/message.ts's order: its time, the view player's
 * state, then the packet entities holding brush entity 2 at brush
 */
function brushMessage(seq, time, player, brush) {
  cl.mtime[1] = cl.mtime[0];
  cl.mtime[0] = time;
  clSetServerState(player, [0, 0, 0], true);
  clSetValidSequence(seq);
  const pak = clGetEntityFrame(seq).packetEntities;
  pak.numEntities = 1;
  const state = new EntityState();
  state.number = 2;
  state.modelindex = 1;
  state.solid = PS_BSP;
  state.origin.set(brush);
  pak.store(0, state);
  // the client frame that reads the message predicts from it
  clPredictMove();
}

/** Predicts three idle moves of 14 ms, and returns the third's origin */
function idleThree() {
  while (clGetOutgoingSequence() < 4) {
    const cmd = idleCmd();
    cmd.msec = 14;
    clStoreCommand(cmd, -1);
  }
  clPredictMove();
  return Array.from(clGetFrame(3).playerstate.origin);
}

/** A client standing on, or beside, a brush entity of model */
function withBrush(model, world, fn) {
  init();
  withClient(() => {
    cl.worldmodel = world;
    cl.modelPrecache[1] = model;
    cl.stats[0] = 100; // STAT_HEALTH
    fn();
  });
}

// nothing but the brush underfoot
const pit = {
  name: "maps/pit.bsp",
  hulls: [floorHull(-1000), floorHull(-1000)],
};

// a lift whose top is at its origin; the player rests 24 above it
const onLift = (z) => [0, 0, z + 24.03125];

for (const [name, speed] of [["rising", 100], ["descending", -400]]) {
  Deno.test(`a rider is predicted where a ${name} lift will be`, () => {
    withBrush(brushModel(2, 24), pit, () => {
      const z = speed * 0.05;
      brushMessage(1, 1, onLift(0), [0, 0, 0]);
      brushMessage(2, 1.05, onLift(z), [0, 0, z]);
      const predicted = idleThree();
      assertNear(predicted[2], onLift(z + speed * 0.042)[2], 0.1);
      // each replay starts from the snapshot again
      assertNear(idleThree()[2], predicted[2], 1e-4);
      assertNear(clientMove.physents[1].origin[2], z, 1e-4);
    });
  });
}

Deno.test("a lift is left where it is until it is seen to move", () => {
  withBrush(brushModel(2, 24), pit, () => {
    brushMessage(1, 1, onLift(0), [0, 0, 0]);
    assertNear(idleThree()[2], onLift(0)[2], 0.1);
    brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
    assert(idleThree()[2] > onLift(5)[2] + 1, "moving");
    brushMessage(3, 1.1, onLift(5), [0, 0, 5]);
    assertNear(idleThree()[2], onLift(5)[2], 0.1);
  });
});

Deno.test("a brush that jumps or comes back after a gap isn't moved on", () => {
  withBrush(brushModel(2, 24), pit, () => {
    brushMessage(1, 1, onLift(0), [0, 0, 0]);
    brushMessage(2, 1.05, onLift(500), [0, 0, 500]);
    assertNear(idleThree()[2], onLift(500)[2], 0.1);
    brushMessage(3, 2, onLift(530), [0, 0, 530]);
    assertNear(idleThree()[2], onLift(530)[2], 0.1);
  });
});

Deno.test("a fast lift is moved on 48 units at most", () => {
  withBrush(brushModel(2, 24), pit, () => {
    brushMessage(1, 1, onLift(0), [0, 0, 0]);
    brushMessage(2, 1.05, onLift(20), [0, 0, 20]);
    // 400 u/s, and 20 moves of 14 ms ahead
    while (clGetOutgoingSequence() < 21) {
      const cmd = idleCmd();
      cmd.msec = 14;
      clStoreCommand(cmd, -1);
    }
    clPredictMove();
    assertNear(clGetFrame(20).playerstate.origin[2], onLift(68)[2], 0.1);
  });
});

Deno.test("a correction beside a moving brush is smoothed up to 128 units", () => {
  // the snapshot that first shows a lift moving moves its rider by the lift's
  // speed times the round trip, which is not a teleport
  for (const [y, offset] of [[100, -100], [140, 0]]) {
    withBrush(brushModel(2, 24), pit, () => {
      brushMessage(1, 1, onLift(0), [0, 0, 0]);
      brushMessage(2, 1.05, onLift(20), [0, 0, 20]);
      idleThree();
      const player = onLift(20);
      clSetServerState([player[0], player[1] + y, player[2]], [0, 0, 0], true);
      clPredictMove();
      assertNear(clSimsmooth[1], offset, 1e-3, `${y} units`);
    });
  }
});

/**
 * Runs fn with a PROTOCOL_ICARO server, and stops(time, entries) making the
 * pusher stops the datagram at `time` carries (PE_PUSHSTOP): [entnum, stop]
 * pairs, where stop is the msec left, PUSHSTOP_STILL, PUSHSTOP_UNCAPPED or
 * PUSHSTOP_NONE
 */
function withPushStop(fn) {
  const protocol = cl.protocol;
  cl.protocol = PROTOCOL_ICARO;
  try {
    fn((time, entries) => {
      cl.mtime[1] = cl.mtime[0];
      cl.mtime[0] = time;
      const packet = new PacketEntities();
      packet.numEntities = entries.length;
      entries.forEach(([num, stop], i) => {
        const state = new EntityState();
        state.number = num;
        state.pushStop = stop >= 3 ? momentToWire(time + stop / 1000) : stop;
        packet.store(i, state);
      });
      clPublishEntityExt(packet, time);
      cl.mtime[0] = cl.mtime[1]; // brushMessage sets them again
    });
  } finally {
    cl.protocol = protocol;
    clResetEntityExt();
  }
}

Deno.test("a rider isn't predicted past where the server stops the lift", () => {
  // rising at 100 u/s, 20 ms from its top: 2 units on, not 4.2
  withBrush(brushModel(2, 24), pit, () => {
    withPushStop((stops) => {
      stops(1, [[2, 70]]);
      brushMessage(1, 1, onLift(0), [0, 0, 0]);
      stops(1.05, [[2, 20]]);
      brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
      assertNear(idleThree()[2], onLift(7)[2], 0.1);
    });
  });
});

Deno.test("a lift the server lists as still isn't moved on", () => {
  // the snapshot in which it has just stopped, which still shows it moving
  for (const entries of [[[2, PUSHSTOP_STILL]]]) {
    withBrush(brushModel(2, 24), pit, () => {
      withPushStop((stops) => {
        stops(1, [[2, 70]]);
        brushMessage(1, 1, onLift(0), [0, 0, 0]);
        stops(1.05, entries);
        brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
        assertNear(idleThree()[2], onLift(5)[2], 0.1, String(entries));
      });
    });
  }
});

Deno.test("a brush never listed, and a pusher whose think doesn't stop it, are moved on as before", () => {
  // a brush moved by setorigin (hipnotic's func_movewall), which the server
  // never lists, and a func_bob that thinks every 50 ms (PUSHSTOP_UNCAPPED)
  for (
    const [first, second] of [
      [[], []],
      [[[2, 70]], [[2, PUSHSTOP_UNCAPPED]]],
      [[[2, PUSHSTOP_NONE]], [[2, PUSHSTOP_NONE]]],
    ]
  ) {
    withBrush(brushModel(2, 24), pit, () => {
      withPushStop((stops) => {
        stops(1, first);
        brushMessage(1, 1, onLift(0), [0, 0, 0]);
        stops(1.05, second);
        brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
        assertNear(idleThree()[2], onLift(9.2)[2], 0.1, String(second));
      });
    });
  }
});

Deno.test("a train capped at its corner is predicted on from the next snapshot", () => {
  // it stops for the rest of the server frame its think runs in, then goes on
  // up at 100 u/s: the capped prediction is 2.2 units behind, once
  withBrush(brushModel(2, 24), pit, () => {
    withPushStop((stops) => {
      stops(1, [[2, 70]]);
      brushMessage(1, 1, onLift(0), [0, 0, 0]);
      stops(1.05, [[2, 20]]);
      brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
      const capped = idleThree()[2];
      stops(1.1, [[2, 500]]);
      brushMessage(3, 1.1, onLift(10), [0, 0, 10]);
      const resumed = idleThree()[2];
      assertNear(capped, onLift(7)[2], 0.1, "capped");
      assertNear(resumed, onLift(14.2)[2], 0.1, "resumed");
    });
  });
});

Deno.test("a closing door is predicted to push the player", () => {
  // the face is at the brush's x; the player's box reaches 16 to either side
  withBrush(brushModel(0, 16), worldmodel, () => {
    const player = [16.03125, 0, 24.03125];
    brushMessage(1, 1, player, [-10, 0, 0]);
    brushMessage(2, 1.05, player, [0, 0, 0]);
    // 200 u/s for 42 ms
    assertNear(idleThree()[0], player[0] + 8.4, 0.1);
    assertNear(idleThree()[2], player[2], 0.1);
  });
});

/**
 * Draws the lift's entity, predicts, and checks the floor drawn is the one the
 * view stands on; returns its height
 */
function drawnLift() {
  const ent = clEntities[2];
  ent.model = cl.modelPrecache[1];
  ent.origin.fill(0); // where clRelinkEntities would have lerped it
  clPredictMove();
  assertNear(clSimorg[2] - ent.origin[2], onLift(0)[2], 0.1);
  return ent.origin[2];
}

Deno.test("a rider's lift is drawn where the view stands on it", () => {
  withBrush(brushModel(2, 24), pit, () => {
    const realtime = hostTiming.realtime;
    const accum = hostTiming.hostNetaccum;
    const interval = hostTiming.hostNetinterval;
    try {
      hostTiming.realtime = 100;
      hostTiming.hostNetinterval = 0;
      brushMessage(1, 1, onLift(0), [0, 0, 0]);
      brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
      // move 0 is the acknowledged one; halfway between the second and third
      // after it, at 100 u/s from 5
      for (const senttime of [99, 99, 99, 101]) {
        const cmd = idleCmd();
        cmd.msec = 14;
        clStoreCommand(cmd, senttime);
      }
      assertNear(drawnLift(), 5 + 100 * 0.035, 0.1);

      // all three moves, and 7 ms of the next
      for (let seq = 1; seq <= 3; seq++) clGetFrame(seq).senttime = 99;
      hostTiming.hostNetinterval = 1 / 72;
      hostTiming.hostNetaccum = 0.007;
      assertNear(drawnLift(), 5 + 100 * 0.049, 0.1);

      // not predicting: left where it was linked
      cl_nopred.value = 1;
      clEntities[2].origin.fill(0);
      clPredictMove();
      assertNear(clEntities[2].origin[2], 0, 0);
    } finally {
      cl_nopred.value = 0;
      clEntities[2].model = null;
      hostTiming.realtime = realtime;
      hostTiming.hostNetaccum = accum;
      hostTiming.hostNetinterval = interval;
    }
  });
});

Deno.test("a lift is drawn with the view against a 20 Hz server", () => {
  withBrush(brushModel(2, 24), pit, () => {
    const interval = hostTiming.hostNetinterval;
    try {
      hostTiming.hostNetinterval = 0;
      for (let n = 0; n <= 6; n++) {
        brushMessage(1, 1 + n * 0.05, onLift(5 * n), [0, 0, 5 * n]);
      }
      for (let i = 0; i < 3; i++) {
        const cmd = idleCmd();
        cmd.msec = 14;
        clStoreCommand(cmd, -1);
      }
      assert(drawnLift() > 30, "moved on past the snapshot");
    } finally {
      clEntities[2].model = null;
      hostTiming.hostNetinterval = interval;
    }
  });
});

Deno.test("_movevars bounds a value too long to be finite", () => {
  init();
  const saved = { ...clientMovevars };
  const huge = "9".repeat(400);
  try {
    cmdExecuteString(
      `_movevars ${huge} 100 320 500 10 0.7 10 4 4 1 2 -${huge} 0`,
      srcCommand,
    );
    assertEqual(clientMovevars.gravity, 1e9, "gravity is bounded");
    assertEqual(clientMovevars.stopspeed, 100, "stopspeed");
    assertEqual(clientMovevars.edgefriction, 2, "edgefriction");
    assertEqual(clientMovevars.maxvelocity, -1e9, "maxvelocity is bounded");
    for (const [key, value] of Object.entries(clientMovevars)) {
      assert(Number.isFinite(value), `${key} is finite`);
    }
  } finally {
    Object.assign(clientMovevars, saved);
  }
});

Deno.test("a brush entity with a water skin is predicted as water, not a floor", () => {
  withBrush(brushModel(2, 24), pit, () => {
    // the brush's top is at its origin, 8 above the player's
    brushMessage(1, 1, [0, 0, 0], [0, 0, 8]);
    assertEqual(clientMove.physents[1].contents, 0, "a plain brush");
    clGetEntityFrame(1).packetEntities.skin[0] = 253; // water
    clPredictMove();
    assertEqual(
      clientMove.physents[1].contents,
      CONTENTS_WATER,
      "from the byte",
    );
    // a move from inside it, as pmove categorizes its position
    clientMove.origin.fill(0);
    clientMove.velocity.fill(0);
    clientMove.nqphysics = false;
    clientMove.spectator = false;
    clientMove.cmd.msec = 14;
    clientMove.cmd.forwardmove =
      clientMove.cmd.sidemove =
      clientMove.cmd
        .upmove =
        0;
    clientMove.cmd.buttons = 0;
    playerMove(clientMove, clientMovevars);
    assertEqual(
      pmGetWaterType(clientMove),
      CONTENTS_WATER,
      "a move in it swims",
    );
    assert(pmTestPlayerPosition(clientMove, new Float32Array(3)), "not solid");
    const down = pmPlayerMove(
      clientMove,
      new Float32Array([0, 0, 100]),
      new Float32Array([0, 0, -100]),
    );
    assertEqual(down.fraction, 1, "moved through");
  });
});

Deno.test("a ladder volume with a wall ahead is climbed with jump on pmove's arm", () => {
  withBrush(brushModel(2, 24), pit, () => {
    // the world is a wall below x = -4; the ladder a box around the player
    const wall = brushModel(0, -4);
    clientMove.physents[0].model = wall;
    clientMove.physents[0].origin.fill(0);
    clientMove.physents[0].contents = 0;
    const ladder = clientMove.physents[1];
    ladder.model = null;
    ladder.origin.fill(0);
    ladder.mins.set([-8, -8, -64]);
    ladder.maxs.set([8, 8, 64]);
    ladder.contents = CONTENTS_LADDER;
    clientMove.numphysent = 2;

    clientMove.nqphysics = false;
    clientMove.movetype = 3; // MOVETYPE_WALK
    clientMove.onground = false;
    clientMove.waterlevel = -1;
    clientMove.nqvalid = false;
    clientMove.waterjumptime = 0;
    clientMove.dead = false;
    clientMove.spectator = false;
    clientMove.origin.fill(0);
    clientMove.velocity.fill(0);
    clientMove.cmd.msec = 14;
    clientMove.cmd.angles.set([0, 180, 0]); // facing the wall
    clientMove.angles.set([0, 180, 0]);
    clientMove.cmd.forwardmove =
      clientMove.cmd.sidemove =
      clientMove.cmd
        .upmove =
        0;
    clientMove.cmd.buttons = 2; // jump
    playerMove(clientMove, clientMovevars);
    assert(pmGetOnLadder(clientMove), "on the ladder");
    assert(clientMove.velocity[2] > 0, `climbs: ${clientMove.velocity[2]}`);

    // facing away there is nothing ahead: no ladder, and gravity returns
    clientMove.cmd.angles.set([0, 0, 0]);
    clientMove.cmd.buttons = 0;
    clientMove.waterlevel = -1;
    clientMove.velocity.fill(0);
    playerMove(clientMove, clientMovevars);
    assert(!pmGetOnLadder(clientMove), "off the ladder");
    assert(clientMove.velocity[2] < 0, `falls: ${clientMove.velocity[2]}`);
  });
});

Deno.test("single player and a Worker room's host predict their own move; a lockstep step doesn't", () => {
  init();
  const server = (maxClients) => ({
    active: true,
    name: "test",
    maxClients,
    spawnCount: 1,
    activeClients: 1,
  });
  try {
    for (
      const [maxClients, stepped, predicts] of [
        [1, false, true],
        [4, false, true],
        [1, true, false],
      ]
    ) {
      withClient(() => {
        setLocalServer(server(maxClients));
        hostTiming.hostStepped = stepped;
        cl.stats[0] = 100; // STAT_HEALTH
        clSetValidSequence(1);
        clSetServerState(
          new Float32Array([0, 0, 24]),
          new Float32Array(3),
          true,
        );
        const cmd = idleCmd();
        cmd.msec = 13;
        cmd.forwardmove = 200;
        clStoreCommand(cmd, -1);
        clStoreCommand(cmd, -0.5);
        clPredictMove();
        assertEqual(
          clSimorg[0] > 0,
          predicts,
          `maxclients ${maxClients}, stepped ${stepped}: x ${clSimorg[0]}`,
        );
      });
    }
  } finally {
    hostTiming.hostStepped = false;
    setLocalServer(null);
  }
});

Deno.test("a single-player console or menu stands the prediction still, as it does its server", () => {
  init();
  const server = (maxClients, active) => ({
    active,
    name: "test",
    maxClients,
    spawnCount: 1,
    activeClients: 1,
  });
  const dest = keyState.keyDest;
  try {
    for (
      const [maxClients, active, to, stands] of [
        [1, true, key_menu, true],
        [1, true, key_console, true],
        [1, true, key_game, false],
        [4, true, key_menu, false], // a room's host: its server runs on
        [1, false, key_menu, false], // a remote server runs on
      ]
    ) {
      withClient(() => {
        setLocalServer(server(maxClients, active));
        keyState.keyDest = key_game;
        cl.stats[0] = 100; // STAT_HEALTH
        clSetValidSequence(1);
        clSetServerState(
          new Float32Array([0, 0, 24]),
          new Float32Array(3),
          true,
        );
        const cmd = idleCmd();
        cmd.msec = 13;
        cmd.forwardmove = 200;
        clStoreCommand(cmd, -1);
        clStoreCommand(cmd, -0.5);
        clPredictMove();
        const before = clSimorg.slice();
        const smooth = clSimsmooth.slice();
        keyState.keyDest = to;
        clStoreCommand(cmd, 0);
        clStoreCommand(cmd, 0.5);
        // a snapshot of a server that stood still, 4 off the prediction: a
        // correction the view would take on if the prediction ran
        clSetServerState(
          new Float32Array([0, 4, 24]),
          new Float32Array(3),
          true,
        );
        clPredictMove();
        const label = `maxclients ${maxClients}, active ${active}, dest ${to}`;
        if (stands) {
          assertJson(Array.from(clSimsmooth), Array.from(smooth), label);
          assertJson(Array.from(clSimorg), Array.from(before), label);
        } else {
          assert(clSimorg[0] > before[0], label + ": x " + clSimorg[0]);
        }
      });
    }
  } finally {
    keyState.keyDest = dest;
    setLocalServer(null);
  }
});

Deno.test("the snapshots read since the last move are each acknowledged, once, newest eight", () => {
  clSetValidSequence(0);
  clTakeAckedSequences();
  for (const seq of [5, 6, 6, 7]) clSetValidSequence(seq);
  assertEqual(clTakeAckedSequences(), 3, "three snapshots, a repeat once");
  assertEqual(
    Array.from(clAckedSequences.subarray(0, 3)).join(),
    "5,6,7",
    "oldest first",
  );
  assertEqual(clTakeAckedSequences(), 0, "taken");

  for (let seq = 10; seq < 25; seq++) clSetValidSequence(seq);
  assertEqual(clTakeAckedSequences(), 8, "at most eight");
  assertEqual(clAckedSequences[0], 17, "the oldest kept");
  assertEqual(clAckedSequences[7], 24, "the newest");

  clSetValidSequence(30);
  clSetValidSequence(0); // invalidated: nothing to acknowledge
  assertEqual(clTakeAckedSequences(), 0, "cleared");
});

Deno.test("clRotateMoves turns the commands the server has not answered, and is undone by the opposite turn", () => {
  clResetPrediction();
  const first = [10, 30, 5];
  const cmd = (angles) => ({
    msec: 16,
    angles: new Float32Array(angles),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
  });
  const a = clStoreCommand(cmd(first), -1);
  const b = clStoreCommand(cmd([0, 0, 0]), -1);
  const c = clStoreCommand(cmd([-20, 200, 0]), -1);

  // the command the server has answered is left as it was
  clAcknowledgeCommand(a);
  clRotateMoves([0, 90, 0]);
  assertJson(Array.from(clGetFrame(a).cmd.angles), first, "answered: left");
  assertNear(clGetFrame(b).cmd.angles[0], 0, 1e-4, "straight ahead: pitch");
  assertNear(clGetFrame(b).cmd.angles[1], -90, 1e-3, "straight ahead: yaw");
  assertNear(clGetFrame(b).cmd.angles[2], 0, 1e-3, "straight ahead: roll");
  assert(
    Math.abs(clGetFrame(c).cmd.angles[1] - 200) > 1,
    "another command turned too",
  );
  assertJson(
    Array.from(clGetFrame(b).sentAngles),
    [0, 0, 0],
    "what was sent is not touched",
  );

  // the opposite turn gives the angles back
  clRotateMoves([0, -90, 0]);
  assertNear(clGetFrame(b).cmd.angles[1], 0, 1e-3, "undone: yaw");
  assertNear(clGetFrame(c).cmd.angles[0], -20, 1e-2, "undone: pitch");
  assertNear(clGetFrame(c).cmd.angles[1], 200 - 360, 1e-2, "undone: yaw");
  clResetPrediction();
});

// The server's _movevars, read by the client (clMovevarsF)
function stufftextOf(msg) {
  assert(
    msg.cursize > 0 && msg.data[0] === svc_stufftext,
    "expected a stufftext",
  );
  return new TextDecoder().decode(msg.data.subarray(1, msg.cursize - 1));
}

Deno.test("the client takes sv_altnoclip from _movevars, and an older server's leaves it alone", () => {
  init();
  const oldCvar = sv_altnoclip.value;
  const oldMovevar = clientMovevars.altnoclip;
  try {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;

    // signon_test.ts checks the server writes it as argument 13
    sv_altnoclip.value = 1;
    clientMovevars.altnoclip = 0;
    svWriteMovevars(msg);
    const text = stufftextOf(msg);
    const args = text.trim().split(" ");
    cmdExecuteString(text, srcCommand);
    assert(
      clientMovevars.altnoclip === 1,
      `client altnoclip ${clientMovevars.altnoclip}`,
    );

    // a 13-argument _movevars from an older server leaves it alone
    cmdExecuteString(args.slice(0, 13).join(" "), srcCommand);
    assert(clientMovevars.altnoclip === 1, "short _movevars changed altnoclip");

    szClear(msg);
    sv_altnoclip.value = 0;
    svWriteMovevars(msg);
    cmdExecuteString(stufftextOf(msg), srcCommand);
    assert(
      clientMovevars.altnoclip === 0,
      `client altnoclip ${clientMovevars.altnoclip}`,
    );
  } finally {
    sv_altnoclip.value = oldCvar;
    clientMovevars.altnoclip = oldMovevar;
  }
});

Deno.test("the client takes the sv_gameplayfix_* mask and pm_bunnyspeedcap from _movevars arguments 14 and 15, and a _movevars without it clears it", () => {
  init();
  const cvars = [
    [sv_gameplayfix_maxvelocitylength, NQFIX_MAXVELOCITY_LENGTH],
  ];
  const oldCvars = cvars.map(([cvar]) => cvar.value);
  const oldMask = clientMovevars.gameplayfix;
  const oldCap = [pm_bunnyspeedcap.value, clientMovevars.bunnyspeedcap];
  const send = () => {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    const text = stufftextOf(msg);
    cmdExecuteString(text, srcCommand);
    return text.trim().split(" ");
  };
  try {
    cvars.forEach(([cvar]) => cvar.value = 0);
    clientMovevars.gameplayfix = 7;
    clientMovevars.bunnyspeedcap = 3;
    const none = send();
    assert(none.length === 14, "all at default: the original 13 arguments");
    assert(clientMovevars.gameplayfix === 0, "all at default");
    assert(clientMovevars.bunnyspeedcap === 0, "all at default: no cap");

    // a server that sends no mask leaves none
    clientMovevars.gameplayfix = 7;
    clientMovevars.bunnyspeedcap = 3;
    cmdExecuteString(none.join(" ") + "\n", srcCommand);
    assert(
      clientMovevars.gameplayfix === 0,
      "a _movevars without it clears it",
    );
    assert(clientMovevars.bunnyspeedcap === 0, "and the cap");

    for (const [cvar, bit] of cvars) {
      cvar.value = 1;
      const args = send();
      assert(args[14] === String(bit), cvar.name + " sent");
      assert(clientMovevars.gameplayfix === bit, cvar.name + " read");
      cvar.value = 0;
    }

    cvars.forEach(([cvar]) => cvar.value = 0);
    pm_bunnyspeedcap.value = 1.5;
    const args = send();
    assert(args.length === 16, "pm_bunnyspeedcap alone sends both");
    assert(
      args[14] === "0" && args[15] === "1.5",
      args.slice(14).join(),
    );
    assert(clientMovevars.bunnyspeedcap === 1.5, "client read");
    pm_bunnyspeedcap.value = 0;
    send();
    assert(clientMovevars.bunnyspeedcap === 0, "cleared");
  } finally {
    cvars.forEach(([cvar], i) => cvar.value = oldCvars[i]);
    clientMovevars.gameplayfix = oldMask;
    [pm_bunnyspeedcap.value, clientMovevars.bunnyspeedcap] = oldCap;
  }
});

Deno.test("the client takes the water drag to predict from _movevars argument 16, and a _movevars without it clears it", async () => {
  init();
  const { sv_predict_waterdrag } = await import(
    "../../../src/sim/server_cvars.ts"
  );
  const old = [sv_predict_waterdrag.value, clientMovevars.waterdrag];
  const send = () => {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    cmdExecuteString(stufftextOf(msg), srcCommand);
  };
  try {
    sv_predict_waterdrag.value = 1;
    send();
    assert(
      clientMovevars.waterdrag === 0.8,
      "read: " + clientMovevars.waterdrag,
    );
    sv_predict_waterdrag.value = 0;
    send();
    assert(clientMovevars.waterdrag === 0, "cleared");
  } finally {
    [sv_predict_waterdrag.value, clientMovevars.waterdrag] = old;
  }
});

// From prediction_nq_test.ts, whose NetQuake walk differentials stage 5 PR 6
// retired: the server moves walking players by pmove

/** An angle read back the way svReadClientMove does */
function netAngle(f) {
  const buf = {
    maxsize: 4,
    cursize: 0,
    data: new Uint8Array(4),
    allowoverflow: false,
    overflowed: false,
  };
  const old = msgState.netMessage;
  msgState.netMessage = buf;
  try {
    msgWriteAngle16(buf, f);
    msgBeginReading();
    return msgReadAngle16();
  } finally {
    msgState.netMessage = old;
  }
}

/** A still command of msec */
function stillCmd(msec) {
  return {
    msec,
    angles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
  };
}

Deno.test("CL_QuantizeAngle matches the MSG_WriteAngle16 / MSG_ReadAngle16 round trip", () => {
  for (let f = -400; f <= 400; f += 0.37) {
    assertNear(clQuantizeAngle(f), netAngle(f), 0, `angle ${f}`);
  }
});

Deno.test("a split runs a 255 ms command as the server does, 4 steps of 63.75 ms, and keeps a fractional msec", () => {
  const oldNumPhysent = clientMove.numphysent;
  try {
    clientMove.numphysent = 0; // open space: no collisions
    const from = new PlayerState();
    const to = new PlayerState();
    from.velocity.set([100, 0, 0]);
    const cmd = stillCmd(255);
    clPredictUsercmd(from, to, cmd, false, false);
    // 4 x 63.75 ms of free fall (QW's whole-msec halves ran 8 x 31 ms,
    // 248 ms): x = 100 * 0.255; vz = -800 * 0.255
    assertNear(to.origin[0], 100 * 0.255, 0.001, "distance covered");
    assertNear(to.velocity[2], -800 * 0.255, 0.001, "gravity applied");
    assertEqual(cmd.msec, 255, "command msec unmodified");

    from.origin.set([0, 0, 1000]);
    clPredictUsercmd(from, to, stillCmd(250.5), false, false);
    assertNear(to.origin[0], 100 * 0.2505, 0.001, "fractional distance");
  } finally {
    clientMove.numphysent = oldNumPhysent;
  }
});

Deno.test("the teleport time and punchangle run down per step, as on the server, also when a command is split", () => {
  const oldNumPhysent = clientMove.numphysent;
  try {
    clientMove.numphysent = 0;
    const from = new PlayerState();
    const to = new PlayerState();
    from.origin.set([0, 0, 1000]);
    from.teleporttime = 0.5;
    from.punchangle.set([-4, 0, 0]);
    clPredictUsercmd(from, to, stillCmd(250), false, false); // 3 of 83 ms
    assertNear(to.teleporttime, 0.25, 0.001, "teleporttime after 250 ms");
    // DropPunchAngle: 10 degrees a second
    assertNear(to.punchangle[0], -1.5, 0.001, "punch pitch after 250 ms");
    assertEqual(to.punchangle[1], 0, "punch yaw");
  } finally {
    clientMove.numphysent = oldNumPhysent;
  }
});

// Portal crossings (portal-gun.md stage 3): a pair as the server sends it, an
// oriented sprite each with the same skin, in portalWorld's floor and wall

// 10 degrees off straight down, so its yaw is the view's own (cl_maxpitch);
// through the pair, 10 up out of the wall
const LOOK_DOWN = [80, 180, 0];
const LOOK_OUT = [-10, 0, 0];

/** Runs fn( pak ) in portalWorld with the pair in the packet, falling into it */
function withPortals(fn) {
  init();
  withClient(() => {
    const oldWorld = cl.worldmodel;
    const viewangles = Float32Array.from(cl.viewangles);
    try {
      cl.worldmodel = portalWorld();
      cl.modelPrecache[1] = {
        name: "progs/portal.spr",
        type: mod_sprite,
        cache: { data: { type: SPR_ORIENTED, maxwidth: 128 } },
      };
      clSetValidSequence(1);
      const pak = clGetEntityFrame(1).packetEntities;
      pak.numEntities = 2;
      const place = [[[-256, 0, 0], [-90, 0, 0]], [[192, 0, 64], [0, 0, 0]]];
      for (let i = 0; i < 2; i++) {
        const s = new EntityState();
        s.number = 10 + i;
        s.modelindex = 1;
        s.skin = 7;
        s.origin.set(place[i][0]);
        s.angles.set(place[i][1]);
        pak.store(i, s);
      }
      cl.stats[0] = 100; // STAT_HEALTH
      cl.viewangles.set(LOOK_DOWN);
      clSetServerState(
        new Float32Array([-256, 0, 80]),
        new Float32Array([0, 0, -300]),
        false,
      );
      fn(pak);
    } finally {
      cl.worldmodel = oldWorld;
      cl.viewangles.set(viewangles);
    }
  });
}

let fallTime = 0;

/** Stores a 20 ms command looking as the view does, and predicts */
function fallCommand() {
  const cmd = idleCmd();
  cmd.msec = 20;
  cmd.angles.set(cl.viewangles);
  // sent long before now: every command is predicted
  const sequence = clStoreCommand(cmd, -1000 + 0.02 * fallTime++);
  clPredictMove();
  return sequence;
}

/** Predicts until a command crosses; its sequence */
function fallThrough() {
  for (let n = 0; n < 40; n++) {
    const sequence = fallCommand();
    if (clGetFrame(sequence).playerstate.crossed) return sequence;
  }
  throw new Error(`never crossed: ${Array.from(clSimorg)}`);
}

/** angles a and b look the same way, the turn between them aside */
function assertLooks(a, b, message) {
  for (let i = 0; i < 2; i++) {
    const d = ((a[i] - b[i]) % 360 + 540) % 360 - 180;
    assertNear(d, 0, 0.05, `${message}: ${Array.from(a)} for ${b}`);
  }
}

function crossingTurn() {
  const q = new Float64Array(4);
  // the pair's half turn: down, its top to -x, comes out along +x, top up
  viewTurn(new Float32Array([90, 180, 0]), new Float32Array([0, 0, 0]), q);
  return q;
}

Deno.test("a predicted crossing turns the view once, and the server's turn for it does not again", () => {
  withPortals(() => {
    const crossed = fallThrough();
    assertLooks(cl.viewangles, LOOK_OUT, "turned out of the wall");
    // replays of the crossing don't turn it again
    for (let n = 0; n < 3; n++) fallCommand();
    assertLooks(cl.viewangles, LOOK_OUT, "turned once");
    const made = fallCommand();
    assertEqual(clGetFrame(made).predicted, 1, "a move knows it predicted it");
    assertEqual(
      clGetFrame(crossed).predicted,
      0,
      "the crossing's own does not",
    );

    // the server's answer to the crossing, and its turn
    const at = clGetFrame(crossed).playerstate;
    clAcknowledgeCommand(crossed);
    clSetServerState(at.origin, at.velocity, false);
    clTeleportNote(1, 1, [TURN_PORTAL], [crossed], crossingTurn(), () => {
      throw new Error("no set");
    });
    clPredictMove();
    assertLooks(cl.viewangles, LOOK_OUT, "not turned again");
    // the moves made after it are run as sent, as the server runs them
    const frame = clGetFrame(made);
    assertJson([...frame.cmd.angles], [...frame.sentAngles], "not turned");
    assertEqual(
      clGetFrame(fallCommand()).predicted,
      0,
      "none left to stand for",
    );
  });
});

Deno.test("a crossing the prediction missed turns the view when the server's turn comes", () => {
  withPortals((pak) => {
    pak.numEntities = 0; // not in the packet yet
    for (let n = 0; n < 5; n++) fallCommand();
    assertLooks(cl.viewangles, LOOK_DOWN, "nothing crossed");
    clTeleportNote(
      1,
      1,
      [TURN_PORTAL],
      [clGetOutgoingSequence() - 2],
      crossingTurn(),
      null,
    );
    assertLooks(cl.viewangles, LOOK_OUT, "turned by the server's crossing");
    // the unanswered moves are turned with it
    const frame = clGetFrame(clGetOutgoingSequence() - 1);
    assertLooks(frame.cmd.angles, LOOK_OUT, "moves turned");
  });
});

Deno.test("a predicted crossing the server never made is turned back", () => {
  withPortals((pak) => {
    fallThrough();
    assertLooks(cl.viewangles, LOOK_OUT, "turned");
    // the portal closed first, so the server will not cross: nor does the
    // replay any more
    pak.numEntities = 0;
    clPredictMove();
    assertLooks(cl.viewangles, LOOK_DOWN, "turned back");
    assertEqual(
      clGetFrame(fallCommand()).predicted,
      0,
      "none left to stand for",
    );
  });
});

Deno.test("a crossing the server makes a move later than predicted turns the view once", () => {
  withPortals(() => {
    const crossed = fallThrough();
    for (let n = 0; n < 3; n++) fallCommand();
    // the server ran the crossing's move and is not through yet (where the
    // client was a move before): it crosses in the move after
    const before = clGetFrame(crossed - 1).playerstate;
    clAcknowledgeCommand(crossed);
    clSetServerState(before.origin, before.velocity, false);
    const next = fallCommand();
    assertLooks(cl.viewangles, LOOK_OUT, "turned once");
    assertEqual(clGetFrame(next).predicted, 1, "one crossing waiting");
    // the server's turn for it, a move later, with that move's ack
    const through = clGetFrame(crossed + 1).playerstate;
    assert(through.crossed, "the replay crossed a move later");
    clTeleportNote(1, 1, [TURN_PORTAL], [crossed + 1], crossingTurn(), null);
    clAcknowledgeCommand(crossed + 1);
    clSetServerState(through.origin, through.velocity, false);
    fallCommand();
    assertLooks(cl.viewangles, LOOK_OUT, "not turned again");
    assertEqual(clGetFrame(fallCommand()).predicted, 0, "none waiting");
  });
});

Deno.test("a crossing a correction moves to a later move turns the view once", () => {
  withPortals(() => {
    const crossed = fallThrough();
    for (let n = 0; n < 2; n++) fallCommand();
    // the server's player was higher: the replay crosses a few moves later
    const before = clGetFrame(crossed - 1).playerstate;
    const higher = Float32Array.from(before.origin);
    higher[2] += 30;
    clAcknowledgeCommand(crossed - 1);
    clSetServerState(higher, before.velocity, false);
    let later = -1;
    for (let n = 0; n < 10 && later < 0; n++) {
      const s = fallCommand();
      for (let t = crossed; t <= s; t++) {
        if (clGetFrame(t).playerstate.crossed) later = t;
      }
    }
    assert(later > crossed, `crossed later: ${later} after ${crossed}`);
    assertLooks(cl.viewangles, LOOK_OUT, "turned once");
    // the server's turn for it is that crossing
    clTeleportNote(1, 1, [TURN_PORTAL], [later], crossingTurn(), null);
    assertLooks(cl.viewangles, LOOK_OUT, "not turned again");
    assertEqual(clGetFrame(fallCommand()).predicted, 0, "none waiting");
  });
});

Deno.test("a crossing the server turns otherwise than the prediction takes the server's turn", () => {
  withPortals(() => {
    const crossed = fallThrough();
    // the exit moved: the server's turn is 20 degrees more about up
    const server = new Float64Array(4);
    const yaw = new Float64Array(4);
    viewTurn(new Float32Array(3), new Float32Array([0, 20, 0]), yaw);
    quatThen(crossingTurn(), yaw, server);
    clTeleportNote(1, 1, [TURN_PORTAL], [crossed], server, null);
    const expect = Float32Array.from(LOOK_DOWN);
    turnView(expect, server);
    assertLooks(cl.viewangles, expect, "the server's turn");
  });
});

Deno.test("turns lost to a long gap leave the crossings after them waiting", () => {
  withPortals(() => {
    // the newest of ten turns is the crossing predicted: still turned once
    const crossed = fallThrough();
    const at = clGetFrame(crossed).playerstate;
    clTeleportNote(10, 1, [TURN_PORTAL], [crossed], crossingTurn(), null);
    clAcknowledgeCommand(crossed);
    clSetServerState(at.origin, at.velocity, false);
    assertLooks(cl.viewangles, LOOK_OUT, "matched");
    fallCommand();
    assertLooks(cl.viewangles, LOOK_OUT, "turned once");
  });
  withPortals(() => {
    // the newest is an older crossing, missed: the predicted one waits on
    const crossed = fallThrough();
    for (let n = 0; n < 2; n++) fallCommand();
    clTeleportNote(10, 1, [TURN_PORTAL], [crossed - 30], [0, 0, 0, 1], null);
    assertEqual(clGetFrame(fallCommand()).predicted, 1, "still waiting");
    assertLooks(cl.viewangles, LOOK_OUT, "turned once");
  });
  withPortals(() => {
    // the newest is a later crossing, missed: the predicted one's turn was
    // lost, so it is forgotten, keeping its turn, and the moves that
    // counted it skip a lost turn, as the server does, not the new one
    const crossed = fallThrough();
    for (let n = 0; n < 6; n++) fallCommand();
    const later = clGetFrame(crossed + 5).playerstate;
    clTeleportNote(10, 1, [TURN_PORTAL], [crossed + 5], crossingTurn(), null);
    const want = new Float64Array(clGetFrame(crossed + 6).sentAngles);
    turnView(want, crossingTurn());
    assertLooks(clGetFrame(crossed + 6).cmd.angles, want, "a move turned");
    clAcknowledgeCommand(crossed + 5);
    clSetServerState(later.origin, later.velocity, false);
    assertEqual(clGetFrame(fallCommand()).predicted, 0, "none waiting");
    assertLooks(cl.viewangles, want, "kept its turn, and took the new one");
  });
  withPortals(() => {
    // the same with a set turn among those got: the moves still skip a
    // lost turn, not the new crossing's
    const crossed = fallThrough();
    for (let n = 0; n < 6; n++) fallCommand();
    clTeleportNote(
      10,
      2,
      [TURN_SET, TURN_PORTAL],
      [0, crossed + 5],
      [0, 0, 0, 0, ...crossingTurn()],
      null,
    );
    const want = new Float64Array(clGetFrame(crossed + 6).sentAngles);
    turnView(want, crossingTurn());
    assertLooks(clGetFrame(crossed + 6).cmd.angles, want, "a move turned");
  });
  withPortals(() => {
    // a set before the server's turn for the crossing predicted, a move
    // late: that one was not lost, so no move skips a lost turn for it
    const crossed = fallThrough();
    for (let n = 0; n < 4; n++) fallCommand();
    clTeleportNote(
      10,
      2,
      [TURN_SET, TURN_PORTAL],
      [0, crossed + 1],
      [0, 0, 0, 0, ...crossingTurn()],
      null,
    );
    const frame = clGetFrame(crossed + 3);
    assertLooks(frame.cmd.angles, frame.sentAngles, "not turned");
  });
});

Deno.test("a broken crossing from the server turns neither the view nor the moves", () => {
  withPortals((pak) => {
    pak.numEntities = 0;
    for (let n = 0; n < 3; n++) fallCommand();
    clTeleportNote(
      1,
      1,
      [TURN_PORTAL],
      [clGetOutgoingSequence() - 1],
      [0, 0, 0.3, 0.3],
      null,
    );
    assertLooks(cl.viewangles, LOOK_DOWN, "the view");
    const frame = clGetFrame(clGetOutgoingSequence() - 2);
    assertJson([...frame.cmd.angles], [...frame.sentAngles], "the moves");
  });
});

Deno.test("a set turn forgets the crossings waiting, and comes in order with a crossing", () => {
  withPortals(() => {
    const crossed = fallThrough();
    const identity = [0, 0, 0, 1];
    // a teleporter right after the crossing, which the server never made
    const set = () => cl.viewangles.set([0, 45, 0]);
    clTeleportNote(1, 1, [TURN_SET], [0], identity, set);
    assertLooks(cl.viewangles, [0, 45, 0], "set");
    // the server's player through (past the portal, so the replay crosses
    // no more), and no turn for the crossing
    const at = clGetFrame(crossed).playerstate;
    clAcknowledgeCommand(crossed);
    clSetServerState(at.origin, at.velocity, false);
    for (let n = 0; n < 3; n++) {
      assertEqual(clGetFrame(fallCommand()).predicted, 0, "none waiting");
    }
    clAcknowledgeCommand(crossed + 3);
    clPredictMove();
    assertLooks(cl.viewangles, [0, 45, 0], "not turned back");

    // a set and then a crossing the prediction missed, in one message: the
    // view is set, then turned
    const look = () => cl.viewangles.set(LOOK_DOWN);
    clTeleportNote(
      3,
      2,
      [TURN_SET, TURN_PORTAL],
      [0, clGetOutgoingSequence() - 1],
      [...identity, ...crossingTurn()],
      look,
    );
    assertLooks(cl.viewangles, LOOK_OUT, "set, then turned");
  });
});

Deno.test("a crossing in a long command's first step turns the steps after it", () => {
  withPortals((pak) => {
    // one 200 ms command against two of 100 ms, the second turned
    clPredictMove(); // the world's physents
    const physents = clientMove.numphysent;
    clAddPortals(clientMove, pak);
    const start = new PlayerState();
    start.origin.set([-256, 0, 40]);
    start.velocity.set([0, 0, -500]);
    const long = idleCmd();
    long.msec = 200;
    long.forwardmove = 200;
    long.angles.set(LOOK_DOWN);
    const once = new PlayerState();
    clPredictUsercmd(start, once, long, false, false);
    assert(once.crossed, "crossed");

    const half = idleCmd();
    half.msec = 100;
    half.forwardmove = 200;
    half.angles.set(LOOK_DOWN);
    const mid = new PlayerState();
    clPredictUsercmd(start, mid, half, false, false);
    assert(mid.crossed, "crossed in the first half");
    half.angles.set(clientMove.angles);
    const twice = new PlayerState();
    clPredictUsercmd(mid, twice, half, false, false);
    assertJson([...once.origin], [...twice.origin], "origin");
    assertJson([...once.velocity], [...twice.velocity], "velocity");
    assert(!twice.crossed, "once");
    assertJson([...once.crossTurn], [...mid.crossTurn], "the turn");
    clientMove.numphysent = physents;
  });
});
