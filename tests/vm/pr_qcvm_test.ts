// The second QuakeC VM: PR_SwitchQCVM, the
// state each VM keeps, and the non-fatal load of a second progs. The progs are
// built by synthetic_progs.ts.

import { assertEqual, assertThrows } from "../support/assert.ts";
// registers the unload hook that saves open files
import "../../src/vm/builtins/files.ts";
import * as common from "../../src/console/print.ts";
import {
  ev_float,
  ev_function,
  ev_string,
  MAX_PARMS,
  OFS_RETURN,
  OP_ADD_F,
  OP_ADDRESS,
  OP_CALL0,
  OP_CALL1,
  OP_DONE,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
  OP_LOADP_I,
  OP_POP,
  OP_RETURN,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STORE_S,
  OP_STOREP_F,
  OP_SUB_F,
} from "../../src/vm/opcodes.ts";
import { pfEtos, pfFtos, pfStrzone } from "../../src/vm/builtins/strings.ts";
import { pfFixme } from "../../src/vm/builtins/core.ts";
import { pfTokenize } from "../../src/vm/builtins/tokenize.ts";
import { pr_no_playerphysics } from "../../src/vm/progs_init.ts";
import {
  edAlloc,
  edFindFunction,
  max_edicts,
  prExtfields,
} from "../../src/vm/edict.ts";
import {
  prAllocClientEdicts,
  prAllocEdicts,
  prExtfuncs,
  prLoadClientProgs,
  prLoadProgs,
} from "../../src/vm/progs_init.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import { prHeapAlloc, prPtrGetInt, prPtrSetInt } from "../../src/vm/pointer.ts";
import {
  type Builtin,
  clQcvm,
  prClearProgs,
  prGlobalStruct,
  prGlobalVector,
  progsDeps,
  prProfile,
  prSwitchQCVM,
  type Qcvm,
  qcvm,
  svQcvm,
} from "../../src/vm/progs.ts";
import {
  edBlock,
  type Edict,
  prEdictNum,
  prEdicts,
  prEdictTable,
} from "../../src/vm/edict_mem.ts";
import type { HashTable } from "../../src/vm/string_buffer.ts";
import {
  prGetString,
  prUnzoneString,
  prZoneString,
} from "../../src/vm/progs_strings.ts";
import { newServer, serverState } from "../support/server_state.ts";
import {
  type BuildOptions,
  parm,
  ProgsWriter,
  type Statement,
} from "../support/synthetic_progs.ts";

const printed: string[] = [];
common.conSetPrintFunctions(
  (fmt, ...args) => {
    let i = 0;
    printed.push(String(fmt).replace(/%[si]/g, () => String(args[i++])));
  },
  () => {},
);

const CRC = 5927;
const ENTITYFIELDS = 128;
const SELF = 28; // progdefs.h globalvars_t
const MARK_FIELD = 110;
const SS_ACTIVE = 1;

interface TestProgsOptions extends Pick<BuildOptions, "bits"> {
  /** main() writes self's mark field */
  write?: boolean;
}

/**
 * A progs whose main() tokenizes and zones its own strings, records etos(self)
 * and ftos(number), writes number to self's mark field, and calls inner(number),
 * which holds it in a local across a call to builtin #5 (the test's hook) and
 * returns it.
 */
