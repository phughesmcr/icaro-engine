// parse/signon.ts: the PROTOCOL_ICARO hello.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../../support/assert.ts";
import {
  expectServerinfoError,
  lazyMapCase,
  writeHello,
} from "../../../support/server_messages.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const { clIcaro } = await import("../../../../src/client/net/parse/state.ts");
const { cl } = await import("../../../../src/client/session.ts");
const sizebuf = await import("../../../../src/net/sizebuf.ts");
const { TC_BindClient, TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
const { svSendServerinfo } = await import("../../../../src/server/signon.ts");
const { Client, sv, svs } = await import("../../../../src/server/state.ts");
const { serverState } = await import("../../../support/server_state.ts");
const { quakeGame } = await import("../../../../src/games/quake/game.ts");
await import("../../../support/client_calls.ts");
const {
  PROTOCOL_ICARO,
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_LERPFINISH,
  ICAP_OPT_PUSHSTOP,
  ICARO_REVISION,
} = await import("../../../../src/games/shared/protocol.ts");
await import("../../../support/model_bind.ts");

// The server's own serverinfo, versioned hello included (protocol.ts), read
// by the client up to the map fetch.
Deno.test("the client reads SV_SendServerinfo's versioned hello", async () => {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    edicts: sv.edicts,
    models: sv.modelPrecache,
    sounds: sv.soundPrecache,
    game: serverState.game,
  };
  const client = new Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  try {
    serverState.game = quakeGame;
    TC_BindClient(); // Quake's client half, as CL_Host_Register installs it
    svs.maxclients = 3;
    svs.clients = [client];
    sv.edicts = [{ v: { message: -1, sounds: 2 } }];
    sv.modelPrecache = [null, "maps/__lazy_missing.bsp", "progs/player.mdl"];
    sv.soundPrecache = [null, "weapons/r_exp3.wav"];
    svSendServerinfo(client);

    await lazyMapCase((m) => {
      sizebuf.szWrite(
        m,
        client.message.data.subarray(0, client.message.cursize),
        client.message.cursize,
      );
    }, () => {
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
      assertEqual(clIcaro.game, "quake", "game profile");
      assertEqual(clIcaro.required.length, 0, "required words");
      assertEqual(clIcaro.optional.length, 1, "optional words");
      assertEqual(
        clIcaro.optional[0],
        ICAP_OPT_LERPFINISH | ICAP_OPT_ENTEFFECTS | ICAP_OPT_PUSHSTOP,
        "lerpfinish, effects and pushstop",
      );
      assertEqual(cl.maxclients, 3, "maxclients after the hello");
      assertEqual(cl.gametype, 0, "gametype (coop)");
    });
  } finally {
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    sv.edicts = saved.edicts;
    sv.modelPrecache = saved.models;
    sv.soundPrecache = saved.sounds;
    serverState.game = saved.game;
  }
});

Deno.test("the versioned hello refuses a revision or game profile it can't read", () => {
  for (
    const revision of [0, ICARO_REVISION - 1, ICARO_REVISION + 1, -1]
  ) {
    expectServerinfoError(
      (m) => writeHello(m, revision, "quake", [], []),
      "Server uses Icaro revision " + revision + ", not " + ICARO_REVISION +
        (revision > ICARO_REVISION ?
          ". Reload the page." :
          ". It is from an older build: a room's host must reload the page, " +
          "a server must be updated."),
    );
  }
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "hexen2", [], []),
    "This client can't play hexen2",
  );
});

Deno.test("the versioned hello refuses unknown required capabilities, naming them", () => {
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [1 << 2], []),
    "Server uses Icaro features this client lacks (required 0:0x00000004). Update the client.",
  );
  // bit 31 reads as a negative long; word 1 is named by its index
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [0, 1 << 31, 1], []),
    "Server uses Icaro features this client lacks (required 1:0x80000000, 2:0x00000001).",
    () => assertEqual(clIcaro.required[1], 0x80000000, "word 1 unsigned"),
  );
});

Deno.test("the versioned hello carries the server's csprogs.dat identity, unsigned", () => {
  expectServerinfoError(
    (m) =>
      writeHello(m, ICARO_REVISION, "quake", [], [], 0, [0xdeadbeef | 0, 4096]),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(clIcaro.csprogsHash, 0xdeadbeef, "hash");
      assertEqual(clIcaro.csprogsSize, 4096, "size");
    },
  );
  // the next hello starts from none
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [], []),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(clIcaro.csprogsHash, 0, "hash of a server with none");
      assertEqual(clIcaro.csprogsSize, 0, "size of a server with none");
    },
  );
});

Deno.test("the versioned hello accepts empty words and unknown optional capabilities", () => {
  // reaching maxclients means the whole hello was read
  expectServerinfoError(
    (m) =>
      writeHello(m, ICARO_REVISION, "quake", [0, 0], [0xffffffff, 1 << 31]),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
      assertEqual(clIcaro.required.length, 2, "required words");
      assertEqual(clIcaro.optional.length, 2, "optional words");
      assertEqual(clIcaro.optional[0], 0xffffffff, "optional word 0");
      assertEqual(clIcaro.optional[1], 0x80000000, "optional word 1");
    },
  );

  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [], []),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(clIcaro.required.length, 0, "no required words");
      assertEqual(clIcaro.optional.length, 0, "no optional words");
    },
  );
});
