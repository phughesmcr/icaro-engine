// The base's QuakeC (docs/wiki/base-content.md): the committed content/base/qc/progs.dat was
// compiled from the sources beside it, loads through the engine's progs loader
// with the CRC the engine expects and defines everything the engine calls; and
// the pak built with it is within its budget. No compiler is run: after a
// QuakeC change, `deno task base-qc` recompiles it.

import {
  assert,
  assertEqual,
  assertExists,
} from "../../../tests/support/assert.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { comInitArgv } from "../../../src/console/args.ts";
import { cbufInit, cmdInit } from "../../../src/console/cmd.ts";
import { memoryInit } from "../../../src/console/flush_command.ts";
import { prInit, prLoadProgs } from "../../../src/vm/progs_init.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { quakeGame } from "../../../src/games/quake/game.ts";
import { ENTVARS_COUNT, entVarsFields } from "../../../src/vm/entvars.ts";
import { globalVarsFields, PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { ev_entity, PROG_VERSION } from "../../../src/vm/opcodes.ts";
import { Base_Build, BASE_PAK_BUDGET, Base_Progs } from "../gen/build.ts";
import { Qc_ProgramHash, QC_PROGRAMS, Qc_SourcesHash } from "../gen/qc.ts";
import { Source_Get } from "../gen/lump.ts";
import { Base_ReadSources } from "../gen/sources.ts";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

const sources = Base_ReadSources(BASE_DIR);
const progs = Base_Progs(sources);

const FGD = readFileSync(
  new URL("../../trenchbroom/Icaro/Icaro.fgd", import.meta.url),
  "utf8",
);

// What the engine calls without being asked: GlobalVars's entry points, and
// the spawn functions of every entity TrenchBroom offers for the base
// (content/trenchbroom/Icaro/Icaro.fgd), but for the two that are qbsp's own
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
  ...FGD.matchAll(
    /^@(?:Solid|Point)Class.*= (?!func_detail|func_group)(\w+) :/gm,
  ).map((m) => m[1]),
];

function progsBuffer(): ArrayBuffer {
  return new Uint8Array(progs).buffer;
}

let loaded = false;
function load() {
  if (loaded === true) return;
  const realLog = console.log;
  console.log = () => {};
  try {
    comInitArgv(["base_qc_test"]);
    memoryInit();
    cbufInit();
    cmdInit(null);
    prInit(quakeGame.progs);
    prLoadProgs(progsBuffer());
  } finally {
    console.log = realLog;
  }
  loaded = true;
}

Deno.test("base qc: each program was compiled from the QuakeC as it is now", () => {
  for (const program of QC_PROGRAMS) {
    const { dir, prefix, output, hash } = program;
    const own = dir === BASE_DIR ? sources : Base_ReadSources(dir);
    assert(own.has(prefix + output), dir + prefix + output + " is committed");
    assertEqual(
      Qc_ProgramHash(program, own, sources),
      new TextDecoder().decode(Source_Get(own, prefix + hash)).trim(),
      dir + prefix + " or the base's QuakeC changed since " + output +
        " was compiled: run `deno task base-qc` and commit its output; " +
        "the sources' hash",
    );
  }
});

Deno.test("base qc: a program over the base's QuakeC is hashed with it", () => {
  const portal = QC_PROGRAMS.find((program) => program.base !== null);
  assertExists(portal, "the portal game's program");
  const own = Base_ReadSources(portal.dir);
  const hash = Qc_ProgramHash(portal, own, sources);
  const copy = new Map(sources);
  copy.set("qc/world.qc", new TextEncoder().encode("// changed\n"));
  assert(Qc_ProgramHash(portal, own, copy) !== hash, "the base's QuakeC");
  copy.set("csqc/hud.qc", new TextEncoder().encode("// changed\n"));
  copy.set("qc/world.qc", Source_Get(sources, "qc/world.qc"));
  assertEqual(Qc_ProgramHash(portal, own, copy), hash, "not its HUD");
});

Deno.test("base qc: the sources' hash covers every .qc and .src file, no other", () => {
  const hash = Qc_SourcesHash(sources, "qc/");
  const edited = (name: string, text: string) => {
    const copy = new Map(sources);
    copy.set(name, new TextEncoder().encode(text));
    return Qc_SourcesHash(copy, "qc/");
  };
  for (const name of ["qc/world.qc", "qc/progs.src", "qc/new.qc"]) {
    assert(edited(name, "// changed\n") !== hash, name + " is covered");
  }
  for (
    const name of ["qc/README.md", "qc/progs.dat", "quake.rc", "csqc/hud.qc"]
  ) {
    assertEqual(edited(name, "changed"), hash, name + " is not");
  }
});

Deno.test("base qc: progs.dat loads through the engine's loader with the engine's CRC", () => {
  load();
  const header = qcvm.progs;
  assertExists(header, "the loaded progs");
  assertEqual(header.version, PROG_VERSION, "version");
  assertEqual(header.crc, PROGHEADER_CRC, "header CRC");
  assertEqual(
    PROGHEADER_CRC,
    5927,
    "the CRC id's progs.dat and the engine share",
  );
  // the system fields, then the base's own (.string map)
  assert(
    header.entityfields >= ENTVARS_COUNT,
    "entityfields " + header.entityfields,
  );
});

Deno.test("base qc: the system globals and fields sit where the engine expects them", () => {
  load();
  const globals = new Map(
    qcvm.prGlobaldefs.map((d) => [prGetString(d.sName), d]),
  );
  for (const [name, ofs] of globalVarsFields) {
    const def = globals.get(name);
    assertExists(def, "global " + name + " is defined");
    assertEqual(def.ofs, ofs, "global " + name);
  }
  const fields = new Map(
    qcvm.prFielddefs.map((d) => [prGetString(d.sName), d]),
  );
  for (const [name, ofs] of entVarsFields) {
    const def = fields.get(name);
    assertExists(def, "field " + name + " is defined");
    assertEqual(def.ofs, ofs, "field " + name);
  }
  assertEqual(fields.has("map"), true, "the base's .string map");
  const self = globals.get("self");
  assertExists(self, "global self");
  assertEqual(self.type & 0x7fff, ev_entity, "self is an entity");

  const functions = new Map(
    qcvm.prFunctions.map((f) => [prGetString(f.sName), f]),
  );
  for (const name of REQUIRED_FUNCTIONS) {
    const f = functions.get(name);
    assertExists(f, "function " + name + " is defined");
    assert(f.firstStatement > 0, name + " is QuakeC, not a builtin");
  }
});

Deno.test("base qc: every key TrenchBroom offers for an entity is one the QuakeC has", () => {
  load();
  const fields = new Set(qcvm.prFielddefs.map((d) => prGetString(d.sName)));
  // "angle" is the engine's; light's and worldspawn's are also the compilers'
  for (const [, name, body] of FGD.matchAll(/= (\w+)[^\n]*\n\[\n(.*?)^\]/gms)) {
    if (name === "worldspawn" || name === "light") continue;
    for (const [, key] of body.matchAll(/^\t(\w+)\(/gm)) {
      assert(key === "angle" || fields.has(key), name + " has no " + key);
    }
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