function testProgs(
  name: string,
  number: number,
  { write = true, bits = 0 }: TestProgsOptions = {},
) {
  const p = new ProgsWriter();
  p.field("mark", ev_float, MARK_FIELD);

  const builtins = {
    tokenize: p.builtin("tokenize", 1),
    strzone: p.builtin("strzone", 2),
    ftos: p.builtin("ftos", 3),
    etos: p.builtin("etos", 4),
    hook: p.builtin("hook", 5),
  };
  const out = {
    zone: p.global("zone", ev_string),
    ftos: p.global("ftos", ev_string),
    etos: p.global("etos", ev_string),
    result: p.global("result", ev_float),
    pointer: p.global("pointer"),
  };
  const tokens = p.stringConstant(`${name} two three`);
  const zoned = p.stringConstant(`${name} zoned`);
  const value = p.float(number);
  const mark = p.int(MARK_FIELD);

  const inner = p.function("inner", { parms: 1 }, ([x]) => [
    [OP_CALL0, builtins.hook],
    [OP_RETURN, x],
  ]);

  const store: Statement[] = write ?
    [
      [OP_ADDRESS, SELF, mark, out.pointer],
      [OP_STOREP_F, value, out.pointer],
    ] :
    [];

  const main = p.function("main", {}, () => [
    [OP_STORE_S, tokens, parm(0)],
    [OP_CALL1, builtins.tokenize],
    [OP_STORE_S, zoned, parm(0)],
    [OP_CALL1, builtins.strzone],
    [OP_STORE_S, OFS_RETURN, out.zone],
    [OP_STORE_F, value, parm(0)],
    [OP_CALL1, builtins.ftos],
    [OP_STORE_S, OFS_RETURN, out.ftos],
    [OP_STORE_ENT, SELF, parm(0)],
    [OP_CALL1, builtins.etos],
    [OP_STORE_S, OFS_RETURN, out.etos],
    ...store,
    [OP_STORE_F, value, parm(0)],
    [OP_CALL1, inner.global],
    [OP_STORE_F, OFS_RETURN, out.result],
    [OP_DONE],
  ]);

  p.global("main", ev_function);
  return {
    data: p.build({ crc: CRC, entityfields: ENTITYFIELDS, bits }),
    main,
    out,
  };
}

type TestProgs = ReturnType<typeof testProgs>;

/** Gives the active VM the builtins testProgs calls */
function setBuiltins(hook: Builtin): void {
  const fixme = () => {
    throw new Error("unexpected builtin");
  };
  qcvm.prBuiltins = [fixme, pfTokenize, pfStrzone, pfFtos, pfEtos, hook];
  qcvm.prNumbuiltins = qcvm.prBuiltins.length;
}

function results(progs: TestProgs): string {
  const gi = qcvm.prGlobalsInt;
  return [
    prGetString(gi[progs.out.zone]),
    prGetString(gi[progs.out.ftos]),
    prGetString(gi[progs.out.etos]),
    qcvm.prGlobalsFloat[progs.out.result],
    qcvm.qctoken.join(),
  ].join("|");
}

interface TwoVMs {
  readonly server: TestProgs;
  readonly client: TestProgs;
  /** the server's four edicts */
  readonly edicts: Edict[];
  /** what hostError was given */
  readonly errors: string[];
}

/**
 * Loads a server progs and a client progs, runs body, and puts back what it
 * set. The server has four edicts and is active; hostError throws.
 */
function withTwoVMs(
  body: (vms: TwoVMs) => void,
  options: TestProgsOptions = {},
): void {
  const savedSv = serverState.sv;
  const savedError = progsDeps.hostError;
  const savedCrc = prProfile.headerCrc;
  const errors: string[] = [];

  progsDeps.hostError = (message) => {
    errors.push(message);
    throw new Error(message);
  };
  prProfile.headerCrc = CRC;
  printed.length = 0;

  try {
    const server = testProgs("server", 11, { bits: options.bits });
    const client = testProgs("client", 22, options);
    prLoadProgs(server.data);
    const edicts = prAllocEdicts(4, ENTITYFIELDS);
    serverState.sv = newServer({
      edicts,
      numEdicts: 4,
      maxEdicts: 4,
      state: SS_ACTIVE,
    });
    prSwitchQCVM(clQcvm);
    try {
      assertEqual(
        prLoadClientProgs(client.data, "csprogs.dat"),
        true,
        "client load",
      );
      setBuiltins(() => {});
    } finally {
      prSwitchQCVM(null);
    }

    body({ server, client, edicts, errors });
  } finally {
    prSwitchQCVM(null);
    prClearProgs(clQcvm);
    serverState.sv = savedSv;
    progsDeps.hostError = savedError;
    prProfile.headerCrc = savedCrc;
  }
}

