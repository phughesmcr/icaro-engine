// Custom stats (QC #232 clientstat) as the server sends them, on Icaro's own
// base: Ironwail's SV_CalcStats/SV_WriteStats and its "//st" and "//sts"
// stuffed lines. A
// server-only realm (support/server_realm.ts) with player 1 a peer; how the
// client reads the lines is in tests/client/net/parse/stufftext_test.ts.
// The realm boots once per process, so this is its own file and its tests
// run in order.

import { assertEqual, assertExists } from "../support/assert.ts";
import { changeLevel, serverRealm, step } from "../support/server_realm.ts";
import { serverPeer } from "../support/net_driver.ts";
import { prAppendString } from "../../src/vm/progs_strings.ts";
import { prEdictNum, prEdictToProg } from "../../src/vm/edict_mem.ts";
import { edFindField } from "../../src/vm/edict.ts";
import {
  ev_entity,
  ev_float,
  ev_string,
  ev_vector,
} from "../../src/vm/opcodes.ts";
import { sv, svCustomstats } from "../../src/server/state.ts";
import { MAX_CL_STATS } from "../../src/sim/limits.ts";
import { svc_updatestat } from "../../src/games/shared/protocol.ts";
import { progsDeps } from "../../src/vm/progs.ts";

const ev_ext_integer = 8;

await serverRealm({ map: "next" });
const peer = await serverPeer("custom stats");
peer.connect();

/** The offset of a field the base's progs has */
function field(name: string): number {
  const def = edFindField(name);
  assertExists(def, name);
  return def.ofs;
}

/** Registers a stat read from a player field, as pfClientstat does */
function register(idx: number, type: number, name: string) {
  svCustomstats.push({ idx, type, fld: field(name) });
}

// The values go in fields the base's QuakeC leaves alone
function setValues() {
  const e = prEdictNum(1);
  e._floatView[field("max_health")] = 12.5;
  e._floatView[field("ammo_shells")] = 7;
  e._intView[field("ideal_yaw")] = 123456789;
  e._intView[field("enemy")] = prEdictToProg(e);
  e._floatView.set([1, -2.5, 3e6], field("avelocity"));
  e._intView[field("noise")] = prAppendString('say "hi"; stats_probe');
}

function registerAll() {
  register(32, ev_float, "max_health"); // a fraction
  register(20, ev_float, "ammo_shells"); // below 32: svc_updatestat
  register(33, ev_ext_integer, "ideal_yaw");
  register(34, ev_entity, "enemy");
  register(35, ev_vector, "avelocity");
  // pfClientstat refuses strings, as every reference does
  register(50, ev_string, "noise");
}

// svc_updatestat 20, the long 7
const UPDATESTAT_20 = String.fromCharCode(svc_updatestat, 20, 7, 0, 0, 0);

/** setValues' stats in one message, as the server sends them */
function checkValues(message: string, when: string) {
  for (
    const [line, what] of [
      ["//st 32 12.5\n", "float, as %g"],
      [UPDATESTAT_20, "below 32: svc_updatestat"],
      ["//st 33 123456789\n", "integer"],
      ["//st 34 1\n", "entity number"],
      ["//st 35 1\n", "vector x"],
      ["//st 36 -2.5\n", "vector y"],
      ["//st 37 3000000\n", "vector z, whole: as an integer"],
      ["//sts 50 \"say 'hi'; stats_probe\"\n", "string, its quotes turned"],
    ]
  ) {
    assertEqual(message.includes(line), true, when + ": " + what);
  }
  assertEqual(message.includes("//st 20 "), false, when + ": 20 as a line");
}

/** The reliable messages sent to the player over `frames` frames */
function reliableMessages(frames: number) {
  peer.reliable.length = 0;
  step(frames);
  return peer.reliable.map((bytes) => String.fromCharCode(...bytes));
}

Deno.test("custom stats: nothing registered, nothing sent", () => {
  step(30);
  assertEqual(svCustomstats.length, 0, "the base registers none");
  setValues();
  assertEqual(reliableMessages(20).length, 0, "idle reliable messages");
});

Deno.test("custom stats: a round trip of each type, sent only on change", () => {
  registerAll();
  const first = reliableMessages(5);
  assertEqual(first.length, 1, "one message");
  checkValues(first[0], "first map");
  assertEqual(reliableMessages(10).length, 0, "unchanged values");

  const player = prEdictNum(1);
  player._floatView[field("max_health")] = 0;
  player._intView[field("noise")] = 0;
  const cleared = reliableMessages(5);
  assertEqual(cleared.length, 1, "one message");
  assertEqual(cleared[0].includes("//st 32 0\n"), true, "back to zero");
  assertEqual(cleared[0].includes('//sts 50 ""\n'), true, "the empty string");
  assertEqual(cleared[0].includes("//st 33 "), false, "the rest unchanged");
});

Deno.test("custom stats: a new map gets the same values again", () => {
  setValues();
  step(5);
  changeLevel("next");
  peer.signon();
  assertEqual(sv.name, "next", "map");
  assertEqual(svCustomstats.length, 0, "new progs clear the registry");
  setValues();
  registerAll();
  const sent = reliableMessages(5).join("");
  checkValues(sent, "after changelevel");
});

Deno.test("custom stats: a field outside the edict is skipped", () => {
  svCustomstats.push({ idx: 60, type: ev_float, fld: 1 << 20 });
  svCustomstats.push({ idx: 61, type: ev_float, fld: -1 });
  // a vector in the last slot writes nothing past the array
  register(MAX_CL_STATS - 1, ev_vector, "avelocity");
  const sent = reliableMessages(5).join("");
  assertEqual(sent.includes("//st 60 "), false, "past the edict");
  assertEqual(sent.includes("//st 61 "), false, "negative");
  assertEqual(
    sent.includes("//st " + (MAX_CL_STATS - 1) + " 1\n"),
    true,
    "the last stat",
  );
  assertEqual(sent.includes("//st " + MAX_CL_STATS + " "), false, "past it");
});

// Last: hostError ends the game
Deno.test("custom stats: an entity stat that names no edict is a Host_Error", () => {
  const ofs = field("enemy");
  const ints = prEdictNum(1)._intView;
  const oldEnemy = ints[ofs];
  const oldHostError = progsDeps.hostError;
  const errors: string[] = [];
  progsDeps.hostError = (message) => {
    errors.push(message);
    throw new Error(message);
  };
  svCustomstats.length = 0;
  register(34, ev_entity, "enemy");
  ints[ofs] = 1 << 20;
  try {
    step(2);
  } catch (_) {
    // the frame ends with the hostError
  } finally {
    progsDeps.hostError = oldHostError;
    ints[ofs] = oldEnemy;
    svCustomstats.length = 0;
  }
  assertEqual(errors[0], "prNumForEdict: bad pointer", "the error");
});
