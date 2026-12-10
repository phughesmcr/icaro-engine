// cl_pred.ts: client prediction, ping and msec timing.
import {
  assert,
  assertEqual,
  assertJson,
  assertNear,
} from "../../support/assert.js";
import {
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/core/model/bspfile.ts";
import {
  ca_connected,
  cl,
  cl_entities,
  cls,
  SIGNONS,
} from "../../../src/core/client/client.ts";
import {
  movevars,
  PlayerMove,
  PM_NQ_Move,
  PM_PointContents,
  PM_TestPlayerPosition,
  pmove,
} from "../../../src/core/client/pmove.ts";
import {
  PF_FLY,
  PF_NOCLIP,
  PS_BOX,
  PS_BSP,
  PS_NOLERP,
} from "../../../src/games/shared/protocol.ts";
import {
  CL_AcknowledgeCommand,
  CL_AcknowledgeMove,
  CL_AcknowledgeTransportSequence,
  CL_CalcPing,
  CL_GetDisplayPing,
  CL_GetEntityFrame,
  CL_GetFrame,
  CL_GetIncomingSequence,
  CL_GetOutgoingSequence,
  CL_GetPredictedPlayer,
  CL_InitPrediction,
  cl_movemsec,
  CL_NetStats,
  cl_nopred,
  cl_playermoves,
  cl_prederrors,
  cl_predict_players,
  CL_PredictMove,
  CL_PredictUsercmd,
  CL_ResetPrediction,
  CL_SetChokeCount,
  CL_SetMoveMsec,
  CL_SetPlayerInfo,
  CL_SetServerSequence,
  CL_SetServerState,
  CL_SetUpPlayerPrediction,
  CL_SetValidSequence,
  cl_simorg,
  cl_simsmooth,
  CL_StoreCommand,
  cl_viewcorrections,
  player_state_t,
} from "../../../src/core/client/cl_pred.ts";
import { read as readNetplay } from "../../../src/app/dev/netplay.ts";
import {
  _Host_FilterTime,
  _Host_NetFrame,
  host_maxfps,
  host_timescale,
} from "../../../src/core/host/host.ts";
import { host_timing } from "../../../src/core/host/host_state.ts";
import { keyState } from "../../../src/core/keys/key_state.ts";
import {
  key_console,
  key_game,
} from "../../../src/platform/ports/input_port.ts";
import {
  Cmd_ExecuteString,
  src_command,
} from "../../../src/core/console/cmd.ts";
import { Con_SetPrintFunctions } from "../../../src/core/common/common.ts";
import { sprintf } from "../../../src/core/console/console.ts";
import { NET_DiagIncoming } from "../../../src/core/net/net_diag.ts";
import { CL_SendCmd } from "../../../src/core/client/cl_main.ts";
import { CL_SendMove } from "../../../src/core/client/cl_input.ts";
import {
  CL_LerpAddSnapshot,
  CL_LerpReset,
  CL_LerpTime,
  CL_LerpUpdate,
} from "../../../src/core/client/cl_lerp.ts";
import { TC_BindClientHost } from "../../support/client_host_bind.js";

// CL_PredictMove / CL_SetUpPlayerPrediction state handling (PRED-1, -4, -5)
// Floor with its top at z = 0 (hull 1: origin z >= 24)
function floorHull(z) {
  return {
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
  };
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
  const oldPrecache = cl.model_precache.slice();
  const oldTime = cl.time;
  const oldView = cl.viewentity;
  const oldHealth = cl.stats[0];
  try {
    CL_ResetPrediction();
    cl.worldmodel = worldmodel;
    cl.viewentity = 1;
    fn();
  } finally {
    CL_ResetPrediction();
    cl.worldmodel = oldWorld;
    for (let i = 0; i < oldPrecache.length; i++) {
      cl.model_precache[i] = oldPrecache[i];
    }
    cl.time = oldTime;
    cl.viewentity = oldView;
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
    CL_InitPrediction();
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
  CL_SetPlayerInfo(1, origin, [0, 0, 0], 0, 0, 0, 0, 0, 0, cmd, 1, 0);
}

Deno.test("other players are drawn between the last two snapshots by default", () => {
  assertEqual(cl_predict_players.string, "0", "default");
  withClient(() => {
    const oldMtime = cl.mtime.slice();
    const draw = (frac) => {
      CL_SetUpPlayerPrediction(true, frac);
      return CL_GetPredictedPlayer(1);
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
        CL_GetPredictedPlayer(1).state_origin[0],
        20,
        "state_origin stays the server's",
      );

      // demo playback passes dopred false
      CL_SetUpPlayerPrediction(false, 0.25);
      assertEqual(CL_GetPredictedPlayer(1).origin[0], 20, "not in demos");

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
    const oldRealtime = host_timing.realtime;
    try {
      host_timing.realtime = 9.9;
      const sequence = forwardCommand(9.9);
      host_timing.realtime = 10; // 100 ms round trip
      CL_AcknowledgeCommand(sequence);
      CL_SetPlayerInfo(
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
        CL_GetPredictedPlayer(1).msgtime,
        9.87,
        1e-9,
        "send time less msec",
      );
      withPredictPlayers(1, () => {
        CL_SetUpPlayerPrediction(true);
        // half of the 50 ms since then, less latency, plus QW's 20 ms
        assert(
          CL_GetPredictedPlayer(1).origin[0] > 0,
          "extrapolated at latency",
        );
      });
    } finally {
      host_timing.realtime = oldRealtime;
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
      CL_SetPlayerInfo(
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

      CL_SetUpPlayerPrediction(true);
      const first = CL_GetPredictedPlayer(1).origin.slice();
      CL_SetUpPlayerPrediction(true);
      CL_SetUpPlayerPrediction(true);
      const third = CL_GetPredictedPlayer(1).origin;

      if (first[0] <= 0) {
        throw new Error(`expected forward extrapolation, got x ${first[0]}`);
      }
      for (let i = 0; i < 3; i++) {
        assertNear(third[i], first[i], 0, `repeat call axis ${i}`);
      }

      // dopred = false gives back the server position
      CL_SetUpPlayerPrediction(false);
      assertNear(CL_GetPredictedPlayer(1).origin[0], 0, 0, "unpredicted x");
    })
  );
});

Deno.test("CL_PredictMove leaves cl.time alone and survives a full physents list", () => {
  init();
  withClient(() => {
    // solid brush entities: more than pmove.physents can hold
    const brush = { name: "*1", hulls: [floorHull(-1000), floorHull(-1000)] };
    cl.model_precache[1] = brush;
    CL_SetValidSequence(1);
    const pak = CL_GetEntityFrame(1).packet_entities;
    const count = pmove.physents.length + 10;
    pak.num_entities = count;
    for (let i = 0; i < count; i++) {
      const s = pak.state(i);
      s.number = i + 2;
      s.modelindex = 1;
      s.solid = PS_BSP;
      s.origin.fill(0);
    }

    // other players, so CL_SetSolidPlayers runs with the list full
    for (let p = 1; p < 6; p++) {
      CL_SetPlayerInfo(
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
    CL_SetServerState(new Float32Array([0, 0, 24]), new Float32Array(3), true);
    // sequence 0 is the acknowledged frame; sequence 1 gets predicted
    const cmd = idleCmd();
    cmd.msec = 13;
    cmd.forwardmove = 200;
    CL_StoreCommand(cmd, -1);
    CL_StoreCommand(cmd, -0.5);

    cl.time = 1234.5;
    CL_PredictMove();

    if (cl.time !== 1234.5) {
      throw new Error(`cl.time changed to ${cl.time}`);
    }
    if (pmove.numphysent > pmove.physents.length) {
      throw new Error(`numphysent ${pmove.numphysent} past the array`);
    }
    if (cl_simorg[0] <= 0) {
      throw new Error(
        `expected the player to move forward, got ${cl_simorg[0]}`,
      );
    }
  });
});

Deno.test("CL_ResetPrediction clears carried player state", () => {
  init();
  withClient(() => {
    const ps = CL_GetFrame(0).playerstate;
    ps.oldbuttons = 2;
    ps.onground = true;
    ps.waterjumptime = 1;
    ps.waterlevel = 3;
    CL_SetPlayerInfo(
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

    CL_ResetPrediction();

    if (
      ps.oldbuttons !== 0 || ps.onground !== false || ps.waterjumptime !== 0 ||
      ps.waterlevel !== -1
    ) {
      throw new Error("frame player state survived the reset");
    }

    // server_sequence is 0 again; the old player must not match it
    CL_SetUpPlayerPrediction(false);
    if (CL_GetPredictedPlayer(1) !== null) {
      throw new Error("predicted player survived the reset");
    }
  });
});

Deno.test("CL_SetSolidEntities uses the PE_SOLID info, brush entities first", () => {
  init();
  withClient(() => {
    // an inline submodel: hull 1 has a non-zero headnode
    const doorHull = floorHull(-1000);
    doorHull.clipnodes.unshift(doorHull.clipnodes[0]);
    doorHull.firstclipnode = doorHull.lastclipnode = 1;
    const door = { name: "*1", hulls: [floorHull(-1000), doorHull] };
    const monster = { name: "progs/ogre.mdl" }; // alias model: no hulls
    cl.model_precache[1] = monster;
    cl.model_precache[2] = door;
    CL_SetValidSequence(1);
    const pak = CL_GetEntityFrame(1).packet_entities;

    // a corpse, then more live monsters than physents, then a door last
    const monsters = pmove.physents.length + 5;
    pak.num_entities = 0;
    const add = (number, modelindex, solid) => {
      const s = pak.state(pak.num_entities++);
      s.number = number;
      s.modelindex = modelindex;
      s.solid = solid;
      s.origin.fill(0);
      s.origin[0] = number * 100;
      s.mins.fill(-32);
      s.mins[2] = -24;
      s.maxs.fill(32);
      s.maxs[2] = 64;
      return s;
    };

    add(10, 1, PS_NOLERP); // corpse: model, but not solid
    for (let i = 0; i < monsters; i++) {
      add(11 + i, 1, PS_BOX | PS_NOLERP);
    }
    add(11 + monsters, 2, PS_BSP);

    cl.stats[0] = 100; // STAT_HEALTH
    CL_SetServerState(new Float32Array([0, 0, 24]), new Float32Array(3), true);
    const cmd = idleCmd();
    cmd.msec = 13;
    CL_StoreCommand(cmd, -1);
    CL_StoreCommand(cmd, -0.5);
    CL_PredictMove();

    const ents = pmove.physents.slice(1, pmove.numphysent);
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
    if (pmove.numphysent !== pmove.physents.length) {
      throw new Error(`expected a full physents list, got ${pmove.numphysent}`);
    }
  });
});

Deno.test("the view player's PF_FLY / PF_NOCLIP select the predicted movetype", () => {
  init();
  const predictFrom = (origin, flags, move) => {
    CL_ResetPrediction();
    cl.worldmodel = worldmodel;
    cl.stats[0] = 100; // STAT_HEALTH
    // the view player is player 0 (cl.viewentity 1)
    CL_SetPlayerInfo(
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
      CL_StoreCommand(cmd, -1 + i * 0.05);
    }
    CL_PredictMove();
    return cl_simorg.slice();
  };

  withClient(() => {
    const fly = predictFrom([0, 0, 500], PF_FLY, [0, 0, 200]);
    if (fly[2] <= 500) {
      throw new Error(`flying player should rise, z ${fly[2]}`);
    }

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

// HUD ping measured on the client (CL_CalcPing / CL_GetDisplayPing), the
// QW way: senttime of a command to the arrival of the transport ack for it.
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

Deno.test("CL_CalcPing: averages senttime to transport ack, QW SV_CalcPing style", () => {
  CL_ResetPrediction();
  try {
    const cmd = idleCmdClPing();
    // realtime is the ack's arrival time
    CL_StoreCommand(cmd, host_timing.realtime - 0.050, 10); // sequence 0
    CL_StoreCommand(cmd, host_timing.realtime - 0.040, 11); // sequence 1
    CL_StoreCommand(cmd, host_timing.realtime - 0.030, 12); // sequence 2
    assertEqual(CL_CalcPing(), -1, "no ack yet");

    // The ack names packet 11: command 1 is the newest it covers
    CL_AcknowledgeTransportSequence(11);
    assertEqual(
      CL_GetFrame(0).receivedtime,
      -1,
      "command 0 was superseded, never stamped",
    );
    assertEqual(
      CL_GetFrame(1).receivedtime,
      host_timing.realtime,
      "command 1 stamped",
    );
    assertEqual(CL_CalcPing(), 40, "one sample");

    // A later datagram acking the same packet doesn't restamp it
    CL_GetFrame(1).receivedtime = host_timing.realtime - 0.001;
    CL_AcknowledgeTransportSequence(11);
    assertEqual(
      CL_GetFrame(1).receivedtime,
      host_timing.realtime - 0.001,
      "not restamped",
    );
    CL_GetFrame(1).receivedtime = host_timing.realtime;

    CL_AcknowledgeTransportSequence(12);
    assertEqual(CL_CalcPing(), 35, "average of 40 and 30 ms");
  } finally {
    CL_ResetPrediction();
  }
});

Deno.test("CL_CalcPing: QW odd-latency samples are ignored", () => {
  CL_ResetPrediction();
  try {
    const cmd = idleCmdClPing();
    CL_StoreCommand(cmd, host_timing.realtime - 2, 0); // sequence 0 counts as acknowledged
    CL_StoreCommand(cmd, host_timing.realtime - 1.5, 1);
    CL_AcknowledgeTransportSequence(1);
    assertEqual(CL_GetFrame(1).receivedtime, host_timing.realtime, "stamped");
    assertEqual(CL_CalcPing(), -1, "over 1 s is dropped");

    CL_StoreCommand(cmd, host_timing.realtime - 0.020, 2);
    CL_AcknowledgeTransportSequence(2);
    assertEqual(CL_CalcPing(), 20, "only the sane sample");
  } finally {
    CL_ResetPrediction();
  }
});

// Without a transport ack, cl_parse.ts acks the command CL_FindAcknowledgedSequence
// guesses from cls_latency, which would make a circular sample
Deno.test("CL_CalcPing: the guessed-ack fallback gives no sample", () => {
  CL_ResetPrediction();
  try {
    const cmd = idleCmdClPing();
    CL_StoreCommand(cmd, host_timing.realtime - 0.2, -1);
    CL_StoreCommand(cmd, host_timing.realtime - 0.1, -1);
    CL_AcknowledgeCommand(1);
    assertEqual(CL_GetFrame(1).sequence, 1, "command 1 stored");

    assertEqual(CL_CalcPing(), -1, "CL_CalcPing");
    assertEqual(CL_GetDisplayPing(100), -1, "CL_GetDisplayPing");
  } finally {
    CL_ResetPrediction();
  }
});

Deno.test("CL_ResetPrediction clears the measurement and the HUD value", () => {
  CL_ResetPrediction();
  try {
    // sequence 0 counts as acknowledged from the start
    CL_StoreCommand(idleCmdClPing(), host_timing.realtime - 0.025, 0);
    CL_StoreCommand(idleCmdClPing(), host_timing.realtime - 0.025, 1);
    CL_AcknowledgeTransportSequence(1);
    assertEqual(CL_GetDisplayPing(10), 25, "measured");

    CL_ResetPrediction();
    assertEqual(CL_CalcPing(), -1, "CL_CalcPing after reset");
    assertEqual(
      CL_GetDisplayPing(10.5),
      -1,
      "display after reset, inside the old 2 s window",
    );
  } finally {
    CL_ResetPrediction();
  }
});

// The reported case: a dedicated server at sys_ticrate 0.05 acks the newest
// command that arrived before each tick; the client sends at 72 Hz and reads
// replies once per 60 Hz frame, over a 30 ms link with +-4 ms of jitter.
// The old NQ sample (sv.time minus the echoed svc_time) is 0 or 50 ms here,
// so the readout jumped between ~0 and ~45.
Deno.test("CL_GetDisplayPing: steady on a 30 ms link with a 20 Hz server", () => {
  CL_ResetPrediction();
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

    // Packets sent, one command each, as [ transport sequence, arrival at
    // the server ]
    const sent = [];
    let nextSend = 0;
    let nextTick = 0.0123; // server tick phase is arbitrary
    const replies = []; // [ transport ack, arrival at the client ]
    let ackedNetSeq = -1;
    const shown = [];

    for (let now = 0; now < 20; now += readInterval) {
      // client reads replies that have arrived (once per frame)
      while (replies.length > 0 && replies[0][1] <= now) {
        CL_AcknowledgeTransportSequence(replies.shift()[0], now);
      }

      if (now > 4) {
        shown.push(CL_GetDisplayPing(now));
      }

      // client sends its moves for this frame
      while (nextSend <= now) {
        const netseq = sent.length;
        CL_StoreCommand(cmd, nextSend, netseq);
        sent.push([netseq, nextSend + rtt / 2 + jitter()]);
        nextSend += sendInterval;
      }

      // server ticks: ack the newest packet that has arrived
      while (nextTick <= now) {
        for (const [netseq, arrival] of sent) {
          if (arrival <= nextTick && netseq > ackedNetSeq) {
            ackedNetSeq = netseq;
          }
        }
        replies.push([ackedNetSeq, nextTick + rtt / 2 + jitter()]);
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
    CL_ResetPrediction();
  }
});

// CL_SendMove stores the tick's full length for prediction, past QW's
// 255 ms byte, so prediction runs the same time host_timescale gives the
// server after a hitch.
function setCvar(v, value) {
  v.string = String(value);
  v.value = value;
}

// Runs one network frame of dt real seconds and returns the stored msec
function sendFrame(dt) {
  _Host_FilterTime(dt);
  cl.movemessages = 0; // CL_SendMove drops the first two: nothing is sent
  const before = CL_GetOutgoingSequence();
  _Host_NetFrame();
  if (CL_GetOutgoingSequence() === before) {
    throw new Error("no command stored");
  }
  return CL_GetFrame(CL_GetOutgoingSequence() - 1).cmd.msec;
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
  const unbind = TC_BindClientHost({ sendCmd: CL_SendCmd });
  try {
    cls.state = ca_connected;
    cls.signon = SIGNONS;
    setCvar(host_maxfps, 0);
    _Host_FilterTime(1);
    fn();
  } finally {
    cls.state = old.state;
    cls.signon = old.signon;
    cl.movemessages = old.moves;
    cl.cmd = old.cmd;
    setCvar(host_maxfps, Number(old.maxfps));
    setCvar(host_timescale, Number(old.timescale));
    _Host_FilterTime(1);
    unbind();
  }
}

Deno.test("a timescaled hitch is predicted for its whole length, past 255 ms", () => {
  withConnected(() => {
    setCvar(host_timescale, 4);
    const msec = sendFrame(0.25); // Ironwail adds at most 0.2 real seconds
    if (host_timing.host_netframetime <= 0.5) {
      throw new Error(
        `tick ${host_timing.host_netframetime}: expected a long scaled tick`,
      );
    }
    // as the float the server reads (revision 5)
    assertNear(
      msec,
      Math.fround(host_timing.host_netframetime * 1000),
      0,
      "prediction runs the tick the server runs",
    );
  });
});

Deno.test("the predicted command holds the move shorts the server reads", () => {
  withConnected(() => {
    cl.movemessages = 0; // CL_SendMove drops the first two: nothing is sent
    CL_SendMove({ forwardmove: 200.7, sidemove: -100.6, upmove: 40000.5 });
    const cmd = CL_GetFrame(CL_GetOutgoingSequence() - 1).cmd;
    // MSG_WriteShort truncates toward zero and keeps 16 bits
    assertJson(
      [cmd.forwardmove, cmd.sidemove, cmd.upmove],
      [200, -100, 40000 - 65536],
      "moves",
    );
  });
});

Deno.test("a command keeps the time its frame drew the others at, or -1", () => {
  withConnected(() => {
    const realtime = host_timing.realtime;
    try {
      CL_LerpReset();
      cl.movemessages = 0;
      CL_SendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      const none = CL_GetFrame(CL_GetOutgoingSequence() - 1).viewtime;
      assertEqual(none, -1, "not drawn at a render time");

      for (let n = 1; n <= 8; n++) {
        host_timing.realtime = n / 60;
        CL_LerpAddSnapshot(n, 10 + n / 60);
      }
      assertEqual(CL_LerpUpdate(true), true, "drawn at a render time");
      const drawn = CL_LerpTime();
      assert(drawn > 10 && drawn < 10 + 8 / 60, "render time " + drawn);
      cl.movemessages = 0;
      CL_SendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      const frame = CL_GetFrame(CL_GetOutgoingSequence() - 1);
      assertEqual(frame.viewtime, drawn, "the frame's render time");
    } finally {
      host_timing.realtime = realtime;
      CL_LerpReset();
    }
  });
});

Deno.test("unscaled ticks still cap at 100 ms", () => {
  withConnected(() => {
    assertNear(sendFrame(0.25), 100, 1e-6, "msec");
  });
});

// Netcode metrics (Phase 9 step 9.3)

/** A svc_playerinfo, as CL_ParsePlayerInfo hands it over */
function playerInfo(playernum, origin) {
  const zero = [0, 0, 0];
  CL_SetPlayerInfo(playernum, origin, zero, 0, 0, 0, 0, 0, 0, null, 1, 0);
}

/**
 * One server datagram acknowledging a command, in cl_parse.ts's order:
 * clientdata (the ack, then CL_SetServerState with the previous origin), then
 * the view player's playerinfo.
 */
function serverAck(sequence, previous, origin) {
  CL_AcknowledgeCommand(sequence);
  CL_SetServerState(previous, [0, 0, 0], true);
  playerInfo(0, origin);
}

function forwardCommand(senttime) {
  const cmd = idleCmd();
  cmd.msec = 14;
  cmd.forwardmove = 200;
  return CL_StoreCommand(cmd, senttime);
}

Deno.test("an acknowledged move records predicted against server origin", () => {
  withClient(() => {
    const oldRealtime = host_timing.realtime;
    try {
      host_timing.realtime = 100;
      cl.stats[0] = 100; // STAT_HEALTH: the dead aren't predicted
      const since = readNetplay().next;
      const start = [0, 0, 24];
      CL_SetServerState(start, [0, 0, 0], true);
      for (let i = 0; i < 3; i++) {
        forwardCommand(99 + i * 0.01);
      }
      // sequence 0 is the baseline's own slot, so 1 and 2 are predicted
      CL_PredictMove();
      const first = Array.from(CL_GetFrame(1).playerstate.origin);
      assert(first[0] > 0, "the command moved the player");

      serverAck(1, start, first); // an exact replay
      CL_PredictMove();
      const second = Array.from(CL_GetFrame(2).playerstate.origin);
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
      host_timing.realtime = oldRealtime;
    }
  });
});

Deno.test("a move that was never predicted records no error", () => {
  withClient(() => {
    cl.stats[0] = 100;
    const since = readNetplay().next;
    const start = [0, 0, 24];
    CL_SetServerState(start, [0, 0, 0], true);
    forwardCommand(1);
    forwardCommand(1.01);
    serverAck(1, start, [50, 0, 24]); // acknowledged before CL_PredictMove

    // a slot predicted before a reset doesn't count for the new sequence
    forwardCommand(1.02);
    CL_PredictMove();
    assert(CL_GetFrame(2).playerstate.origin[0] > 0, "slot 2 was predicted");
    CL_ResetPrediction();
    CL_SetServerState(start, [0, 0, 0], true);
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
      CL_SetServerSequence(sequence);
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

    CL_ResetPrediction();
    snapshot(1, 100, 0); // a new level's first sight
    assertEqual(readNetplay(since).moves.length, 2);
  });
});

Deno.test("the metric rings keep the newest records in the same buffers", () => {
  withClient(() => {
    const buffers = [cl_prederrors.data, cl_playermoves.data];
    const since = readNetplay().next;
    const count = cl_playermoves.capacity + 5;
    for (let i = 0; i <= count; i++) {
      CL_SetServerSequence(i + 1);
      playerInfo(2, [i, 0, 24]);
    }

    const { moves, dropped, next } = readNetplay(since);
    assertEqual(moves.length, cl_playermoves.capacity);
    assertEqual(dropped.moves, 5);
    assertEqual(moves[0].serverSequence, 7);
    assertEqual(moves.at(-1).serverSequence, count + 1);
    assertEqual(next.moves, since.moves + count);
    assertEqual(readNetplay(next).moves.length, 0);
    assert(cl_prederrors.data === buffers[0], "no new error buffer");
    assert(cl_playermoves.data === buffers[1], "no new move buffer");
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
  fill(cl_prederrors, errors, (data, at, time, value) => {
    // predicted (1, 2, 3), the server's value units away along x
    data.set([0, time, 1, 2, 3, 1 + value, 2, 3], at);
  });
  fill(cl_viewcorrections, corrections, (data, at, time, value) => {
    data.set([time, value, 1000], at); // the replay's figure isn't summed
  });
  fill(cl_playermoves, moves, (data, at, time, value) => {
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
    const buffer = CL_NetStats();
    assertJson([...buffer], new Array(12).fill(0));

    // wrapped: the first 5 moves are overwritten
    const capacity = cl_playermoves.capacity;
    const moves = Array.from(
      { length: capacity + 5 },
      (_, i) => [i, i < 5 ? 1e6 : 2],
    );
    fillRings(ramp(20), [[10, 4]], moves);
    const stats = CL_NetStats();
    assert(stats === buffer, "no new buffer");
    assertJson([...stats], [
      ...[20, 10.5, 19, 19],
      ...[1, 4, 4, 0],
      ...[capacity, 2, 2, capacity - 1],
    ]);

    // fewer records than last time: nothing is left over from them
    fillRings(ramp(2), [], []);
    assertJson([...CL_NetStats().slice(0, 4)], [2, 1.5, 2, 1]);
  });
});

/** What the netstats command prints */
function runNetStats() {
  const printed = [];
  Con_SetPrintFunctions(
    (fmt, ...args) =>
      printed.push(args.length === 0 ? fmt : sprintf(fmt, ...args)),
    null,
  );
  try {
    Cmd_ExecuteString("netstats", src_command);
  } finally {
    Con_SetPrintFunctions(null, null);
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
        NET_DiagIncoming(cls.netcon, 2, 8);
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
        CL_SetServerSequence(sequence++);
        playerInfo(2, [x, 0, 24]);
      };
      const moves = () => [...CL_NetStats().slice(8, 10)];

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
// (revisions 3 and 4, before SV_RunCmd), the replay moves once per server
// frame, as WinQuake's SV_RunClients and SV_Physics do

const START = [0, 0, 24];

/**
 * Snapshots frame seconds apart, then the acknowledged state at START. choked
 * is each snapshot's svc_chokecount, or 0 for none. movemsec is whether the
 * server runs each move as it reads it (revision 5).
 */
function withSnapshots(
  frame,
  fn,
  times = [0, 1, 2, 3, 4, 5, 6],
  choked = [],
  movemsec = false,
) {
  withClient(() => {
    const oldRealtime = host_timing.realtime;
    const oldAccum = host_timing.host_netaccum;
    const oldInterval = host_timing.host_netinterval;
    const oldMtime = cl.mtime[0];
    const oldMoveMsec = cl_movemsec;
    try {
      CL_SetMoveMsec(movemsec);
      host_timing.realtime = 100;
      host_timing.host_netinterval = 0;
      cl.stats[0] = 100;
      for (const [i, n] of times.entries()) {
        if (choked[i] > 0) CL_SetChokeCount(choked[i]);
        cl.mtime[0] = 10 + n * frame;
        CL_SetServerState(START, [0, 0, 0], true);
      }
      CL_StoreCommand(idleCmd(), 98); // the baseline's own slot
      fn();
    } finally {
      host_timing.realtime = oldRealtime;
      host_timing.host_netaccum = oldAccum;
      host_timing.host_netinterval = oldInterval;
      cl.mtime[0] = oldMtime;
      CL_SetMoveMsec(oldMoveMsec);
    }
  });
}

function runMove(msec = 1000 / 72, buttons = 0) {
  const cmd = idleCmd();
  cmd.msec = msec;
  cmd.forwardmove = 200;
  cmd.buttons = buttons;
  return CL_StoreCommand(cmd, 99);
}

/** The state after moving forward through moves of these lengths */
function moved(...lengths) {
  let state = new player_state_t();
  state.origin.set(START);
  state.onground = true;
  state.waterlevel = -1;
  for (const msec of lengths) {
    const cmd = idleCmd();
    cmd.msec = msec;
    cmd.forwardmove = 200;
    const to = new player_state_t();
    CL_PredictUsercmd(state, to, cmd, false, false);
    state = to;
  }
  return state;
}

/** One CL_PredictUsercmd of msec, forward from START, and the end origin */
function predictOnce(msec, spectator) {
  const from = new player_state_t();
  from.origin.set(START);
  from.onground = true;
  from.waterlevel = -1;
  const cmd = idleCmd();
  cmd.msec = msec;
  cmd.forwardmove = 200;
  const to = new player_state_t();
  CL_PredictUsercmd(from, to, cmd, spectator, false);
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

function originOf(sequence) {
  return Array.from(CL_GetFrame(sequence).playerstate.origin);
}

Deno.test("three or four moves since the ack are one 50 ms server frame", () => {
  withSnapshots(0.05, () => {
    for (let i = 0; i < 4; i++) {
      runMove();
    }
    CL_PredictMove();
    const frame = Array.from(moved(50).origin);
    assertJson(originOf(3), frame);
    assertJson(originOf(4), frame);
  });
});

Deno.test("against a server that runs each move, each replays for its own length", () => {
  withSnapshots(
    0.05,
    () => {
      for (let i = 0; i < 4; i++) {
        runMove();
      }
      runMove(150);
      CL_PredictMove();
      const t = 1000 / 72;
      assertJson(originOf(1), Array.from(moved(t).origin));
      assertJson(originOf(4), Array.from(moved(t, t, t, t).origin));
      assertJson(originOf(5), Array.from(moved(t, t, t, t, 150).origin));
    },
    undefined,
    [],
    true,
  );
});

Deno.test("later moves run further server frames", () => {
  withSnapshots(0.05, () => {
    for (let i = 0; i < 11; i++) {
      runMove();
    }
    CL_PredictMove();
    assertJson(originOf(7), Array.from(moved(50, 50).origin));
    assertJson(originOf(11), Array.from(moved(50, 50, 50).origin));
  });
});

Deno.test("a move longer than a server frame runs several", () => {
  withSnapshots(0.05, () => {
    runMove(150);
    CL_PredictMove();
    assertJson(originOf(1), Array.from(moved(50, 50, 50).origin));
  });
});

Deno.test("a jump tapped inside a server frame is held for it", () => {
  withSnapshots(0.05, () => {
    runMove();
    runMove(1000 / 72, 2);
    runMove();
    CL_PredictMove();
    assert(
      CL_GetFrame(3).playerstate.velocity[2] > 100,
      "the frame's last move had the button up, but it still jumps",
    );
  });
});

Deno.test("a lost snapshot does not lengthen the server frame", () => {
  withSnapshots(0.05, () => {
    for (let i = 0; i < 3; i++) {
      runMove();
    }
    CL_PredictMove();
    assertJson(originOf(3), Array.from(moved(50).origin));
  }, [0, 1, 3, 4, 5, 7, 8]);
});

Deno.test("choked snapshots do not lengthen the server frame", () => {
  const check = () => {
    for (let i = 0; i < 3; i++) {
      runMove();
    }
    CL_PredictMove();
    assertJson(originOf(3), Array.from(moved(50).origin));
  };
  // every third frame's snapshot sent (a low rate)
  withSnapshots(
    0.05,
    check,
    [0, 3, 6, 9, 12, 15, 18],
    [0, 2, 2, 2, 2, 2, 2],
  );
  // a count is for its own snapshot only
  withSnapshots(0.05, check, [0, 3, 4, 5, 6, 7, 8], [0, 2]);
});

Deno.test("a 72 Hz server is replayed move by move", () => {
  withSnapshots(1 / 72, () => {
    for (let i = 0; i < 3; i++) {
      runMove();
    }
    CL_PredictMove();
    const msec = 1000 / 72;
    assertJson(originOf(3), Array.from(moved(msec, msec, msec).origin));
  });
});

Deno.test("the view moves evenly through server frames", () => {
  withSnapshots(0.05, () => {
    host_timing.host_netinterval = 1 / 72;
    const msec = 1000 / 72;
    let last = 0;
    // each move seen with no and with half a move's time unsent: across
    // three frame ends
    for (let sent = 1; sent <= 12; sent++) {
      runMove();
      for (const unsent of [0, 0.5]) {
        host_timing.host_netaccum = unsent / 72;
        CL_PredictMove();
        const step = cl_simorg[0] - last;
        assert(step > 0, `the view moved on after ${sent + unsent}`);
        // 200 units a second for half a move, and what ending a frame adds
        assert(step < 4, `${step} after ${sent + unsent}`);
        last = cl_simorg[0];
      }
    }
    // three whole frames, then the commands since, half a command ahead
    const ahead = 12 * msec + msec / 2 + msec / 2 - 150;
    const expected = moved(50, 50, 50, ahead).origin[0];
    assert(Math.abs(last - expected) < 1.5, `${last}, not ${expected}`);
  });
});

Deno.test("with every move acknowledged, the view runs into the next frame", () => {
  withSnapshots(0.05, () => {
    host_timing.host_netinterval = 1 / 72;
    runMove();
    CL_AcknowledgeCommand(1);
    CL_SetServerState(START, [0, 0, 0], true);
    // half a move unsent, and half a move ahead of the server's frame
    host_timing.host_netaccum = 0.5 / 72;
    CL_PredictMove();
    assertNear(cl_simorg[0], moved(1000 / 72).origin[0], 1e-3);
  });
});

Deno.test("acknowledged moves set where the server's frames start", () => {
  withSnapshots(0.05, () => {
    for (let i = 0; i < 14; i++) {
      runMove();
    }
    // snapshots 50 ms apart that acknowledge three moves (41.7 ms): the
    // frames run ever later after their last move, up to one move
    for (let n = 1; n <= 2; n++) {
      CL_AcknowledgeCommand(3 * n);
      cl.mtime[0] = 10 + (6 + n) * 0.05;
      CL_SetServerState(START, [0, 0, 0], true);
    }
    CL_PredictMove();
    // phase one move, so a frame reads moves up to 50 + 2 * 13.9 ms on:
    // five of them
    assertJson(originOf(11), Array.from(moved(50).origin));
    assert(originOf(12)[0] > originOf(11)[0], "the sixth is the next frame");
  });
});

Deno.test("a move acknowledgement names the move by its low 16 bits", () => {
  withClient(() => {
    // across the 16-bit wrap: moves 0 to 65539
    for (let i = 0; i < 65540; i++) {
      CL_StoreCommand(idleCmd(), 99);
    }
    CL_AcknowledgeMove(65534, 100);
    assertEqual(CL_GetIncomingSequence(), 65534, "before the wrap");
    CL_AcknowledgeMove(2, 100);
    assertEqual(CL_GetIncomingSequence(), 65538, "past the wrap");
    assertEqual(CL_GetFrame(65538).receivedtime, 100, "stamped");
    // an older one, and one from before a level change, change nothing
    CL_AcknowledgeMove(65535, 101);
    CL_AcknowledgeMove(400, 101);
    assertEqual(CL_GetIncomingSequence(), 65538, "stale");
  });
});

Deno.test("a state further on than its acknowledged move replays past it", () => {
  const frame = 1000 / 72;
  withSnapshots(1 / 72, () => {
    for (let i = 0; i < 3; i++) {
      runMove();
    }
    // the last snapshot holds two server frames for one more move
    for (const [sequence, frames] of [[1, 1], [2, 1], [3, 2]]) {
      CL_AcknowledgeCommand(sequence);
      cl.mtime[0] += frames / 72;
      CL_SetServerState(START, [0, 0, 0], true);
    }
    for (let i = 0; i < 3; i++) {
      runMove(12);
    }
    CL_PredictMove();
    // two moves the state's frames cover show as the next frame from it
    const next = moved(frame).origin[0];
    assertNear(originOf(4)[0], next, 1e-3);
    assertNear(originOf(5)[0], next, 1e-3);
    const past = moved(frame, 36 - 2 * frame).origin[0];
    assertNear(originOf(6)[0], past, 1e-3);
  });
});

/** Predicts three moves, then hands back a state off to the side by y */
function corrected(y, fn) {
  withSnapshots(1 / 72, () => {
    for (let i = 0; i < 3; i++) {
      runMove();
    }
    CL_PredictMove();
    const since = readNetplay().next;
    cl.mtime[0] += 1 / 72;
    CL_SetServerState([START[0], START[1] + y, START[2]], [0, 0, 0], true);
    CL_PredictMove();
    fn(() => readNetplay(since).corrections);
  });
}

Deno.test("a correction decays in the view instead of snapping", () => {
  corrected(4, (records) => {
    // the prediction takes it at once, the drawn view not yet
    assertNear(cl_simorg[1], START[1] + 4, 1e-3);
    assertNear(cl_simsmooth[1], -4, 1e-3);
    assertNear(records()[0].replay, 4, 1e-3);
    assertNear(records()[0].distance, 0, 1e-3);

    host_timing.realtime += 0.1; // one time constant
    CL_PredictMove();
    assertNear(cl_simsmooth[1], -4 / Math.E, 1e-3);
    assertNear(records()[1].replay, 0, 1e-3);
    assertNear(records()[1].distance, 4 - 4 / Math.E, 1e-3);
  });
});

Deno.test("a correction too large to smooth snaps", () => {
  corrected(100, (records) => {
    assertEqual(cl_simsmooth[1], 0, "no offset");
    assertNear(records()[0].distance, 100, 1e-3);
  });
});

Deno.test("a reset or a dead player leaves no view offset", () => {
  corrected(4, () => {
    cl.stats[0] = 0;
    CL_PredictMove();
    assertEqual(cl_simsmooth[1], 0, "dead");
  });
  corrected(4, () => {
    CL_ResetPrediction();
    assertEqual(cl_simsmooth[1], 0, "reset");
  });
});

// A brush entity solid on the low side of a plane across axis: a lift's floor
// (axis 2) or a door's face (axis 0), at its origin (hull 1: reach further)
function brushModel(axis, reach) {
  const hull = (dist) => {
    const normal = new Float32Array(3);
    normal[axis] = 1;
    const out = floorHull(dist);
    out.clipnodes[0].children = new Int16Array([
      CONTENTS_EMPTY,
      CONTENTS_SOLID,
    ]);
    out.planes[0] = { type: axis, dist, normal, signbits: 0 };
    return out;
  };
  return { name: "*1", clipbox: true, hulls: [hull(0), hull(reach)] };
}

/**
 * One server message in cl_parse.ts's order: its time, the view player's
 * state, then the packet entities holding brush entity 2 at brush
 */
function brushMessage(seq, time, player, brush) {
  cl.mtime[1] = cl.mtime[0];
  cl.mtime[0] = time;
  CL_SetServerState(player, [0, 0, 0], true);
  CL_SetValidSequence(seq);
  const pak = CL_GetEntityFrame(seq).packet_entities;
  pak.num_entities = 1;
  const state = pak.state(0);
  state.number = 2;
  state.modelindex = 1;
  state.solid = PS_BSP;
  state.origin.set(brush);
  // the client frame that reads the message predicts from it
  CL_PredictMove();
}

/** Predicts three idle moves of 14 ms, and returns the third's origin */
function idleThree() {
  while (CL_GetOutgoingSequence() < 4) {
    const cmd = idleCmd();
    cmd.msec = 14;
    CL_StoreCommand(cmd, -1);
  }
  CL_PredictMove();
  return Array.from(CL_GetFrame(3).playerstate.origin);
}

/** A client standing on, or beside, a brush entity of model */
function withBrush(model, world, fn) {
  init();
  withClient(() => {
    cl.worldmodel = world;
    cl.model_precache[1] = model;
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
      assertNear(pmove.physents[1].origin[2], z, 1e-4);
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
    while (CL_GetOutgoingSequence() < 21) {
      const cmd = idleCmd();
      cmd.msec = 14;
      CL_StoreCommand(cmd, -1);
    }
    CL_PredictMove();
    assertNear(CL_GetFrame(20).playerstate.origin[2], onLift(68)[2], 0.1);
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
  const ent = cl_entities[2];
  ent.model = cl.model_precache[1];
  ent.origin.fill(0); // where CL_RelinkEntities would have lerped it
  CL_PredictMove();
  assertNear(cl_simorg[2] - ent.origin[2], onLift(0)[2], 0.1);
  return ent.origin[2];
}

Deno.test("a rider's lift is drawn where the view stands on it", () => {
  withBrush(brushModel(2, 24), pit, () => {
    const realtime = host_timing.realtime;
    const accum = host_timing.host_netaccum;
    const interval = host_timing.host_netinterval;
    try {
      host_timing.realtime = 100;
      host_timing.host_netinterval = 0;
      brushMessage(1, 1, onLift(0), [0, 0, 0]);
      brushMessage(2, 1.05, onLift(5), [0, 0, 5]);
      // move 0 is the acknowledged one; halfway between the second and third
      // after it, at 100 u/s from 5
      for (const senttime of [99, 99, 99, 101]) {
        const cmd = idleCmd();
        cmd.msec = 14;
        CL_StoreCommand(cmd, senttime);
      }
      assertNear(drawnLift(), 5 + 100 * 0.035, 0.1);

      // all three moves, and 7 ms of the next
      for (let seq = 1; seq <= 3; seq++) CL_GetFrame(seq).senttime = 99;
      host_timing.host_netinterval = 1 / 72;
      host_timing.host_netaccum = 0.007;
      assertNear(drawnLift(), 5 + 100 * 0.049, 0.1);

      // not predicting: left where it was linked
      cl_nopred.value = 1;
      cl_entities[2].origin.fill(0);
      CL_PredictMove();
      assertNear(cl_entities[2].origin[2], 0, 0);
    } finally {
      cl_nopred.value = 0;
      cl_entities[2].model = null;
      host_timing.realtime = realtime;
      host_timing.host_netaccum = accum;
      host_timing.host_netinterval = interval;
    }
  });
});

Deno.test("a lift is drawn with the view against a 20 Hz server", () => {
  withBrush(brushModel(2, 24), pit, () => {
    const interval = host_timing.host_netinterval;
    try {
      host_timing.host_netinterval = 0;
      for (let n = 0; n <= 6; n++) {
        brushMessage(1, 1 + n * 0.05, onLift(5 * n), [0, 0, 5 * n]);
      }
      for (let i = 0; i < 3; i++) {
        const cmd = idleCmd();
        cmd.msec = 14;
        CL_StoreCommand(cmd, -1);
      }
      assert(drawnLift() > 30, "moved on past the snapshot");
    } finally {
      cl_entities[2].model = null;
      host_timing.host_netinterval = interval;
    }
  });
});

Deno.test("_movevars bounds a value too long to be finite", () => {
  init();
  const saved = { ...movevars };
  const huge = "9".repeat(400);
  try {
    Cmd_ExecuteString(
      `_movevars ${huge} 100 320 500 10 0.7 10 4 4 1 2 -${huge} 0`,
      src_command,
    );
    assertEqual(movevars.gravity, 1e9, "gravity is bounded");
    assertEqual(movevars.stopspeed, 100, "stopspeed");
    assertEqual(movevars.edgefriction, 2, "edgefriction");
    assertEqual(movevars.maxvelocity, -1e9, "maxvelocity is bounded");
    for (const [key, value] of Object.entries(movevars)) {
      assert(Number.isFinite(value), `${key} is finite`);
    }
  } finally {
    Object.assign(movevars, saved);
  }
});

Deno.test("a brush entity with a water skin is predicted as water, not a floor", () => {
  withBrush(brushModel(2, 24), pit, () => {
    // the brush's top is at its origin, 8 above the player's
    brushMessage(1, 1, [0, 0, 0], [0, 0, 8]);
    assertEqual(pmove.physents[1].contents, 0, "a plain brush");
    CL_GetEntityFrame(1).packet_entities.state(0).skin = 253; // water
    CL_PredictMove();
    assertEqual(pmove.physents[1].contents, CONTENTS_WATER, "from the byte");
    assertEqual(
      PM_PointContents(new Float32Array([0, 0, 0])),
      CONTENTS_WATER,
      "inside it",
    );
    assert(PM_TestPlayerPosition(new Float32Array(3)), "not solid");
    const down = PM_NQ_Move(
      new Float32Array([0, 0, 100]),
      new Float32Array([0, 0, -100]),
      false,
    );
    assertEqual(down.fraction, 1, "moved through");
  });
});

Deno.test("a ladder volume with a wall ahead is climbed with jump", () => {
  withBrush(brushModel(2, 24), pit, () => {
    // the world is a wall below x = -4; the ladder a box around the player
    const wall = brushModel(0, -4);
    pmove.physents[0].model = wall;
    pmove.physents[0].origin.fill(0);
    pmove.physents[0].contents = 0;
    const ladder = pmove.physents[1];
    ladder.model = null;
    ladder.origin.fill(0);
    ladder.mins.set([-8, -8, -64]);
    ladder.maxs.set([8, 8, 64]);
    ladder.contents = CONTENTS_LADDER;
    pmove.numphysent = 2;

    pmove.nqphysics = true;
    pmove.movetype = 3; // MOVETYPE_WALK
    pmove.onground = false;
    pmove.waterlevel = -1;
    pmove.nqvalid = false;
    pmove.waterjumptime = 0;
    pmove.dead = false;
    pmove.spectator = false;
    pmove.origin.fill(0);
    pmove.velocity.fill(0);
    pmove.cmd.msec = 14;
    pmove.cmd.angles.set([0, 180, 0]); // facing the wall
    pmove.angles.set([0, 180, 0]);
    pmove.cmd.forwardmove = pmove.cmd.sidemove = pmove.cmd.upmove = 0;
    pmove.cmd.buttons = 2; // jump
    PlayerMove();
    assert(pmove.onladder, "on the ladder");
    assert(pmove.velocity[2] > 0, `climbs: ${pmove.velocity[2]}`);

    // facing away there is nothing ahead: no ladder, and gravity returns
    pmove.cmd.angles.set([0, 0, 0]);
    pmove.cmd.buttons = 0;
    pmove.waterlevel = -1;
    pmove.velocity.fill(0);
    PlayerMove();
    assert(!pmove.onladder, "off the ladder");
    assert(pmove.velocity[2] < 0, `falls: ${pmove.velocity[2]}`);
  });
});