function inClientVM<T>(fn: () => T): T {
  prSwitchQCVM(clQcvm);
  try {
    return fn();
  } finally {
    prSwitchQCVM(null);
  }
}

Deno.test("two progs run alternately with their own stacks, strings and edicts", () => {
  withTwoVMs(({ server, client, edicts }) => {
    let depths = "";

    const runClient = () =>
      inClientVM(() => {
        prGlobalStruct().self = 0;
        setBuiltins(() => {
          depths += ` client ${qcvm.prDepth}/${qcvm.localstackUsed}`;
        });
        prExecuteProgram(client.main.number);
        return results(client);
      });

    // the client's program runs while the server's is in inner()
    let nested = "";
    setBuiltins(() => {
      const before = `${qcvm.prDepth}/${qcvm.localstackUsed}`;
      nested = runClient();
      assertEqual(
        `${qcvm.prDepth}/${qcvm.localstackUsed}`,
        before,
        "server stack across the client's run",
      );
      depths += ` server ${before}`;
    });

    prGlobalStruct().self = 2;
    prExecuteProgram(server.main.number);

    const serverResults = "server zoned|11|entity 2|11|server,two,three";
    const clientResults = "client zoned|22|entity 0|22|client,two,three";
    assertEqual(qcvm, svQcvm, "server VM active again");
    assertEqual(results(server), serverResults, "server results");
    assertEqual(nested, clientResults, "client results");
    assertEqual(depths, " client 2/1 server 2/1", "separate stacks");

    // and each again, in turn
    setBuiltins(() => {});
    assertEqual(runClient(), clientResults, "client again");
    prExecuteProgram(server.main.number);
    assertEqual(results(server), serverResults, "server again");

    assertEqual(
      edicts[2]._floatView[MARK_FIELD],
      11,
      "server edict written",
    );
    assertEqual(edicts[0]._floatView[MARK_FIELD], 0, "server world");
    assertEqual(prEdictNum(3), edicts[3], "server edict 3");
    inClientVM(() => {
      const world = prEdictNum(0);
      assertEqual(world === edicts[0], false, "client's own world");
      assertEqual(world._floatView[MARK_FIELD], 22, "client world written");
      assertEqual(prEdictNum(1).index, 1, "the client's table grows on demand");
      assertEqual(prEdictNum(1) === edicts[1], false, "client's own edict");
      assertThrows(
        () => prEdictNum(clQcvm.edictTable.maxEdicts),
        /prEdictNum: bad number/,
        "client",
      );
    });
  });
});

Deno.test("switching back leaves the server VM exactly as it was", () => {
  withTwoVMs(({ server, client }) => {
    setBuiltins(() => {});
    prGlobalStruct().self = 1;
    prExecuteProgram(server.main.number);

    const view = prGlobalVector(server.out.result);
    const main = edFindFunction("main");
    const index = qcvm.htFunctions.map;
    const fields = fieldsOf(qcvm);
    const globals = qcvm.prGlobalsInt.join();
    const strings = qcvm.prStringsData.join();
    const kept = () =>
      JSON.stringify([
        qcvm.qctoken,
        [...qcvm.prZoneLive],
        qcvm.prZoneFree,
        Array.from(qcvm.localstack.subarray(0, 8)),
      ]);
    const before = kept();

    inClientVM(() => {
      prGlobalStruct().self = 0;
      prExecuteProgram(client.main.number);
      prGlobalVector(client.out.result);
      assertEqual(edFindFunction("main") === main, false, "client index");
    });

    assertEqual(qcvm, svQcvm, "active VM");
    const now = fieldsOf(qcvm);
    for (const [key, value] of fields) {
      assertEqual(now.get(key) === value, true, key);
    }
    assertEqual(qcvm.prGlobalsInt.join(), globals, "globals");
    assertEqual(qcvm.prStringsData.join(), strings, "strings");
    assertEqual(kept(), before, "tokens, zones and locals");
    // the views and indexes are kept, not rebuilt
    assertEqual(
      prGlobalVector(server.out.result) === view,
      true,
      "prGlobalVector view",
    );
    assertEqual(edFindFunction("main"), main, "function");
    assertEqual(qcvm.htFunctions.map === index, true, "function index");
  });
});

