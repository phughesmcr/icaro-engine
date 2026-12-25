// QuakeC extension builtins ported from Ironwail: maths, strings, tokenize,
// sprintf, clientstat, checkcommand, clientcommand, checkextension, the
// "= #0" name remap, and the table's "unimplemented builtin" for numbers past
// id's #78.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import * as cmd from "../../../src/console/cmd.ts";
import * as cmd_state from "../../../src/console/cmd_state.ts";
import { newServer, serverState } from "../../support/server_state.ts";
import * as print from "../../../src/console/print.ts";
import * as sizebuf from "../../../src/net/sizebuf.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSet,
  cvarSetChangeListener,
} from "../../../src/console/cvar.ts";
import { Cvar, MAX_PROGRAM_CVARS } from "../../../src/console/cvar_registry.ts";
import { cvarState } from "../../../src/console/cvar_state.ts";
import { cvarWriteVariables } from "../../../src/console/cvar.ts";
import { storageRegisterSettings } from "../../../src/platform/ports/storage_port.ts";
import {
  type LocalClient,
  setLocalClient,
} from "../../../src/host/local_player.ts";
import { swIsServerKey } from "../../../src/host/server_worker_protocol.ts";
import { pfFixme } from "../../../src/vm/builtins/core.ts";
import {
  prExtnames,
  prQcextensions,
} from "../../../src/vm/builtins/extensions.ts";
import { prStrftime } from "../../../src/vm/builtins/strings.ts";
import { pr_checkextension } from "../../../src/vm/progs_init.ts";
import {
  PROTOCOL_FITZQUAKE,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
  svc_updatecolors,
} from "../../../src/net/protocol/protocol_defs.ts";
import {
  prExtbuiltins,
  prInitBuiltins,
  prInitProgsBuiltins,
} from "../../../src/server/builtins/server_builtins.ts";
import { svCustomstats } from "../../../src/server/state.ts";
import * as server from "../../../src/server/state.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
  OP_CALL1,
  OP_CALL3,
  OP_DONE,
} from "../../../src/vm/opcodes.ts";
import { prAllocEdicts } from "../../../src/vm/progs_init.ts";
import { Edict, prEdictToProg } from "../../../src/vm/edict_mem.ts";
import { prPtrGetInt } from "../../../src/vm/pointer.ts";
import { prExecuteProgram } from "../../../src/vm/exec.ts";
import { CLIENT_OK } from "../../../src/platform/trust.ts";
import {
  prAppendString,
  prClearZoneStrings,
  prGetString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/vm/progs_strings.ts";
import { type Builtin, progsDeps, qcvm } from "../../../src/vm/progs.ts";
import { DDef, DFunction } from "../../../src/vm/opcodes.ts";
import { makeBrushModel } from "../../support/brush_model.ts";
import { statementCode } from "../../support/synthetic_progs.ts";
import { zeroedGlobals } from "../../support/vm_words.ts";

await import("../../support/server_calls.ts");

const printed: string[] = [];
const dprinted: string[] = [];
print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(args.length > 0 ? String(args[0]) : String(fmt)),
  (fmt, ...args) => dprinted.push([fmt, ...args].join("|")),
);

const ENTITYFIELDS = 105; // the system fields (progdefs.h entvars_t)

// Fresh globals, string table and builtins for one test; returns a restore function
function setup() {
  const saved = {
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
    prFunctions: qcvm.prFunctions,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prCode: qcvm.prCode,
    prStringsData: qcvm.prStringsData,
    prStringTempOfs: qcvm.prStringTempOfs,
    prArgc: qcvm.prArgc,
    prXfunction: qcvm.prXfunction,
    prXstatement: qcvm.prXstatement,
  };

  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.prStringTempOfs = 1;
  prClearZoneStrings();
  prInitBuiltins();
  printed.length = 0;

  return () => {
    qcvm.prBuiltins = saved.prBuiltins;
    qcvm.prNumbuiltins = saved.prNumbuiltins;
    qcvm.prFunctions = saved.prFunctions;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prCode = saved.prCode;
    prSetStringsData(saved.prStringsData);
    qcvm.prStringTempOfs = saved.prStringTempOfs;
    qcvm.prArgc = saved.prArgc;
    qcvm.prXfunction = saved.prXfunction;
    qcvm.prXstatement = saved.prXstatement;
    prClearZoneStrings();
  };
}

const str = (s: string) => prAppendString(s);

/**
 * A builtin's parameter: a number (float), a string, [ x, y, z ], or
 * { int: n } for an entity or field offset
 */
type QcParm = number | string | number[] | { readonly int: number };

// Calls builtin n directly with the given argument count and parameters
function call(n: number, ...parms: QcParm[]): void {
  qcvm.prArgc = parms.length;
  parms.forEach((p, i) => {
    const o = OFS_PARM0 + i * 3;
    if (typeof p === "string") {
      qcvm.prGlobalsInt[o] = str(p);
    } else if (Array.isArray(p)) {
      qcvm.prGlobalsFloat.set(p, o);
    } else if (typeof p === "object") {
      qcvm.prGlobalsInt[o] = p.int; // an entity or a field offset
    } else {
      qcvm.prGlobalsFloat[o] = p;
    }
  });
  qcvm.prBuiltins[n]();
}

const retF = () => qcvm.prGlobalsFloat[OFS_RETURN];
const retS = () => prGetString(qcvm.prGlobalsInt[OFS_RETURN]);

function makeFunction(firstStatement: number, sName = 0): DFunction {
  return Object.assign(new DFunction(), { firstStatement, sName });
}

/** The function of a row of prExtbuiltins */
function extBuiltin(name: string): Builtin {
  const row = prExtbuiltins.find(([n]) => n === name);
  assertExists(row, name);
  return row[1];
}

/** A client with these fields set, the rest as a new one has them */
function newClient(fields: Partial<server.Client>): server.Client {
  return Object.assign(new server.Client(), fields);
}

const buf = () => new sizebuf.SizeBuf({ size: 64, allowoverflow: true });
const bytes = (b: sizebuf.SizeBuf) =>
  Array.from(b.data.subarray(0, b.cursize)).join();

/** A client of the multicast tests, its player at `x` */
function clientAt(x: number, active = true): server.Client {
  const edict = new Edict(0, ENTITYFIELDS);
  edict.v.origin[0] = x;
  return newClient({ active, edict, message: buf(), datagram: buf() });
}

Deno.test("Maths builtins use Ironwail's numbers", () => {
  const restore = setup();

  try {
    call(60, Math.PI / 2);
    assertEqual(retF(), 1, "sin");
    call(61, 0);
    assertEqual(retF(), 1, "cos");
    call(62, 16);
    assertEqual(retF(), 4, "sqrt");
    call(97, 2, 10);
    assertEqual(retF(), 1024, "pow");
    call(94, 5, -2, 3);
    assertEqual(retF(), -2, "min of three");
    call(95, 5, -2, 9, 1);
    assertEqual(retF(), 9, "max of four");
    call(96, 0, 15, 10);
    assertEqual(retF(), 10, "bound high");
    call(96, 0, -5, 10);
    assertEqual(retF(), 0, "bound low");
    call(245, 7, 3);
    assertEqual(retF(), 1, "mod");
    call(245, -7, 3);
    assertEqual(retF(), -1, "mod truncates toward zero");
    call(245, 7.5, 2);
    assertEqual(retF(), 1.5, "mod of a fraction");
    call(245, 5, 0);
    assertEqual(retF(), 0, "mod by zero");
  } finally {
    restore();
  }
});

Deno.test("Conversion builtins: stof, stov, etos", () => {
  const restore = setup();

  try {
    call(81, "  -12.5abc");
    assertEqual(retF(), -12.5, "stof");
    call(81, "xyz");
    assertEqual(retF(), 0, "stof of junk");
    call(117, "'1 -2.5 3'");
    assertEqual(
      Array.from(qcvm.prGlobalsFloat.subarray(OFS_RETURN, OFS_RETURN + 3))
        .join(
          " ",
        ),
      "0 1 -2.5",
      "stov: COM_Parse makes the quote its own token",
    );
    call(117, "1 2");
    assertEqual(
      Array.from(qcvm.prGlobalsFloat.subarray(OFS_RETURN, OFS_RETURN + 3))
        .join(
          " ",
        ),
      "1 2 0",
      "stov with two tokens",
    );
    const oldSv = serverState.sv;
    try {
      serverState.sv = newServer({
        edicts: prAllocEdicts(4, ENTITYFIELDS),
        numEdicts: 4,
      });
      qcvm.prGlobalsInt[OFS_PARM0] = 3;
      qcvm.prArgc = 1;
      qcvm.prBuiltins[65]();
      assertEqual(retS(), "entity 3", "etos");
    } finally {
      serverState.sv = oldSv;
    }
  } finally {
    restore();
  }
});

Deno.test("String builtins: strlen, strcat, substring", () => {
  const restore = setup();

  try {
    call(114, "hello");
    assertEqual(retF(), 5, "strlen");
    call(115, "a", "bc", "def");
    assertEqual(retS(), "abcdef", "strcat");
    call(115);
    assertEqual(retS(), "", "strcat of nothing");

    call(115, "x".repeat(800), "y".repeat(800));
    assertEqual(retS().length, STRINGTEMP_LENGTH - 1, "strcat truncates");
    assertEqual(
      printed.some((m) => m.includes("PF_strcat: overflow")),
      true,
      "strcat warns",
    );

    for (
      const [start, length, want] of [
        [1, 3, "ell"],
        [-3, 2, "ll"],
        [1, -1, "ello"],
        [1, -2, "ell"],
        [10, 1, ""],
        [0, 0, ""],
        [-10, 2, "he"],
        [3, 100, "lo"],
      ]
    ) {
      call(116, "hello", start, length);
      assertEqual(retS(), want, `substring( "hello", ${start}, ${length} )`);
    }
  } finally {
    restore();
  }
});

