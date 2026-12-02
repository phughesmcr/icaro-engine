// Phase 4E (docs/architecture-plan.md): the engine boots and runs a map with
// a stub GameModule (src/core/game_module.ts) and no src/games/ code. The
// test brings the server up as server/game_server.js's Host_Init_Server
// does, minus the network, with no ClientHost (src/core/client_host.ts), so
// it is a dedicated server. The stub's progs.dat is built here in memory:
// the engine's field layout (entvars_t and globalvars_t from progdefs.ts),
// empty functions for every entry point the server calls, a worldspawn and a
// StartFrame that counts frames. A second test walks this file's import
// graph and fails if it reaches src/games/.

import { parse } from "@babel/parser";
import { analyse } from "../tools/layer_graph.js";
import {
  COM_AddPack,
  COM_EnsureFile,
  COM_SetLooseFileBasePaths,
} from "../src/core/pak.ts";
import { COM_InitArgv, LOC_Init } from "../src/core/common.ts";
import {
  Cbuf_Execute,
  Cbuf_Init,
  Cmd_AddCommand,
  Cmd_FindCommand,
  Cmd_Init,
} from "../src/core/cmd.ts";
import { Host_InitCommands } from "../src/core/host_cmd.ts";
import { campaign, horde, sv_cheats } from "../src/core/host.ts";
import { Cvar_RegisterVariable } from "../src/core/cvar.ts";
import { server_context } from "../src/core/server_context.ts";
import { client_host_state } from "../src/core/client_host.ts";
import { Memory_Init } from "../src/core/zone.ts";
import { PR_Init } from "../src/core/pr_edict.ts";
import {
  PR_InitBuiltins,
  PR_InitProgsBuiltins,
} from "../src/core/server/pr_cmds.ts";
import {
  SV_ClearDatagram,
  SV_Init,
  SV_SendClientMessages,
  SV_SpawnServer,
} from "../src/core/server/sv_main.ts";
import { SV_Physics } from "../src/core/server/sv_phys.ts";
import { SV_RunClients } from "../src/core/server/sv_user.ts";
import { client_t, sv, svs } from "../src/core/server/server.ts";
import {
  ENTVARS_COUNT,
  entvars_t_fields,
  globalvars_t_fields,
} from "../src/core/server/progdefs.ts";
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
} from "../src/core/pr_comp.ts";
import {
  Mod_Init,
  Mod_SetLoadClientAssets,
  R_InitTextures,
} from "../src/core/model.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { host_timing } from "../src/core/host_state.ts";
import {
  GD_DATA_DIR,
  GD_ID1_DIR,
  GD_MAPS,
  GD_PAK_PATH,
} from "../server/game_data.js";
import { TD_Mount } from "./test_data.js";

function assert(cond, message) {
  if (cond !== true) {
    throw new Error(message);
  }
}

const ROOT = decodeURIComponent(new URL("../", import.meta.url).pathname);
const SELF = "tests/stub_game_test.js";

// Not progdefs.ts's PROGHEADER_CRC, so a progs.dat built for Quake's
// profile would be refused: the check PR_LoadProgs makes is the stub's
const STUB_CRC = 0x5eb0;

/** The stub game: no commands but one, no rooms, Quake's builtin numbers. */
const stubGame = {
  name: "stub",
  protocolId: "stub",
  progs: {
    headerCrc: STUB_CRC,
    // The engine's builtin table (pr_cmds.ts, core), whose numbers are the
    // QuakeC ABI. The stub calls one builtin: precache_model (#20).
    initBuiltins: PR_InitBuiltins,
    initProgsBuiltins: PR_InitProgsBuiltins,
    checkextensionCvar: null,
  },
  defaultCfg: null,
  roomRules: null,
  initCommands() {
    Cmd_AddCommand("stub_game", () => {});
  },
};

// The stub progs.dat's globals, after globalvars_t's last (SetChangeParms, 91)
const G_FRAMES = globalvars_t_fields.at(-1)[1] + 1; // float: StartFrame adds 1
const G_ONE = G_FRAMES + 1; // float 1
const G_MDL = G_FRAMES + 2; // string "progs/player.mdl"
const G_PRECACHE = G_FRAMES + 3; // function precache_model
const NUM_GLOBALS = G_FRAMES + 4;

// globalvars_t's entry points, after main (82): every one an empty function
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

/**
 * Builds the stub's progs.dat (pr_comp.h dprograms_t, version 6): the engine
 * field layout, a worldspawn that precaches progs/player.mdl (SV_CreateBaseline
 * looks it up for every client slot), a StartFrame that counts frames in
 * G_FRAMES, and an empty function for each other entry point.
 */
