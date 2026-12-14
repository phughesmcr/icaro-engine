// Origin: Icaro
// src/vm/handlers.ts. Its call sites, with a map, are in
// tests/games/icaro/icaro_game_test.ts.

import { assertEquals } from "@std/assert";
import {
  edCallPhysics,
  edCallThink,
  edHasPhysics,
  edHasTouch,
  hdRegisterPhysics,
} from "../../src/vm/handlers.ts";
import { type Edict, progsDeps } from "../../src/vm/progs.ts";
import { qcvm } from "../../src/vm/progs_state.ts";

/** An edict with only the words and ids the handlers read */
const fake = (v: object, ids: object) =>
  ({ v, tsThink: 0, tsTouch: 0, tsPhysics: 0, ...ids }) as unknown as Edict;

/** What fn's Host_Error said, null if it had none */
function hostErrorOf(fn: () => void): string | null {
  const oldHostError = progsDeps.hostError;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  let message: string | null = null;
  progsDeps.hostError = (m: string) => {
    message = m;
    throw new Error("Host_Error");
  };
  qcvm.prGlobalStruct = { self: 0 } as typeof oldGlobalStruct;
  try {
    fn();
  } catch {
    // the stub's
  } finally {
    progsDeps.hostError = oldHostError;
    qcvm.prGlobalStruct = oldGlobalStruct;
  }
  return message;
}

Deno.test("an edict with neither a think word nor a TS think keeps PR_ExecuteProgram's NULL function Host_Error", () => {
  const oldHostError = progsDeps.hostError;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  let message: string | null = null;
  progsDeps.hostError = (m: string) => {
    message = m;
    throw new Error("Host_Error");
  };
  qcvm.prGlobalStruct = { self: 0 } as typeof oldGlobalStruct;
  try {
    try {
      edCallThink(fake({ think: 0 }, {}));
    } catch {
      // the stub's
    }
  } finally {
    progsDeps.hostError = oldHostError;
    qcvm.prGlobalStruct = oldGlobalStruct;
  }
  assertEquals(message, "PR_ExecuteProgram: NULL function");
});

Deno.test("edHasTouch: a touch word or a TS touch", () => {
  assertEquals(edHasTouch(fake({ touch: 0 }, {})), false);
  assertEquals(edHasTouch(fake({ touch: 7 }, {})), true);
  assertEquals(edHasTouch(fake({ touch: 0 }, { tsTouch: 1 })), true);
});

Deno.test("custom physics: a .customphysics word or a TS id, and a non-zero word wins", () => {
  assertEquals(edHasPhysics(fake({}, {}), 0), false);
  assertEquals(edHasPhysics(fake({}, {}), 7), true);
  assertEquals(edHasPhysics(fake({}, { tsPhysics: 1 }), 0), true);

  let ran = 0;
  const id = hdRegisterPhysics("test_handlers_physics", () => ran++);
  // a word past the program's functions: QuakeC's path is a Host_Error
  const word = qcvm.prFunctions.length + 5;
  const error = hostErrorOf(() =>
    edCallPhysics(fake({}, { tsPhysics: id }), word)
  );
  assertEquals(ran, 0, "the TS physics ran");
  assertEquals(error !== null, true, "QuakeC's word ran");
});
