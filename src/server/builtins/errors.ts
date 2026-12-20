// Origin: WinQuake/pr_cmds.c
// Server error builtins: error() and objerror().

import { conPrintf } from "../../console/print.ts";
import { edFree } from "../../vm/edict.ts";
import { edPrint } from "../../vm/value_print.ts";
import { pfVarString } from "../../vm/builtins/core.ts";
import { prBuiltinEdict } from "../../vm/edict_mem.ts";
import { prGetString } from "../../vm/progs_strings.ts";
import { prGlobalStruct, prHostError, qcvm } from "../../vm/progs.ts";

// svs.clients and qcvm.prXfunction carry "!": a builtin runs only from loaded
// progs on a running server, and C reads them unchecked.

/**
 * This is a TERMINAL error, which will kill off the entire server.
 * Dumps self.
 *
 * error(value)
 * @see WinQuake/pr_cmds.c PF_error
 */
export function pfError(): void {
  const s = pfVarString(0);
  conPrintf(
    "======SERVER ERROR in %s:\n%s\n",
    prGetString(qcvm.prXfunction!.sName),
    s,
  );
  const ed = prBuiltinEdict(prGlobalStruct().self);
  edPrint(ed);

  prHostError("Program error");
}

/**
 * Dumps out self, then an error message. The program is aborted and self is
 * removed, but the level can continue.
 *
 * objerror(value)
 * @see WinQuake/pr_cmds.c PF_objerror
 */
export function pfObjerror(): void {
  const s = pfVarString(0);
  conPrintf(
    "======OBJECT ERROR in %s:\n%s\n",
    prGetString(qcvm.prXfunction!.sName),
    s,
  );
  const ed = prBuiltinEdict(prGlobalStruct().self);
  edPrint(ed);
  edFree(ed);

  // Deviation from id's C, which called Host_Error( "Program error" ) here
  // and ended the level. Ironwail and QuakeSpasm comment it out (johnfitz:
  // "by design, this should not be fatal"): self is freed and play goes on.
}