Deno.test("strzone keeps a string until strunzone, which recycles its block", () => {
  const restore = setup();

  try {
    call(118, "abc", "de");
    const a = qcvm.prGlobalsInt[OFS_RETURN];
    assertEqual(prGetString(a), "abcde", "strzone joins its arguments");

    // temp strings don't touch it
    for (let i = 0; i < STRINGTEMP_BUFFERS + 1; i++) {
      call(115, "tmp");
    }
    assertEqual(
      prGetString(a),
      "abcde",
      "zoned string survives the temp ring",
    );

    qcvm.prGlobalsInt[OFS_PARM0] = a;
    qcvm.prArgc = 1;
    qcvm.prBuiltins[119]();
    assertEqual(printed.length, 0, "no warning for a zoned string");

    call(118, "xyz");
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], a, "freed block reused");
    assertEqual(prGetString(a), "xyz", "reused block holds the new string");

    call(118, "a much longer string than before");
    const b = qcvm.prGlobalsInt[OFS_RETURN];
    assertEqual(b !== a, true, "a block too small is not reused");

    qcvm.prGlobalsInt[OFS_PARM0] = 0;
    qcvm.prBuiltins[119]();
    assertEqual(printed.length, 0, "strunzone of the null string is silent");

    qcvm.prGlobalsInt[OFS_PARM0] = str("never zoned");
    qcvm.prBuiltins[119]();
    assertEqual(
      printed.some((m) => m.includes("wasn't strzoned")),
      true,
      "warns for a string that was not zoned",
    );

    // growing the string table keeps zoned strings
    str("z".repeat(qcvm.prStringsData.length + 10));
    assertEqual(prGetString(a), "xyz", "zoned string survives table growth");
    assertEqual(
      prGetString(b),
      "a much longer string than before",
      "appended zone block survives table growth",
    );

    printed.length = 0;
    qcvm.prGlobalsInt[OFS_PARM0] = b;
    qcvm.prBuiltins[119]();
    qcvm.prBuiltins[119]();
    assertEqual(
      printed.length,
      1,
      "a second strunzone of the same string warns",
    );
  } finally {
    restore();
  }
});

Deno.test("tokenize and tokenize_console, then argv and argc", () => {
  const restore = setup();
  const argcNumber = 1268; // Ironwail's eleventh numberless builtin

  try {
    for (const tokenize of [441, 514]) {
      const label = "builtin " + tokenize + ": ";
      call(tokenize, '  say "hello there" 42 ');
      assertEqual(retF(), 3, label + "token count");
      qcvm.prBuiltins[argcNumber]();
      assertEqual(retF(), 3, label + "argc");
      call(442, 1);
      assertEqual(retS(), "hello there", label + "argv 1");
      call(442, -1);
      assertEqual(retS(), "42", label + "argv -1 counts from the end");
      call(442, 3);
      assertEqual(
        qcvm.prGlobalsInt[OFS_RETURN],
        0,
        label + "argv past the end is the null string",
      );

      call(tokenize, "x ".repeat(70));
      assertEqual(retF(), 64, label + "at most MAXQCTOKENS tokens");
    }
  } finally {
    restore();
  }
});

Deno.test("ftoi and itof convert between float and int bits", () => {
  const restore = setup();

  try {
    call(1271, -7.9); // ftoi
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], -7, "ftoi truncates");
    qcvm.prGlobalsInt[OFS_PARM0] = 12;
    qcvm.prBuiltins[1270](); // itof
    assertEqual(retF(), 12, "itof");
  } finally {
    restore();
  }
});

Deno.test("sprintf formats as C printf", () => {
  const restore = setup();

  // Expected strings are from the system C library's snprintf
  const floats = [
    ["%f", 3.14159, "3.141590"],
    ["%.2f", -1.5, "-1.50"],
    ["%e", 123.456, "1.234560e+02"],
    ["%.3E", 0.0001234, "1.234E-04"],
    ["%g", 100000, "100000"],
    ["%g", 1234567, "1.23457e+06"],
    ["%g", 0.0001234, "0.0001234"],
    ["%g", 1e-5, "1e-05"],
    ["%G", 1e-5, "1E-05"],
    ["%#g", 1, "1.00000"],
    ["%10.3f", 3.14159, "     3.142"],
    ["%-10.1f|", -1.5, "-1.5      |"],
    ["%+g", 1, "+1"],
    ["% g", 1, " 1"],
    ["%010.2f", -1.5, "-000001.50"],
    ["%#.0f", 1, "1."],
    ["%.0e", 123.456, "1e+02"],
    ["%g", -0, "-0"],
    ["%f", 1e30, "1000000015047466219876688855040.000000"],
    ["%d", -7.9, "-7"],
    ["%x", 255, "ff"],
    ["%#X", 255, "0XFF"],
    ["%#o", 8, "010"],
    ["%05d", -42, "-0042"],
    ["%.3d", 7, "007"],
    ["%08.3d", 7, "     007"],
    ["%.0d", 0, ""],
    ["%c", 65, "A"],
    ["%v", [1, -2.5, 0.125], "1 -2.5 0.125"],
  ];

  try {
    for (const [fmt, value, want] of floats) {
      call(627, fmt, value);
      assertEqual(retS(), want, `sprintf( "${fmt}", ${value} )`);
    }

    call(627, "%s|%5s|%-5s|%.2s|%S", "ab", "ab", "ab", "abc", "q");
    assertEqual(retS(), 'ab|   ab|ab   |ab|"q"', "strings");
    call(627, "%ld %li %lx", 0, 0, 0);
    qcvm.prGlobalsInt[OFS_PARM0 + 3] = -5;
    qcvm.prGlobalsInt[OFS_PARM0 + 6] = 7;
    qcvm.prGlobalsInt[OFS_PARM0 + 9] = -1;
    qcvm.prBuiltins[627]();
    assertEqual(retS(), "-5 7 ffffffff", "l reads int arguments");
    call(627, "%5i|%hi", 0, 42);
    qcvm.prGlobalsInt[OFS_PARM0 + 3] = 42;
    qcvm.prBuiltins[627]();
    assertEqual(
      retS(),
      "   42|42",
      "%i defaults to an int argument, %hi reads a float",
    );
    call(627, "%2$s %1$s %%", "world", "hello");
    assertEqual(retS(), "hello world %", "positional arguments");
    call(627, "%*d|%-*d|%.*f", 4, 7, 3, 8, 2, 3.14159);
    assertEqual(retS(), "   7|8  |3.14", "star width and precision");
    call(627, "%d %d", 1);
    assertEqual(retS(), "1 0", "missing arguments read as 0");
    call(627, "a%qb", 1);
    assertEqual(retS(), "a", "bad directive stops the output");
    call(627, "%s", "x".repeat(2000));
    assertEqual(
      retS().length,
      STRINGTEMP_LENGTH - 1,
      "output cut to the temp buffer",
    );
    call(627, "%*d|", 2000000000, 5);
    assertEqual(
      retS(),
      " ".repeat(STRINGTEMP_LENGTH - 1),
      "huge width is cut, not thrown",
    );
    call(627, "%-2000000000d|", 5);
    assertEqual(
      retS(),
      "5" + " ".repeat(STRINGTEMP_LENGTH - 2),
      "huge left-justified width",
    );
    call(627, "%.2000000000f", 5.5);
    assertEqual(
      retS(),
      "5.5" + "0".repeat(STRINGTEMP_LENGTH - 4),
      "huge precision",
    );
    call(627, "%.2000000000e", 5.5);
    assertEqual(
      retS(),
      "5.5" + "0".repeat(STRINGTEMP_LENGTH - 4),
      "huge %e precision",
    );
  } finally {
    restore();
  }
});

Deno.test("finaleFinished returns false", () => {
  const restore = setup();

  try {
    // numberless, as in Quakespasm-Spiked: #79 is not finaleFinished
    const finaleFinished = extBuiltin("ex_finalefinished");
    qcvm.prGlobalsFloat[OFS_RETURN] = 5;
    finaleFinished();
    assertEqual(retF(), 0, "finaleFinished");
  } finally {
    restore();
  }
});

Deno.test("Builtins are reached through OP_CALL with its argument count, and unported numbers are unimplemented", () => {
  const restore = setup();

  try {
    // function 1: min( 4, -3, 2 ); function 2 is builtin #94 (min).
    // Functions 3 and 4: the first unported number past id's, and the last
    // slot, which numberless builtins never take (they count down from
    // MAX_BUILTINS - 2)
    const fn = 30;
    const unported = qcvm.prBuiltins.indexOf(pfFixme, 100);
    const last = qcvm.prNumbuiltins - 1;
    assertEqual(unported > 0, true, "an unported extension number");
    assertEqual(qcvm.prBuiltins[last], pfFixme, "the last slot is unported");
    qcvm.prFunctions = [
      new DFunction(),
      makeFunction(0),
      makeFunction(-94),
      makeFunction(-unported),
      makeFunction(-last),
    ];
    qcvm.prCode = statementCode([{ op: OP_CALL3, a: fn, b: 0, c: 0 }, {
      op: OP_DONE,
      a: OFS_RETURN,
      b: 0,
      c: 0,
    }]);
    qcvm.prGlobalsInt[fn] = 2;
    qcvm.prGlobalsFloat[OFS_PARM0] = 4;
    qcvm.prGlobalsFloat[OFS_PARM1] = -3;
    qcvm.prGlobalsFloat[OFS_PARM2] = 2;
    prExecuteProgram(1);
    assertEqual(retF(), -3, "min through OP_CALL3");

    for (const target of [3, 4]) {
      qcvm.prCode = statementCode([{ op: OP_CALL1, a: fn, b: 0, c: 0 }, {
        op: OP_DONE,
        a: OFS_RETURN,
        b: 0,
        c: 0,
      }]);
      qcvm.prGlobalsInt[fn] = target;
      let message = null;
      const sentinel = new Error("sentinel");
      const old = progsDeps.hostError;
      progsDeps.hostError = (m) => {
        message = m;
        throw sentinel;
      };
      printed.length = 0;
      try {
        prExecuteProgram(1);
      } catch (e) {
        if (e !== sentinel) {
          throw e;
        }
      } finally {
        progsDeps.hostError = old;
      }

      assertEqual(message, "Program error", "function " + target + " errors");
      assertEqual(
        printed.some((m) => m.includes("unimplemented builtin")),
        true,
        "unimplemented builtin for function " + target,
      );
    }
  } finally {
    restore();
  }
});

