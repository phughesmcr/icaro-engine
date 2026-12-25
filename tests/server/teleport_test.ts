import { assert, assertNear } from "../support/assert.ts";
import { Client } from "../../src/server/state.ts";
import {
  svPortalTurnNote,
  svTeleportNote,
  svTeleportReset,
  svTeleportTurn,
  svTeleportWrite,
} from "../../src/server/teleport.ts";
import type { Vec3Read } from "../../src/sim/mathlib.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { ENTVARS_COUNT } from "../../src/vm/entvars.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { SizeBuf } from "../../src/net/sizebuf.ts";
import { netMessage } from "../../src/net/framing.ts";
import {
  msgBeginReading,
  msgReadByte,
  msgState,
} from "../../src/net/msg_read.ts";
import { clParseSvcIcaroTeleport } from "../../src/client/net/parse/svc.ts";
import {
  svc_icaro_teleport,
  TELEPORT_RING,
  TELEPORT_WRITE_MAX,
} from "../../src/net/protocol/protocol_defs.ts";
import {
  TURN_PORTAL,
  TURN_SET,
  turnView,
} from "../../src/sim/teleport_turn.ts";
import {
  clGetFrame,
  clGetOutgoingSequence,
  clQuantizeAngle,
  clResetPrediction,
  clStoreCommand,
  clTeleportCount,
  clTeleportNote,
} from "../../src/client/predict/prediction.ts";

// svTeleportNote reads only these fields
function player(vAngle: Vec3Read, angles: Vec3Read): Edict {
  const ent = prAllocEdicts(1, ENTVARS_COUNT)[0];
  ent.v.v_angle.set(vAngle);
  ent.v.angles.set(angles);
  return ent;
}

function writeBuf() {
  const msg = new SizeBuf();
  msg.data = new Uint8Array(256);
  msg.maxsize = 256;
  return msg;
}

/** The last count turns of client, oldest first, as svTeleportWrite sends them */
function turnsOf(client: Client, count: number) {
  const kinds = [], sequences = [], rotations = [];
  for (let n = count - 1; n >= 0; n--) {
    const at = (client.teleport.count - n) & (TELEPORT_RING - 1);
    kinds.push(client.teleport.kind[at]);
    sequences.push(client.teleport.move[at]);
    rotations.push(...client.teleport.turn.subarray(at * 4, at * 4 + 4));
  }
  return [kinds, sequences, rotations];
}

/** An angle in [-180, 180) */
const wrap = (a: number) => ((a % 360) + 540) % 360 - 180;

Deno.test("a move made before a turn of the view is turned by it, one made after is not", () => {
  const client = new Client();
  svTeleportReset(client);
  // facing yaw 30, the teleporter turns the view to yaw 120
  svTeleportNote(client, player([0, 30, 0], [0, 120, 0]));
  assert(client.teleport.count === 1, `count ${client.teleport.count}`);

  const before = new Float32Array([5, 32, 0]);
  svTeleportTurn(client, 0, 0, before);
  assertNear(before[0], 5, 1e-3, `pitch ${before}`);
  assertNear(before[1], 122, 1e-3, `turned ${before}`);
  assertNear(before[2], 0, 1e-3, `rolled ${before}`);
  assert(client.teleport.seen === 0, "seen moved on");

  const after = new Float32Array([5, 121, 0]);
  svTeleportTurn(client, 1, 0, after);
  assert(after[1] === 121, `turned again ${after}`);
  assert(client.teleport.seen === 1, "seen not noted");
});

Deno.test("turns compose in order, and a move further behind than the ring is left alone", () => {
  const client = new Client();
  svTeleportReset(client);
  svTeleportNote(client, player([0, 0, 0], [0, 90, 0]));
  svTeleportNote(client, player([0, 90, 0], [0, 270, 0]));
  const angles = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, 0, angles);
  // 90 then 180: 270 in all
  assertNear(wrap(angles[1]), -80, 1e-3, `two turns ${angles[1]}`);

  for (let i = 0; i < TELEPORT_RING; i++) {
    svTeleportNote(client, player([0, 0, 0], [0, 1, 0]));
  }
  const stale = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, 0, stale);
  assert(stale[1] === 10, `stale move turned ${stale[1]}`);
});

