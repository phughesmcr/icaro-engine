// Origin: Icaro
// sv_autoload 1's "Load last save? (y/n)" (Ironwail host_cmd.c Host_AutoLoad's
// SCR_ModalMessage), on the game client's screen. A server in its Worker has
// none, so it asks its page's (docs/design/server-worker.md, Save and load).

import { keyModalActive } from "../console/keys/keys.ts";
import { gameClientState } from "./game_client.ts";

/** Asks the page for the answer, in a server Worker; null elsewhere */
let askPage: ((answer: (yes: boolean) => void) => void) | null = null;

/** Web-only: a server Worker asks its page (apps/web/src/server_worker.ts) */
export function hostSetAskPage(
  ask: ((answer: (yes: boolean) => void) => void) | null,
): void {
  askPage = ask;
}

/**
 * svAutoLoad's prompt: true if it asked, and answer comes later; false with
 * no screen to ask on, as C's dedicated SCR_ModalMessage says yes.
 */
export function hostAskLoadLastSave(answer: (yes: boolean) => void): boolean {
  const client = gameClientState.client;
  if (client === null) {
    if (askPage === null) return false;
    askPage(answer);
    return true;
  }
  // the dead player's progs can queue restart again while we ask
  if (!keyModalActive()) client.modalMessage("Load last save? (y/n)", answer);
  return true;
}
