// Origin: Icaro
// src/vm/edict_find.ts: the searches QuakeC's find, findfloat, findflags and
// findchain share, against the loop over the edicts' own views that they
// replace.

import { assert, assertEquals, assertThrows } from "@std/assert";
import type { Server } from "../../src/server/state.ts";
import { prAllocEdicts } from "../../src/vm/edict.ts";
import {
  edFindFlags,
  edFindFloat,
  edFindString,
} from "../../src/vm/edict_find.ts";
import {
  edBlock,
  type Edict,
  prEdictNum,
  prEdicts,
  prGetString,
  progsDeps,
  prSetStringsData,
} from "../../src/vm/progs.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import { mulberry32 } from "../../tools/bench/args.js";

// "mon" at 1 and 5, "monster" at 9, "ster" at 12 (its tail), "" at 0 and 4
const STRINGS = "\0mon\0mon\0monster\0door\0";
const MON = 1, MON2 = 5, MONSTER = 9, DOOR = 17;
// unset, below and past the string table read as ""
const OFFSETS = [0, MON, MON2, MONSTER, 12, DOOR, 4, -1, -7, 5000];
// -0 and the smallest word above 0; NaN; past what `| 0` keeps; a fraction
const FLOATS = [
  ...[0, -0, 1, 2, 3, 5.75, -1, NaN, Infinity, -Infinity],
  ...[2 ** 31, 2 ** 32, 2 ** 32 + 1024, 1e-45, 0.5],
];

const WORDS = 106;
const FIELDS = [0, 1, 50, WORDS - 1, -1, -WORDS, WORDS, WORDS + 1, 1e6];

/** Runs fn with the server's edicts these, and a Host_Error that throws */
function withEdicts(
  edicts: Edict[],
  fn: () => void,
  numEdicts = edicts.length,
): void {
  const { sv, hostError } = progsDeps;
  const strings = qcvm.prStringsData;
  progsDeps.sv = {
    time: 0,
    edicts,
    numEdicts,
    maxEdicts: numEdicts + 1,
  } as unknown as Server;
  progsDeps.hostError = (message: string) => {
    throw new Error(message);
  };
  prSetStringsData(new TextEncoder().encode(STRINGS));
  try {
    fn();
  } finally {
    progsDeps.sv = sv;
    progsDeps.hostError = hostError;
    prSetStringsData(strings);
  }
}

/** The search as it was: every edict's record, and its own view */
function reference(from: number, test: (ed: Edict) => boolean): number {
  for (let e = from; e < progsDeps.sv!.numEdicts; e++) {
    const ed = prEdictNum(e);
    if (!ed.free && test(ed)) return e;
  }
  return -1;
}

/** Every start, field and value, against the reference */
function compare(name: string): number {
  let found = 0;
  const check = (label: string, got: number, want: number) => {
    assertEquals(got, want, name + ": " + label);
    if (want >= 0) found++;
  };
  for (let from = 0; from <= progsDeps.sv!.numEdicts + 1; from++) {
    for (const f of FIELDS) {
      for (const s of OFFSETS) {
        check(
          `string ${s} in ${f} from ${from}`,
          edFindString(from, f, s),
          reference(
            from,
            (ed) => prGetString(ed._intView[f] ?? 0) === prGetString(s),
          ),
        );
      }
      for (const v of FLOATS) {
        check(
          `float ${v} in ${f} from ${from}`,
          edFindFloat(from, f, v),
          reference(from, (ed) => ed._floatView[f] === v),
        );
        check(
          `flags ${v} in ${f} from ${from}`,
          edFindFlags(from, f, v | 0),
          reference(from, (ed) => ((ed._floatView[f] | 0) & (v | 0)) !== 0),
        );
      }
    }
  }
  return found;
}

