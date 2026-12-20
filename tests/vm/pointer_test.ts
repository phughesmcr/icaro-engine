// pointer.ts: the addresses a program holds.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertThrows } from "@std/assert";
import {
  PRPointerError,
  prPtrGetInt,
  prPtrSetInt,
} from "../../src/vm/pointer.ts";
import { serverState } from "../support/server_state.ts";

// Not in C, whose pointer is memory. With no map there are no edicts to point
// at: the access is a bad pointer, as one past the edicts is, not a plain Error
// that kills the room.
Deno.test("an edict's address with no map loaded is a bad pointer", () => {
  const saved = serverState.sv;
  try {
    serverState.sv = { edicts: null, numEdicts: 0, maxEdicts: 0 };
    const ptr = 0x80000000 | 0;
    assertThrows(() => prPtrGetInt(ptr), PRPointerError, "bad pointer read");
    assertThrows(
      () => prPtrSetInt(ptr, 1),
      PRPointerError,
      "bad pointer write",
    );
  } finally {
    serverState.sv = saved;
  }
});
