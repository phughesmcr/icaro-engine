// candidates.ts: the customizer.

import { assert } from "../support/assert.ts";
import { DFunction, OFS_RETURN, OP_DONE } from "../../src/vm/opcodes.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { prExtfields } from "../../src/vm/edict.ts";
import { svWriteEntitiesToClient } from "../../src/server/entity_send.ts";
import { newServer, serverState } from "../support/server_state.ts";
import { qcvm } from "../../src/vm/progs.ts";
import {
  makeMsg,
  withSavedServer,
  withStrings,
} from "../support/sv_client_fixtures.ts";
import { statementCode } from "../support/synthetic_progs.ts";
import { zeroedGlobals } from "../support/vm_words.ts";
await import("../support/server_calls.ts");

Deno.test("customizeentityforclient hides an entity by returning 0, with self and other put back", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(3, 109);
    serverState.sv = newServer({ maxEdicts: 3, numEdicts: 3, edicts });
    sv.numEdicts = 3;
    svs.maxclients = 1;
    const savedField = prExtfields.customizeentityforclient;
    const saved = {
      prFunctions: qcvm.prFunctions,
      prGlobalStruct: qcvm.prGlobalStruct,
      prGlobalsFloat: qcvm.prGlobalsFloat,
      prGlobalsInt: qcvm.prGlobalsInt,
      prCode: qcvm.prCode,
      prBuiltins: qcvm.prBuiltins,
      prNumbuiltins: qcvm.prNumbuiltins,
    };
    const buffer = new ArrayBuffer(64 * 4);
    const result = 40; // the global the function returns
    try {
      const globalsFloat = new Float32Array(buffer);
      qcvm.prGlobalsFloat = globalsFloat;
      qcvm.prGlobalsInt = new Int32Array(buffer);
      qcvm.prGlobalStruct = Object.assign(zeroedGlobals(), {
        self: 7,
        other: 8,
      });
      // function 0 is none; function 1 starts at statement 0
      qcvm.prFunctions = [new DFunction(), new DFunction()];
      qcvm.prCode = statementCode([{ op: OP_DONE, a: result, b: 0, c: 0 }]);
      prExtfields.customizeentityforclient = 105;
      edicts[2].v.modelindex = 1;
      edicts[2].numLeafs = 1;
      edicts[2].leafnums[0] = 0;
      edicts[2]._fieldAccessor.setInt32(105, 1);

      const entitiesSent = () => {
        const client = new Client();
        svWriteEntitiesToClient(
          client,
          edicts[1],
          new Uint8Array([1]),
          makeMsg(1024),
        );
        return client.frames[0].entities.numEntities;
      };
      withStrings(() => {
        for (const shown of [0, 1]) {
          globalsFloat[result] = shown;
          const count = entitiesSent();
          assert(count === shown, `returned ${shown}, sent ${count}`);
        }

        // it is asked before the model is tested: one may give the entity its
        // model (FTEQW SV_Snapshot_BuildQ1)
        edicts[2].v.modelindex = 0;
        qcvm.prFunctions[1].firstStatement = -1;
        qcvm.prNumbuiltins = 2;
        qcvm.prBuiltins = [() => {}, () => {
          edicts[2].v.modelindex = 1;
          globalsFloat[OFS_RETURN] = 1;
        }];
        assert(entitiesSent() === 1, "a model from its customizer");
      });
      assert(qcvm.prGlobalStruct.self === 7, "self put back");
      assert(qcvm.prGlobalStruct.other === 8, "other put back");
    } finally {
      prExtfields.customizeentityforclient = savedField;
      Object.assign(qcvm, saved);
    }
  });
});