function buildStubProgs() {
  // Strings: offset 0 is ""
  const strings = [0];
  const stringOfs = new Map([["", 0]]);
  const str = (s) => {
    if (!stringOfs.has(s)) {
      stringOfs.set(s, strings.length);
      for (let i = 0; i < s.length; i++) strings.push(s.charCodeAt(i));
      strings.push(0);
    }
    return stringOfs.get(s);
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

  // Functions: [first_statement, name, numparms]. 0 is the null function.
  const functions = [[0, "", 0], [-20, "precache_model", 1]];
  const PRECACHE_FN = 1;
  const entryFn = new Map();
  for (const name of ENTRY_POINTS) {
    entryFn.set(name, functions.length);
    functions.push([name === "StartFrame" ? START_FRAME : EMPTY, name, 0]);
  }
  functions.push([WORLDSPAWN, "worldspawn", 0]);

  // Globals and their defs: [type, ofs, name]
  const globals = new ArrayBuffer(NUM_GLOBALS * 4);
  const gi = new Int32Array(globals);
  const gf = new Float32Array(globals);
  const globaldefs = [[ev_void, 0, ""]];
  for (const [name, ofs, type] of globalvars_t_fields) {
    globaldefs.push([DEF_TYPES[type], ofs, name]);
    if (type === "func") gi[ofs] = entryFn.get(name);
  }
  globaldefs.push([ev_float, G_FRAMES, "stub_frames"]);
  globaldefs.push([ev_float, G_ONE, "stub_one"]);
  globaldefs.push([ev_string, G_MDL, "stub_player_mdl"]);
  globaldefs.push([ev_function, G_PRECACHE, "precache_model"]);
  gf[G_ONE] = 1;
  gi[G_MDL] = str("progs/player.mdl");
  gi[G_PRECACHE] = PRECACHE_FN;

  const fielddefs = [[ev_void, 0, ""]];
  for (const [name, ofs, , type] of entvars_t_fields) {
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
    dv.setInt32(o + 4, NUM_GLOBALS, true); // parm_start
    dv.setInt32(o + 8, 0, true); // locals
    dv.setInt32(o + 12, 0, true); // profile
    dv.setInt32(o + 16, str(name), true);
    dv.setInt32(o + 20, str("stub.qc"), true);
    dv.setInt32(o + 24, numparms, true);
    if (numparms > 0) bytes[o + 28] = 1; // parm_size[0]: a string
    o += 28 + MAX_PARMS;
  }
  bytes.set(strings, ofsStrings);
  bytes.set(new Uint8Array(globals), ofsGlobals);
  return { bytes, numfunctions: functions.length };
}

const haveLibreQuake = (() => {
  try {
    return Deno.statSync(GD_PAK_PATH).isFile;
  } catch {
    return false;
  }
})();

Deno.test({
  name: "a stub game boots a dedicated server and runs a LibreQuake map",
  ignore: !haveLibreQuake,
  async fn() {
    const realLog = console.log;
    const quiet = globalThis.__ICARO_QUIET_LOGS;
    globalThis.__ICARO_QUIET_LOGS = true;
    console.log = () => {};
    try {
      // server/game_server.js Host_Init_Server, with the stub game and no
      // network
      COM_InitArgv(["stub_game_test"]);
      server_context.game = stubGame;
      Memory_Init();
      Cbuf_Init();
      Cmd_Init(stubGame.defaultCfg);
      Host_InitCommands(stubGame);
      Mod_SetLoadClientAssets(false);
      svs.maxclients = 1;
      svs.maxclientslimit = 1;
      svs.clients = [new client_t()];
      PR_Init(stubGame.progs);
      Mod_Init();
      R_InitTextures();
      SV_Init();
      Cvar_RegisterVariable(campaign);
      Cvar_RegisterVariable(horde);
      Cvar_RegisterVariable(sv_cheats);

      await TD_Mount();
      LOC_Init();
      const staticDir = GD_DATA_DIR + "id1/"; // id1's loose files
      COM_SetLooseFileBasePaths([
        ...(GD_ID1_DIR !== staticDir ? [GD_ID1_DIR] : []),
        staticDir,
      ]);
      // Mounted last, so its progs.dat is found before LibreQuake's
      const progs = buildStubProgs();
      COM_AddPack({
        files: [{ name: "progs.dat", filepos: 0, filelen: progs.bytes.length }],
        data: progs.bytes.buffer,
      });

      assert(client_host_state.host === null, "a ClientHost is installed");
      assert(
        Cmd_FindCommand("stub_game") !== null,
        "Host_InitCommands didn't call the stub's initCommands",
      );

      const map = GD_MAPS.level;
      assert(
        await COM_EnsureFile("maps/" + map + ".bsp") === true,
        "maps/" + map + ".bsp missing",
      );
      SV_SpawnServer(map);
      assert(sv.active === true, "could not spawn " + map);
      assert(
        sv.worldmodel.name === "maps/" + map + ".bsp",
        "world model " + sv.worldmodel.name,
      );

      // The stub's progs.dat is the one loaded, not the pak's
      assert(qcvm.progs.crc === STUB_CRC, "progs.dat crc " + qcvm.progs.crc);
      assert(
        qcvm.progs.numfunctions === progs.numfunctions,
        "progs.dat has " + qcvm.progs.numfunctions + " functions",
      );
      // worldspawn ran (its precache), and no other entity had a spawn
      // function, so only the world and the client slot are left
      assert(
        sv.model_precache.includes("progs/player.mdl"),
        "worldspawn didn't precache progs/player.mdl",
      );
      let live = 0;
      for (let e = 0; e < sv.num_edicts; e++) {
        if (sv.edicts[e].free !== true) live++;
      }
      assert(live === 2, live + " live edicts, expected the world and 1 slot");
      // SV_SpawnServer's two settling frames ran StartFrame
      assert(
        qcvm.pr_globals_float[G_FRAMES] === 2,
        "StartFrame ran " + qcvm.pr_globals_float[G_FRAMES] + " times",
      );

      // game_server.js Host_ServerFrame, without the network
      const FRAMES = 10;
      const t0 = sv.time;
      host_timing.host_frametime = 0.1;
      for (let f = 0; f < FRAMES; f++) {
        SV_ClearDatagram();
        Cbuf_Execute();
        SV_RunClients();
        SV_Physics();
        SV_SendClientMessages();
      }
      assert(sv.active === true, "the server stopped");
      assert(
        Math.abs(sv.time - (t0 + FRAMES * 0.1)) < 1e-6,
        "sv.time went from " + t0 + " to " + sv.time,
      );
      assert(
        qcvm.pr_globals_float[G_FRAMES] === 2 + FRAMES,
        "StartFrame ran " + qcvm.pr_globals_float[G_FRAMES] + " times",
      );
      assert(client_host_state.host === null, "a ClientHost was installed");
    } finally {
      console.log = realLog;
      globalThis.__ICARO_QUIET_LOGS = quiet;
    }
  },
});

/** A file's relative imports: static, re-exports and string-literal import(). */
function relativeImports(path, text) {
  const ast = parse(text, {
    sourceType: "module",
    plugins: path.endsWith(".ts") ? ["typescript"] : [],
  });
  const specs = [];
  for (const n of ast.program.body) {
    if (n.type === "ImportDeclaration" && n.importKind !== "type") {
      specs.push(n.source.value);
    } else if (
      (n.type === "ExportAllDeclaration" ||
        n.type === "ExportNamedDeclaration") &&
      n.source !== null && n.source !== undefined && n.exportKind !== "type"
    ) {
      specs.push(n.source.value);
    }
  }
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const c of node) visit(c);
      return;
    }
    if (
      node.type === "ImportExpression" && node.source.type === "StringLiteral"
    ) {
      specs.push(node.source.value);
    }
    for (const k in node) {
      if (k !== "loc" && k !== "start" && k !== "end") visit(node[k]);
    }
  };
  visit(ast.program);
  const out = [];
  for (const spec of specs) {
    if (!spec.startsWith("./") && !spec.startsWith("../")) continue;
    const parts = path.split("/").slice(0, -1);
    for (const s of spec.split("/")) {
      if (s === "..") parts.pop();
      else if (s !== ".") parts.push(s);
    }
    out.push(parts.join("/"));
  }
  return out;
}

