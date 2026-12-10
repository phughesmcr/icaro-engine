// The base's QuakeC (docs/base-content.md): the committed base/qc/progs.dat was
// compiled from the sources beside it, loads through the engine's progs loader
// with the CRC the engine expects and defines everything the engine calls; and
// the pak built with it is within its budget. No compiler is run: after a
// QuakeC change, `deno task base-qc` recompiles it.

import { assert, assertEqual } from "../../tests/support/assert.js";
import { fileURLToPath } from "node:url";
import { COM_InitArgv } from "../../src/core/common/common.ts";
import { Cbuf_Init, Cmd_Init } from "../../src/core/console/cmd.ts";
import { Memory_Init } from "../../src/core/common/zone.ts";
import { PR_Init, PR_LoadProgs } from "../../src/core/progs/pr_edict.ts";
import { PR_GetString } from "../../src/core/progs/progs.ts";
import { qcvm } from "../../src/core/progs/progs_state.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import {
  ENTVARS_COUNT,
  entvars_t_fields,
  globalvars_t_fields,
  PROGHEADER_CRC,
} from "../../src/core/server/progdefs.ts";
import { ev_entity, PROG_VERSION } from "../../src/core/progs/pr_comp.ts";
import { Base_Build, BASE_PAK_BUDGET, Base_Progs } from "../gen/build.js";
import { QC_HASH_NAME, Qc_SourcesHash } from "../gen/qc.js";
import { Base_ReadSources } from "../gen/sources.js";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

const sources = Base_ReadSources(BASE_DIR);
const progs = Base_Progs(sources);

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
  return progs.buffer.slice(
    progs.byteOffset,
    progs.byteOffset + progs.length,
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

Deno.test("base qc: progs.dat was compiled from the QuakeC as it is now", () => {
  const recorded = new TextDecoder().decode(sources.get("qc/" + QC_HASH_NAME));
  assertEqual(
    Qc_SourcesHash(sources),
    recorded.trim(),
    "base/qc/ changed since progs.dat was compiled: run `deno task base-qc` " +
      "and commit its output; the sources' hash",
  );
});

Deno.test("base qc: the sources' hash covers every .qc and .src file, no other", () => {
  const hash = Qc_SourcesHash(sources);
  const edited = (name, text) => {
    const copy = new Map(sources);
    copy.set(name, new TextEncoder().encode(text));
    return Qc_SourcesHash(copy);
  };
  for (const name of ["qc/world.qc", "qc/progs.src", "qc/new.qc"]) {
    assert(edited(name, "// changed\n") !== hash, name + " is covered");
  }
  for (const name of ["qc/README.md", "qc/progs.dat", "quake.rc"]) {
    assertEqual(edited(name, "changed"), hash, name + " is not");
  }
});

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

Deno.test("base qc: the pak built with progs.dat holds it, within the budget", () => {
  const pak = Base_Build(sources, progs);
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
        progs.length,
        "size",
      );
    }
  }
  assert(found, "progs.dat is in the pak");
});

// templates/game/ (GAMEDEV.md) compiles base/qc/ by relative path, then its own
Deno.test("base qc: the starter template compiles the base's files, in order, then its own", () => {
  const lines = (text) =>
    text.split("\n").map((l) => l.replace(/\/\/.*/, "").trim())
      .filter((l) => l !== "");
  const base = lines(new TextDecoder().decode(sources.get("qc/progs.src")));
  const dir = fileURLToPath(
    new URL("../../templates/game/qc/", import.meta.url),
  );
  const template = lines(Deno.readTextFileSync(dir + "progs.src"));
  assertEqual(template[0], "../build/progs.dat", "its output");
  assertEqual(
    template.slice(1, base.length).join(),
    base.slice(1).map((f) => "../../../base/qc/" + f).join(),
    "the base's files",
  );
  for (const file of template.slice(1)) {
    assert(
      Deno.statSync(dir + file).isFile,
      "templates/game/qc/progs.src names a missing " + file,
    );
  }
});
