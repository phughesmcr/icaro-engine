// localClient() (src/core/host/local_client.ts): what the server and the save
// code read of the player at this machine.

import { assertEqual } from "../../support/assert.js";

const { localClient, setLocalClient } = await import(
  "../../../src/core/host/local_client.ts"
);
const { client_host_state } = await import(
  "../../../src/core/host/client_host.ts"
);
const { key_state } = await import("../../../src/core/keys/key_state.ts");
const { key_game, key_console } = await import(
  "../../../src/core/keys/keys.ts"
);
const { STAT_MONSTERS, STAT_TOTALMONSTERS } = await import(
  "../../../src/core/common/engine_defs.ts"
);

function withClient(host, fn) {
  const savedHost = client_host_state.host;
  const savedDest = key_state.key_dest;
  client_host_state.host = host;
  try {
    fn();
  } finally {
    client_host_state.host = savedHost;
    key_state.key_dest = savedDest;
    setLocalClient(null);
  }
}

Deno.test("with no client the server sees no one, always in the game", () => {
  withClient(null, () => {
    key_state.key_dest = key_game;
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
  const host = {
    cls: { signon: 4 },
    cl: { intermission: 1, levelname: "the Slipgate Complex", stats },
  };
  withClient(host, () => {
    key_state.key_dest = key_console;
    const local = localClient();
    assertEqual(local.present, true);
    assertEqual(local.inGame, false);
    assertEqual(local.signedOn, true);
    assertEqual(local.intermission, 1);
    assertEqual(local.levelName, "the Slipgate Complex");
    assertEqual(local.killedMonsters, 5);
    assertEqual(local.totalMonsters, 12);

    host.cls.signon = 3;
    key_state.key_dest = key_game;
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
