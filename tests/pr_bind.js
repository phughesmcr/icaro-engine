// What PR_Init does for pr_exec.js, for tests that run QuakeC without it:
// give qcvm the pr_edict.js calls pr_exec.js makes on its trace and error
// paths (PR_PrintStatement's PR_GlobalString and PR_GlobalStringNoContents,
// the NULL function error's ED_Print). pr_exec.js doesn't import
// pr_edict.js, so they are call slots PR_Init fills.

import {
  ED_Print,
  PR_GlobalString,
  PR_GlobalStringNoContents,
} from "../src/core/pr_edict.js";
import { qcvm } from "../src/core/progs_state.ts";

/**
 * Fills qcvm's pr_edict.js call slots as PR_Init does, and returns a
 * function that puts the old ones back (call it in `finally`).
 */
export function TP_InitPrEdict() {
  const old = {
    PR_GlobalString: qcvm.PR_GlobalString,
    PR_GlobalStringNoContents: qcvm.PR_GlobalStringNoContents,
    ED_Print: qcvm.ED_Print,
  };
  qcvm.PR_GlobalString = PR_GlobalString;
  qcvm.PR_GlobalStringNoContents = PR_GlobalStringNoContents;
  qcvm.ED_Print = ED_Print;
  return () => Object.assign(qcvm, old);
}
