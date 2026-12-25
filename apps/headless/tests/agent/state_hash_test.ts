// apps/headless/agent/state_hash.ts: what the agent's state hash covers.
// Origin: Icaro

import { agentHashState } from "../../agent/state_hash.ts";
import { sv } from "../../../../src/server/state.ts";
import { qcvm } from "../../../../src/vm/progs.ts";
import type { Edict } from "../../../../src/vm/edict_mem.ts";
import { assert, assertEqual } from "../../../../tests/support/assert.ts";
import { setFields } from "../../../../tests/support/set_fields.ts";
import { SV_TestState } from "../../../../tests/support/sv_test_state.ts";

// An edict with these QuakeC fields, all that the hash reads of it
const edict = (free: boolean, ...fields: number[]): Edict => {
  const parts: Partial<Edict> = { free, _intView: new Int32Array(fields) };
  return parts as Edict;
};

Deno.test("agent state hash: covers the time, the globals, each edict's fields and the stats", () => {
  const edicts = [edict(false, 1, 2, 3), edict(true, 4, 5, 6), edict(true)];
  const globals = new Int32Array([7, 8]);
  const stats = new Array<number>(32).fill(0);
  const restoreSv = SV_TestState({
    sv: { active: true, time: 1.5, edicts, numEdicts: 3 },
  });
  const restoreVm = setFields(qcvm, { prGlobalsInt: globals });
  try {
    const hash = agentHashState(stats);
    assert(/^[0-9a-f]{8}$/.test(hash), hash);
    assertEqual(agentHashState(stats), hash, "the same state");

    // each word of the state, changed and put back
    const words: [string, { [i: number]: number }, number][] = [
      ["global 0", globals, 0],
      ["global 1", globals, 1],
      ["field 0", edicts[0]._intView, 0],
      ["field 1", edicts[0]._intView, 1],
      ["field 2", edicts[0]._intView, 2],
      ["stat 0", stats, 0],
      ["stat 31", stats, 31],
    ];
    for (const [what, view, i] of words) {
      const was = view[i];
      view[i] = was + 1;
      assert(agentHashState(stats) !== hash, what + " isn't in the hash");
      view[i] = was;
    }
    assertEqual(agentHashState(stats), hash, "put back");

    sv.time = 2.5;
    assert(agentHashState(stats) !== hash, "the time isn't in the hash");
    sv.time = 1.5;
    edicts[2].free = false; // it has no fields
    assert(agentHashState(stats) !== hash, "free isn't in the hash");
    edicts[2].free = true;

    edicts[1]._intView[0] = 99;
    assertEqual(
      agentHashState(stats),
      hash,
      "a free edict's fields are left out",
    );
    edicts[1].free = false;
    assert(agentHashState(stats) !== hash, "the fields of one in use are not");
  } finally {
    restoreVm();
    restoreSv();
  }
});

Deno.test("agent state hash: empty without a local server", () => {
  const restore = SV_TestState({ sv: { active: false } });
  try {
    assertEqual(agentHashState([]), "", "no server");
  } finally {
    restore();
  }
});
