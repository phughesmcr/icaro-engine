// sv_freezenonclients (Ironwail): SV_Physics runs only the world and the
// client slots, and sv.time stands still. Default 0 keeps id's behaviour.

import { OFS_RETURN, OP_CALL0, OP_DONE } from "../src/core/pr_comp.js";
import { PR_AllocEdicts } from "../src/core/pr_edict.js";
import { PR_SetStatements } from "../src/core/progs.js";
import {
  MOVETYPE_NONE,
  sv as server_sv,
  svs as server_svs,
} from "../src/core/server/server.ts";
import { sv_freezenonclients, SV_Physics } from "../src/core/server/sv_phys.js";
import { SV_TestState } from "./sv_test_state.js";
import { qcvm } from "../src/core/progs_state.ts";
import { server_context } from "../src/core/server_context.ts";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

const G_RECORD = 30; // global holding the recorder builtin's function number

// Runs two frames: the first with the cvar off, the second with it on.
// Returns what each frame ran and the server time after it.
function runFrames() {
  const saved = {
    progs: qcvm.progs,
    pr_builtins: qcvm.pr_builtins,
    pr_numbuiltins: qcvm.pr_numbuiltins,
    pr_functions: qcvm.pr_functions,
    pr_globals_float: qcvm.pr_globals_float,
    pr_globals_int: qcvm.pr_globals_int,
    pr_statements: qcvm.pr_statements,
    progs_sv: server_context.sv,
    progs_svs: server_context.svs,
    cvar: [sv_freezenonclients.string, sv_freezenonclients.value],
  };

  const ran = [];
  const gs = {
    self: 0,
    other: 0,
    time: 0,
    StartFrame: 1,
    PlayerPreThink: 1,
    PlayerPostThink: 1,
    force_retouch: 0,
  };

  // SV_LinkEdict is stubbed: there is no world to link into
  const restore = SV_TestState({
    sv: { edicts: PR_AllocEdicts(3, 105), num_edicts: 3, time: 1 },
    svs: { maxclients: 1, clients: [{ active: true }] },
    globals: gs,
    phys: { SV_LinkEdict: () => {} },
    frametime: 0.1,
  });
  const sv = server_sv;

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.pr_globals_float = new Float32Array(buffer);
    qcvm.pr_globals_int = new Int32Array(buffer);
    qcvm.pr_globals_int[G_RECORD] = 2;
    qcvm.pr_builtins = [null, () => ran.push(gs.self)];
    qcvm.pr_numbuiltins = 2;

    // function 1 calls builtin #1 (function 2), which records self
    const fn = (first_statement) => ({
      first_statement,
      parm_start: 0,
      locals: 0,
      profile: 0,
      s_name: 0,
      numparms: 0,
      parm_size: [],
    });
    qcvm.pr_functions = [null, fn(0), fn(-1)];
    PR_SetStatements([
      { op: OP_CALL0, a: G_RECORD, b: 0, c: 0 },
      { op: OP_DONE, a: OFS_RETURN, b: 0, c: 0 },
    ]);
    qcvm.progs = { numfunctions: 3 };

    server_context.sv = sv;
    server_context.svs = server_svs;

    // world (0) and a non-client (2) both think this frame; 1 is a live
    // client, whose PlayerPreThink and PlayerPostThink record it
    for (const e of [0, 1, 2]) {
      sv.edicts[e].v.movetype = MOVETYPE_NONE;
    }
    const frames = [];

    for (const freeze of [0, 1]) {
      sv_freezenonclients.string = String(freeze);
      sv_freezenonclients.value = freeze;
      for (const e of [0, 2]) {
        sv.edicts[e].v.think = 1;
        sv.edicts[e].v.nextthink = sv.time + 0.05;
      }

      ran.length = 0;
      SV_Physics();
      frames.push({
        ran: ran.join(" "),
        time: Math.round(sv.time * 1000) / 1000,
      });
    }

    return frames;
  } finally {
    qcvm.progs = saved.progs;
    qcvm.pr_builtins = saved.pr_builtins;
    qcvm.pr_numbuiltins = saved.pr_numbuiltins;
    qcvm.pr_functions = saved.pr_functions;
    qcvm.pr_globals_float = saved.pr_globals_float;
    qcvm.pr_globals_int = saved.pr_globals_int;
    PR_SetStatements(saved.pr_statements);
    server_context.sv = saved.progs_sv;
    server_context.svs = saved.progs_svs;
    restore();
    sv_freezenonclients.string = saved.cvar[0];
    sv_freezenonclients.value = saved.cvar[1];
  }
}

Deno.test("sv_freezenonclients defaults to 0", () => {
  assertEqual(sv_freezenonclients.name, "sv_freezenonclients", "cvar name");
  assertEqual(sv_freezenonclients.string, "0", "default");
});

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
