// Phase 4E: the engine boots and
// runs a map with a stub GameModule (src/game-api/game_module.ts) and no src/games/
// code. The test brings the server up as apps/room-server/game_server.ts's
// Host_Init_Server does, minus the network, with no ClientHost
// (src/host/client_port.ts), so it is a dedicated server. The map is Icaro's
// base's (docs/wiki/base-content.md), so no data folder is needed. The stub's
// progs.dat is built here in memory: the engine's field layout (EntVars and
// GlobalVars from progdefs.ts), empty functions for every entry point the
// server calls, a worldspawn and a StartFrame that counts frames. A second test
// walks this file's import graph and fails if it reaches src/games/.

import { svWriteQuakeClientdata } from "../../src/server/client_data.ts";
import { QUAKE_CLIENTDATA_FIELDS } from "../../src/net/protocol/snapshot_state.ts";
import { assert } from "../support/assert.ts";
import type { GameModule } from "../../src/game-api/game_module.ts";
import { analyse } from "../../tools/layer_graph.js";
import { gameChains, reachableFrom } from "../support/import_graph.ts";
import { comAddPack, comEnsureFile } from "../../src/fs/game_files.ts";
import { comInitArgv } from "../../src/console/args.ts";
import { locInit } from "../../src/console/loc.ts";
import {
  cbufExecute,
  cbufInit,
  cmdFindCommand,
  cmdInit,
} from "../../src/console/cmd.ts";
import { hostInitCommands } from "../../src/host/commands/register.ts";
import { campaign, horde, sv_cheats } from "../../src/sim/rules_cvars.ts";
import { cvarRegisterVariable } from "../../src/console/cvar.ts";
import { serverState } from "../support/server_state.ts";
import { clientHostState } from "../../src/host/client_port.ts";
import { memoryInit } from "../../src/console/flush_command.ts";
import { prInit } from "../../src/vm/progs_init.ts";
import {
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../src/server/builtins/server_builtins.ts";
import { serverFrame } from "../../src/server/server_frame.ts";
import { svInit } from "../../src/server/server_init.ts";
import { svSpawnServer } from "../../src/server/spawn.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import { ENTVARS_COUNT, entVarsFields } from "../../src/vm/entvars.ts";
import { GLOBALVARS_COUNT, globalVarsFields } from "../../src/vm/progdefs.ts";
import {
  ev_entity,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
  ev_void,
  MAX_PARMS,
  OFS_PARM0,
  OP_ADD_F,
  OP_CALL1,
  OP_DONE,
  OP_STORE_S,
  PROG_VERSION,
} from "../../src/vm/opcodes.ts";
import { modInit, rInitTextures } from "../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../src/sim/model/known.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { required } from "../support/required.ts";
import { TD_MountBase } from "../support/test_data.ts";
import { handPack } from "../support/hand_pack.ts";
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

const ROOT = decodeURIComponent(new URL("../../", import.meta.url).pathname);
const SELF = "tests/game-api/stub_game_test.ts";

// Not progdefs.ts's PROGHEADER_CRC, so a progs.dat built for Quake's
// profile would be refused: the check prLoadProgs makes is the stub's
const STUB_CRC = 0x5eb0;

/** The stub game: no commands but one, no rooms, Quake's builtin numbers. */
const stubGame: GameModule = {
  manifest: {
    name: "stub",
    protocolId: "stub",
    defaultCfg: null,
    progs: { headerCrc: STUB_CRC, checkextensionCvar: null },
    commands: ["stub_game"],
    physicsSounds: { landSound: null, splashSound: null },
  },
  progs: {
    headerCrc: STUB_CRC,
    // The engine's builtin table (server_builtins.ts, core), whose numbers are the
    // QuakeC ABI. The stub calls one builtin: precache_model (#20).
    initBuiltins: prInitBuiltins,
    initProgsBuiltins: prInitProgsBuiltins,
    checkextensionCvar: null,
  },
  assets: { playerModel: null },
  roomRules: null,
  commands: { stub_game: () => {} },
  clientdataFields: QUAKE_CLIENTDATA_FIELDS,
  writeClientdata: svWriteQuakeClientdata,
};

// The stub progs.dat's globals, after GlobalVars's last (SetChangeParms, 91)
const G_FRAMES = GLOBALVARS_COUNT; // float: StartFrame adds 1
const G_ONE = G_FRAMES + 1; // float 1
const G_MDL = G_FRAMES + 2; // string "progs/player.mdl"
const G_PRECACHE = G_FRAMES + 3; // function precache_model
const NUM_GLOBALS = G_FRAMES + 4;

// GlobalVars's entry points, after main (82): every one an empty function
const ENTRY_POINTS = [
  "main",
  "StartFrame",
  "PlayerPreThink",
  "PlayerPostThink",
  "ClientKill",
  "ClientConnect",
  "PutClientInServer",
  "ClientDisconnect",
  "SetNewParms",
  "SetChangeParms",
];

const DEF_TYPES = {
  float: ev_float,
  vec3: ev_vector,
  string: ev_string,
  func: ev_function,
  int: ev_entity,
};

/** A globaldef or fielddef */
type Def = [type: number, ofs: number, name: string];

/**
 * Builds the stub's progs.dat (pr_comp.h dprograms_t, version 6): the engine
 * field layout, a worldspawn that precaches a model, to show that it ran (the
 * engine asks for none), a StartFrame that counts frames in
 * G_FRAMES, and an empty function for each other entry point.
 */
function buildStubProgs() {
  // Strings: offset 0 is ""
  const strings = [0];
  const stringOfs = new Map([["", 0]]);
  const str = (s: string): number => {
    let ofs = stringOfs.get(s);
    if (ofs === undefined) {
      ofs = strings.length;
      stringOfs.set(s, ofs);
      for (let i = 0; i < s.length; i++) strings.push(s.charCodeAt(i));
      strings.push(0);
    }
    return ofs;
  };

  // Statements: [op, a, b, c]. Statement 0 is never run.
  const statements = [
    [OP_DONE, 0, 0, 0],
    // 1: an empty function
    [OP_DONE, 0, 0, 0],
    // 2: worldspawn: precache_model("progs/player.mdl")
    [OP_STORE_S, G_MDL, OFS_PARM0, 0],
    [OP_CALL1, G_PRECACHE, 0, 0],
    [OP_DONE, 0, 0, 0],
    // 5: StartFrame: frames = frames + 1
    [OP_ADD_F, G_FRAMES, G_ONE, G_FRAMES],
    [OP_DONE, 0, 0, 0],
  ];
  const EMPTY = 1;
  const WORLDSPAWN = 2;
  const START_FRAME = 5;

  // Functions: [firstStatement, name, numparms]. 0 is the null function.
  const functions: [first: number, name: string, numparms: number][] = [
    [0, "", 0],
    [-20, "precache_model", 1],
  ];
  const PRECACHE_FN = 1;
  const entryFn = new Map<string, number>();
  for (const name of ENTRY_POINTS) {
    entryFn.set(name, functions.length);
    functions.push([name === "StartFrame" ? START_FRAME : EMPTY, name, 0]);
  }
  functions.push([WORLDSPAWN, "worldspawn", 0]);

  // Globals and their defs: [type, ofs, name]
  const globals = new ArrayBuffer(NUM_GLOBALS * 4);
  const gi = new Int32Array(globals);
  const gf = new Float32Array(globals);
  const globaldefs: Def[] = [[ev_void, 0, ""]];
  for (const [name, ofs, type] of globalVarsFields) {
    globaldefs.push([DEF_TYPES[type], ofs, name]);
    if (type === "func") gi[ofs] = required(entryFn.get(name), name);
  }
  globaldefs.push([ev_float, G_FRAMES, "stub_frames"]);
  globaldefs.push([ev_float, G_ONE, "stub_one"]);
  globaldefs.push([ev_string, G_MDL, "stub_player_mdl"]);
  globaldefs.push([ev_function, G_PRECACHE, "precache_model"]);
  gf[G_ONE] = 1;
  gi[G_MDL] = str("progs/player.mdl");
  gi[G_PRECACHE] = PRECACHE_FN;

  const fielddefs: Def[] = [[ev_void, 0, ""]];
  for (const [name, ofs, , type] of entVarsFields) {
    fielddefs.push([DEF_TYPES[type], ofs, name]);
  }

  // Intern every name before the string table is laid out
  for (const f of functions) str(f[1]);
  for (const d of globaldefs) str(d[2]);
  for (const d of fielddefs) str(d[2]);
  str("stub.qc");

  const HEADER = 60;
  const ofsStatements = HEADER;
  const ofsGlobaldefs = ofsStatements + statements.length * 8;
  const ofsFielddefs = ofsGlobaldefs + globaldefs.length * 8;
  const ofsFunctions = ofsFielddefs + fielddefs.length * 8;
  const ofsStrings = ofsFunctions + functions.length * (28 + MAX_PARMS);
  const ofsGlobals = (ofsStrings + strings.length + 3) & ~3;
  const size = ofsGlobals + NUM_GLOBALS * 4;

  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const header = [
    PROG_VERSION,
    STUB_CRC,
    ofsStatements,
    statements.length,
    ofsGlobaldefs,
    globaldefs.length,
    ofsFielddefs,
    fielddefs.length,
    ofsFunctions,
    functions.length,
    ofsStrings,
    strings.length,
    ofsGlobals,
    NUM_GLOBALS,
    ENTVARS_COUNT,
  ];
  header.forEach((v, i) => dv.setInt32(i * 4, v, true));

  let o = ofsStatements;
  for (const [op, a, b, c] of statements) {
    dv.setUint16(o, op, true);
    dv.setInt16(o + 2, a, true);
    dv.setInt16(o + 4, b, true);
    dv.setInt16(o + 6, c, true);
    o += 8;
  }
  for (const defs of [globaldefs, fielddefs]) {
    for (const [type, ofs, name] of defs) {
      dv.setUint16(o, type, true);
      dv.setUint16(o + 2, ofs, true);
      dv.setInt32(o + 4, str(name), true);
      o += 8;
    }
  }
  for (const [first, name, numparms] of functions) {
    dv.setInt32(o, first, true);
    dv.setInt32(o + 4, NUM_GLOBALS, true); // parmStart
    dv.setInt32(o + 8, 0, true); // locals
    dv.setInt32(o + 12, 0, true); // profile
    dv.setInt32(o + 16, str(name), true);
    dv.setInt32(o + 20, str("stub.qc"), true);
    dv.setInt32(o + 24, numparms, true);
    if (numparms > 0) bytes[o + 28] = 1; // parmSize[0]: a string
    o += 28 + MAX_PARMS;
  }
  bytes.set(strings, ofsStrings);
  bytes.set(new Uint8Array(globals), ofsGlobals);
  return { bytes, numfunctions: functions.length };
}

Deno.test({
  name: "a stub game boots a dedicated server and runs a map",
  async fn() {
    const realLog = console.log;
    const global = globalThis as { __ICARO_QUIET_LOGS?: boolean };
    const quiet = global.__ICARO_QUIET_LOGS;
    global.__ICARO_QUIET_LOGS = true;
    console.log = () => {};
    try {
      // apps/room-server/game_server.ts Host_Init_Server, with the stub game and no
      // network
      comInitArgv(["stub_game_test"]);
      serverState.game = stubGame;
      memoryInit();
      cbufInit();
      cmdInit(stubGame.manifest.defaultCfg);
      hostInitCommands(stubGame);
      modSetLoadClientAssets(false);
      svs.maxclients = 1;
      svs.maxclientslimit = 1;
      svs.clients = [new Client()];
      prInit(stubGame.progs);
      modInit();
      rInitTextures();
      svInit(stubGame);
      cvarRegisterVariable(campaign);
      cvarRegisterVariable(horde);
      cvarRegisterVariable(sv_cheats);

      await TD_MountBase();
      locInit();
      // Mounted last, so its progs.dat is found before the base's
      const progs = buildStubProgs();
      comAddPack(handPack({
        files: [{ name: "progs.dat", filepos: 0, filelen: progs.bytes.length }],
        data: progs.bytes.buffer,
      }));

      assert(clientHostState.host === null, "a ClientHost is installed");
      assert(
        cmdFindCommand("stub_game") !== null,
        "Host_InitCommands didn't register the stub's command",
      );

      const map = GD_BASE_MAPS.hub;
      assert(
        await comEnsureFile("maps/" + map + ".bsp") === true,
        "maps/" + map + ".bsp missing",
      );
      svSpawnServer(map);
      assert(sv.active === true, "could not spawn " + map);
      const worldmodel = required(sv.worldmodel, "a world model");
      assert(
        worldmodel.name === "maps/" + map + ".bsp",
        "world model " + worldmodel.name,
      );

      // The stub's progs.dat is the one loaded, not the pak's
      const loaded = required(qcvm.progs, "a progs.dat");
      assert(loaded.crc === STUB_CRC, "progs.dat crc " + loaded.crc);
      assert(
        loaded.numfunctions === progs.numfunctions,
        "progs.dat has " + loaded.numfunctions + " functions",
      );
      // worldspawn ran (its precache), and no other entity had a spawn
      // function, so only the world and the client slot are left
      assert(
        sv.modelPrecache.includes("progs/player.mdl"),
        "worldspawn didn't precache progs/player.mdl",
      );
      const edicts = required(sv.edicts, "edicts");
      let live = 0;
      for (let e = 0; e < sv.numEdicts; e++) {
        if (edicts[e].free !== true) live++;
      }
      assert(live === 2, live + " live edicts, expected the world and 1 slot");
      // svSpawnServer's two settling frames ran StartFrame
      assert(
        qcvm.prGlobalsFloat[G_FRAMES] === 2,
        "StartFrame ran " + qcvm.prGlobalsFloat[G_FRAMES] + " times",
      );

      // the server's frame, as every host runs it
      const FRAMES = 10;
      const t0 = sv.time;
      hostTiming.hostFrametime = 0.1;
      for (let f = 0; f < FRAMES; f++) {
        cbufExecute();
        serverFrame();
      }
      assert(sv.active === true, "the server stopped");
      assert(
        Math.abs(sv.time - (t0 + FRAMES * 0.1)) < 1e-6,
        "sv.time went from " + t0 + " to " + sv.time,
      );
      assert(
        qcvm.prGlobalsFloat[G_FRAMES] === 2 + FRAMES,
        "StartFrame ran " + qcvm.prGlobalsFloat[G_FRAMES] + " times",
      );
      assert(clientHostState.host === null, "a ClientHost was installed");
    } finally {
      console.log = realLog;
      global.__ICARO_QUIET_LOGS = quiet;
    }
  },
});

Deno.test("the stub game test's import graph has no src/games/ module", () => {
  const graph = analyse();
  const self = Deno.readTextFileSync(ROOT + SELF);
  const seen = reachableFrom(graph, SELF, self);

  // The walk itself works: it reaches the server, the host and the tests/
  // helper's own imports
  for (
    const f of [
      "src/host/startup.ts",
      "src/server/spawn.ts",
      "tests/support/test_data.ts",
      "src/fs/game_files.ts",
      "src/platform/deno/game_data.ts",
    ]
  ) {
    assert(seen.has(f), "the walk from " + SELF + " misses " + f);
  }

  const bad = gameChains(seen);
  if (bad.length > 0) {
    throw new Error(
      "game modules in the stub game test's graph:\n  " + bad.join("\n  "),
    );
  }

  // The check catches a game import, directly and through a tests/ file
  const direct = gameChains(reachableFrom(
    graph,
    SELF,
    self + '\nimport { quakeGame } from "../../src/games/quake/game.ts";\n',
  ));
  assert(
    direct.includes(SELF + " -> src/games/quake/game.ts"),
    "a direct import of game.ts went unnoticed: " + direct.join(", "),
  );
  const viaTest = gameChains(reachableFrom(
    graph,
    SELF,
    self + '\nimport "../server/determinism_test.ts";\n',
  ));
  assert(
    viaTest.some((c) =>
      c.startsWith(SELF + " -> tests/server/determinism_test.ts -> ")
    ),
    "a game import through a tests/ file went unnoticed: " +
      viaTest.join(", "),
  );
});