Deno.test("a run error in the second VM leaves the server's state", () => {
  withTwoVMs(({ server, client, errors }) => {
    setBuiltins(() => {});
    prGlobalStruct().self = 1;
    prExecuteProgram(server.main.number);
    const state = () =>
      [
        qcvm.prDepth,
        qcvm.localstackUsed,
        qcvm.prXstatement,
        qcvm.prXfunction === null,
        qcvm.prStringTempindex,
        qcvm.qctoken.join(),
      ].join();
    const before = state();

    // a builtin's prRunError, then an edict opcode on a number only the
    // server's table has
    const runClient = (
      self: number,
      hook: Builtin,
      etos: Builtin = pfEtos,
    ) =>
      assertThrows(
        () =>
          inClientVM(() => {
            setBuiltins(hook);
            qcvm.prBuiltins[4] = etos;
            prGlobalStruct().self = self;
            prExecuteProgram(client.main.number);
          }),
        /Program error/,
        "client error",
      );

    printed.length = 0;
    runClient(0, pfFixme);
    assertEqual(printed.join().includes("unimplemented builtin"), true, "why");
    assertEqual(clQcvm.prDepth, 0, "client stack dumped");

    printed.length = 0;
    runClient(2, () => {}, () => {});
    assertEqual(printed.join().includes("bad edict number"), true, "why");

    assertEqual(errors.join(), "Program error,Program error", "Host_Errors");
    assertEqual(qcvm, svQcvm, "active VM");
    assertEqual(state(), before, "server state");
  });
});

Deno.test("a progs can use 65536 globals, and its branches still go back", () => {
  withTwoVMs(() => {
    const p = new ProgsWriter();
    p.numglobals = 40000;
    const count = p.float(3);
    const one = p.float(1);
    const sum = p.global("sum", ev_float);
    const main = p.function("main", {}, () => [
      [OP_GOTO, 3],
      [OP_ADD_F, sum, count, sum], // 3 + 2 + 1
      [OP_SUB_F, count, one, count],
      [OP_IF, count, -2],
      [OP_IFNOT, count, 2],
      [OP_STORE_F, one, sum], // skipped
      [OP_RETURN, sum],
    ]);
    p.numglobals = 65536;
    prLoadProgs(p.build({ crc: CRC, entityfields: ENTITYFIELDS }));
    prExecuteProgram(main.number);
    assertEqual(qcvm.prGlobalsFloat[sum], 6, "sum");
    assertEqual(qcvm.prGlobalsFloat[OFS_RETURN], 6, "returned");
  });
});

Deno.test("a program that fails leaves nothing on the VM's stacks", () => {
  withTwoVMs(({ server }) => {
    prGlobalStruct().self = 1;
    const stacks = () =>
      `${qcvm.prDepth}/${qcvm.localstackUsed}/${qcvm.prXfunction}`;

    const fail = () => {
      throw new Error("a bug in a builtin");
    };
    const nest = () => {
      setBuiltins(fail);
      prExecuteProgram(server.main.number);
    };
    for (
      const [name, hook, message] of [
        ["run error", pfFixme, /Program error/],
        ["exception", fail, /a bug in a builtin/],
        ["exception in a nested program", nest, /a bug in a builtin/],
      ] as const
    ) {
      setBuiltins(hook);
      assertThrows(() => prExecuteProgram(server.main.number), message, name);
      assertEqual(stacks(), "0/0/null", name);
    }

    setBuiltins(() => {});
    prExecuteProgram(server.main.number);
    assertEqual(qcvm.prGlobalsFloat[server.out.result], 11, "runs again");
  });
});

Deno.test("PR_SwitchQCVM switches only from the server's VM", () => {
  assertEqual(qcvm, svQcvm, "default");
  prSwitchQCVM(clQcvm);
  try {
    assertThrows(
      () => prSwitchQCVM(clQcvm),
      /already active/,
      "switch from the client's",
    );
  } finally {
    prSwitchQCVM(null);
  }
  assertEqual(qcvm, svQcvm, "back");
  assertThrows(
    () => prLoadClientProgs(null, "csprogs.dat"),
    /server's qcvm/,
    "client load over the server",
  );
});