Deno.test('PR_InitProgsBuiltins binds "= #0" functions by name', () => {
  const restore = setup();

  try {
    const names = [
      "ftoi",
      "sin",
      "makevectors",
      "not_a_builtin",
      "strlen",
      "localsound",
      "ex_bprint",
      "ex_localsound",
      "ex_finaleFinished",
    ];
    const functions = [makeFunction(0)];
    for (const name of names) {
      functions.push(makeFunction(0, str(name)));
    }
    functions[5].locals = 1; // has locals: a real QuakeC function, left alone
    qcvm.prFunctions = functions;

    prInitProgsBuiltins();

    assertEqual(functions[1].firstStatement, -1271, "ftoi");
    assertEqual(functions[2].firstStatement, -60, "sin");
    assertEqual(functions[3].firstStatement, -1, "makevectors");
    assertEqual(functions[4].firstStatement, 0, "unknown name");
    assertEqual(functions[5].firstStatement, 0, "function with locals");
    // Quakespasm-Spiked has no plain "localsound"; #80 is infokey
    assertEqual(functions[6].firstStatement, 0, "localsound: no such name");
    assertEqual(functions[7].firstStatement, -1277, "ex_bprint");
    assertEqual(
      qcvm.prBuiltins[1277],
      qcvm.prBuiltins[23],
      "ex_bprint is bprint",
    );
    assertEqual(functions[8].firstStatement, -1272, "ex_localsound");
    assertEqual(
      qcvm.prBuiltins[1272],
      extBuiltin("ex_localsound"),
      "ex_localsound is localsound",
    );
    assertEqual(
      qcvm.prBuiltins[1272] !== qcvm.prBuiltins[80],
      true,
      "ex_localsound is not #80",
    );
    // the re-release's spelling; #79 is unassigned, as in Quakespasm-Spiked
    const finale = -functions[9].firstStatement;
    assertEqual(finale > 80, true, "ex_finaleFinished: a numberless slot");
    assertEqual(
      qcvm.prBuiltins[finale],
      extBuiltin("ex_finalefinished"),
      "ex_finaleFinished is finaleFinished",
    );
  } finally {
    restore();
  }
});

// The 2021 re-release builtins that Ironwail stubs to 0. Without them the
// first weapon or ammo pickup (W_WantsToChangeWeapon) stops the server with
// "unimplemented builtin", and mg1's chasing monsters do the same.
Deno.test("Re-release ex_ builtins bind by name and return 0 as in Ironwail", () => {
  const restore = setup();

  try {
    const names = [
      "ex_CheckPlayerEXFlags",
      "ex_walkpathtogoal",
      "ex_finaleFinished",
      "ex_finalefinished",
    ];
    const functions = [makeFunction(0), makeFunction(0)];
    for (const name of names) {
      functions.push(makeFunction(0, str(name)));
    }
    qcvm.prFunctions = functions;

    prInitProgsBuiltins();

    for (let i = 0; i < names.length; i++) {
      assertEqual(
        functions[2 + i].firstStatement < 0,
        true,
        names[i] + " is bound",
      );
    }
    assertEqual(
      functions[4].firstStatement,
      functions[5].firstStatement,
      "ex_finaleFinished shares ex_finalefinished's slot",
    );

    // function 1: return target( entity 1 ) (or ( 64, goal ) for walkpathtogoal)
    const fn = 30;
    for (let i = 0; i < names.length; i++) {
      qcvm.prCode = statementCode([{ op: OP_CALL3, a: fn, b: 0, c: 0 }, {
        op: OP_DONE,
        a: OFS_RETURN,
        b: 0,
        c: 0,
      }]);
      qcvm.prGlobalsInt[fn] = 2 + i;
      qcvm.prGlobalsInt[OFS_PARM0] = 1;
      qcvm.prGlobalsFloat[OFS_PARM1] = 64;
      qcvm.prGlobalsFloat[OFS_RETURN] = 5;
      printed.length = 0;
      prExecuteProgram(1);
      assertEqual(retF(), 0, names[i] + " returns 0");
      assertEqual(printed.length, 0, names[i] + " prints nothing");
    }
  } finally {
    restore();
  }
});

const f32 = (x: number) => Math.fround(x);

Deno.test("Inverse trig and tan: asin, acos, atan, atan2, tan (#471-#475)", () => {
  const restore = setup();

  try {
    call(471, 1);
    assertEqual(retF(), f32(Math.PI / 2), "asin(1)");
    call(471, -0.5);
    assertEqual(retF(), f32(-Math.PI / 6), "asin(-0.5)");
    call(472, 1);
    assertEqual(retF(), 0, "acos(1)");
    call(472, 0);
    assertEqual(retF(), f32(Math.PI / 2), "acos(0)");
    call(473, 1);
    assertEqual(retF(), f32(Math.PI / 4), "atan(1)");
    // atan2(y, x): the first parameter is y, as C's atan2
    call(474, 1, 0);
    assertEqual(retF(), f32(Math.PI / 2), "atan2(1, 0)");
    call(474, 0, -1);
    assertEqual(retF(), f32(Math.PI), "atan2(0, -1)");
    call(474, -1, -1);
    assertEqual(retF(), f32(-3 * Math.PI / 4), "atan2(-1, -1)");
    call(475, 0);
    assertEqual(retF(), 0, "tan(0)");
    call(475, f32(Math.PI / 4));
    assertEqual(retF(), f32(Math.tan(f32(Math.PI / 4))), "tan(pi/4)");
    call(471, 2);
    assertEqual(Number.isNaN(retF()), true, "asin out of range is NaN");
  } finally {
    restore();
  }
});

Deno.test("vectorvectors sets v_forward, v_right and v_up from a direction (#432)", () => {
  const restore = setup();
  const savedGlobals = qcvm.prGlobalStruct;
  const globals = zeroedGlobals();
  qcvm.prGlobalStruct = globals;
  const vec = (v: Float32Array) => Array.from(v).join(" ");

  try {
    // facing +x: right is -y, up is +z (as makevectors '0 0 0')
    call(432, [3, 0, 0]);
    assertEqual(vec(globals.v_forward), "1 0 0", "forward of +x");
    assertEqual(vec(globals.v_right), "0 -1 0", "right of +x");
    assertEqual(vec(globals.v_up), "0 0 1", "up of +x");

    // straight up: right is -y, up = right x forward = -x
    call(432, [0, 0, 5]);
    assertEqual(vec(globals.v_forward), "0 0 1", "forward of +z");
    assertEqual(vec(globals.v_right), "0 -1 0", "right of +z");
    assertEqual(vec(globals.v_up), "-1 0 0", "up of +z");

    // diagonal: right is normalized
    call(432, [1, 1, 0]);
    const h = f32(Math.SQRT1_2);
    assertEqual(vec(globals.v_forward), `${h} ${h} 0`, "forward");
    assertEqual(vec(globals.v_right), `${h} ${-h} 0`, "right");

    // zero: everything zero, and v_right[1] is 0, not -1
    globals.v_right.set([9, 9, 9]);
    call(432, [0, 0, 0]);
    assertEqual(vec(globals.v_forward), "0 0 0", "forward of 0");
    assertEqual(vec(globals.v_right), "0 0 0", "right of 0");
    assertEqual(vec(globals.v_up), "0 0 0", "up of 0");
  } finally {
    qcvm.prGlobalStruct = savedGlobals;
    restore();
  }
});

Deno.test("str2chr reads one byte, from the end for a negative index (#222)", () => {
  const restore = setup();

  try {
    call(222, "abc", 1);
    assertEqual(retF(), 98, "str2chr(abc, 1)");
    call(222, "abc", -1);
    assertEqual(retF(), 99, "negative counts from the end");
    call(222, "abc", -3);
    assertEqual(retF(), 97, "-length is the first byte");
    call(222, "abc", 3);
    assertEqual(retF(), 0, "the length is the NUL");
    call(222, "abc", 4);
    assertEqual(retF(), 0, "past the end");
    call(222, "abc", -4);
    assertEqual(retF(), 0, "before the start");
    call(222, "", 0);
    assertEqual(retF(), 0, "empty string");
    call(222, "\xe1z", 0);
    assertEqual(retF(), 225, "a high byte is unsigned");
    call(222, "xyz");
    assertEqual(retF(), 120, "the index defaults to 0");
    call(222, "abc", 1.9);
    assertEqual(retF(), 98, "the index truncates");
  } finally {
    restore();
  }
});

Deno.test("chr2str joins bytes, maps U+E0xx to Quake chars and others to ? (#223)", () => {
  const restore = setup();

  try {
    call(223, 104, 105);
    assertEqual(retS(), "hi", "two chars");
    call(223, 0xe0c1, 0xe041);
    assertEqual(retS(), "\xc1A", "U+E0xx is the Quake char xx");
    call(223, 255);
    assertEqual(retS(), "\xff", "255 is kept");
    call(223, 256, 0x263a, -1, 65);
    assertEqual(retS(), "???A", "anything else is ?");
    call(223, 72, 0, 73);
    assertEqual(retS(), "H", "a 0 ends the string");
  } finally {
    restore();
  }
});

Deno.test("strconv changes case and colour as FTE_STRINGS does (#224)", () => {
  const restore = setup();
  const bytes = () => Array.from(retS(), (c) => c.charCodeAt(0)).join(",");

  try {
    call(224, 1, 0, 0, "HeLLo 12!");
    assertEqual(retS(), "hello 12!", "lower case");
    call(224, 2, 0, 0, "ab", "cd");
    assertEqual(retS(), "ABCD", "upper case of all the string arguments");

    // red: letters + 128, digits to the red digits (+128), punctuation + 128
    call(224, 0, 2, 2, "a1!");
    assertEqual(bytes(), "225,177,161", "to red");
    call(224, 0, 1, 1, "\xe1\xb1\xa1");
    assertEqual(retS(), "a1!", "red back to white");
    call(224, 2, 1, 0, "\xe1");
    assertEqual(retS(), "A", "white and upper case of a red letter");

    // alternate: 5 makes even characters red, 6 odd ones
    call(224, 0, 5, 0, "aaaa");
    assertEqual(bytes(), "225,97,225,97", "alternate");
    call(224, 0, 6, 0, "aaaa");
    assertEqual(bytes(), "97,225,97,225", "alternate-alternate");

    // the special digits: 3 is '0' - 30, 4 is '0' + 128 - 30
    call(224, 0, 0, 3, "09");
    assertEqual(bytes(), "18,27", "redspecial digits");
    call(224, 0, 0, 4, "0");
    assertEqual(bytes(), "146", "whitespecial digit");
    call(224, 0, 0, 1, "\x12\x92\xb0");
    assertEqual(retS(), "000", "every digit set back to plain");

    // control characters (low 4 bits of 7) keep their value
    call(224, 0, 2, 0, "\n\x8a");
    assertEqual(bytes(), "10,138", "special chars unchanged");
    call(224, 0, 0, 0, "a\xa1");
    assertEqual(bytes(), "97,161", "0 0 0 changes nothing");
  } finally {
    restore();
  }
});

