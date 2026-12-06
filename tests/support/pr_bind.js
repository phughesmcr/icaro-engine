// What PR_Init does for pr_exec.ts, for tests that run QuakeC without it:
// give pr_profile the pr_edict.ts calls pr_exec.ts makes on its trace and
// error paths (PR_PrintStatement's PR_GlobalString and
// PR_GlobalStringNoContents, the NULL function error's ED_Print). pr_exec.ts
// doesn't import pr_edict.ts, so they are call slots PR_Init fills.

import {
  ED_Print,
  PR_GlobalString,
  PR_GlobalStringNoContents,
} from "../../src/core/progs/pr_edict.ts";
import { pr_profile } from "../../src/core/progs/progs.ts";

/**
 * Fills pr_profile's pr_edict.ts call slots as PR_Init does, and returns a
 * function that puts the old ones back (call it in `finally`).
 */
export function TP_InitPrEdict() {
  const old = {
    PR_GlobalString: pr_profile.PR_GlobalString,
    PR_GlobalStringNoContents: pr_profile.PR_GlobalStringNoContents,
    ED_Print: pr_profile.ED_Print,
  };
  pr_profile.PR_GlobalString = PR_GlobalString;
  pr_profile.PR_GlobalStringNoContents = PR_GlobalStringNoContents;
  pr_profile.ED_Print = ED_Print;
  return () => Object.assign(pr_profile, old);
}
