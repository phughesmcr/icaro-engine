// The base's QuakeC (docs/base-content.md, step 6): base/qc/ compiled by the
// QuakeC compiler at hand (tools/base/qc.js: $FTEQCC, else <data folder>/fteqcc)
// loads through the engine's progs loader with the CRC the engine expects, and
// defines everything the engine calls; and the pak built with it is within its
// budget. Nothing compiled is committed, so these tests ignore themselves, with
// a message, when this run has no compiler or can't run one: `deno task test`
// has no --allow-run; `deno task base-test` (part of `deno task ci`) has it.

import { fileURLToPath } from "node:url";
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
import { Base_Build, BASE_PAK_BUDGET } from "../tools/base/build.js";
import { Qc_FindCompiler, Qc_ProgsForTest } from "../tools/base/qc.js";
import { DataDir_Get } from "../server/data_dir.js";
import { Base_ReadSources } from "../tools/base/sources.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));

const progs = Qc_ProgsForTest();
if (progs.bytes === undefined) console.log("SKIPPED base qc: " + progs.skipped);
const test = (name, fn) =>
  Deno.test({ name, ignore: progs.bytes === undefined, fn });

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
  return progs.bytes.buffer.slice(
    progs.bytes.byteOffset,
    progs.bytes.byteOffset + progs.bytes.length,
  );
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

test("base qc: progs.dat loads through the engine's loader with the engine's CRC", () => {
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

test("base qc: the system globals and fields sit where the engine expects them", () => {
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

test("base qc: the pak built with progs.dat holds it, within the budget", () => {
  const pak = Base_Build(Base_ReadSources(BASE_DIR), progs.bytes);
  assert(pak.byteLength <= BASE_PAK_BUDGET, "pak is " + pak.byteLength);
  const dec = new TextDecoder();
  let found = false;
  const view = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  const ofs = view.getInt32(4, true);
  for (let i = 0; i < view.getInt32(8, true) / 64; i++) {
    if (
      dec.decode(pak.subarray(ofs + i * 64, ofs + i * 64 + 9)) === "progs.dat"
    ) {
      found = true;
      assertEqual(
        view.getInt32(ofs + i * 64 + 60, true),
        progs.bytes.length,
        "size",
      );
    }
  }
  assert(found, "progs.dat is in the pak");
});

// The Vite dev server compiles with Qc_CompileAsync, on Node, so this runs it
// there
test("base qc: Qc_CompileAsync on Node gives Qc_Compile's bytes", () => {
  const qc = new URL("../tools/base/qc.js", import.meta.url).href;
  const run = new Deno.Command("node", {
    args: [
      "--input-type=module",
      "-e",
      `const { Qc_CompileAsync } = await import(${JSON.stringify(qc)});
       const bytes = await Qc_CompileAsync(process.argv[1]);
       process.stdout.write(Buffer.from(bytes).toString("base64"));`,
      Qc_FindCompiler(Deno.env.get("FTEQCC"), DataDir_Get()),
    ],
  }).outputSync();
  const text = new TextDecoder();
  assert(run.code === 0, "node: " + text.decode(run.stderr));
  const bytes = atob(text.decode(run.stdout));
  assertEqual(bytes.length, progs.bytes.length, "length");
  assert(progs.bytes.every((b, i) => b === bytes.charCodeAt(i)), "bytes");
});