Deno.test("clientstat registers numeric stats, replacing one by index, and progs load clears them (#232)", () => {
  const restore = setup();
  qcvm.prFunctions = [];
  prInitProgsBuiltins();

  try {
    call(232, 40, 2, { int: 10 }); // ev_float
    call(232, 41, 3, { int: 12 }); // ev_vector
    call(232, 42, 8, { int: 14 }); // ev_ext_integer
    call(232, 43, 4, { int: 15 }); // ev_entity
    call(232, 40, 3, { int: 20 }); // replaces 40
    call(232, 44, 1, { int: 21 }); // ev_string: ignored
    call(232, 45, 6, { int: 22 }); // ev_function: ignored
    call(232, 256, 2, { int: 23 }); // out of range
    call(232, -1, 2, { int: 24 }); // out of range
    call(232, 255, 2, { int: 25 }); // the last index

    assertEqual(
      JSON.stringify(svCustomstats),
      JSON.stringify([
        { idx: 40, type: 3, fld: 20 },
        { idx: 41, type: 3, fld: 12 },
        { idx: 42, type: 8, fld: 14 },
        { idx: 43, type: 4, fld: 15 },
        { idx: 255, type: 2, fld: 25 },
      ]),
      "registered stats",
    );

    prInitProgsBuiltins();
    assertEqual(svCustomstats.length, 0, "cleared when progs load");
  } finally {
    svCustomstats.length = 0;
    restore();
  }
});

cmd.cmdInit();
// the client command list is the CLIENT_OK commands (platform/trust.ts)
cmd.cmdAddCommand("say", () => {}, CLIENT_OK);
const ran: [client: server.Client | null, argument: string][] = [];
cmd.cmdAddCommand("zz_qc_command", () => {});
cmd.cmdAddCommand(
  "sayzz_qc",
  (ctx) => ran.push([ctx.client, cmd.cmdArgv(1)]),
  CLIENT_OK,
);
cmd.cmdExecuteString("alias zz_qc_alias echo", cmd_state.srcCommand);
cvarRegisterVariable(new Cvar("zz_qc_cvar", "1"));

Deno.test("checkcommand: 1 command, 2 alias, 3 cvar, 0 none, ignoring case for commands and aliases (#294)", () => {
  const restore = setup();

  try {
    call(294, "zz_qc_command");
    assertEqual(retF(), 1, "command");
    call(294, "ZZ_QC_Command");
    assertEqual(retF(), 1, "command in another case");
    call(294, "zz_qc_alias");
    assertEqual(retF(), 2, "alias");
    call(294, "ZZ_QC_ALIAS");
    assertEqual(retF(), 2, "alias in another case");
    call(294, "zz_qc_cvar");
    assertEqual(retF(), 3, "cvar");
    call(294, "zz_qc_nothing");
    assertEqual(retF(), 0, "nothing");
  } finally {
    restore();
  }
});

Deno.test("globalstat registers a stat that reads a global by name (#233)", () => {
  const restore = setup();
  const oldDefs = qcvm.prGlobaldefs;
  qcvm.prFunctions = [];
  prInitProgsBuiltins();
  const def = new DDef();
  def.sName = str("zz_score");
  def.ofs = 40;
  qcvm.prGlobaldefs = [def];

  try {
    call(233, 50, 2, "zz_score");
    call(233, 51, 2, "zz_missing"); // no such global: nothing
    call(232, 52, 2, { int: 9 }); // clientstat: a field, no global
    assertEqual(
      JSON.stringify(svCustomstats),
      JSON.stringify([
        { idx: 50, type: 2, fld: 0, glob: 40 },
        { idx: 52, type: 2, fld: 9 },
      ]),
      "registered stats",
    );
    call(232, 52, 2, { int: 9 }); // the same again
    assertEqual(printed.length, 0, "nothing to warn of");
    call(232, 50, 2, { int: 7 }); // the same index again is a field
    assertEqual(svCustomstats[0].glob, undefined, "replaced");
    assertEqual(svCustomstats[0].fld, 7, "by the field");
    assertEqual(printed.length, 2, "with a warning"); // its prefix, its text
  } finally {
    qcvm.prGlobaldefs = oldDefs;
    svCustomstats.length = 0;
    restore();
  }
});

Deno.test("multicast sends the MSG_MULTICAST buffer to the clients its target names and empties it (#82)", () => {
  const restore = setup();
  const savedSV = serverState.sv;
  const savedClients = server.svs.clients;
  const savedMax = server.svs.maxclients;
  const clients = [clientAt(0), clientAt(0, false), clientAt(0)];
  const sv = newServer({
    state: 1, // ss_active
    worldmodel: null,
    datagram: buf(),
    reliableDatagram: buf(),
    signon: buf(),
    edicts: prAllocEdicts(4, ENTITYFIELDS),
    numEdicts: 4,
    maxEdicts: 4,
  });
  serverState.sv = sv;
  server.svs.clients = clients;
  server.svs.maxclients = 3;
  const write = (...values: number[]) => {
    for (const v of values) call(52, 4, v); // WriteByte(MSG_MULTICAST, v)
  };

  try {
    write(1, 2);
    call(82, [0, 0, 0], 0); // MULTICAST_ALL_U
    assertEqual(bytes(sv.datagram), "1,2", "unreliable, to all");
    assertEqual(clients[0].message.cursize, 0, "none in a message");

    write(3);
    call(82, [0, 0, 0], 5); // MULTICAST_PVS_R, with no map: everyone
    assertEqual(bytes(clients[0].message), "3", "reliable to client 0");
    assertEqual(clients[1].message.cursize, 0, "not an inactive client");
    assertEqual(bytes(clients[2].message), "3", "reliable to client 2");
    assertEqual(bytes(sv.datagram), "1,2", "the buffer was emptied");

    write(5);
    call(82, [0, 0, 0], 2); // MULTICAST_PVS_U, with no map: everyone
    assertEqual(bytes(clients[0].datagram), "5", "unreliable to client 0");
    assertEqual(clients[1].datagram.cursize, 0, "not an inactive client");
    assertEqual(bytes(clients[2].datagram), "5", "unreliable to client 2");
    assertEqual(bytes(sv.datagram), "1,2", "not in the server's datagram");

    write(6);
    call(82, [0, 0, 0], 4); // MULTICAST_PHS_R: every client, as QSS has it
    assertEqual(bytes(sv.reliableDatagram), "6", "reliable, to all");

    write(7);
    call(82, [0, 0, 0], 1); // MULTICAST_PHS_U
    assertEqual(bytes(sv.datagram), "1,2,7", "unreliable, to all");

    // QuakeC's multicast writes to a full unreliable buffer, as QSS does
    sv.datagram.cursize = sv.datagram.maxsize - 1;
    clients[2].datagram.cursize = clients[2].datagram.maxsize - 1;
    write(8, 9);
    call(82, [0, 0, 0], 0); // MULTICAST_ALL_U
    assertEqual(sv.datagram.overflowed, true, "the full datagram, written");
    write(8, 9);
    call(82, [0, 0, 0], 2); // MULTICAST_PVS_U
    assertEqual(clients[2].datagram.overflowed, true, "a full client's");
    // ONE_R: the client msg_entity names, entity 3 for slot 2
    const savedGlobals = qcvm.prGlobalStruct;
    try {
      for (const c of clients) c.message = buf();
      qcvm.prGlobalStruct = Object.assign(zeroedGlobals(), {
        msg_entity: 3,
      });
      write(10);
      call(82, [0, 0, 0], 7); // MULTICAST_ONE_R
      assertEqual(bytes(clients[2].message), "10", "msg_entity's client");
      assertEqual(clients[0].message.cursize, 0, "no other");
      qcvm.prGlobalStruct = Object.assign(zeroedGlobals(), {
        msg_entity: 2,
      }); // slot 1, inactive
      write(11);
      call(82, [0, 0, 0], 6); // MULTICAST_ONE_U
      assertEqual(clients[1].datagram.cursize, 0, "an inactive one");
    } finally {
      qcvm.prGlobalStruct = savedGlobals;
    }
    sv.state = 0; // ss_loading: the signon
    write(4);
    call(82, [0, 0, 0], 8); // MULTICAST_INIT
    assertEqual(bytes(sv.signon), "4", "the signon");
  } finally {
    serverState.sv = savedSV;
    server.svs.clients = savedClients;
    server.svs.maxclients = savedMax;
    restore();
  }
});

Deno.test("multicast's PVS forms reach only the clients whose leaf the origin's PVS sees (#82)", () => {
  const restore = setup();
  const savedSV = serverState.sv;
  const savedClients = server.svs.clients;
  const savedMax = server.svs.maxclients;
  // x > 0 is leaf 1 (it sees only itself), x < 0 is leaf 2; leaf 0 is solid
  const worldmodel = makeBrushModel({
    root: {
      plane: { normal: [1, 0, 0] },
      children: [{ contents: -1, visofs: 0 }, { contents: -1, visofs: 1 }],
    },
    visdata: new Uint8Array([0b01, 0b10]),
  });
  const clients = [clientAt(5), clientAt(-5), clientAt(1)];
  const sv = newServer({
    state: 1,
    worldmodel,
    datagram: buf(),
    reliableDatagram: buf(),
    signon: buf(),
  });
  serverState.sv = sv;
  server.svs.clients = clients;
  server.svs.maxclients = 3;

  try {
    call(52, 4, 9); // WriteByte(MSG_MULTICAST, 9)
    call(82, [5, 0, 0], 2); // MULTICAST_PVS_U from leaf 1
    assertEqual(bytes(clients[0].datagram), "9", "a client in the leaf");
    assertEqual(clients[1].datagram.cursize, 0, "a client in the other leaf");
    assertEqual(bytes(clients[2].datagram), "9", "another in the leaf");
    assertEqual(sv.datagram.cursize, 0, "not for all");

    call(52, 4, 10);
    call(82, [-5, 0, 0], 5); // MULTICAST_PVS_R from leaf 2
    assertEqual(clients[0].message.cursize, 0, "reliable, not in leaf 2");
    assertEqual(bytes(clients[1].message), "10", "reliable, in leaf 2");
    assertEqual(
      clients[2].message.cursize,
      0,
      "reliable, not in leaf 2 either",
    );
  } finally {
    serverState.sv = savedSV;
    server.svs.clients = savedClients;
    server.svs.maxclients = savedMax;
    restore();
  }
});

