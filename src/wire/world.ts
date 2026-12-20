// Origin: Icaro
// The world queries' calls into the VM (sim/world.ts worldDeps). Both
// realms run the queries, the server on its world and CSQC on the client's,
// so wireServerCalls and wireClientCalls each call this.

import { pr_checkextension } from "../vm/progs_init.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prEdictToProg, prProgToEdict } from "../vm/edict_mem.ts";
import { prGetString } from "../vm/progs_strings.ts";
import { prGlobalStruct } from "../vm/progs.ts";
import { worldInstall } from "../sim/world_deps.ts";

/** Fills the world queries' VM record. */
export function wireWorldCalls(): void {
  worldInstall({
    prExecuteProgram,
    prEdictToProg,
    prProgToEdict,
    prGlobalStruct,
    prGetString,
    pr_checkextension,
  });
}
