// The base's QuakeC (docs/base-content.md, step 6): the committed
// base/progs.dat loads through the engine's progs loader with the CRC the
// engine expects, and defines everything the engine calls; and, when a pinned
// FTEQCC is found, recompiling base/qc/ gives the same bytes. The first two
// tests always run. The third needs the compiler, which is not in the
// repository and which CI never fetches ($FTEQCC, else <data folder>/fteqcc;
// base/qc/README.md), and a --allow-run: `deno task base-qc-test` has it, and
// the test skips with a message under `deno task test`.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../server/data_dir.js";
import { COM_InitArgv } from "../src/core/common.ts";
import { Cbuf_Init, Cmd_Init } from "../src/core/cmd.ts";
import { Memory_Init } from "../src/core/zone.ts";
import { PR_Init, PR_LoadProgs } from "../src/core/pr_edict.ts";
import { PR_GetString } from "../src/core/progs.ts";
import { qcvm } from "../src/core/progs_state.ts";
import { quakeGame } from "../src/games/quake/game.ts";
import {
  ENTVARS_COUNT,
  entvars_t_fields,
  globalvars_t_fields,
  PROGHEADER_CRC,
} from "../src/core/server/progdefs.ts";
import { ev_entity, PROG_VERSION } from "../src/core/pr_comp.ts";
import {
  Qc_Compile,
  QC_COMPILER_ARGS,
  QC_COMPILER_SHA256,
  Qc_FileHash,
  Qc_FindCompiler,
} from "../tools/base/qc.js";

const PROGS_PATH = fileURLToPath(new URL("../base/progs.dat", import.meta.url));

function assert(cond, message) {
  if (cond !== true) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

// What the engine calls without being asked: globalvars_t's entry points, and
// the spawn functions the base's maps use
const REQUIRED_FUNCTIONS = [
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
  "worldspawn",
  "info_player_start",
  "trigger_changelevel",
];

function progsBuffer() {
  const bytes = readFileSync(PROGS_PATH);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
}

let loaded = false;
function load() {
  if (loaded === true) return;
  const realLog = console.log;
  console.log = () => {};
  try {
    COM_InitArgv(["base_qc_test"]);
    Memory_Init();
    Cbuf_Init();
    Cmd_Init(null);
    PR_Init(quakeGame.progs);
    PR_LoadProgs(progsBuffer());
  } finally {
    console.log = realLog;
  }
  loaded = true;
}

Deno.test("base qc: progs.dat loads through the engine's loader with the engine's CRC", () => {
  load();
  assertEqual(qcvm.progs.version, PROG_VERSION, "version");
  assertEqual(qcvm.progs.crc, PROGHEADER_CRC, "header CRC");
  assertEqual(
    PROGHEADER_CRC,
    5927,
    "the CRC id's progs.dat and the engine share",
  );
  // the system fields, then the base's own (.string map)
  assert(
    qcvm.progs.entityfields >= ENTVARS_COUNT,
    "entityfields " + qcvm.progs.entityfields,
  );
});

Deno.test("base qc: the system globals and fields sit where the engine expects them", () => {
  load();
  const globals = new Map(
    qcvm.pr_globaldefs.map((d) => [PR_GetString(d.s_name), d]),
  );
  for (const [name, ofs] of globalvars_t_fields) {
    const def = globals.get(name);
    assert(def !== undefined, "global " + name + " is defined");
    assertEqual(def.ofs, ofs, "global " + name);
  }
  const fields = new Map(
    qcvm.pr_fielddefs.map((d) => [PR_GetString(d.s_name), d]),
  );
  for (const [name, ofs] of entvars_t_fields) {
    const def = fields.get(name);
    assert(def !== undefined, "field " + name + " is defined");
    assertEqual(def.ofs, ofs, "field " + name);
  }
  assertEqual(fields.has("map"), true, "the base's .string map");
  assertEqual(
    globals.get("self").type & 0x7fff,
    ev_entity,
    "self is an entity",
  );

  const functions = new Map(
    qcvm.pr_functions.map((f) => [PR_GetString(f.s_name), f]),
  );
  for (const name of REQUIRED_FUNCTIONS) {
    const f = functions.get(name);
    assert(f !== undefined, "function " + name + " is defined");
    assert(f.first_statement > 0, name + " is QuakeC, not a builtin");
  }
});

Deno.test("base qc: recompiling base/qc/ gives the committed progs.dat", () => {
  const env = Deno.permissions.querySync({ name: "env", variable: "FTEQCC" })
      .state === "granted" ?
    Deno.env.get("FTEQCC") :
    undefined;
  const path = Qc_FindCompiler(env, DataDir_Get());
  if (path === null) {
    console.log(
      "SKIPPED: no FTEQCC (set $FTEQCC or put it at " + DataDir_Get() +
        "fteqcc; base/qc/README.md says which build)",
    );
    return;
  }
  const hash = Qc_FileHash(path);
  if (hash !== QC_COMPILER_SHA256) {
    console.log(
      "SKIPPED: " + path + " has SHA-256 " + hash + ", not the pinned " +
        QC_COMPILER_SHA256,
    );
    return;
  }
  if (
    Deno.permissions.querySync({ name: "run", command: path }).state !==
      "granted"
  ) {
    console.log(
      "SKIPPED: no permission to run " + path +
        " (deno task base-qc-test has it)",
    );
    return;
  }
  const { bytes } = Qc_Compile(path);
  const committed = new Uint8Array(readFileSync(PROGS_PATH));
  assertEqual(
    bytes.length,
    committed.length,
    "size (" +
      QC_COMPILER_ARGS.join(" ") + ")",
  );
  assert(
    bytes.every((b, i) => b === committed[i]),
    "base/progs.dat differs from base/qc/'s compile: run deno task base-qc",
  );
});