Deno.test("clientcommand runs a client's command as that client, and refuses others (#440)", () => {
  const restore = setup();
  const savedSV = serverState.sv;
  const savedClients = server.svs.clients;
  const savedMax = server.svs.maxclients;
  const client = newClient({ active: true, name: "Ranger" });
  serverState.sv = newServer({
    edicts: prAllocEdicts(3, ENTITYFIELDS),
    numEdicts: 3,
    maxEdicts: 3,
  });
  server.svs.clients = [client];
  server.svs.maxclients = 1;

  try {
    ran.length = 0;
    call(440, { int: 1 }, "sayzz_qc hello");
    assertEqual(ran.length, 1, "the command ran");
    assertEqual(ran[0][0], client, "as the client");
    assertEqual(ran[0][1], "hello", "with its arguments");

    ran.length = 0;
    dprinted.length = 0;
    call(440, { int: 1 }, "zz_qc_command");
    assertEqual(
      dprinted.join("\n"),
      "%s tried to %s\n|Ranger|zz_qc_command",
      "a command a client may not send",
    );

    for (const ent of [0, 2]) {
      printed.length = 0;
      call(440, { int: ent }, "sayzz_qc x");
      assertEqual(
        printed.join(""),
        "PF_clientcommand: not a client\n",
        "entity " + ent,
      );
    }
    client.active = false;
    printed.length = 0;
    call(440, { int: 1 }, "sayzz_qc x");
    assertEqual(
      printed.join(""),
      "PF_clientcommand: not a client\n",
      "inactive client",
    );
    assertEqual(ran.length, 0, "none of those ran");
  } finally {
    serverState.sv = savedSV;
    server.svs.clients = savedClients;
    server.svs.maxclients = savedMax;
    restore();
  }
});

// The names mods probe that Ironwail doesn't know
const PROBED_NAMES = [
  "DP_SV_POINTPARTICLES",
  "FTE_SV_POINTPARTICLES",
  "DP_GFX_FOG",
  "DP_QC_GETSURFACE",
  "DP_TE_PARTICLERAIN",
  "DP_TE_PARTICLESNOW",
  "DP_SV_ROTATINGBMODEL",
  "FTE_ENT_SKIN_CONTENTS",
  "DP_QC_RANDOMVEC",
  "EXT_BITSHIFT",
  "FTE_PART_NAMESPACE_EFFECTINFO",
  "DP_SV_SETCOLOR",
  "EX_EXTENDED_EF",
  "EX_MOVETYPE_GIB",
  "EX_PROMPT",
  "QUAKE_EX",
  "",
  "fte_qc_checkcommand",
];

const OFFERED = "DP_CON_SET DP_CON_SETA DP_EF_NOSHADOW DP_EF_BLUE DP_EF_RED " +
  "DP_INPUTBUTTONS DP_ENT_ALPHA " +
  "DP_ENT_COLORMOD DP_ENT_SCALE DP_ENT_TRAILEFFECTNUM DP_QC_AUTOCVARS DP_QC_ASINACOSATANATAN2TAN " +
  "DP_QC_CVAR_DEFSTRING DP_QC_CVAR_STRING DP_QC_CVAR_TYPE DP_QC_ETOS " +
  "DP_QC_COPYENTITY DP_QC_FINDCHAIN DP_QC_FINDCHAINFLAGS DP_QC_FINDCHAINFLOAT " +
  "DP_QC_FINDFLAGS DP_QC_FINDFLOAT DP_QC_TRACEBOX " +
  "DP_QC_STRINGBUFFERS DP_QC_CRC16 DP_QC_URI_ESCAPE DP_REGISTERCVAR " +
  "DP_QC_FS_SEARCH DP_QC_FS_SEARCH_PACKFILE DP_QC_WHICHPACK DP_TE_STANDARDEFFECTBUILTINS " +
  "DP_QC_GETSURFACE DP_QC_MINMAXBOUND DP_QC_MULTIPLETEMPSTRINGS " +
  "DP_QC_RANDOMVEC DP_QC_SINCOSSQRTPOW DP_QC_SPRINTF DP_QC_STRFTIME " +
  "DP_QC_STRING_CASE_FUNCTIONS DP_QC_STRINGCOLORFUNCTIONS " +
  "DP_QC_STRREPLACE DP_QC_TOKENIZEBYSEPARATOR DP_QC_TRACETOSS " +
  "DP_QC_VECTOANGLES_WITH_ROLL DP_QC_VECTORVECTORS " +
  "DP_SV_CUSTOMIZEENTITYFORCLIENT DP_SV_DRAWONLYTOCLIENT " +
  "DP_SV_NODRAWTOCLIENT DP_SV_PRECACHEANYTIME DP_SV_SETCOLOR DP_SV_SPAWNFUNC_PREFIX " +
  "DP_TE_PARTICLERAIN DP_TE_PARTICLESNOW EXT_BITSHIFT EXT_CSQC EXT_CSQC_1 " +
  "FRIK_FILE " +
  "FTE_MEMALLOC FTE_MULTITHREADED " +
  "FTE_PART_NAMESPACES FTE_PART_NAMESPACE_EFFECTINFO " +
  "FTE_QC_CHECKCOMMAND FTE_QC_CROSSPRODUCT FTE_QC_INFOKEY " +
  "FTE_QC_INTCONV FTE_STRINGS " +
  "FTE_SV_POINTPARTICLES KRIMZON_SV_PARSECLIENTCOMMAND";

// Asks checkextension for each name; returns the ones it offers
function offered(names: Iterable<string>): string[] {
  const claimed: string[] = [];
  for (const name of names) {
    qcvm.prGlobalsFloat[OFS_RETURN] = 5;
    call(99, name);
    if (retF() !== 0) {
      assertEqual(retF(), 1, name + " answers 1");
      claimed.push(name);
    }
  }
  return claimed;
}

const ALL_NAMES = [
  ...new Set([
    ...prExtnames,
    ...PROBED_NAMES,
    ...prQcextensions.map((e) => e.name),
  ]),
];

// Sets and later restores what checkextension reads besides the builtins
function extState() {
  const saved = {
    qex: qcvm.qexProgs,
    broken: qcvm.brokenEffects,
    protocol: qcvm.protocol,
  };
  qcvm.qexProgs = false;
  qcvm.brokenEffects = false;
  qcvm.protocol = PROTOCOL_ICARO;
  return () => {
    qcvm.qexProgs = saved.qex;
    qcvm.brokenEffects = saved.broken;
    qcvm.protocol = saved.protocol;
    for (const e of prQcextensions) {
      if (cvarFindVar(e.cvar) !== null) cvarSet(e.cvar, "1");
    }
  };
}

Deno.test("checkextension offers Quakespasm-Spiked's names whose builtins all exist", () => {
  const restore = setup();
  const restoreExt = extState();

  try {
    // Ironwail's QCEXTENSIONS_ALL, in order: the builtin table's tags
    assertEqual(
      prExtnames.join(" "),
      "STD_QC FRIK_FILE FTE_STRINGS FTE_QC_CHECKCOMMAND DP_QC_ETOS " +
        "DP_QC_MINMAXBOUND DP_QC_SINCOSSQRTPOW DP_QC_ASINACOSATANATAN2TAN " +
        "DP_QC_VECTORVECTORS DP_QC_STRING_CASE_FUNCTIONS DP_QC_SPRINTF " +
        "DP_QC_TOKENIZE_CONSOLE DP_QC_STRFTIME KRIMZON_SV_PARSECLIENTCOMMAND",
      "extension names",
    );

    const claimed = offered(ALL_NAMES);
    assertEqual(
      claimed.sort().join(" "),
      OFFERED.split(" ").sort().join(" "),
      "claimed",
    );

    // never claims more: every builtin a claimed extension lists is
    // implemented, and it lists every builtin the table tags with its name
    const fixme = qcvm.prBuiltins[0];
    for (const ext of prQcextensions) {
      for (const n of ext.builtins) {
        assertEqual(qcvm.prBuiltins[n] !== fixme, true, ext.name + " #" + n);
      }
      for (const [name, func, number, tag] of prExtbuiltins) {
        if (tag !== ext.name) continue;
        assertEqual(func !== fixme, true, name + " is implemented");
        assertEqual(qcvm.prBuiltins[number], func, name + " is in its slot");
        assertEqual(
          ext.builtins.includes(number),
          true,
          ext.name + " lists " + name,
        );
      }
    }

    // every tag is a known extension
    for (const [name, , , ext] of prExtbuiltins) {
      assertEqual(
        ext === null || prExtnames.includes(ext),
        true,
        name + "'s tag " + ext,
      );
    }
  } finally {
    restoreExt();
    restore();
  }
});

Deno.test("checkextension declines PR_NotQEX names to the rerelease's progs", () => {
  const restore = setup();
  const restoreExt = extState();

  try {
    qcvm.qexProgs = true;
    const claimed = offered(ALL_NAMES);
    for (
      const name of [
        "DP_QC_MINMAXBOUND",
        "DP_QC_SINCOSSQRTPOW",
        "FTE_QC_INFOKEY",
      ]
    ) {
      assertEqual(claimed.includes(name), false, name);
    }
    assertEqual(claimed.includes("DP_QC_SPRINTF"), true, "others stay");
  } finally {
    restoreExt();
    restore();
  }
});

Deno.test("checkextension offers alpha and scale only where entities carry them", () => {
  const restore = setup();
  const restoreExt = extState();

  try {
    const ask = (protocol: number) => {
      qcvm.protocol = protocol;
      return offered(["DP_ENT_ALPHA", "DP_ENT_COLORMOD", "DP_ENT_SCALE"]).join(
        " ",
      );
    };
    assertEqual(
      ask(PROTOCOL_ICARO),
      "DP_ENT_ALPHA DP_ENT_COLORMOD DP_ENT_SCALE",
      "icaro",
    );
    assertEqual(ask(PROTOCOL_RMQ), "DP_ENT_ALPHA DP_ENT_SCALE", "999");
    assertEqual(ask(PROTOCOL_FITZQUAKE), "DP_ENT_ALPHA", "666");
    assertEqual(ask(PROTOCOL_VERSION), "", "15");
  } finally {
    restoreExt();
    restore();
  }
});

Deno.test("checkextension needs the asking VM's builtins and honours pr_ext_ cvars", () => {
  const restore = setup();
  const restoreExt = extState();

  try {
    // a VM without sprintf (the client's) isn't offered DP_QC_SPRINTF
    const table = qcvm.prBuiltins.slice();
    table[627] = table[0];
    qcvm.prBuiltins = table;
    assertEqual(offered(["DP_QC_SPRINTF"]).length, 0, "no sprintf");
    qcvm.prBuiltins = restoreBuiltins();

    // the first question makes the cvar; 0 blocks the name
    assertEqual(offered(["DP_QC_ETOS"]).length, 1, "offered");
    assertEqual(cvarFindVar("pr_ext_dp_qc_etos")?.string, "1", "made");
    cvarSet("pr_ext_dp_qc_etos", "0");
    assertEqual(offered(["DP_QC_ETOS"]).length, 0, "blocked");
  } finally {
    restoreExt();
    restore();
  }

  function restoreBuiltins() {
    prInitBuiltins();
    return qcvm.prBuiltins;
  }
});