Deno.test("a set turn adds its angles, as the client's view would have them", () => {
  // looking down, the view is set level and about; the late move had
  // turned 30 degrees on the way
  const client = new Client();
  svTeleportReset(client);
  svTeleportNote(client, player([70, 0, 0], [0, 180, 0]));
  const late = new Float32Array([70, 30, 0]);
  svTeleportTurn(client, 0, 0, late);
  // as a rotation it would be about [2.5, 189.9, -28.1]: off and rolled
  assertNear(wrap(late[0]), 0, 1e-3, `pitch ${late}`);
  assertNear(wrap(late[1]), -150, 1e-3, `yaw ${late}`);
  assertNear(wrap(late[2]), 0, 1e-3, `roll ${late}`);
});

Deno.test("a crossing is a rotation: a floor to wall crossing turns pitch, not just yaw", () => {
  // looking down into a floor portal, out of a wall facing +x
  const from = new Float32Array([90, 180, 0]);
  const to = new Float32Array([0, 0, 0]);
  const client = new Client();
  svTeleportReset(client);
  svPortalTurnNote(client, 7, from, to);
  assert(client.teleport.kind[1] === TURN_PORTAL, "kind");

  // a move looking where the view did turns to where it does now
  const move = Float32Array.from(from);
  svTeleportTurn(client, 0, 0, move);
  assertNear(move[0], 0, 1e-3, `pitch ${move}`);
  assertNear(((move[1] % 360) + 360) % 360, 0, 1e-3, `yaw ${move}`);
  // one 30 degrees off down the portal's axis keeps the offset, turned
  const off = new Float32Array([60, 180, 0]);
  svTeleportTurn(client, 0, 0, off);
  // down and towards -x comes out along +x and up
  assertNear(off[0], -30, 1e-3, `offset ${off}`);
});

Deno.test("crossings the client predicted are skipped, later ones are not", () => {
  const client = new Client();
  svTeleportReset(client);
  svPortalTurnNote(client, 3, [0, 0, 0], [0, 180, 0]);
  svPortalTurnNote(client, 9, [0, 0, 0], [0, 90, 0]);
  assert(client.teleport.count === 2, `count ${client.teleport.count}`);

  // made before either, having predicted the first: turned by the second
  const one = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, 1, one);
  assertNear(one[1], 100, 1e-3, `predicted one ${one}`);
  // having predicted both: not turned
  const both = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, 2, both);
  assert(both[1] === 10, `predicted both ${both}`);
  // a fixangle turn is never predicted
  svTeleportNote(client, player([0, 0, 0], [0, -90, 0]));
  const set = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, 2, set);
  assertNear(wrap(set[1]), -80, 1e-3, `set skipped ${set}`);
});

Deno.test("two crossings in the steps of one move are one turn", () => {
  const client = new Client();
  svTeleportReset(client);
  svPortalTurnNote(client, 4, [0, 0, 0], [0, 90, 0]);
  svPortalTurnNote(client, 4, [0, 90, 0], [0, 180, 0]);
  assert(client.teleport.count === 1, `count ${client.teleport.count}`);
  const angles = new Float32Array([0, 0, 0]);
  svTeleportTurn(client, 0, 0, angles);
  assertNear(Math.abs(angles[1]), 180, 1e-3, `composed ${angles}`);
  // the next move's crossing is a turn of its own
  svPortalTurnNote(client, 5, [0, 180, 0], [0, 0, 0]);
  assert(client.teleport.count === 2, `next ${client.teleport.count}`);
});

