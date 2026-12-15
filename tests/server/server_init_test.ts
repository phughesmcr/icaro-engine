// server_init.ts: the cvars and commands svInit registers, and the debug view.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { svUser } from "../../src/server/state.ts";
import { rBound } from "../../src/render/bound.ts";
import { svProtocolF } from "../../src/server/server_init.ts";
import { sv_aim } from "../../src/sim/server_cvars.ts";
// r_showbboxes' view of the server, as the page's compose passes it in
const { rSetDebugServer } = await import(
  "../../src/render/bound.ts"
);
const { svDebugServerView } = await import("../../src/server/server_init.ts");
await import("../support/server_calls.ts");
rSetDebugServer(svDebugServerView);

// QuakeSpasm and Quakespasm-Spiked's "1" ("ericw -- turn autoaim off by
// default. was 0.93"): pfAim finds no target, so shots go where the player
// looks
Deno.test("sv_aim defaults to 1, autoaim off", () => {
  assertEqual(sv_aim.string, "1", "sv_aim");
  assertEqual(sv_aim.value, 1, "sv_aim value");
});

Deno.test("sv_main gives the renderer's debug view the server's player", () => {
  const prev = svUser.svPlayer;
  const fakePlayer = {
    free: false,
    v: { origin: [0, 0, 0], view_ofs: [0, 0, 22] },
  };
  try {
    svUser.svPlayer = fakePlayer;
    assertEqual(
      rBound.rDebugserver.player(),
      fakePlayer,
      "the DebugServerView returns the active sv_player",
    );
  } finally {
    svUser.svPlayer = prev;
  }
});

Deno.test("sv_protocol answers as QuakeSpasm's but changes nothing", async () => {
  const { cmdTokenizeString } = await import(
    "../../src/console/cmd.ts"
  );
  const run = (line) => {
    const printed = [];
    conSetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
    try {
      cmdTokenizeString(line);
      svProtocolF();
    } finally {
      conSetPrintFunctions(null, null);
    }
    return printed.join("");
  };
  assertEqual(run("sv_protocol"), '"sv_protocol" is "1015"\n');
  for (const p of ["15", "666", "999"]) {
    assertEqual(
      run("sv_protocol " + p),
      "Icaro's server always sends protocol 1015; sv_protocol changes nothing\n",
    );
  }
  assertEqual(
    run("sv_protocol 1015"),
    "sv_protocol must be 15 or 666 or 999\n",
  );
  assertEqual(run("sv_protocol 15 666"), "usage: sv_protocol <protocol>\n");
});

// A server realm has no client, so nothing else builds pmove's box hull; a
// box physent's trace would never reach a leaf (#1258's Worker hang)
Deno.test("svInit builds pmove's box hull", async () => {
  const { svInit } = await import("../../src/server/server_init.ts");
  const { pmHullForBox } = await import("../../src/sim/pmove/pmove.ts");
  const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
    "../../src/sim/model/bspfile.ts"
  );
  svInit(null);
  const hull = pmHullForBox([-16, -16, -24], [16, 16, 32]);
  for (let i = 0; i < 6; i++) {
    const side = i & 1;
    assertEqual(hull.clipnodes[i].children[side], CONTENTS_EMPTY, "out " + i);
    assertEqual(
      hull.clipnodes[i].children[side ^ 1],
      i !== 5 ? i + 1 : CONTENTS_SOLID,
      "in " + i,
    );
  }
});
