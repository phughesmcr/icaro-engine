// qc_sprintf.ts: %f %e %g round an exact decimal tie to even, as glibc's
// printf does (Ironwail's sprintf builtin hands them to q_snprintf).
// Expected strings are CPython's %-formatting, which is exact the same way.

import { assertEquals } from "@std/assert";
import { qFloatToInt, qFormatFloat } from "../../src/vm/qc_sprintf.ts";

const ALT = 1;

// [conversion, precision, value, glibc's output of "%.<precision><conversion>"]
const CASES: [string, number, number, string][] = [
  // %f: ties to even, either sign, precision 0
  ["f", 0, 2.5, "2"],
  ["f", 0, 3.5, "4"],
  ["f", 0, 0.5, "0"],
  ["f", 0, 1.5, "2"],
  ["f", 0, -2.5, "-2"],
  ["f", 0, -0.5, "-0"],
  ["f", 2, 0.125, "0.12"],
  ["f", 2, 0.375, "0.38"],
  ["f", 2, -0.125, "-0.12"],
  ["f", 1, 0.25, "0.2"],
  ["f", 1, 0.75, "0.8"],
  // not ties: the exact binary value is above or below the decimal
  ["f", 1, 0.05, "0.1"],
  ["f", 1, 0.15, "0.1"],
  ["f", 3, 1.0005, "1.000"],
  ["f", 1, 0.5, "0.5"],
  ["f", 0, 1e22, "10000000000000000000000"],
  // ties past toFixed's 100 digits
  [
    "f",
    60,
    2 ** -61,
    "0.000000000000000000433680868994201773602981120347976684570312",
  ],
  [
    "f",
    101,
    2 ** -102,
    "0.00000000000000000000000000000019721522630525295135293214132069655741830160877725575119256973266601562",
  ],
  // %e
  ["e", 0, 2.5, "2e+00"],
  ["e", 0, 3.5, "4e+00"],
  ["e", 0, 9.5, "1e+01"],
  ["e", 0, 8.5, "8e+00"],
  ["e", 1, 1.25, "1.2e+00"],
  ["e", 1, 1.75, "1.8e+00"],
  ["e", 1, 0.125, "1.2e-01"],
  ["e", 2, 1.125, "1.12e+00"],
  ["e", 0, 0, "0e+00"],
  ["e", 3, -1234.5, "-1.234e+03"],
  ["e", 1, 9.95, "9.9e+00"],
  ["e", 2, 999.5, "1.00e+03"],
  ["e", 0, 5e-324, "5e-324"],
  // %g
  ["g", 1, 2.5, "2"],
  ["g", 2, 0.125, "0.12"],
  ["g", 2, 0.375, "0.38"],
  ["g", 2, 125, "1.2e+02"],
  ["g", 2, 135, "1.4e+02"],
  ["g", 1, 9.5, "1e+01"],
  ["g", 3, 2.5, "2.5"],
  ["g", 6, 0.5, "0.5"],
  ["g", 6, 100000, "100000"],
  ["g", 6, 1e6, "1e+06"],
  ["g", 4, 1e-5, "1e-05"],
  ["g", 3, 99.95, "100"],
  ["g", 5, 1234.5, "1234.5"],
];

Deno.test("qFormatFloat rounds exact ties to even like glibc", () => {
  for (const [conv, prec, v, want] of CASES) {
    assertEquals(
      qFormatFloat(conv, 0, -1, prec, v),
      want,
      `%.${prec}${conv} of ${v}`,
    );
  }
});

Deno.test("qFormatFloat upper case, flags and width keep the rounding", () => {
  assertEquals(qFormatFloat("E", 0, -1, 0, 2.5), "2E+00");
  assertEquals(qFormatFloat("G", 0, -1, 2, 125), "1.2E+02");
  assertEquals(qFormatFloat("f", 8, 5, 0, 2.5), "    2");
  assertEquals(qFormatFloat("f", 16, 5, 0, 2.5), "   +2");
  assertEquals(qFormatFloat("f", 2, 6, 0, 2.5), "000002");
  assertEquals(qFormatFloat("f", ALT, -1, 0, 2.5), "2.");
  assertEquals(qFormatFloat("e", ALT, -1, 0, 2.5), "2.e+00");
  assertEquals(qFormatFloat("g", ALT, -1, 1, 2.5), "2.");
});

Deno.test("qFormatFloat default precision and the stats %g", () => {
  assertEquals(qFormatFloat("f", 0, -1, -1, 0.5), "0.500000");
  assertEquals(qFormatFloat("g", 0, -1, -1, 0.5), "0.5");
  assertEquals(qFormatFloat("g", 0, -1, -1, 2.5), "2.5");
  assertEquals(qFormatFloat("g", 0, -1, -1, 1234567), "1.23457e+06");
  assertEquals(qFormatFloat("g", 0, -1, -1, 0.1), "0.1");
  assertEquals(qFormatFloat("g", 0, -1, -1, Math.fround(0.1)), "0.1");
  assertEquals(qFormatFloat("g", 0, -1, -1, 0), "0");
  assertEquals(qFormatFloat("g", 0, -1, -1, -0), "-0");
  assertEquals(qFormatFloat("g", 0, -1, -1, 100), "100");
});

Deno.test("qFormatFloat inf, nan and huge precision", () => {
  assertEquals(qFormatFloat("f", 0, -1, 2, Infinity), "inf");
  assertEquals(qFormatFloat("F", 0, -1, 2, -Infinity), "-INF");
  assertEquals(qFormatFloat("e", 0, -1, 2, NaN), "nan");
  assertEquals(qFormatFloat("f", 0, -1, 1100, 0.5).length, 1102);
  assertEquals(qFormatFloat("f", 0, -1, 1100, 0.5).slice(0, 4), "0.50");
  assertEquals(qFormatFloat("e", 0, -1, 1000, 1).length, 1006);
});

Deno.test("qFloatToInt is x86's cvttss2si: out of range is INT_MIN", () => {
  assertEquals(qFloatToInt(2.9), 2);
  assertEquals(qFloatToInt(-2.9), -2);
  assertEquals(qFloatToInt(2147483648), -2147483648);
  assertEquals(qFloatToInt(NaN), -2147483648);
});