/** A VM's fields by name, as they are now */
function fieldsOf(vm: Qcvm): Map<string, unknown> {
  return new Map(Object.entries(vm));
}

/** A progs file that prLoadClientProgs must refuse, with what it prints */
function badProgs(): [name: string, data: ArrayBuffer, message: string][] {
  const good = () => testProgs("bad", 1).data;
  const set = (offset: number, value: number) => {
    const data = good();
    new DataView(data).setInt32(offset, value, true);
    return data;
  };

  const saveglobal = new ProgsWriter();
  saveglobal.field("mark", ev_float | 0x8000, MARK_FIELD);
  // the engine reads and writes the parms and GlobalVars unchecked
  const fewGlobals = new ProgsWriter();
  fewGlobals.numglobals = 91;
  // nor the EntVars fields of an edict
  const fewFields = new ProgsWriter();
  // an opcode the VM has no meaning for, in a version 7 progs
  const badOpcode = new ProgsWriter();
  badOpcode.function("f", {}, () => [[OP_POP], [OP_DONE]]);

  return [
    ["version", set(0, 8), "ABI set not supported"],
    ["CRC", set(4, 54730), "quakeworld gamecode is not supported"],
    ["other CRC", set(4, 1), "system vars are not supported"],
    ["no header", good().slice(0, 40), "is not a progs file"],
    ["truncated", good().slice(0, 100), "truncated or malformed"],
    ["negative count", set(12, -1), "truncated or malformed"],
    ["string offset", set(40, 1 << 30), "truncated or malformed"],
    ["entity fields", set(56, 1 << 24), "truncated or malformed"],
    ["field def", saveglobal.build({ crc: CRC }), "DEF_SAVEGLOBAL"],
    [
      "opcode",
      badOpcode.build({ crc: CRC, bits: 32 }),
      "csprogs.dat: statement 1: opcode " + OP_POP + " is not supported\n",
    ],
    [
      "few globals",
      fewGlobals.build({ crc: CRC }),
      "has 91 globals, fewer than the 92 system globals",
    ],
    [
      "few fields",
      fewFields.build({ crc: CRC, entityfields: 104 }),
      "has 104 entity fields, fewer than the 105 system fields",
    ],
  ];
}

Deno.test("a bad second progs is not fatal", () => {
  withTwoVMs(({ client, errors }) => {
    const fields = fieldsOf(svQcvm);

    for (const [name, data, message] of badProgs()) {
      // the client runs a program of any other header, by name (layout.ts)
      if (name === "other CRC") continue;
      printed.length = 0;
      inClientVM(() => {
        assertEqual(prLoadClientProgs(data, "csprogs.dat"), false, name);
        assertEqual(qcvm.progs, null, `${name}: unloaded`);
        assertEqual(qcvm.edictTable.numEdicts, 0, `${name}: no edicts`);
      });
      assertEqual(printed.join("").includes(message), true, name);
    }
    inClientVM(() => {
      assertEqual(prLoadClientProgs(null, "csprogs.dat"), false, "missing");
      assertEqual(
        prLoadClientProgs(client.data, "csprogs.dat"),
        true,
        "a good one afterwards",
      );
    });

    assertEqual(errors.length, 0, "no Host_Error");
    const now = fieldsOf(svQcvm);
    for (const [key, value] of fields) {
      assertEqual(now.get(key) === value, true, key);
    }
  });
});