Deno.test("svc_icaro_teleport is written until the moves have seen the turn", () => {
  const client = new Client();
  svTeleportReset(client);
  const msg = writeBuf();

  svTeleportWrite(client, msg);
  assert(msg.cursize === 0, "written with no turn");

  svTeleportNote(client, player([0, 0, 0], [0, 180, 0]));
  svPortalTurnNote(client, 2, [0, 0, 0], [0, 90, 0]);
  svTeleportWrite(client, msg);
  // header, then the set (kind, Euler delta, angles) and the crossing (kind,
  // its move, quaternion)
  assert(
    msg.cursize === 3 + (1 + 12 + 6) + (1 + 2 + 16),
    `size ${msg.cursize}`,
  );
  assert(msg.data[0] === svc_icaro_teleport, "svc");
  assert(msg.data[1] === 2 && msg.data[2] === 2, "newest and count");
  assert(msg.data[3] === TURN_SET, "first kind");
  const view = new DataView(msg.data.buffer);
  // half a turn of yaw
  assertNear(view.getFloat32(4 + 4, true), 180, 1e-6, "delta");
  assert(view.getUint16(4 + 12 + 2, true) === 32768, "angles set, 16 bits");
  assert(msg.data[4 + 12 + 6] === TURN_PORTAL, "second kind");
  assert(view.getUint16(4 + 12 + 7, true) === 2, "the crossing's move");

  svTeleportTurn(client, 2, 0, new Float32Array(3));
  msg.cursize = 0;
  svTeleportWrite(client, msg);
  assert(msg.cursize === 0, "written after it was seen");

  for (let i = 0; i < TELEPORT_WRITE_MAX + 3; i++) {
    svPortalTurnNote(client, 10 + i, [0, 0, 0], [0, 90, 0]);
  }
  svTeleportWrite(client, msg);
  assert(msg.data[2] === TELEPORT_WRITE_MAX, `capped at ${msg.data[2]}`);
});

Deno.test("prediction turns unacknowledged moves exactly as the server turns them", () => {
  clResetPrediction();
  const client = new Client();
  svTeleportReset(client);
  try {
    const yaws = [33.7, 34.21, 35.9, 400.123, -12.5];
    const cmd = {
      msec: 13,
      angles: new Float32Array(3),
      forwardmove: 200,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
    };
    for (const yaw of yaws) {
      cmd.angles[0] = clQuantizeAngle(-7.3);
      cmd.angles[1] = clQuantizeAngle(yaw);
      clStoreCommand(cmd, 0);
    }

    // a teleporter and a crossing, both missed by the prediction
    svTeleportNote(client, player([-7.3, 34.2, 0], [0, 211.7, 0]));
    svPortalTurnNote(client, 99, [0, 212, 0], [15, 3.3, 0]);
    const [kinds, sequences, rotations] = turnsOf(client, 2);
    const sets: number[] = [];
    const note = () =>
      clTeleportNote(
        client.teleport.count,
        2,
        kinds,
        sequences,
        rotations,
        (e) => sets.push(e),
      );
    note();
    assert(sets.join() === "0", `set ${sets}`);
    note();
    assert(sets.join() === "0", `noted twice: ${sets}`);
    assert(clTeleportCount() === 2, `count ${clTeleportCount()}`);

    const last = clGetOutgoingSequence();
    for (let s = last - yaws.length; s < last; s++) {
      const frame = clGetFrame(s);
      const server = Float32Array.from(frame.sentAngles);
      svTeleportTurn(client, frame.teleports, frame.predicted, server);
      for (let i = 0; i < 3; i++) {
        assert(
          frame.cmd.angles[i] === server[i],
          `move ${s} angle ${i}: client ${frame.cmd.angles[i]}, server ${
            server[i]
          }`,
        );
      }
      assert(frame.cmd.angles[1] !== frame.sentAngles[1], "not turned");
    }

    // a move made after it carries the count and isn't turned
    clStoreCommand(cmd, 0);
    const frame = clGetFrame(last);
    assert(frame.teleports === 2, `stamped ${frame.teleports}`);
    assert(frame.predicted === 0, `predicted ${frame.predicted}`);
    assert(frame.cmd.angles[1] === frame.sentAngles[1], "new move turned");
  } finally {
    clResetPrediction();
  }
});