Deno.test("Only Ironwail's CSQC-only builtins stay unimplemented, and pr_checkextension is 1", () => {
  const restore = setup();

  try {
    const fixme = qcvm.prBuiltins[0];
    const unported = prExtbuiltins.filter((r) => r[1] === fixme).map((r) =>
      r[0]
    );
    assertEqual(
      unported.join(" "),
      "iscachedpic precache_pic drawgetimagesize drawcharacter " +
        "drawrawstring drawpic drawfill drawsetcliparea drawresetcliparea " +
        "drawstring stringwidth drawsubpic getstati getstatf getstats " +
        "getplayerkeyvalue getplayerkeyfloat registercommand",
      "unported builtins",
    );
    for (const [name, func, number] of prExtbuiltins) {
      if (number !== 0) {
        assertEqual(qcvm.prBuiltins[number], func, name + " is #" + number);
      }
    }

    assertEqual(pr_checkextension.name, "pr_checkextension", "cvar name");
    assertEqual(pr_checkextension.string, "1", "cvar default");
  } finally {
    restore();
  }
});

// the slot of a numberless builtin: they count down from 1278 in table order
const PR_Number = (name: string) =>
  1278 -
  prExtbuiltins.filter((row) => row[2] === 0).findIndex((row) =>
    row[0] === name
  );

const retV = () =>
  Array.from(qcvm.prGlobalsFloat.subarray(OFS_RETURN, OFS_RETURN + 3))
    .map((v) => Math.round(v * 100) / 100).join(" ");
const retI = () => qcvm.prGlobalsInt[OFS_RETURN];

Deno.test("strstrofs, strncmp and strcasecmp compare as Quakespasm-Spiked's", () => {
  const restore = setup();

  try {
    call(221, "hello hello", "lo");
    assertEqual(retF(), 3, "first match");
    call(221, "hello hello", "lo", 4);
    assertEqual(retF(), 9, "from an offset");
    call(221, "hello", "z");
    assertEqual(retF(), -1, "no match");
    call(221, "hello", "l", 9);
    assertEqual(retF(), -1, "offset past the end");

    call(228, "abc", "abd");
    assertEqual(retF(), -1, "strncmp whole strings");
    call(228, "abc", "abd", 2);
    assertEqual(retF(), 0, "strncmp of two characters");
    call(228, "xxabc", "abz", 2, 2);
    assertEqual(retF(), 0, "strncmp from an offset");

    call(229, "ABC", "abc");
    assertEqual(retF(), 0, "strcasecmp equal");
    call(229, "a", "C");
    assertEqual(retF(), -2, "strcasecmp difference");
    call(230, "FOObar", "fooQUX", 3);
    assertEqual(retF(), 0, "strncasecmp of three characters");
    call(230, "FOObar", "BAR", 3, 3);
    assertEqual(retF(), 0, "strncasecmp from an offset");
  } finally {
    restore();
  }
});

Deno.test("strpad, infoadd and infoget build strings as Quakespasm-Spiked's", () => {
  const restore = setup();

  try {
    call(225, 5, "ab");
    assertEqual(retS(), "ab   ", "padded on the right");
    call(225, -5, "ab");
    assertEqual(retS(), "   ab", "padded on the left");
    call(225, 1, "abc");
    assertEqual(retS(), "abc", "never cut");

    call(226, "", "name", "player");
    assertEqual(retS(), "\\name\\player", "added");
    call(226, "\\a\\1\\b\\2", "a", "3");
    assertEqual(retS(), "\\b\\2\\a\\3", "replaced at the end");
    call(226, "\\a\\1\\b\\2", "a", "");
    assertEqual(retS(), "\\b\\2", "removed");
    call(226, "\\a\\1", "b", "x\\y");
    assertEqual(retS(), "\\a\\1", "a value with a backslash");
    call(227, "\\a\\1\\name\\bob", "name");
    assertEqual(retS(), "bob", "found");
    call(227, "\\a\\1", "b");
    assertEqual(retI(), 0, "missing");
  } finally {
    restore();
  }
});

Deno.test("stoi, itos, stoh and htos convert whole 32 bit integers", () => {
  const restore = setup();

  try {
    call(259, " -42x");
    assertEqual(retI(), -42, "stoi");
    call(259, "x");
    assertEqual(retI(), 0, "stoi of junk");
    call(260, { int: -2000000001 });
    assertEqual(retS(), "-2000000001", "itos");
    call(261, "0xfF");
    assertEqual(retI(), 255, "stoh with 0x");
    call(261, "ffffffff");
    assertEqual(retI(), -1, "stoh wraps");
    call(262, { int: -1 });
    assertEqual(retS(), "ffffffff", "htos");
  } finally {
    restore();
  }
});

Deno.test("cvar_string, cvar_defstring and cvar_type read a cvar", () => {
  const restore = setup();
  const name = "test_qc_strings_cvar";

  try {
    if (cvarFindVar(name) === null) {
      cvarRegisterVariable(new Cvar(name, "first", true));
    }
    cvarSet(name, "second");
    call(448, name);
    assertEqual(retS(), "second", "cvar_string");
    call(482, name);
    assertEqual(retS(), "first", "cvar_defstring");
    call(495, name);
    assertEqual(retF(), 1 + 2 + 8, "cvar_type of a saved engine cvar");

    call(448, "no_such_cvar");
    assertEqual(retI(), 0, "no cvar");
    call(495, "no_such_cvar");
    assertEqual(retF(), 0, "no type");
    call(448, "game");
    assertEqual(retS().split(";")[0], "id1", "game");
  } finally {
    cvarSet(name, "first");
    restore();
  }
});

Deno.test("strtolower, strtoupper, strreplace and strireplace", () => {
  const restore = setup();

  try {
    call(480, "AbC1");
    assertEqual(retS(), "abc1", "lower");
    call(481, "AbC1");
    assertEqual(retS(), "ABC1", "upper");
    call(484, "a", "xy", "banana");
    assertEqual(retS(), "bxynxynxy", "replaced");
    call(484, "A", "x", "banana");
    assertEqual(retS(), "banana", "case matters");
    call(485, "AN", "-", "bananA");
    assertEqual(retS(), "b--A", "without case");
    call(484, "", "x", "same");
    assertEqual(retS(), "same", "empty search");
  } finally {
    restore();
  }
});

Deno.test("tokenizebyseparator splits at any separator, for argv", () => {
  const restore = setup();
  const args = () => {
    const n = retF();
    const out = [];
    for (let i = 0; i < n; i++) {
      call(442, i);
      out.push(retS());
    }
    return out.join("|");
  };

  try {
    call(479, "a, b;c", ", ", ";");
    assertEqual(args(), "a|b|c", "two separators");
    call(479, "a,,b,", ",");
    assertEqual(args(), "a|,b", "the character after a separator is kept");
    call(479, "ab", "");
    assertEqual(args(), "|a|b", "an empty separator, as the C");
    call(479, "", ",");
    assertEqual(args(), "", "empty string");
  } finally {
    restore();
  }
});

Deno.test("strlennocol and strdecolorize drop FTE colour markup", () => {
  const restore = setup();

  try {
    const text = "^1red^x0f0g^&0F^^";
    call(477, text);
    assertEqual(retS(), "redg^", "codes dropped");
    call(476, text);
    assertEqual(retF(), 5, "length");
    call(477, "^mA^mB^U0043^{44}^q");
    assertEqual(retS(), "ÁBCD^q", "high bit, code points, unknown code");
    call(477, "\x01A");
    assertEqual(retS(), "Á", "a coloured line");
  } finally {
    restore();
  }
});

Deno.test("strftime formats as C's, and print writes to the console", () => {
  const restore = setup();

  try {
    const date = new Date(Date.UTC(2026, 0, 5, 14, 7, 9));
    assertEqual(
      prStrftime("%a %b %e %F %T %I%p %j %y %% %Q", date, true),
      "Mon Jan  5 2026-01-05 14:07:09 02PM 005 26 % %Q",
      "conversions",
    );
    call(478, 0, "%Y");
    assertEqual(retS(), String(new Date().getUTCFullYear()), "the year");

    call(339, "one ", "two");
    assertEqual(printed.join(""), "one two", "print");
  } finally {
    restore();
  }
});

Deno.test("anglemod, randomvec, crossproduct and vectoangles with up", () => {
  const restore = setup();

  try {
    call(102, 725);
    assertEqual(retF(), 5, "anglemod down");
    call(102, -90);
    assertEqual(retF(), 270, "anglemod up");
    call(102, Infinity);
    assertEqual(retF(), Infinity, "anglemod of infinity returns");

    for (let i = 0; i < 20; i++) {
      call(91);
      const [x, y, z] = qcvm.prGlobalsFloat.subarray(OFS_RETURN);
      assertEqual(x * x + y * y + z * z < 1, true, "inside the unit sphere");
    }

    // numberless: the first slot below infokeyf's
    call(PR_Number("crossproduct"), [1, 0, 0], [0, 1, 0]);
    assertEqual(retV(), "0 0 1", "crossproduct");

    // id's builtin with one argument, in whole degrees of 0..360
    call(51, [1, -1, 1]);
    assertEqual(retV(), "35 315 0", "one argument");
    // with an up vector: models' pitch, -180..180 and roll
    call(51, [1, -1, 0], [0, 0, 1]);
    assertEqual(retV(), "0 -45 0", "level");
    call(51, [1, 0, 0], [0, 1, 0]);
    assertEqual(retV(), "0 0 -90", "rolled");
    call(51, [0, 0, 1], [-1, 0, 0]);
    assertEqual(retV(), "90 0 0", "straight up");
  } finally {
    restore();
  }
});

Deno.test("setcolors sets a player's colours and team and tells the clients (#401)", () => {
  const restore = setup();
  const savedSV = serverState.sv;
  const savedClients = server.svs.clients;
  const savedMax = server.svs.maxclients;
  const client = newClient({ colors: 0 });
  const edicts = prAllocEdicts(2, ENTITYFIELDS);
  const ed = edicts[1];
  const datagram = new sizebuf.SizeBuf();
  sizebuf.szAlloc(datagram, 64);
  serverState.sv = newServer({
    edicts,
    numEdicts: 2,
    maxEdicts: 2,
    reliableDatagram: datagram,
  });
  server.svs.clients = [client];
  server.svs.maxclients = 1;

  try {
    call(401, { int: 1 }, 4 * 16 + 13);
    assertEqual(client.colors, 77, "colors");
    assertEqual(ed.v.team, 14, "team");
    const sent = [...datagram.data.subarray(0, datagram.cursize)];
    assertEqual(sent.join(), [svc_updatecolors, 0, 77].join(), "sent");

    call(401, { int: 1 }, 77);
    assertEqual(datagram.cursize, 3, "an unchanged color sends nothing");

    printed.length = 0;
    call(401, { int: 0 }, 1);
    assertEqual(printed.join(""), "tried to setcolor a non-client\n", "world");
  } finally {
    serverState.sv = savedSV;
    server.svs.clients = savedClients;
    server.svs.maxclients = savedMax;
    restore();
  }
});

