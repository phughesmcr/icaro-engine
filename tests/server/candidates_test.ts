// candidates.ts: the customizer.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import { prSetStatements } from "../../src/vm/progs.ts";
import { OP_DONE } from "../../src/vm/opcodes.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import { prAllocEdicts, prExtfields } from "../../src/vm/edict.ts";
import { svWriteEntitiesToClient } from "../../src/server/entity_send.ts";
import { serverState } from "../support/server_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import {
  makeMsg,
  withSavedServer,
  withStrings,
} from "../support/sv_client_fixtures.ts";
await import("../support/server_calls.ts");

Deno.test("customizeentityforclient hides an entity by returning 0, with self and other put back", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(3, 109);
    serverState.sv = { maxEdicts: 3, numEdicts: 3, edicts };
    sv.numEdicts = 3;
    svs.maxclients = 1;
    const savedField = prExtfields.customizeentityforclient;
    const saved = {
      prFunctions: qcvm.prFunctions,
      prGlobalStruct: qcvm.prGlobalStruct,
      prGlobalsFloat: qcvm.prGlobalsFloat,
      prGlobalsInt: qcvm.prGlobalsInt,
      prStatements: qcvm.prStatements,
    };
    const buffer = new ArrayBuffer(64 * 4);
    const result = 40; // the global the function returns
    try {
      qcvm.prGlobalsFloat = new Float32Array(buffer);
      qcvm.prGlobalsInt = new Int32Array(buffer);
      qcvm.prGlobalStruct = { self: 7, other: 8 };
      qcvm.prFunctions = [null, {
        firstStatement: 0,
        parmStart: 0,
        locals: 0,
        profile: 0,
        sName: 0,
        sFile: 0,
        numparms: 0,
        parmSize: [],
      }];
      prSetStatements([{ op: OP_DONE, a: result, b: 0, c: 0 }]);
      prExtfields.customizeentityforclient = 105;
      edicts[2].v.modelindex = 1;
      edicts[2].numLeafs = 1;
      edicts[2].leafnums[0] = 0;
      edicts[2]._fieldAccessor.setInt32(105, 1);

      withStrings(() => {
        for (const shown of [0, 1]) {
          qcvm.prGlobalsFloat[result] = shown;
          const client = new Client();
          svWriteEntitiesToClient(
            client,
            edicts[1],
            new Uint8Array([1]),
            makeMsg(1024),
          );
          const count = client.frames[0].entities.numEntities;
          assert(count === shown, `returned ${shown}, sent ${count}`);
        }
      });
      assert(qcvm.prGlobalStruct.self === 7, "self put back");
      assert(qcvm.prGlobalStruct.other === 8, "other put back");
    } finally {
      prExtfields.customizeentityforclient = savedField;
      const { prStatements, ...rest } = saved;
      Object.assign(qcvm, rest);
      prSetStatements(prStatements ?? []);
    }
  });
});
