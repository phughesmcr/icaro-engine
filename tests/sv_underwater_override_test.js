// Ironwail's forced underwater state, server half: SV_Physics_Client marks a
// player whose waterlevel PlayerPostThink raises to 3, and
// SV_WriteUnderwaterOverride stuffs "//v_water <n>" once per change.

import { OP_CALL0, OP_DONE } from "../src/core/pr_comp.ts";
import { PR_AllocEdicts } from "../src/core/pr_edict.ts";
import { PR_SetStatements } from "../src/core/progs.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { sizebuf_t } from "../src/core/common.ts";
import { client_t, MOVETYPE_NONE, sv } from "../src/core/server/server.ts";
import { SV_Physics_Client } from "../src/core/server/sv_phys.ts";
import {
  SV_CheckMovevars,
  SV_UpdateToReliableMessages,
} from "../src/core/server/sv_main.ts";
import { svc_stufftext } from "../src/games/quake/protocol.ts";
import { SV_TestState } from "./sv_test_state.js";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

const G_PRETHINK = 30; // global holding builtin #1's function number
const G_POSTTHINK = 31; // and builtin #2's

// Runs fn with a one-client server whose PlayerPreThink and PlayerPostThink
// set the player's waterlevel from think.pre and think.post
function withServer(fn) {
  const saved = {
    progs: qcvm.progs,
    pr_builtins: qcvm.pr_builtins,
    pr_numbuiltins: qcvm.pr_numbuiltins,
    pr_functions: qcvm.pr_functions,
    pr_globals_float: qcvm.pr_globals_float,
    pr_globals_int: qcvm.pr_globals_int,
    pr_statements: qcvm.pr_statements,
  };
  const rd = sv.reliable_datagram;
  const savedRd = { data: rd.data, maxsize: rd.maxsize, cursize: rd.cursize };

  const client = new client_t();
  client.message = new sizebuf_t();
  client.message.data = new Uint8Array(1024);
  client.message.maxsize = 1024;
  client.active = true;
  client.spawned = true;

  const restore = SV_TestState({
    sv: { edicts: PR_AllocEdicts(2, 105), num_edicts: 2, time: 1 },
    svs: { maxclients: 1, clients: [client] },
    globals: {
      self: 0,
      other: 0,
      time: 0,
      PlayerPreThink: 1,
      PlayerPostThink: 2,
    },
    phys: { SV_LinkEdict: () => {} }, // there is no world to link into
    frametime: 0.1,
  });

  try {
    const player = sv.edicts[1];
    player.v.movetype = MOVETYPE_NONE;
    client.edict = player;
    client.old_frags = player.v.frags;

    const think = { pre: null, post: null };
    const set = (level) => {
      if (level !== null) player.v.waterlevel = level;
    };

    const buffer = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(buffer);
    qcvm.pr_globals_int = new Int32Array(buffer);
    qcvm.pr_globals_int[G_PRETHINK] = 3;
    qcvm.pr_globals_int[G_POSTTHINK] = 4;
    qcvm.pr_builtins = [null, () => set(think.pre), () => set(think.post)];
    qcvm.pr_numbuiltins = 3;

    // functions 1 and 2 are the thinks, which call builtins 3 and 4
    const func = (first_statement) => ({
      first_statement,
      parm_start: 0,
      locals: 0,
      profile: 0,
      s_name: 0,
      numparms: 0,
      parm_size: [],
    });
    qcvm.pr_functions = [null, func(0), func(2), func(-1), func(-2)];
    PR_SetStatements([
      { op: OP_CALL0, a: G_PRETHINK, b: 0, c: 0 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
      { op: OP_CALL0, a: G_POSTTHINK, b: 0, c: 0 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);
    qcvm.progs = { numfunctions: 5 };

    rd.data = new Uint8Array(1024);
    rd.maxsize = 1024;
    SV_CheckMovevars(); // sync the snapshot so no _movevars is queued
    rd.cursize = 0;

    // One physics frame, then what the reliable message gained
    const frame = (pre, post) => {
      think.pre = pre;
      think.post = post;
      SV_Physics_Client(player, 1);
    };
    const flush = () => {
      client.message.cursize = 0;
      SV_UpdateToReliableMessages();
      return client.message.data.slice(0, client.message.cursize);
    };

    fn({ client, player, frame, flush });
  } finally {
    Object.assign(qcvm, saved);
    PR_SetStatements(saved.pr_statements);
    rd.data = savedRd.data;
    rd.maxsize = savedRd.maxsize;
    rd.cursize = savedRd.cursize;
    restore();
  }
}

function stufftext(bytes) {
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
