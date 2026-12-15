// The server progs' input_* globals (src/server/qc_overrides.ts), found in a
// progs built by synthetic_progs.ts. The move path and #347 are tested on the
// start map in player_test.ts.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertJson } from "../support/assert.ts";
import { ev_float, ev_string, ev_vector } from "../../src/vm/opcodes.ts";
import { prLoadProgs } from "../../src/vm/edict.ts";
import { prProfile } from "../../src/vm/progs.ts";
import {
  clQcvm,
  prClearProgs,
  prSwitchQCVM,
} from "../../src/vm/progs_state.ts";
import * as print from "../../src/console/print.ts";
import {
  svInputGlobals,
  svOverridesNewLevel,
} from "../../src/server/qc_overrides.ts";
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
