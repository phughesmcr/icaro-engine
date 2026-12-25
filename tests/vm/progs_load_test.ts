// progs_load.ts: what a progs file's tables may say. The files are built by
// synthetic_progs.ts; a def or function the engine would read out of range is
// refused when the file loads, with a message, and never later as an exception.

import { assert, assertEqual } from "../support/assert.ts";
import {
  type ProgsFile,
  prParseHeader,
  prParseProgs,
} from "../../src/vm/progs_load.ts";
import {
  ev_entity,
  ev_float,
  ev_pointer,
  ev_string,
  ev_vector,
  MAX_PARMS,
  OP_DONE,
} from "../../src/vm/opcodes.ts";
import { ProgsWriter } from "../support/synthetic_progs.ts";

const CRC = 5927;
const ENTITYFIELDS = 128;
const DFUNCTION_BYTES = 28 + MAX_PARMS;

/** Changes a built file's bytes; p is what built it */
type Patch = (view: DataView, p: ProgsWriter) => void;

/** prParseProgs' answer for a built file, after patch changes its bytes */
function parse(
  p: ProgsWriter,
  patch: Patch | null = null,
): ProgsFile | string {
  const data = p.build({ crc: CRC, entityfields: ENTITYFIELDS });
  if (patch !== null) patch(new DataView(data), p);
  return prParseProgs(data, prParseHeader(data));
}

function assertRefused(
  result: ProgsFile | string,
  what: string,
): asserts result is string {
  assert(typeof result === "string", what + " is refused");
}

/** The byte offset of function number n's record in a built file */
function functionAt(view: DataView, n: number): number {
  return view.getInt32(8 + 3 * 8, true) + n * DFUNCTION_BYTES;
}

Deno.test("a progs whose defs and functions lie inside its tables loads", () => {
  const p = new ProgsWriter();
  p.global("a", ev_float);
  p.global("v", ev_vector, 3); // the last global is a vector
  p.field("f", ev_float, 0);
  p.field("fv", ev_vector, ENTITYFIELDS - 3);
  p.function("f", { parms: 2, locals: 4 }, () => [[OP_DONE]]);
  p.builtin("b", 1);
  assert(typeof parse(p) !== "string", "accepted");
});

Deno.test("a global def past the globals is refused when the file loads", () => {
  for (
    const [what, type, ofs] of [
      ["a float past the end", ev_float, 0xffff],
      ["a string past the end", ev_string, 0xffff],
      ["a vector whose last slots are past the end", ev_vector, -1],
    ] as const
  ) {
    const p = new ProgsWriter();
    p.global("pad", ev_float);
    p.globaldefs.push({
      type,
      ofs: ofs === -1 ? p.numglobals - 1 : ofs,
      name: p.string("bad"),
    });
    const result = parse(p);
    assertRefused(result, what);
    assert(/global def/.test(result), what + ": " + result);
  }
});

Deno.test("a field def past the entity's fields is refused when the file loads", () => {
  for (
    const [what, type, ofs] of [
      ["a float past the end", ev_float, ENTITYFIELDS],
      ["a vector with its last slot past the end", ev_vector, ENTITYFIELDS - 2],
      ["an entity far past the end", ev_entity, 0xffff],
    ] as const
  ) {
    const p = new ProgsWriter();
    p.field("f", type, ofs);
    const result = parse(p);
    assertRefused(result, what);
    assert(/field def/.test(result), what + ": " + result);
  }
});

// The engine looks a def up by name and reads at its offset, whatever its type
Deno.test("a def of any type is checked, but qcc's null def may lie anywhere", () => {
  for (const type of [0, ev_pointer, 99]) {
    for (
      const [what, kind] of [["global", "globaldefs"], [
        "field",
        "fielddefs",
      ]] as const
    ) {
      const p = new ProgsWriter();
      p[kind].push({ type, ofs: 0xffff, name: p.string("alpha") });
      const result = parse(p);
      assert(typeof result === "string", what + " type " + type + " refused");
    }
  }

  // a csprogs with no fields: its null def is at offset 0 of 0 fields
  const p = new ProgsWriter();
  const data = p.build({ crc: CRC, entityfields: 0 });
  assert(
    typeof prParseProgs(data, prParseHeader(data)) !== "string",
    "no fields",
  );
});

Deno.test("a function whose locals or parms leave the globals is refused", () => {
  const cases: [what: string, patch: Patch][] = [
    ["negative locals", (view) => {
      view.setInt32(functionAt(view, 1) + 8, -4, true);
    }],
    ["negative parm start", (view) => {
      view.setInt32(functionAt(view, 1) + 4, -1, true);
    }],
    ["a parm start past the globals", (view, p) => {
      view.setInt32(functionAt(view, 1) + 4, p.numglobals + 1, true);
    }],
    ["locals of a function that starts at statement 0", (view) => {
      view.setInt32(functionAt(view, 1), 0, true);
      view.setInt32(functionAt(view, 1) + 8, -1000, true);
    }],
    ["a huge parm count", (view) => {
      view.setInt32(functionAt(view, 1) + 24, 0x7fffffff, true);
    }],
    ["more parms than MAX_PARMS", (view) => {
      view.setInt32(functionAt(view, 1) + 24, MAX_PARMS + 1, true);
    }],
  ];
  for (const [what, patch] of cases) {
    const p = new ProgsWriter();
    p.function("f", { parms: 1, locals: 2 }, () => [[OP_DONE]]);
    const result = parse(p, patch);
    assertRefused(result, what);
    assert(/function/.test(result), what + ": " + result);
  }
});

Deno.test("a builtin's record, and a negative parm count, are not checked", () => {
  const p = new ProgsWriter();
  p.builtin("b", 1);
  p.function("f", { parms: 1 }, () => [[OP_DONE]]);
  const result = parse(p, (view) => {
    // garbage a builtin never reads
    view.setInt32(functionAt(view, 1) + 4, -77, true);
    view.setInt32(functionAt(view, 1) + 8, -9, true);
    // fteqcc's variadic functions have a negative count
    view.setInt32(functionAt(view, 2) + 24, -1, true);
  });
  assertEqual(typeof result, "object", "accepted");
});

// fteqcc counts a word more in `locals` for each _x/_y/_z a function uses of a
// local vector, so the last function's locals can run past the globals:
// `void(float a) last = { local vector q; q_x = a; };` has a at 41, q at
// 42..44, 45 globals and locals 5
Deno.test("a function whose locals run past the globals, as fteqcc's can, loads", () => {
  const p = new ProgsWriter();
  p.function("last", { parms: 1, locals: 4 }, () => [[OP_DONE]]);
  const result = parse(p, (view, p) => {
    view.setInt32(functionAt(view, 1) + 8, 6, true);
    assertEqual(
      view.getInt32(functionAt(view, 1) + 4, true) + 6 > p.numglobals,
      true,
    );
  });
  assertEqual(typeof result, "object", "accepted");
});
