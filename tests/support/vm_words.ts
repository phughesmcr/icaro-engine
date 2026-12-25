// Zeroed words of the VM's own classes, for a test that sets the globals or
// an accessor without loading a progs.

import { EdictFieldAccessor } from "../../src/vm/progs.ts";
import { GlobalVars, GLOBALVARS_COUNT } from "../../src/vm/progdefs.ts";

/** `count` words, all 0 */
export function zeroedWords(count: number): EdictFieldAccessor {
  return new EdictFieldAccessor(new ArrayBuffer(count * 4), 0, count);
}

/** The system globals (progdefs.h globalvars_t), all 0 */
export function zeroedGlobals(): GlobalVars {
  return new GlobalVars(zeroedWords(GLOBALVARS_COUNT));
}
