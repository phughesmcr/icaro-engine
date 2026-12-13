// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import { Client } from "../../src/host/server_defs.ts";
import {
  svTeleportNote,
  svTeleportReset,
  svTeleportTurn,
  svTeleportWrite,
} from "../../src/server/teleport.ts";
import { SizeBuf } from "../../src/net/sizebuf.ts";
import {
  svc_icaro_teleport,
  TELEPORT_RING,
} from "../../src/net/protocol/protocol_defs.ts";
import {
  clGetFrame,
  clGetOutgoingSequence,
  clQuantizeAngle,
  clResetPrediction,
  clStoreCommand,
  clTeleportCount,
  clTeleportNote,
} from "../../src/client/predict/cl_pred.ts";

// svTeleportNote reads only these
function player(vAngle, angles) {
  return {
    v: {
      v_angle: Float32Array.from(vAngle),
      angles: Float32Array.from(angles),
    },
  };
}

function cumOf(client) {
  const at = (client.teleports & (TELEPORT_RING - 1)) * 3;
  return client.teleportCum.subarray(at, at + 3);
}

Deno.test("a move made before a turn of the view is turned by it, one made after is not", () => {
  const client = new Client();
  svTeleportReset(client);
  // facing yaw 30, the teleporter turns the view to yaw 120
  svTeleportNote(client, player([0, 30, 0], [0, 120, 0]));
  assert(client.teleports === 1, `count ${client.teleports}`);

  const before = new Float32Array([5, 32, 0]);
  svTeleportTurn(client, 0, before);
  assert(before[0] === 5 && before[1] === 122, `turned ${before}`);
  assert(client.teleportSeen === 0, "seen moved on");

  const after = new Float32Array([5, 121, 0]);
  svTeleportTurn(client, 1, after);
  assert(after[1] === 121, `turned again ${after}`);
  assert(client.teleportSeen === 1, "seen not noted");
});

Deno.test("turns add up, and a move further behind than the ring is left alone", () => {
  const client = new Client();
  svTeleportReset(client);
  svTeleportNote(client, player([0, 0, 0], [0, 90, 0]));
  svTeleportNote(client, player([0, 90, 0], [0, 270, 0]));
  const angles = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, angles);
  // 90 then 180: 270 in all, taken as -90
  assert(angles[1] === -80, `two turns ${angles[1]}`);

  for (let i = 0; i < TELEPORT_RING; i++) {
    svTeleportNote(client, player([0, 0, 0], [0, 1, 0]));
  }
  const stale = new Float32Array([0, 10, 0]);
  svTeleportTurn(client, 0, stale);
  assert(stale[1] === 10, `stale move turned ${stale[1]}`);
});

Deno.test("svc_icaro_teleport is written until the moves have seen the turn", () => {
  const client = new Client();
  svTeleportReset(client);
  const msg = new SizeBuf();
  msg.data = new Uint8Array(64);
  msg.maxsize = 64;

  svTeleportWrite(client, msg);
  assert(msg.cursize === 0, "written with no turn");

  svTeleportNote(client, player([0, 0, 0], [0, 180, 0]));
  svTeleportWrite(client, msg);
  assert(msg.cursize === 2 + 12 + 3, `size ${msg.cursize}`);
  assert(msg.data[0] === svc_icaro_teleport && msg.data[1] === 1, "header");
  const floats = new DataView(msg.data.buffer, 2, 12);
  assert(floats.getFloat32(4, true) === 180, "turns added up");
  assert(msg.data[2 + 12 + 1] === 128, "angles set");

  svTeleportTurn(client, 1, new Float32Array(3));
  msg.cursize = 0;
  svTeleportWrite(client, msg);
  assert(msg.cursize === 0, "written after it was seen");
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

    // two turns the client sees only the second of
    svTeleportNote(client, player([-7.3, 34.2, 0], [0, 211.7, 0]));
    svTeleportNote(client, player([0, 212, 0], [15, 3.3, 0]));
    assert(clTeleportNote(client.teleports, cumOf(client)), "not noted");
    assert(!clTeleportNote(client.teleports, cumOf(client)), "noted twice");
    assert(clTeleportCount() === 2, `count ${clTeleportCount()}`);

    const last = clGetOutgoingSequence();
    for (let s = last - yaws.length; s < last; s++) {
      const frame = clGetFrame(s);
      const server = Float32Array.from(frame.sentAngles);
      svTeleportTurn(client, frame.teleports, server);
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
    assert(frame.cmd.angles[1] === frame.sentAngles[1], "new move turned");
  } finally {
    clResetPrediction();
  }
});
