// builtins/level.ts: ex_finaleFinished, which the rerelease's endings poll
// before they run the credits.

import { assertEquals } from "@std/assert";
import { pfFinalefinished } from "../../../src/server/builtins/level.ts";
import { Client, svs } from "../../../src/server/state.ts";
import { OFS_RETURN } from "../../../src/vm/opcodes.ts";
import { qcvm } from "../../../src/vm/progs.ts";

const BUTTON_ATTACK = 1;
const BUTTON_JUMP = 2;

/** What ex_finaleFinished returns with these clients on the server. */
function finaleFinished(
  ...players: readonly { readonly active: boolean; readonly buttons: number }[]
): number {
  const { clients, maxclients } = svs;
  const globals = qcvm.prGlobalsFloat;
  svs.clients = players.map(({ active, buttons }) => {
    const client = new Client();
    client.active = active;
    client.move.last.buttons = buttons;
    return client;
  });
  svs.maxclients = players.length;
  qcvm.prGlobalsFloat = new Float32Array(OFS_RETURN + 1).fill(NaN);
  try {
    pfFinalefinished();
    return qcvm.prGlobalsFloat[OFS_RETURN];
  } finally {
    svs.clients = clients;
    svs.maxclients = maxclients;
    qcvm.prGlobalsFloat = globals;
  }
}

Deno.test("ex_finaleFinished is true once any player holds attack", () => {
  const idle = { active: true, buttons: 0 };
  const jumping = { active: true, buttons: BUTTON_JUMP };
  const attacking = { active: true, buttons: BUTTON_ATTACK | BUTTON_JUMP };
  const gone = { active: false, buttons: BUTTON_ATTACK };

  assertEquals(finaleFinished(idle, jumping), 0, "nobody attacks");
  assertEquals(finaleFinished(idle, attacking), 1, "the second player does");
  assertEquals(finaleFinished(idle, gone), 0, "one who left while attacking");
});
