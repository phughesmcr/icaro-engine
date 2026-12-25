// localClient() (src/host/local_player.ts): what the server and the save
// code read of the player at this machine.

import type { ClientHost } from "../../src/host/client_port.ts";
import { assertEqual } from "../support/assert.ts";
import { TC_ClientHost } from "../support/client_host_bind.ts";

const { localClient, setLocalClient } = await import(
  "../../src/host/local_player.ts"
);
const { clientHostState } = await import(
  "../../src/host/client_port.ts"
);
const { ClientState, ClientStatic } = await import(
  "../../src/client/session.ts"
);
const { keyState } = await import("../../src/console/keys/key_state.ts");
const { key_game, key_console } = await import(
  "../../src/platform/key_codes.ts"
);
const { STAT_MONSTERS, STAT_TOTALMONSTERS } = await import(
  "../../src/sim/limits.ts"
);

function withClient(host: ClientHost | null, fn: () => void): void {
  const savedHost = clientHostState.host;
  const savedDest = keyState.keyDest;
  clientHostState.host = host;
  try {
    fn();
  } finally {
    clientHostState.host = savedHost;
    keyState.keyDest = savedDest;
    setLocalClient(null);
  }
}

Deno.test("with no client the server sees no one, always in the game", () => {
  withClient(null, () => {
    keyState.keyDest = key_game;
    const local = localClient();
    assertEqual(local.present, false);
    assertEqual(local.inGame, true);
    assertEqual(local.signedOn, false);
    assertEqual(local.intermission, 0);
    assertEqual(local.levelName, "");
    assertEqual(local.killedMonsters, 0);
    assertEqual(local.totalMonsters, 0);
  });
});

Deno.test("the default view reads the client on this thread", () => {
  const stats = new Int32Array(32);
  stats[STAT_MONSTERS] = 5;
  stats[STAT_TOTALMONSTERS] = 12;
  const host = TC_ClientHost({
    cls: Object.assign(new ClientStatic(), { signon: 4 }),
    cl: Object.assign(new ClientState(), {
      intermission: 1,
      levelname: "the Slipgate Complex",
      stats,
    }),
  });
  withClient(host, () => {
    keyState.keyDest = key_console;
    const local = localClient();
    assertEqual(local.present, true);
    assertEqual(local.inGame, false);
    assertEqual(local.signedOn, true);
    assertEqual(local.intermission, 1);
    assertEqual(local.levelName, "the Slipgate Complex");
    assertEqual(local.killedMonsters, 5);
    assertEqual(local.totalMonsters, 12);

    host.cls.signon = 3;
    keyState.keyDest = key_game;
    assertEqual(localClient().signedOn, false);
    assertEqual(localClient().inGame, true);
  });
});

Deno.test("an installed view replaces the in-thread client", () => {
  withClient(null, () => {
    const page = {
      present: true,
      inGame: false,
      signedOn: true,
      intermission: 0,
      levelName: "start",
      killedMonsters: 0,
      totalMonsters: 3,
    };
    setLocalClient(page);
    assertEqual(localClient(), page);
    setLocalClient(null);
    assertEqual(localClient().present, false);
  });
});
