// Origin: Icaro
// The world queries' calls into the VM (server/world.ts worldDeps). Both
// realms run the queries, the server on its world and CSQC on the client's,
// so wireServerCalls and wireClientCalls each call this.

import { pr_checkextension } from "../vm/builtins/core.ts";
import { edCallTouch, edHasTouch } from "../vm/handlers.ts";
import { prEdictToProg, prGetString, prProgToEdict } from "../vm/progs.ts";
import { prGlobalStruct } from "../vm/progs_state.ts";
import { worldInstall } from "../server/world.ts";

/** Fills the world queries' VM record. */
export function wireWorldCalls(): void {
  worldInstall({
    edHasTouch,
    edCallTouch,
    prEdictToProg,
    prProgToEdict,
    prGlobalStruct,
    prGetString,
    pr_checkextension,
  });
}
