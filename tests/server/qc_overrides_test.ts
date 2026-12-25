// The server progs' input_* globals (src/server/qc_overrides.ts), found in a
// progs built by synthetic_progs.ts. The move path and #347 are tested on the
// start map in player_test.ts.

import { assertJson } from "../support/assert.ts";
import { ev_float, ev_string, ev_vector } from "../../src/vm/opcodes.ts";
import { prAllocEdicts, prLoadProgs } from "../../src/vm/progs_init.ts";
import {
  clQcvm,
  prClearProgs,
  prProfile,
  prSwitchQCVM,
  qcvm,
} from "../../src/vm/progs.ts";
import * as print from "../../src/console/print.ts";
import {
  svInputGlobals,
  svInputStep,
  svOverridesNewLevel,
  svWriteInputs,
} from "../../src/server/qc_overrides.ts";
import { sv } from "../../src/server/state.ts";
import { makeClient } from "../support/sv_client_fixtures.ts";
import { ProgsWriter } from "../support/synthetic_progs.ts";

const CRC = 5927;

print.conSetPrintFunctions(() => {}, () => {});

Deno.test("svOverridesNewLevel finds the progs' input_* globals of the right type", () => {
  const p = new ProgsWriter();
  const want = {
    timelength: p.global("input_timelength", ev_float),
    angles: p.global("input_angles", ev_vector, 3),
    movevalues: p.global("input_movevalues", ev_vector, 3),
    buttons: p.global("input_buttons", ev_float),
    impulse: p.global("input_impulse", ev_float),
    sequence: -1, // declared as a string below: not taken
    servertime: p.global("input_servertime", ev_float),
  };
  p.global("input_sequence", ev_string);
  const saved = { ...svInputGlobals };
  const crc = prProfile.headerCrc;
  try {
    prProfile.headerCrc = CRC;
    prLoadProgs(p.build({ crc: CRC }));
    svOverridesNewLevel();
    assertJson({ ...svInputGlobals }, want, "the offsets");

    // a step's inputs land in them
    svInputStep(50, 3, 7, 42);
    const edict = prAllocEdicts(1, 105)[0];
    edict.v.v_angle.set([10, 20, 30]);
    const client = makeClient({
      edict,
      cmd: { forwardmove: 100, sidemove: -50, upmove: 25 },
    });
    svWriteInputs(client);
    const f = qcvm.prGlobalsFloat;
    const at = (o: number, n = 1) => Array.from(f.subarray(o, o + n));
    assertJson(
      {
        timelength: at(want.timelength),
        angles: at(want.angles, 3),
        movevalues: at(want.movevalues, 3),
        buttons: at(want.buttons),
        impulse: at(want.impulse),
        servertime: at(want.servertime),
      },
      {
        timelength: [Math.fround(0.05)],
        angles: [10, 20, 30],
        movevalues: [100, -50, 25],
        buttons: [3],
        impulse: [7],
        servertime: [Math.fround(sv.time)],
      },
      "the globals",
    );

    prLoadProgs(new ProgsWriter().build({ crc: CRC }));
    svOverridesNewLevel();
    assertJson(
      Object.values(svInputGlobals),
      new Array(7).fill(-1),
      "a progs with none",
    );
  } finally {
    Object.assign(svInputGlobals, saved);
    prSwitchQCVM(null);
    prClearProgs(clQcvm);
    prProfile.headerCrc = crc;
  }
});