Deno.test("a bad def or function names the file being loaded", () => {
  withTwoVMs(({ errors }) => {
    const field = new ProgsWriter();
    field.field("f", ev_float, ENTITYFIELDS);
    const fn = new ProgsWriter();
    fn.function("f", { locals: 1 }, () => [[OP_DONE]]);
    const cases = [
      ["field def", field, "field def 1 (128) is outside the 128 fields"],
      ["function", fn, "function 1 has -4 locals at "],
    ] as const;
    for (const [name, p, message] of cases) {
      const data = p.build({ crc: CRC, entityfields: ENTITYFIELDS });
      if (p === fn) {
        // function 1's locals, in the record at the header's ofsFunctions
        const view = new DataView(data);
        view.setInt32(
          view.getInt32(8 + 3 * 8, true) + 28 + MAX_PARMS + 8,
          -4,
          true,
        );
      }

      printed.length = 0;
      inClientVM(() => {
        assertEqual(prLoadClientProgs(data, "csprogs.dat"), false, name);
      });
      const text = printed.join("");
      assertEqual(text.includes("csprogs.dat: " + message), true, text);
      assertEqual(
        text.includes("progs.dat"),
        text.includes("csprogs.dat"),
        text,
      );
      assertEqual(/(^|[^s])progs\.dat/.test(text), false, `${name}: ${text}`);

      errors.length = 0;
      assertThrows(() => prLoadProgs(data), /progs\.dat/, name);
      assertEqual(
        errors.join().startsWith("progs.dat " + message),
        true,
        errors.join(),
      );
    }
  });
});

Deno.test("a bad server progs is a Host_Error and leaves the last one loaded", () => {
  withTwoVMs(({ errors }) => {
    const fields = fieldsOf(svQcvm);

    const crc = "progs.dat system vars have been modified, " +
      "progdefs.h is out of date";
    const malformed = "progs.dat is truncated or malformed";
    const messages: Record<string, string> = {
      version: "progs.dat has wrong version number (8 should be 6 or 7)",
      CRC: crc,
      "other CRC": crc,
      "no header": "progs.dat is not a progs file",
      truncated: malformed,
      "negative count": malformed,
      "string offset": malformed,
      "entity fields": malformed,
      "field def": "PR_LoadProgs: pr_fielddefs[i].type & DEF_SAVEGLOBAL",
      opcode: "progs.dat statement 1: opcode " + OP_POP +
        " is not supported",
      "few globals":
        "progs.dat has 91 globals, fewer than the 92 system globals",
      "few fields":
        "progs.dat has 104 entity fields, fewer than the 105 system fields",
    };
    for (const [name, data, message] of badProgs()) {
      const expected = messages[name];
      errors.length = 0;
      assertThrows(
        () => prLoadProgs(data),
        new RegExp(RegExp.escape(expected)),
        `${name} ${message}`,
      );
      assertEqual(errors.join(), expected, name);
      const now = fieldsOf(svQcvm);
      for (const [key, value] of fields) {
        assertEqual(now.get(key) === value, true, `${name}: ${key}`);
      }
    }
  });
});

Deno.test("the server finds its extension fields once, when a progs loads", () => {
  withTwoVMs(({ server }) => {
    const found = () =>
      `${prExtfields.alpha}/${prExtfields.scale}/` +
      `${prExtfields.gravity}/${prExtfields.items2}/` +
      `${prExtfields.customphysics}/${prExtfields.pmove_flags}`;
    const p = new ProgsWriter();
    p.field("alpha", ev_float, 104);
    p.field("scale", ev_float, 105);
    p.field("gravity", ev_float, 106);
    p.field("items2", ev_float, 107);
    p.field("customphysics", ev_function, 108);
    p.field("pmove_flags", ev_float, 109);
    prLoadProgs(p.build({ crc: CRC, entityfields: ENTITYFIELDS }));
    assertEqual(found(), "104/105/106/107/108/109", "declared");

    const [, bad] = badProgs()[0];
    assertThrows(() => prLoadProgs(bad), /wrong version/);
    assertEqual(found(), "104/105/106/107/108/109", "kept after a bad load");

    prSwitchQCVM(clQcvm);
    try {
      prLoadClientProgs(server.data, "csprogs.dat");
    } finally {
      prSwitchQCVM(null);
    }
    assertEqual(found(), "104/105/106/107/108/109", "kept after a client load");

    prLoadProgs(server.data);
    assertEqual(found(), "-1/-1/-1/-1/-1/-1", "none declared");
  });
});