Deno.test("asking for DP_EF_RED stops the translation and EX_EXTENDED_EF", () => {
  const restore = setup();
  const restoreExt = extState();

  try {
    qcvm.brokenEffects = true;
    assertEqual(offered(["EX_EXTENDED_EF"]).length, 1, "translating");
    assert(qcvm.brokenEffects, "EX_EXTENDED_EF keeps the translation");
    assertEqual(offered(["DP_EF_RED"]).length, 1, "DP_EF_RED");
    assert(!qcvm.brokenEffects, "no translation");
    assertEqual(offered(["EX_EXTENDED_EF"]).length, 0, "no longer offered");
  } finally {
    restoreExt();
    restore();
  }
});

Deno.test("checkextension on the server does not offer the client-only names", () => {
  const restore = setup();
  const restoreExt = extState();
  try {
    assertEqual(
      offered(["DP_GFX_FONTS", "FTE_QC_CUSTOMSKINS"]).length,
      0,
      "the client's names",
    );
  } finally {
    restoreExt();
    restore();
  }
});

Deno.test("the server has string buffers, hash tables and JSON at the reference numbers", () => {
  const restore = setup();

  try {
    const rows = new Map(
      prExtbuiltins.map(([n, func, number]) => [n, { func, number }]),
    );
    const slot = (name: string) => {
      const row = rows.get(name);
      assertExists(row, name);
      const { func, number } = row;
      return number !== 0 ? number : qcvm.prBuiltins.indexOf(func);
    };
    call(460);
    const buf = retF();
    call(468, buf, "b", 0);
    call(468, buf, "a", 0);
    call(465, buf, " ");
    assertEqual(retS(), "b a", "bufstr_add, buf_implode");
    call(461, buf);

    call(287, 16);
    const table = retF();
    call(289, table, "k", [1, 2, 3]);
    call(290, table, "k");
    assertEqual(qcvm.prGlobalsFloat[OFS_RETURN + 1], 2, "hash_get");
    call(288, table);

    call(slot("json_parse"), '{"n": 3}');
    const handle = qcvm.prGlobalsInt[OFS_RETURN];
    call(slot("json_find_object_child"), { int: handle }, "n");
    const child = qcvm.prGlobalsInt[OFS_RETURN];
    call(slot("json_get_integer"), { int: child });
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 3, "json_get_integer");
    call(slot("json_free"), { int: handle });
  } finally {
    restore();
  }
});

Deno.test("the server's utility builtins are at the reference numbers, registercvar and builtin_find among them", () => {
  const restore = setup();

  try {
    call(93, "sv_utiltest_cvar", "5");
    assertEqual(retF(), 1, "registercvar of a new cvar");
    call(93, "sv_utiltest_cvar", "6");
    assertEqual(retF(), 0, "of one that exists");
    assertEqual(cvarFindVar("sv_utiltest_cvar")?.string, "5", "left as it is");
    call(100, "crc16");
    assertEqual(retF(), 494, "builtin_find");
    call(100, "nothing");
    assertEqual(retF(), 0, "builtin_find of none");
    call(510, "a b");
    assertEqual(retS(), "a%20b", "uri_escape");
    call(218, 1, 4);
    assertEqual(retF(), 16, "bitshift");
    call(494, 0, "123456789");
    assertEqual(retF(), 0x29b1, "crc16");
  } finally {
    restore();
  }
});

Deno.test("the server writes, renames and removes its data files", () => {
  const restore = setup();

  try {
    const slot = (name: string) =>
      qcvm.prBuiltins.indexOf(
        extBuiltin(name),
      );
    call(110, "svfiles_a.txt", 2);
    const file = retF();
    call(113, file, "text");
    call(111, file);
    call(653, "svfiles_a.txt");
    assertEqual(retF(), 1, "fexists");
    call(651, "svfiles_a.txt", "svfiles_b.txt");
    call(653, "svfiles_b.txt");
    assertEqual(retF(), 1, "frename");
    call(110, "svfiles_b.txt", 0);
    const read = retF();
    call(slot("fsize"), read);
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 4, "fsize");
    call(111, read);
    call(652, "svfiles_b.txt");
    call(653, "svfiles_b.txt");
    assertEqual(retF(), 0, "fremove");
  } finally {
    restore();
  }
});

Deno.test("the server's getmodelindex and stopsound", () => {
  const restore = setup();
  const sv = server.sv;
  const oldPrecache = sv.modelPrecache;
  const oldDatagram = sv.reliableDatagram;
  const oldState = serverState.sv;
  const { edicts: oldEdicts, numEdicts, maxEdicts } = sv;

  try {
    serverState.sv = sv;
    sv.modelPrecache = ["", "progs/a.mdl", null];
    call(200, "progs/a.mdl", 1);
    assertEqual(retF(), 1, "a precached model");
    call(200, "progs/b.mdl", 1);
    assertEqual(retF(), 0, "one that isn't, queried");
    call(200, " progs/a.mdl");
    assertEqual(retF(), 0, "a name that starts with a space");

    sv.edicts = prAllocEdicts(3, 105);
    sv.numEdicts = sv.maxEdicts = 3;
    sv.reliableDatagram = new sizebuf.SizeBuf();
    sizebuf.szAlloc(sv.reliableDatagram, 16);
    const stop = extBuiltin("stopsound");
    call(
      qcvm.prBuiltins.indexOf(stop),
      { int: prEdictToProg(sv.edicts[2]) },
      3,
    );
    assertEqual(
      Array.from(sv.reliableDatagram.data.subarray(0, 4)).join(),
      "105,2,0,3",
      "svc_icaro_stopsound: the entity a short, the channel a byte",
    );
    // any channel sound() can start: Icaro's own message has the room
    call(
      qcvm.prBuiltins.indexOf(stop),
      { int: prEdictToProg(sv.edicts[2]) },
      200,
    );
    assertEqual(
      Array.from(sv.reliableDatagram.data.subarray(4, 8)).join(),
      "105,2,0,200",
      "channel 200",
    );
    const sent = sv.reliableDatagram.cursize;
    call(
      qcvm.prBuiltins.indexOf(stop),
      { int: prEdictToProg(sv.edicts[2]) },
      256,
    );
    assertEqual(sv.reliableDatagram.cursize, sent, "no channel 256");
  } finally {
    sv.modelPrecache = oldPrecache;
    sv.reliableDatagram = oldDatagram;
    sv.edicts = oldEdicts;
    sv.numEdicts = numEdicts;
    sv.maxEdicts = maxEdicts;
    serverState.sv = oldState;
    restore();
  }
});

Deno.test("the server's te_ builtins write the temp entity they name", () => {
  const restore = setup();
  const sv = server.sv;
  const oldDatagram = sv.datagram;
  const oldState = serverState.sv;
  const svs = server.svs;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldWorld = sv.worldmodel;

  try {
    serverState.sv = sv;
    sv.worldmodel = null;
    // one player, whose datagram the PVS sends go to
    const player = newClient({
      active: true,
      edict: new Edict(1, ENTITYFIELDS),
    });
    svs.clients = [player];
    svs.maxclients = 1;
    const sent = (n: number, ...parms: QcParm[]) => {
      sv.datagram = new sizebuf.SizeBuf();
      sizebuf.szAlloc(sv.datagram, 64);
      player.datagram = sv.datagram;
      call(n, ...parms);
      return Array.from(sv.datagram.data.subarray(0, sv.datagram.cursize));
    };
    assertEqual(
      sent(421, [1, 0, 0]).join(),
      "23,3,0,0,128,63,0,0,0,0,0,0,0,0",
      "te_explosion",
    );
    assertEqual(
      sent(427, [0, 0, 0], 5, 9).slice(-2).join(),
      "5,9",
      "te_explosion2 colours",
    );
    assertEqual(sent(411, [0, 0, 0], [1, -2, 300], 0).length, 0, "no sparks");
    assertEqual(
      sent(411, [0, 0, 0], [1, -2, 300], 7).slice(-4).join(),
      "1,254,127,7",
      "te_spark velocity and count",
    );
  } finally {
    sv.datagram = oldDatagram;
    serverState.sv = oldState;
    sv.worldmodel = oldWorld;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    restore();
  }
});

Deno.test("findradius_list lists what is in reach, and isbackbuffered a full client", () => {
  const restore = setup();
  const sv = server.sv;
  const svs = server.svs;
  const saved = {
    sv: serverState.sv,
    edicts: sv.edicts,
    numEdicts: sv.numEdicts,
    maxEdicts: sv.maxEdicts,
    clients: svs.clients,
    maxclients: svs.maxclients,
  };
  const builtin = (name: string) => qcvm.prBuiltins.indexOf(extBuiltin(name));

  try {
    serverState.sv = sv;
    sv.edicts = prAllocEdicts(4, 105);
    sv.numEdicts = sv.maxEdicts = 4;
    // near by its box, out of reach, and near but not solid
    const [, near, far, ghost] = sv.edicts;
    near.v.solid = far.v.solid = 1;
    near.v.origin[0] = 100;
    near.v.mins[0] = -50;
    far.v.origin[0] = 100;
    ghost.v.origin[0] = 10;

    call(builtin("findradius_list"), [0, 0, 0], 60, 0);
    const list = qcvm.prGlobalsInt[OFS_RETURN];
    assertEqual(qcvm.prGlobalsInt[OFS_PARM2], 1, "count");
    assertEqual(prPtrGetInt(list), prEdictToProg(near), "the near one");
    assertEqual(prPtrGetInt(list + 4), 0, "ended by the world");
    ghost.v.flags = 1 << 14; // FL_FINDABLE_NONSOLID
    call(builtin("findradius_list"), [0, 0, 0], 60, 0);
    assertEqual(qcvm.prGlobalsInt[OFS_PARM2], 2, "findable though not solid");

    const player = newClient({ active: true });
    player.message.cursize = 1400;
    svs.clients = [player];
    svs.maxclients = 1;
    const clogged = (ed: Edict) => {
      call(234, { int: prEdictToProg(ed) });
      return retF();
    };
    assertEqual(clogged(near), 0, "room for more");
    player.message.cursize = 1401;
    assertEqual(clogged(near), 1, "too full");
    assertEqual(clogged(far), 1, "not a client");
  } finally {
    serverState.sv = saved.sv;
    sv.edicts = saved.edicts;
    sv.numEdicts = saved.numEdicts;
    sv.maxEdicts = saved.maxEdicts;
    svs.clients = saved.clients;
    svs.maxclients = saved.maxclients;
    restore();
  }
});