/**
 * The files reachable from `entry` (whose source is `text`): path -> the file
 * that first imported it. Edges out of main.js, src/ and server/ come from
 * tools/layer_graph.js; files it doesn't read (tests/, tools/) are parsed
 * here.
 */
function reachableFrom(graph, entry, text) {
  const known = new Set(graph.files);
  const adj = new Map();
  for (const e of graph.edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const seen = new Map([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const f = queue.shift();
    let next;
    if (known.has(f)) {
      next = adj.get(f) ?? [];
    } else {
      next = relativeImports(
        f,
        f === entry ? text : Deno.readTextFileSync(ROOT + f),
      );
    }
    for (const to of next) {
      if (seen.has(to)) continue;
      seen.set(to, f);
      queue.push(to);
    }
  }
  return seen;
}

/** The src/games/ files in `seen`, each with its import chain. */
function gameChains(seen) {
  return [...seen.keys()].filter((f) => f.startsWith("src/games/")).sort()
    .map((file) => {
      const chain = [];
      for (let f = file; f !== null; f = seen.get(f)) chain.unshift(f);
      return chain.join(" -> ");
    });
}

Deno.test("the stub game test's import graph has no src/games/ module", () => {
  const graph = analyse();
  const self = Deno.readTextFileSync(ROOT + SELF);
  const seen = reachableFrom(graph, SELF, self);

  // The walk itself works: it reaches the server, the host and the tests/
  // helper's own imports
  for (
    const f of [
      "src/core/host.ts",
      "src/core/server/sv_main.ts",
      "tests/test_data.js",
      "src/core/pak.ts",
      "server/game_data.js",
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
    self + '\nimport { quakeGame } from "../src/games/quake/game.ts";\n',
  ));
  assert(
    direct.includes(SELF + " -> src/games/quake/game.ts"),
    "a direct import of game.ts went unnoticed: " + direct.join(", "),
  );
  const viaTest = gameChains(reachableFrom(
    graph,
    SELF,
    self + '\nimport "./determinism_test.js";\n',
  ));
  assert(
    viaTest.some((c) =>
      c.startsWith(SELF + " -> tests/determinism_test.js -> ")
    ),
    "a game import through a tests/ file went unnoticed: " +
      viaTest.join(", "),
  );
});