Deno.test("pr_no_playerphysics is read as a progs loads: at 1 its SV_PlayerPhysics is not looked up", () => {
  withTwoVMs(() => {
    const p = new ProgsWriter();
    p.function("SV_PlayerPhysics", {}, () => [[OP_DONE]]);
    p.function("SV_RunClientCommand", {}, () => [[OP_DONE]]);
    const data = p.build({ crc: CRC, entityfields: ENTITYFIELDS });
    const was = pr_no_playerphysics.value;
    try {
      pr_no_playerphysics.value = 0;
      prLoadProgs(data);
      assertEqual(prExtfuncs.SV_PlayerPhysics > 0, true, "looked up at 0");
      const command = prExtfuncs.SV_RunClientCommand;
      assertEqual(command > 0, true, "SV_RunClientCommand");

      // a change mid-level does nothing until the next load
      pr_no_playerphysics.value = 1;
      assertEqual(prExtfuncs.SV_PlayerPhysics > 0, true, "latched");
      prLoadProgs(data);
      assertEqual(prExtfuncs.SV_PlayerPhysics, 0, "not looked up at 1");
      assertEqual(prExtfuncs.SV_RunClientCommand, command, "still looked up");
    } finally {
      pr_no_playerphysics.value = was;
    }
  });
});

Deno.test("state read before it is set throws an error that names it", () => {
  const saved = {
    globals: qcvm.prGlobalStruct,
    sv: serverState.sv,
    svs: serverState.svs,
  };
  try {
    qcvm.prGlobalStruct = null;
    assertThrows(() => prGlobalStruct(), /no progs loaded/);
    serverState.sv = newServer({ edicts: null });
    assertThrows(() => prEdicts(), /no map loaded/);
  } finally {
    qcvm.prGlobalStruct = saved.globals;
    serverState.sv = saved.sv;
    serverState.svs = saved.svs;
  }
});

Deno.test("loading a server progs frees the last one's zoned strings", () => {
  withTwoVMs(({ server }) => {
    const first = prZoneString("zoned");
    prUnzoneString(first);
    prLoadProgs(server.data);
    const size = qcvm.prStringsSize;
    assertEqual(prZoneString("new"), size, "not a block of the old table");
  });
});

Deno.test("each VM runs a version 7 progs over its own heap and threads", () => {
  withTwoVMs(({ errors }) => {
    // the server's block is the server's: the client's pointer to the same
    // address is another block, or none
    const serverBlock = prHeapAlloc(16);
    prPtrSetInt(serverBlock, 5);
    inClientVM(() => {
      assertThrows(() => prPtrGetInt(serverBlock), /bad pointer read/);
      const clientBlock = prHeapAlloc(16);
      prPtrSetInt(clientBlock, 6);
      assertEqual(prPtrGetInt(clientBlock), 6, "client block");
    });
    assertEqual(prPtrGetInt(serverBlock), 5, "server block after");

    // a version 7 csprogs loads and its pointer opcodes check the client's
    // memory, as the server's check its own
    const p = new ProgsWriter();
    const zero = p.int(0);
    const out = p.int(0);
    const peek = p.function("peek", {}, () => [
      [OP_LOADP_I, zero, zero, out],
      [OP_DONE],
    ]);
    inClientVM(() => {
      assertEqual(
        prLoadClientProgs(
          p.build({ crc: CRC, entityfields: ENTITYFIELDS, bits: 16 }),
          "csprogs.dat",
        ),
        true,
        "version 7 client load",
      );
      errors.length = 0;
      assertThrows(() => prExecuteProgram(peek.number), /Program error/);
      assertEqual(qcvm.prThreads.length, 0, "no threads");
    });
    assertEqual(svQcvm.prHeap !== clQcvm.prHeap, true, "separate heaps");
  });
});