// registercvar's saved flag (DarkPlaces' 1<<5): a cvar a program of the
// player's own keeps in the settings, under keys of its own
function memorySettings(): Map<string, string> {
  const map = new Map<string, string>();
  storageRegisterSettings({
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: (key) => void map.delete(key),
    keys: () => [...map.keys()],
  });
  return map;
}

const forget = (...names: string[]) =>
  names.forEach((name) => cvarState.cvarVars.delete(name));

/** A player's client, or none with `present` false: a dedicated server */
const localClient = (present: boolean): LocalClient => ({
  present,
  inGame: true,
  signedOn: present,
  intermission: 0,
  levelName: "",
  killedMonsters: 0,
  totalMonsters: 0,
});

const SAVE = 32;

Deno.test("registercvar's saved flag keeps a server program's setting, and a new run reads it back", () => {
  const restore = setup();
  const map = memorySettings();
  setLocalClient(localClient(true));
  try {
    call(93, "sv_savetest_a", "5", SAVE);
    assertEqual(retF(), 1, "made");
    assertEqual(cvarFindVar("sv_savetest_a")?.program, true, "a saved one");
    assertEqual(map.size, 0, "nothing stored until it changes");
    cvarSet("sv_savetest_a", "8");
    assertEqual(map.get("quake_progcvar_sv_savetest_a"), "8", "stored");
    assertEqual(
      [...map.keys()].some((key) => key.startsWith("quake_cvar_")),
      false,
      "not under an engine cvar's key",
    );

    // another run: the cvar is made again with the program's value
    forget("sv_savetest_a");
    call(93, "sv_savetest_a", "5", SAVE);
    assertEqual(retF(), 1, "made again");
    assertEqual(cvarFindVar("sv_savetest_a")?.string, "8", "read back");
    assertEqual(
      cvarFindVar("sv_savetest_a")?.defaultString,
      "5",
      "its default",
    );
    cmd.cmdExecuteString("reset sv_savetest_a");
    assertEqual(cvarFindVar("sv_savetest_a")?.string, "5", "reset");
    assertEqual(map.get("quake_progcvar_sv_savetest_a"), "5", "reset is saved");
    assertEqual(
      cvarWriteVariables().includes("sv_savetest_a"),
      false,
      "not in the written config",
    );

    // without the flag, with only two arguments: not saved, and no value read
    call(93, "sv_savetest_plain", "1");
    cvarSet("sv_savetest_plain", "2");
    assertEqual(cvarFindVar("sv_savetest_plain")?.program, false, "unsaved");
    assertEqual(map.has("quake_progcvar_sv_savetest_plain"), false, "unsaved");
    call(93, "sv_savetest_flag", "1", 0);
    assertEqual(cvarFindVar("sv_savetest_flag")?.program, false, "flag 0");
    call(93, "sv_savetest_other", "1", 16 + 256 + 512 + 2048);
    assertEqual(
      cvarFindVar("sv_savetest_other")?.program,
      false,
      "other flags",
    );
  } finally {
    forget(
      "sv_savetest_a",
      "sv_savetest_plain",
      "sv_savetest_flag",
      "sv_savetest_other",
    );
    setLocalClient(null);
    storageRegisterSettings(null);
    restore();
  }
});

Deno.test("registercvar's saved flag tells a Worker's page: the change listener sees the new cvar with its default", () => {
  const restore = setup();
  memorySettings();
  setLocalClient(localClient(true));
  const seen: (string | null)[][] = [];
  cvarSetChangeListener((v) => seen.push([v.name, v.string, v.defaultString]));
  try {
    call(93, "sv_savetest_tell", "5", SAVE);
    call(93, "sv_savetest_tell_plain", "5", 0);
    assertEqual(seen.length, 1, "told of the saved one only");
    assertEqual(seen[0].join(), "sv_savetest_tell,5,5", "with its default");
  } finally {
    cvarSetChangeListener(null);
    forget("sv_savetest_tell", "sv_savetest_tell_plain");
    setLocalClient(null);
    storageRegisterSettings(null);
    restore();
  }
});

Deno.test("registercvar's saved flag: a dedicated room, a bad name and a remote server's change are not saved", () => {
  const restore = setup();
  const map = memorySettings();
  try {
    setLocalClient(localClient(false));
    map.set("quake_progcvar_sv_savetest_room", "7");
    call(93, "sv_savetest_room", "1", SAVE);
    assertEqual(retF(), 1, "made for the run");
    assertEqual(cvarFindVar("sv_savetest_room")?.program, false, "no player");
    assertEqual(cvarFindVar("sv_savetest_room")?.string, "1", "no value read");
    cvarSet("sv_savetest_room", "3");
    assertEqual(map.get("quake_progcvar_sv_savetest_room"), "7", "no write");

    setLocalClient(localClient(true));
    for (const name of ["a/b", "x y", "a".repeat(65), "\xe9"]) {
      call(93, name, "1", SAVE);
      const made = cvarFindVar(name);
      assert(made === null || made.program === false, name + " saved");
    }
    call(93, "zz_qc_command", "1", SAVE);
    assertEqual(retF(), 0, "a command's name");

    call(93, "sv_savetest_srv", "1", SAVE);
    cvarSet("sv_savetest_srv", "4");
    assertEqual(map.get("quake_progcvar_sv_savetest_srv"), "4", "the player's");
    cvarSet("sv_savetest_srv", "9", { fromServer: true });
    assertEqual(cvarFindVar("sv_savetest_srv")?.string, "9", "the server's");
    assertEqual(map.get("quake_progcvar_sv_savetest_srv"), "4", "not saved");

    // too long a value is not stored
    cvarSet("sv_savetest_srv", "x".repeat(2000));
    assertEqual(map.get("quake_progcvar_sv_savetest_srv"), "4", "too long");
  } finally {
    forget(
      "sv_savetest_room",
      "sv_savetest_srv",
      "a/b",
      "a".repeat(65),
      "\xe9",
    );
    setLocalClient(null);
    storageRegisterSettings(null);
    restore();
  }
});

Deno.test("registercvar's saved flag is capped in count and in stored keys, and an engine cvar made later takes the name", () => {
  const restore = setup();
  const map = memorySettings();
  setLocalClient(localClient(true));
  const names: string[] = [];
  try {
    let saved = 0;
    for (let i = 0; i < MAX_PROGRAM_CVARS + 8; i++) {
      names.push("sv_savetest_n" + i);
      call(93, names[i], "1", SAVE);
      assertEqual(retF(), 1, "still made");
      if (cvarFindVar(names[i])?.program === true) saved++;
    }
    assert(saved <= MAX_PROGRAM_CVARS && saved < names.length, "capped");
    forget(...names);

    // a full store
    for (let i = 0; i < 300; i++) map.set("quake_progcvar_fill" + i, "1");
    map.set("quake_other", "kept");
    call(93, "sv_savetest_full", "1", SAVE);
    cvarSet("sv_savetest_full", "2");
    assertEqual(map.has("quake_progcvar_sv_savetest_full"), false, "full");
    assertEqual(map.get("quake_other"), "kept", "another key is left");
    map.clear();

    // an engine cvar registered later has the name, not the program's key
    call(93, "sv_savetest_late", "1", SAVE);
    cvarSet("sv_savetest_late", "6");
    const engine = new Cvar("sv_savetest_late", "0", true);
    cvarRegisterVariable(engine);
    assertEqual(cvarFindVar("sv_savetest_late"), engine, "the engine's");
    assertEqual(engine.program, false, "no longer a program's");
    cvarSet("sv_savetest_late", "7");
    assertEqual(map.get("quake_cvar_sv_savetest_late"), "7", "its own key");
    assertEqual(map.get("quake_progcvar_sv_savetest_late"), "6", "left alone");
    assertEqual(
      swIsServerKey("quake_progcvar_sv_savetest_late"),
      true,
      "worker",
    );
    assertEqual(
      swIsServerKey("quake_cvar_sv_savetest_late"),
      false,
      "engine's",
    );
  } finally {
    forget(...names, "sv_savetest_full", "sv_savetest_late");
    setLocalClient(null);
    storageRegisterSettings(null);
    restore();
  }
});

Deno.test("the server's setattachment sets tag_entity and tag_index, and the world detaches", () => {
  const restore = setup();
  const sv = server.sv;
  const oldState = serverState.sv;
  const { edicts: oldEdicts, numEdicts, maxEdicts } = sv;
  const saved = [qcvm.extfields.tag_entity, qcvm.extfields.tag_index];
  try {
    serverState.sv = sv;
    sv.edicts = prAllocEdicts(4, 105);
    sv.numEdicts = sv.maxEdicts = 4;
    qcvm.extfields.tag_entity = 100;
    qcvm.extfields.tag_index = 101;
    const builtin = extBuiltin("setattachment");
    const at = qcvm.prBuiltins.indexOf(builtin);
    assertEqual(at, 443, "its number is DarkPlaces's");
    const [, child, parent] = sv.edicts;
    child._floatView[101] = 5;
    call(at, { int: prEdictToProg(child) }, { int: prEdictToProg(parent) }, "");
    assertEqual(child._intView[100], prEdictToProg(parent), "attached");
    assertEqual(child._floatView[101], 0, "a tag name is not looked up");
    call(at, { int: prEdictToProg(child) }, {
      int: prEdictToProg(sv.edicts[0]),
    }, "");
    assertEqual(child._intView[100], 0, "the world detaches");
    call(at, { int: prEdictToProg(child) }, { int: prEdictToProg(child) }, "");
    assertEqual(child._intView[100], 0, "not to itself");
    qcvm.extfields.tag_entity = -1;
    qcvm.extfields.tag_index = -1;
    call(at, { int: prEdictToProg(child) }, { int: prEdictToProg(parent) }, "");
    assertEqual(child._intView[100], 0, "a progs without the fields: nothing");
  } finally {
    [qcvm.extfields.tag_entity, qcvm.extfields.tag_index] = saved;
    sv.edicts = oldEdicts;
    sv.numEdicts = numEdicts;
    sv.maxEdicts = maxEdicts;
    serverState.sv = oldState;
    restore();
  }
});
