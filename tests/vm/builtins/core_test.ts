// builtins/strings.ts: ftos and vtos number formats (FTEQW's, or id's with
// pr_brokenfloatconvert), and checkextension's record of
// DP_SV_ROTATINGBMODEL.

import { assertEqual } from "../../support/assert.ts";
import {
  floatToString,
  pfFtos,
  pfVtos,
} from "../../../src/vm/builtins/strings.ts";
import { pfCheckextension } from "../../../src/vm/builtins/extensions.ts";
import { pfCvarSet } from "../../../src/vm/builtins/cvars.ts";
import { pr_brokenfloatconvert } from "../../../src/vm/progs_init.ts";
import {
  formatFloat32Fixed,
  pfFormat51f,
} from "../../../src/vm/value_print.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../../src/vm/opcodes.ts";
import {
  prGetString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/vm/progs_strings.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import { cvarRegisterVariable } from "../../../src/console/cvar.ts";
import { Cvar } from "../../../src/console/cvar_registry.ts";

// Fresh globals and a temp string ring, plus extra strings; returns a
// restore function and the offset of each extra string
function setup(strings: string[] = []) {
  const saved = {
    float: qcvm.prGlobalsFloat,
    int: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    tempOfs: qcvm.prStringTempOfs,
  };
  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);

  const temp = STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH;
  const encoded = strings.map((s) => new TextEncoder().encode(s + "\0"));
  const data = new Uint8Array(
    1 + temp + encoded.reduce((n, e) => n + e.length, 0),
  );
  const offsets = [];
  let ofs = 1 + temp;
  for (const e of encoded) {
    data.set(e, ofs);
    offsets.push(ofs);
    ofs += e.length;
  }
  prSetStringsData(data);
  qcvm.prStringTempOfs = 1;

  const restore = () => {
    qcvm.prGlobalsFloat = saved.float;
    qcvm.prGlobalsInt = saved.int;
    prSetStringsData(saved.strings);
    qcvm.prStringTempOfs = saved.tempOfs;
  };
  return { restore, offsets };
}

function withBrokenFloatConvert(value: number, fn: () => void): void {
  const { string: oldString, value: oldValue } = pr_brokenfloatconvert;
  pr_brokenfloatconvert.string = String(value);
  pr_brokenfloatconvert.value = value;
  try {
    return fn();
  } finally {
    pr_brokenfloatconvert.string = oldString;
    pr_brokenfloatconvert.value = oldValue;
  }
}

// ftos of a float32 given by its bits (so NaN keeps its sign)
function ftos(bits: number): string {
  qcvm.prGlobalsInt[OFS_PARM0] = bits;
  pfFtos();
  return prGetString(qcvm.prGlobalsInt[OFS_RETURN]);
}

function vtos(v: number[]): string {
  qcvm.prGlobalsFloat.set(v, OFS_PARM0);
  pfVtos();
  return prGetString(qcvm.prGlobalsInt[OFS_RETURN]);
}

const bits = (f: number) => new Int32Array(new Float32Array([f]).buffer)[0];

// Expected strings from the C formulas (glibc's printf: exact value,
// ties to even)
Deno.test("floatToString prints as FTEQW's Q_ftoa", () => {
  const cases: [value: number, text: string][] = [
    [0.25, "0.25"],
    [0.1, "0.100000001"],
    [-2.5, "-2.5"],
    [123.456, "123.4560013"],
    [-1e-5, "-0.0000099999997"],
    [1e10, "10000000000"],
    [3e38, "300000000549775575777803994281145270272"],
    [2 ** 31, "2147483648"],
    // exact ties at its eight decimals round to even, not away from zero
    [1 + 1 / 512, "1.00195312"],
    [1 + 3 / 512, "1.00585938"],
  ];
  for (const [f, want] of cases) {
    assertEqual(floatToString(bits(f)), want, String(f));
  }
  assertEqual(
    floatToString(1),
    "0.0000000000000000000000000000000000000000000014",
    "smallest subnormal",
  );
  assertEqual(floatToString(0x80000000 | 0), "-0", "negative zero");
  assertEqual(floatToString(0x7f800000), "1.#INF", "infinity");
  assertEqual(floatToString(0xff800000 | 0), "-1.#INF", "-infinity");
  assertEqual(floatToString(0x7fc00000), "1.#NAN", "nan");
  assertEqual(floatToString(0xffc00000 | 0), "-1.#NAN", "negative nan");
});

Deno.test("formatFloat32Fixed prints C's %f of a float", () => {
  assertEqual(formatFloat32Fixed(bits(0.1), 6), "0.100000", "0.1");
  assertEqual(formatFloat32Fixed(bits(-2.5), 6), "-2.500000", "-2.5");
  assertEqual(formatFloat32Fixed(bits(1 / 128), 6), "0.007812", "tie down");
  assertEqual(formatFloat32Fixed(bits(3 / 128), 6), "0.023438", "tie up");
  assertEqual(formatFloat32Fixed(bits(2.5), 0), "2", "tie at no decimals");
  assertEqual(formatFloat32Fixed(bits(3.5), 0), "4", "tie at no decimals");
  assertEqual(
    formatFloat32Fixed(bits(3e38), 6),
    "300000000549775575777803994281145270272.000000",
    "past toFixed's 1e21",
  );
  assertEqual(formatFloat32Fixed(0x80000000 | 0, 6), "-0.000000", "-0");
  assertEqual(formatFloat32Fixed(bits(-1e-9), 6), "-0.000000", "tiny < 0");
  assertEqual(formatFloat32Fixed(0x7f800000, 6), "inf", "inf");
  assertEqual(formatFloat32Fixed(0xffc00000 | 0, 6), "-nan", "-nan");
});

