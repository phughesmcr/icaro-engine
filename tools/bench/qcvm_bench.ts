// Headless benchmark of the QuakeC VM alone: small programs, built here, that
// each spend their time in one part of the interpreter (exec.ts). In
// server_bench.ts the interpreter is about a quarter of the physics time, so a
// small change in it doesn't show there. Needs no game data.
//
//   deno run --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE
//       tools/bench/qcvm_bench.ts [-iters N] [-runs N] [-json]
//
// Not part of the engine or the test suite. Prints median milliseconds per
// program so changes can be compared before and after on the same machine.

import {
  ev_float,
  ev_string,
  ev_vector,
  OFS_RETURN,
  OP_ADD_F,
  OP_ADD_V,
  OP_ADDRESS,
  OP_BITAND,
  OP_CALL1,
  OP_CALL2,
  OP_DONE,
  OP_EQ_S,
  OP_IF,
  OP_LOAD_F,
  OP_LOAD_V,
  OP_LT,
  OP_MUL_F,
  OP_MUL_V,
  OP_MUL_VF,
  OP_NE_S,
  OP_RETURN,
  OP_STORE_F,
  OP_STORE_S,
  OP_STORE_V,
  OP_STOREP_F,
  OP_STOREP_V,
  OP_SUB_F,
} from "../../src/vm/opcodes.ts";
import { pfNormalize, pfVlen } from "../../src/vm/builtins/math.ts";
import { prAllocEdicts, prInit, prLoadProgs } from "../../src/vm/progs_init.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import { qcvm, svQcvm } from "../../src/vm/progs.ts";
import { sv } from "../../src/server/state.ts";
import { noClientPorts, wireServerPorts } from "../../src/wire/server.ts";
import "../../src/vm/progdefs.ts";
import {
  parm,
  ProgsWriter,
  type Statement,
} from "../../tests/support/synthetic_progs.ts";
import { arg, median } from "./args.ts";

wireServerPorts(noClientPorts);

const ITERS = Number(arg("-iters", "100000"));
const RUNS = Number(arg("-runs", "15"));
const JSON_OUT = Deno.args.includes("-json");

const CRC = 5927;
const ENTITYFIELDS = 128;
const SELF = 28; // progdefs.h globalvars_t
const COUNT_FIELD = 110;
const PLACE_FIELD = 111;

const p = new ProgsWriter();
p.field("count", ev_float, COUNT_FIELD);
p.field("place", ev_vector, PLACE_FIELD);

const vlen = p.builtin("vlen", 1);
const normalize = p.builtin("normalize", 2);

const one = p.float(1);
const small = p.float(0.0078125);
const mask = p.float(1023);
const count = p.int(COUNT_FIELD);
const place = p.int(PLACE_FIELD);
const hello = p.stringConstant("progs/player.mdl");
const other = p.stringConstant("progs/players.mdl");

const left = p.global("left", ev_float);
const flag = p.global("flag", ev_float);
const pointer = p.global("pointer");
const text = p.global("text", ev_string);
const sum = p.global("sum", ev_float, 3);
const vec = p.global("vec", ev_vector, 3);

/** A function that runs statements `left` times */
function loop(name: string, statements: readonly Statement[]): number {
  return p.function(name, {}, () => [
    ...statements,
    [OP_SUB_F, left, one, left],
    [OP_IF, left, -(statements.length + 1)],
    [OP_DONE],
  ]).number;
}

const add = p.function("add", { parms: 2, locals: 4 }, ([a, b, c]) => [
  [OP_ADD_F, a, b, c],
  [OP_RETURN, c],
]);

const programs = {
  math: loop("math", [
    [OP_MUL_F, left, small, flag],
    [OP_ADD_F, sum, flag, sum],
    [OP_MUL_VF, vec, small, vec],
    [OP_ADD_V, vec, sum, vec],
    [OP_MUL_V, vec, vec, flag],
    [OP_LT, flag, left, flag],
    [OP_BITAND, sum, mask, sum],
  ]),
  fields: loop("fields", [
    [OP_LOAD_F, SELF, count, flag],
    [OP_ADD_F, flag, one, flag],
    [OP_ADDRESS, SELF, count, pointer],
    [OP_STOREP_F, flag, pointer],
    [OP_LOAD_V, SELF, place, vec],
    [OP_ADD_V, vec, sum, vec],
    [OP_ADDRESS, SELF, place, pointer],
    [OP_STOREP_V, vec, pointer],
  ]),
  calls: loop("calls", [
    [OP_STORE_F, sum, parm(0)],
    [OP_STORE_F, small, parm(1)],
    [OP_CALL2, add.global],
    [OP_STORE_F, OFS_RETURN, sum],
  ]),
  strings: loop("strings", [
    [OP_STORE_S, hello, text],
    [OP_EQ_S, text, other, flag],
    [OP_ADD_F, sum, flag, sum],
    [OP_NE_S, text, hello, flag],
    [OP_ADD_F, sum, flag, sum],
    [OP_ADD_F, sum, small, sum],
  ]),
  builtins: loop("builtins", [
    [OP_ADD_V, vec, sum, parm(0)],
    [OP_CALL1, normalize],
    [OP_STORE_V, OFS_RETURN, vec],
    [OP_STORE_V, vec, parm(0)],
    [OP_CALL1, vlen],
    [OP_ADD_F, sum, OFS_RETURN, sum],
  ]),
};

const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};

prInit({
  headerCrc: CRC,
  initBuiltins() {
    qcvm.prBuiltins = [() => {}, pfVlen, pfNormalize];
    qcvm.prNumbuiltins = qcvm.prBuiltins.length;
  },
  initProgsBuiltins() {},
  checkextensionCvar: null,
});
svQcvm.edictTable = sv;
prLoadProgs(p.build({ crc: CRC, entityfields: ENTITYFIELDS }));
const edicts = prAllocEdicts(4, ENTITYFIELDS);
sv.edicts = edicts;
sv.numEdicts = sv.maxEdicts = 4;

/** One run from the same start; returns milliseconds */
function run(number: number): number {
  const { prGlobalsFloat: gf, prGlobalStruct } = qcvm;
  if (prGlobalStruct === null) throw new Error("no progs loaded");
  edicts[1].clearFields();
  gf.fill(0, sum, sum + 3);
  gf.set([1, 2, 3], vec);
  gf[sum] = 1;
  gf[left] = ITERS;
  prGlobalStruct.self = 1;
  const t = performance.now();
  prExecuteProgram(number);
  return performance.now() - t;
}

/** FNV-1a of what a run left in the globals and the edict */
function checksum(): string {
  let h = 0x811c9dc5;
  for (const words of [qcvm.prGlobalsInt, edicts[1]._intView]) {
    for (const word of words) h = Math.imul(h ^ word, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// every program once before any is timed, so that each is timed with the
// interpreter compiled for all of them, as in a game
for (let i = 0; i < 3; i++) {
  for (const number of Object.values(programs)) run(number);
}

const results: Record<string, { run_ms: number; checksum: string }> = {};
for (const [name, number] of Object.entries(programs)) {
  const times = Array.from({ length: RUNS }, () => run(number));
  results[name] = { run_ms: +median(times).toFixed(3), checksum: checksum() };
}

console.log = realLog;
if (JSON_OUT) {
  console.log(JSON.stringify(results, null, "\t"));
} else {
  console.log(`iters=${ITERS} runs=${RUNS} (medians, ms)`);
  for (const [name, r] of Object.entries(results)) {
    console.log(
      name.padEnd(10) + String(r.run_ms).padStart(10) + "  " + r.checksum,
    );
  }
}