Deno.test("a move that says it saw a turn not numbered yet is not turned", () => {
  // a new level's ring, and a client still counting the level before's
  const client = new Client();
  svTeleportReset(client);
  svTeleportNote(client, player([0, 0, 0], [0, 90, 0]));
  const angles = new Float32Array([12, 34, 0]);
  svTeleportTurn(client, 254, 0, angles);
  assert(
    angles.every(Number.isFinite) && angles[0] === 12 && angles[1] === 34,
    `turned to ${angles}`,
  );
  // the ring is the identity where no turn has filled it, whatever reads it
  const fresh = new Client();
  for (let i = 0; i < 3; i++) {
    svPortalTurnNote(fresh, 1 + i, [0, 0, 0], [0, 0, 0]);
  }
  const look = new Float32Array([12, 34, 0]);
  svTeleportTurn(fresh, 200, 0, look);
  assert(look.every(Number.isFinite), `turned to ${look}`);
});

Deno.test("the turns svTeleportWrite sends are read back as written, and turn the moves as the server does", () => {
  clResetPrediction();
  const client = new Client();
  svTeleportReset(client);
  const saved = [
    netMessage.data,
    netMessage.maxsize,
    netMessage.cursize,
  ] as const;
  const savedCommon = msgState.netMessage;
  try {
    const cmd = {
      msec: 13,
      angles: new Float32Array([clQuantizeAngle(20), clQuantizeAngle(33), 0]),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
    };
    for (let i = 0; i < 3; i++) clStoreCommand(cmd, 0);
    svTeleportNote(client, player([20, 33, 0], [0, 270, 0]));
    svPortalTurnNote(client, 1, [0, 270, 0], [-40, 10, 0]);
    const msg = writeBuf();
    svTeleportWrite(client, msg);

    msgState.netMessage = netMessage;
    netMessage.data = msg.data.slice(0, msg.cursize);
    netMessage.maxsize = msg.cursize;
    netMessage.cursize = msg.cursize;
    msgBeginReading();
    assert(msgReadByte() === svc_icaro_teleport, "svc");
    clParseSvcIcaroTeleport(svc_icaro_teleport);
    assert(!msgState.msgBadRead, "read past the end");
    assert(msgState.msgReadCount === msg.cursize, "all of it read");
    assert(clTeleportCount() === 2, `count ${clTeleportCount()}`);
    for (let s = 0; s < 3; s++) {
      const frame = clGetFrame(s);
      const server = Float32Array.from(frame.sentAngles);
      svTeleportTurn(client, frame.teleports, frame.predicted, server);
      assert(
        frame.cmd.angles.every((a, i) => a === server[i]),
        `move ${s}: client ${frame.cmd.angles}, server ${server}`,
      );
    }
  } finally {
    [netMessage.data, netMessage.maxsize, netMessage.cursize] = saved;
    msgState.netMessage = savedCommon;
    clResetPrediction();
  }
});

Deno.test("a crossing before the client's first move is a turn of its own", () => {
  const client = new Client();
  svTeleportReset(client);
  svTeleportNote(client, player([0, 0, 0], [0, 90, 0]));
  // no move yet: its sequence and the crossing's are both -1
  svPortalTurnNote(client, client.move.sequence, [0, 0, 0], [0, 90, 0]);
  assert(client.teleport.count === 2, `count ${client.teleport.count}`);
  assert(client.teleport.turn[4 + 1] === 90, "the set's turn kept");
});

Deno.test("a crossing after its move's turn was sent is a turn of its own", () => {
  // #347 on the player in two frames of the same move: the first's turn has
  // gone out by the second
  const client = new Client();
  svTeleportReset(client);
  svPortalTurnNote(client, 5, [0, 0, 0], [0, 90, 0]);
  svTeleportWrite(client, writeBuf());
  svPortalTurnNote(client, 5, [0, 90, 0], [0, 180, 0]);
  assert(client.teleport.count === 2, `count ${client.teleport.count}`);
});

Deno.test("turnView of a quaternion matches the turn between two views", () => {
  const from = new Float32Array([20, 40, 0]);
  const to = new Float32Array([-35, 200, 10]);
  const client = new Client();
  svTeleportReset(client);
  svPortalTurnNote(client, 1, from, to);
  const view = Float32Array.from(from);
  turnView(view, client.teleport.turn.subarray(4, 8));
  for (let i = 0; i < 3; i++) {
    const d = ((view[i] - to[i]) % 360 + 540) % 360 - 180;
    assertNear(d, 0, 1e-3, `angle ${i}: ${view[i]} for ${to[i]}`);
  }
});