// OP_ADDRESS and OP_STOREP_F are rewritten when a version 7 progs loads, and
// the entity field they write is the same one a version 6 progs writes
Deno.test("a version 7 progs writes an entity's field in either VM, and not the world's", () => {
  for (const bits of [16, 32] as const) {
    withTwoVMs(({ server, client, edicts }) => {
      setBuiltins(() => {});
      prGlobalStruct().self = 2;
      prExecuteProgram(server.main.number);
      assertEqual(
        results(server),
        "server zoned|11|entity 2|11|server,two,three",
        "server",
      );
      assertEqual(edicts[2]._floatView[MARK_FIELD], 11, bits + " field");

      // the world's is refused while the server runs
      prGlobalStruct().self = 0;
      assertThrows(() => prExecuteProgram(server.main.number), /./);
      assertEqual(edicts[0]._floatView[MARK_FIELD], 0, bits + " world");

      inClientVM(() => {
        setBuiltins(() => {});
        prGlobalStruct().self = 0;
        prExecuteProgram(client.main.number);
        assertEqual(
          results(client),
          "client zoned|22|entity 0|22|client,two,three",
          "client",
        );
        assertEqual(
          prEdictNum(0)._floatView[MARK_FIELD],
          22,
          bits + " client field",
        );
      });
    }, { bits });
  }
});

// Quakespasm-Spiked's CL_LoadCSProgs sets qcvm->max_edicts from max_edicts,
// within johnfitz's bounds (MIN_EDICTS 256, MAX_EDICTS 32000)
Deno.test("a csprogs.dat load takes max_edicts rows", () => {
  const saved = max_edicts.value;
  try {
    for (const [set, rows] of [[300, 300], [10, 256], [1e6, 32000]]) {
      max_edicts.value = set;
      withTwoVMs(() =>
        inClientVM(() => {
          assertEqual(prEdictTable().maxEdicts, rows, "limit at " + set);
          prAllocClientEdicts();
          assertEqual(
            edBlock(prEdicts())?.ints.length,
            rows * prEdicts()[0]._entityfields,
            "block rows at " + set,
          );
          if (set !== 300) return;
          for (let i = 1; i < rows; i++) edAlloc();
          assertThrows(() => edAlloc(), /max_edicts is 300/);
        })
      );
    }
  } finally {
    max_edicts.value = saved;
  }
});

Deno.test("the server's next progs saves the last one's files and frees its builtins' state, but keeps hash table 0", () => {
  withTwoVMs(({ server }) => {
    localStorage.clear();
    const state = svQcvm.builtinState;
    const table0: HashTable = {
      defaultType: 1,
      entries: [{ key: "ab", type: 1, text: "cde", words: null, index: 0 }],
      byKey: new Map(),
    };
    state.strbuf.chars = 12345;
    state.strbuf.table0 = table0;
    state.strbuf.buffers.push([]);
    state.strbuf.tables.push(table0);
    state.json.nodes.set(1, {
      id: 1,
      type: 0,
      name: null,
      num: 0,
      str: "",
      children: [],
    });
    state.searches.push({ flags: 0, entries: [] });
    state.files.handles.push({
      key: "qcvm-reload-test",
      folder: null,
      keepEnd: false,
      late: null,
      data: "kept",
      offset: 4,
      refused: false,
    });

    prLoadProgs(server.data);

    assertEqual(localStorage.getItem("qcvm-reload-test"), "kept", "saved");
    assertEqual(svQcvm.builtinState.files.handles.length, 0, "files");
    assertEqual(svQcvm.builtinState.searches.length, 0, "searches");
    assertEqual(svQcvm.builtinState.strbuf.buffers.length, 0, "buffers");
    assertEqual(svQcvm.builtinState.strbuf.tables.length, 0, "tables");
    assertEqual(svQcvm.builtinState.json.nodes.size, 0, "JSON");
    assertEqual(svQcvm.builtinState.strbuf.table0 === table0, true, "table 0");
    assertEqual(
      svQcvm.builtinState.strbuf.chars,
      2 + 3 + 16,
      "table 0 still counts against the cap, and the buffers' count is gone",
    );

    prClearProgs(svQcvm);
    assertEqual(svQcvm.builtinState.strbuf.table0, null, "gone at unload");
    localStorage.clear();
  });
});