/** Fills every word of every edict from a list, and frees one in five */
function fill(seed: number, floats: boolean): void {
  const random = mulberry32(seed);
  const pick = (list: number[]) => list[Math.floor(random() * list.length)];
  for (const ed of prEdicts()) {
    ed.free = random() < 0.2;
    for (let i = 0; i < WORDS; i++) {
      if (floats) ed._floatView[i] = pick(FLOATS);
      else ed._intView[i] = pick(OFFSETS);
    }
  }
}

Deno.test("edict searches: the block gives what the edicts' views give, rows past it too", () => {
  const tables: [string, () => Edict[]][] = [
    ["block", () => prAllocEdicts(30, WORDS, 40)],
    ["by hand", () => [...prAllocEdicts(30, WORDS)]],
    // the records past row 12 have buffers of their own
    ["grown", () => prAllocEdicts(12, WORDS)],
  ];
  for (const [name, make] of tables) {
    const edicts = make();
    withEdicts(edicts, () => {
      assertEquals(edBlock(edicts) === null, name === "by hand", name);
      prEdictNum(29);
      assertEquals(edicts.length, 30);
      for (const floats of [false, true]) {
        fill(floats ? 7 : 5, floats);
        assert(compare(name) > 1000, name + " finds");
      }
    }, 30);
  }
});

Deno.test("edict searches: records the table doesn't have yet grow on the way, zeroed", () => {
  for (const capacity of [10, 20]) {
    const edicts = prAllocEdicts(10, WORDS, capacity);
    withEdicts(edicts, () => {
      for (const ed of edicts) ed._intView[50] = DOOR;
      assertEquals(edFindString(0, 50, MON), -1);
      assertEquals(edicts.length, 20, "as far as the search went");
    }, 20);
    const again = prAllocEdicts(10, WORDS, capacity);
    withEdicts(again, () => {
      for (const ed of again) ed._intView[50] = DOOR;
      assertEquals(edFindString(0, 50, 0), 10, "a new edict's field is unset");
      assertEquals(edFindFloat(10, 50, 0), 10);
      assertEquals(edFindFlags(0, 51, -1), -1);
    }, 20);
  }
});

Deno.test('edict searches: a string field of -1 is "", first in the search and after a miss', () => {
  const edicts = prAllocEdicts(10, WORDS);
  withEdicts(edicts, () => {
    for (const ed of edicts) ed._intView[50] = DOOR;
    edicts[0]._intView[50] = -1;
    edicts[6]._intView[50] = -1;
    assertEquals(edFindString(0, 50, 0), 0);
    assertEquals(edFindString(1, 50, 0), 6);
    assertEquals(edFindString(6, 50, -1), 6);
    assertEquals(edFindString(6, 50, MON), -1);
  });
});

Deno.test("edict searches: a miss is remembered from a live edict, and a free one's match is not", () => {
  const edicts = prAllocEdicts(10, WORDS);
  withEdicts(edicts, () => {
    for (const ed of edicts) ed._intView[50] = DOOR;
    edicts[2]._intView[50] = MON;
    edicts[2].free = true;
    edicts[3]._intView[50] = MONSTER;
    edicts[5]._intView[50] = MON;
    assertEquals(
      edFindString(0, 50, MON2),
      5,
      "the same bytes at another offset",
    );
    edicts[5].free = true;
    assertEquals(edFindString(0, 50, MON2), -1);
  });
});

Deno.test("edict searches: an edict below the first or past the most is prEdictNum's Host_Error", () => {
  withEdicts(prAllocEdicts(10, WORDS), () => {
    for (const find of [edFindString, edFindFloat, edFindFlags]) {
      assertThrows(() => find(-3, 50, 0), Error, "prEdictNum: bad number -3");
      assertEquals(find(0x80000000, 50, 0), -1, "past the last");
    }
  });
  const edicts = prAllocEdicts(10, WORDS);
  withEdicts(edicts, () => {
    progsDeps.sv!.maxEdicts = 8;
    edicts[9]._intView[50] = MON;
    assertThrows(
      () => edFindString(0, 50, MON),
      Error,
      "prEdictNum: bad number 8",
    );
  });
});