// FTEQW's PF_ftos and PF_vtos; id's PF_ftos and PF_vtos with
// pr_brokenfloatconvert 1
Deno.test("ftos and vtos print as FTEQW, or as id with pr_brokenfloatconvert", () => {
  const { restore } = setup();
  try {
    withBrokenFloatConvert(0, () => {
      assertEqual(ftos(bits(5)), "5", "an integer is %d");
      assertEqual(ftos(bits(-7)), "-7", "a negative integer");
      assertEqual(ftos(0x80000000 | 0), "0", "-0 is the integer 0");
      assertEqual(ftos(bits(0.1)), "0.100000001", "Q_ftoa");
      assertEqual(ftos(bits(2 ** 31)), "2147483648", "past int's range");
      assertEqual(ftos(0xffc00000 | 0), "-1.#NAN", "nan");
      assertEqual(
        vtos([1, -2, 0.1]),
        "'1.000000 -2.000000 0.100000'",
        "vtos is '%f %f %f'",
      );
    });
    withBrokenFloatConvert(1, () => {
      assertEqual(ftos(bits(5)), "5", "an integer is still %d");
      assertEqual(ftos(bits(0.1)), "  0.1", "%5.1f");
      assertEqual(vtos([1, -2, 3.5]), "'  1.0  -2.0   3.5'", "vtos %5.1f");
    });
  } finally {
    restore();
  }
});

// Quakespasm-Spiked's PR_CanPushRotate records the question; the answer
// stays false here (world.ts doesn't clip rotated brush models)
Deno.test("checkextension records DP_SV_ROTATINGBMODEL and still answers false", () => {
  const { restore, offsets } = setup([
    "DP_SV_ROTATINGBMODEL",
    "DP_QC_SINCOSSQRTPOW",
  ]);
  const old = qcvm.rotatingBmodel;
  try {
    qcvm.rotatingBmodel = false;
    qcvm.prGlobalsInt[OFS_PARM0] = offsets[1];
    pfCheckextension();
    assertEqual(qcvm.rotatingBmodel, false, "another name");

    qcvm.prGlobalsInt[OFS_PARM0] = offsets[0];
    qcvm.prGlobalsFloat[OFS_RETURN] = 5;
    pfCheckextension();
    assertEqual(qcvm.rotatingBmodel, true, "recorded");
    assertEqual(qcvm.prGlobalsFloat[OFS_RETURN], 0, "answer");
  } finally {
    qcvm.rotatingBmodel = old;
    restore();
  }
});

// A progs that asks for it is not warned of a precache after loading
Deno.test("checkextension offers DP_SV_PRECACHEANYTIME and records the question", () => {
  const { restore, offsets } = setup(["DP_SV_PRECACHEANYTIME"]);
  const old = qcvm.precacheAnyTime;
  try {
    qcvm.precacheAnyTime = false;
    qcvm.prGlobalsInt[OFS_PARM0] = offsets[0];
    pfCheckextension();
    assertEqual(qcvm.precacheAnyTime, true, "recorded");
    assertEqual(qcvm.prGlobalsFloat[OFS_RETURN], 1, "offered");
  } finally {
    qcvm.precacheAnyTime = old;
    restore();
  }
});

// glibc's "%5.1f": ties to even, the sign of -0, and "inf"
Deno.test("PF_Format5_1f prints as C's %5.1f", () => {
  const cases: [value: number, text: string][] = [
    [0.25, "  0.2"],
    [0.75, "  0.8"],
    [-0, " -0.0"],
    [Infinity, "  inf"],
    [-12345.5, "-12345.5"],
  ];
  for (const [v, text] of cases) assertEqual(pfFormat51f(v), text, text);
});

Deno.test("cvar_set of an unknown cvar is a developer message, a known one is set", () => {
  const { restore, offsets } = setup([
    "no_such_qc_cvar",
    "pr_builtins_test_cvar",
    "7",
  ]);
  const normal: string[] = [];
  const developer: string[] = [];
  const printer = (out: string[]) => (fmt: string, ...args: unknown[]) => {
    out.push(sprintf(fmt, ...args));
  };
  conSetPrintFunctions(printer(normal), printer(developer));
  const known = new Cvar("pr_builtins_test_cvar", "1");
  try {
    cvarRegisterVariable(known);
    qcvm.prGlobalsInt[OFS_PARM0] = offsets[0];
    qcvm.prGlobalsInt[OFS_PARM1] = offsets[2];
    pfCvarSet();
    assertEqual(normal.length, 0, "nothing for the player");
    assertEqual(
      developer.join(""),
      "Cvar_Set: variable no_such_qc_cvar not found\n",
      "developer text",
    );

    qcvm.prGlobalsInt[OFS_PARM0] = offsets[1];
    pfCvarSet();
    assertEqual(known.string, "7", "a known cvar is set");
    assertEqual(developer.length, 1, "no more messages");
  } finally {
    conSetPrintFunctions(() => {}, () => {});
    restore();
  }
});
