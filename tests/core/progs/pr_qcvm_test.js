// The second QuakeC VM (docs/design/csqc-design-2026-12.md): PR_SwitchQCVM, the
// state each VM keeps, and the non-fatal load of a second progs. The progs are
// built by synthetic_progs.js.

import { assertEqual, assertThrows } from "../../support/assert.js";
import * as common from "../../../src/core/common/common.ts";
import {
  ev_float,
  ev_function,
  ev_string,
  OFS_RETURN,
  OP_ADD_F,
  OP_ADDRESS,
  OP_CALL0,
  OP_CALL1,
  OP_DONE,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
  OP_RETURN,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STORE_S,
  OP_STOREP_F,
  OP_SUB_F,
} from "../../../src/core/progs/pr_comp.ts";
import {
  PF_etos,
  PF_Fixme,
  PF_ftos,
  PF_strzone,
  PF_Tokenize,
} from "../../../src/core/progs/pr_builtins.ts";
import {
  ED_FindFunction,
  PR_AllocEdicts,
  pr_extfields,
  PR_LoadClientProgs,
  PR_LoadProgs,
} from "../../../src/core/progs/pr_edict.ts";
import { PR_ExecuteProgram } from "../../../src/core/progs/pr_exec.ts";
import {
  EDICT_NUM,
  G_VECTOR,
  PR_Edicts,
  PR_GetString,
  pr_profile,
  PR_UnzoneString,
  PR_ZoneString,
} from "../../../src/core/progs/progs.ts";
import {
  cl_qcvm,
  PR_ClearProgs,
  PR_GlobalStruct,
  PR_SwitchQCVM,
  qcvm,
  sv_qcvm,
} from "../../../src/core/progs/progs_state.ts";
import {
  server_context,
  SV_Server,
  SV_ServerStatic,
} from "../../../src/core/host/server_context.ts";
import { parm, ProgsWriter } from "../../support/synthetic_progs.js";

const printed = [];
common.Con_SetPrintFunctions(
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

/**
 * A progs whose main() tokenizes and zones its own strings, records etos(self)
 * and ftos(number), writes number to self's mark field, and calls inner(number),
 * which holds it in a local across a call to builtin #5 (the test's hook) and
 * returns it.
 */
function testProgs(name, number, { write = true } = {}) {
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
    ...(write ?
      [
        [OP_ADDRESS, SELF, mark, out.pointer],
        [OP_STOREP_F, value, out.pointer],
      ] :
      []),
    [OP_STORE_F, value, parm(0)],
    [OP_CALL1, inner.global],
    [OP_STORE_F, OFS_RETURN, out.result],
    [OP_DONE],
  ]);

  p.global("main", ev_function);
  return { data: p.build({ crc: CRC, entityfields: ENTITYFIELDS }), main, out };
}

/** Gives the active VM the builtins testProgs calls */
function setBuiltins(hook) {
  const fixme = () => {
    throw new Error("unexpected builtin");
  };
  qcvm.pr_builtins = [fixme, PF_Tokenize, PF_strzone, PF_ftos, PF_etos, hook];
  qcvm.pr_numbuiltins = qcvm.pr_builtins.length;
}

function results(progs) {
  const gi = qcvm.pr_globals_int;
  return [
    PR_GetString(gi[progs.out.zone]),
    PR_GetString(gi[progs.out.ftos]),
    PR_GetString(gi[progs.out.etos]),
    qcvm.pr_globals_float[progs.out.result],
    qcvm.qctoken.join(),
  ].join("|");
}

/**
 * Loads a server progs and a client progs, runs body, and puts back what it
 * set. The server has four edicts and is active; Host_Error throws.
 */
function withTwoVMs(body, options = {}) {
  const savedSv = server_context.sv;
  const savedError = server_context.Host_Error;
  const savedCrc = pr_profile.headerCrc;
  const errors = [];

  server_context.Host_Error = (message) => {
    errors.push(message);
    throw new Error(message);
  };
  pr_profile.headerCrc = CRC;
  printed.length = 0;

  try {
    const server = testProgs("server", 11);
    const client = testProgs("client", 22, options);
    PR_LoadProgs(server.data);
    server_context.sv = {
      edicts: PR_AllocEdicts(4, ENTITYFIELDS),
      num_edicts: 4,
      max_edicts: 4,
      state: SS_ACTIVE,
    };
    PR_SwitchQCVM(cl_qcvm);
    try {
      assertEqual(
        PR_LoadClientProgs(client.data, "csprogs.dat"),
        true,
        "client load",
      );
      setBuiltins(() => {});
    } finally {
      PR_SwitchQCVM(null);
    }

    body({ server, client, errors });
  } finally {
    PR_SwitchQCVM(null);
    PR_ClearProgs(cl_qcvm);
    server_context.sv = savedSv;
    server_context.Host_Error = savedError;
    pr_profile.headerCrc = savedCrc;
  }
}

function inClientVM(fn) {
  PR_SwitchQCVM(cl_qcvm);
  try {
    return fn();
  } finally {
    PR_SwitchQCVM(null);
  }
}

Deno.test("two progs run alternately with their own stacks, strings and edicts", () => {
  withTwoVMs(({ server, client }) => {
    const sv = server_context.sv;
    let depths = "";

    const runClient = () =>
      inClientVM(() => {
        qcvm.pr_global_struct.self = 0;
        setBuiltins(() => {
          depths += ` client ${qcvm.pr_depth}/${qcvm.localstack_used}`;
        });
        PR_ExecuteProgram(client.main.number);
        return results(client);
      });

    // the client's program runs while the server's is in inner()
    let nested = "";
    setBuiltins(() => {
      const before = `${qcvm.pr_depth}/${qcvm.localstack_used}`;
      nested = runClient();
      assertEqual(
        `${qcvm.pr_depth}/${qcvm.localstack_used}`,
        before,
        "server stack across the client's run",
      );
      depths += ` server ${before}`;
    });

    qcvm.pr_global_struct.self = 2;
    PR_ExecuteProgram(server.main.number);

    const serverResults = "server zoned|11|entity 2|11|server,two,three";
    const clientResults = "client zoned|22|entity 0|22|client,two,three";
    assertEqual(qcvm, sv_qcvm, "server VM active again");
    assertEqual(results(server), serverResults, "server results");
    assertEqual(nested, clientResults, "client results");
    assertEqual(depths, " client 2/1 server 2/1", "separate stacks");

    // and each again, in turn
    setBuiltins(() => {});
    assertEqual(runClient(), clientResults, "client again");
    PR_ExecuteProgram(server.main.number);
    assertEqual(results(server), serverResults, "server again");

    assertEqual(
      sv.edicts[2]._floatView[MARK_FIELD],
      11,
      "server edict written",
    );
    assertEqual(sv.edicts[0]._floatView[MARK_FIELD], 0, "server world");
    assertEqual(EDICT_NUM(3), sv.edicts[3], "server edict 3");
    inClientVM(() => {
      const world = EDICT_NUM(0);
      assertEqual(world === sv.edicts[0], false, "client's own world");
      assertEqual(world._floatView[MARK_FIELD], 22, "client world written");
      assertThrows(() => EDICT_NUM(1), /EDICT_NUM: bad number 1/, "client");
    });
  });
});

Deno.test("switching back leaves the server VM exactly as it was", () => {
  withTwoVMs(({ server, client }) => {
    setBuiltins(() => {});
    qcvm.pr_global_struct.self = 1;
    PR_ExecuteProgram(server.main.number);

    const view = G_VECTOR(server.out.result);
    const main = ED_FindFunction("main");
    const index = qcvm.ht_functions.map;
    const fields = { ...qcvm };
    const globals = qcvm.pr_globals_int.join();
    const strings = qcvm.pr_strings_data.join();
    const kept = () =>
      JSON.stringify([
        qcvm.qctoken,
        [...qcvm.pr_zone_live],
        qcvm.pr_zone_free,
        Array.from(qcvm.localstack.subarray(0, 8)),
      ]);
    const before = kept();

    inClientVM(() => {
      qcvm.pr_global_struct.self = 0;
      PR_ExecuteProgram(client.main.number);
      G_VECTOR(client.out.result);
      assertEqual(ED_FindFunction("main") === main, false, "client index");
    });

    assertEqual(qcvm, sv_qcvm, "active VM");
    for (const key of Object.keys(fields)) {
      assertEqual(qcvm[key] === fields[key], true, key);
    }
    assertEqual(qcvm.pr_globals_int.join(), globals, "globals");
    assertEqual(qcvm.pr_strings_data.join(), strings, "strings");
    assertEqual(kept(), before, "tokens, zones and locals");
    // the views and indexes are kept, not rebuilt
    assertEqual(G_VECTOR(server.out.result) === view, true, "G_VECTOR view");
    assertEqual(ED_FindFunction("main"), main, "function");
    assertEqual(qcvm.ht_functions.map === index, true, "function index");
  });
});

Deno.test("a run error in the second VM leaves the server's state", () => {
  withTwoVMs(({ server, client, errors }) => {
    setBuiltins(() => {});
    qcvm.pr_global_struct.self = 1;
    PR_ExecuteProgram(server.main.number);
    const state = () =>
      [
        qcvm.pr_depth,
        qcvm.localstack_used,
        qcvm.pr_xstatement,
        qcvm.pr_xfunction === null,
        qcvm.pr_string_tempindex,
        qcvm.qctoken.join(),
      ].join();
    const before = state();

    // a builtin's PR_RunError, then an edict opcode on a number only the
    // server's table has
    const runClient = (self, hook, etos = PF_etos) =>
      assertThrows(
        () =>
          inClientVM(() => {
            setBuiltins(hook);
            qcvm.pr_builtins[4] = etos;
            qcvm.pr_global_struct.self = self;
            PR_ExecuteProgram(client.main.number);
          }),
        /Program error/,
        "client error",
      );

    printed.length = 0;
    runClient(0, PF_Fixme);
    assertEqual(printed.join().includes("unimplemented builtin"), true, "why");
    assertEqual(cl_qcvm.pr_depth, 0, "client stack dumped");

    printed.length = 0;
    runClient(2, () => {}, () => {});
    assertEqual(printed.join().includes("bad edict number"), true, "why");

    assertEqual(errors.join(), "Program error,Program error", "Host_Errors");
    assertEqual(qcvm, sv_qcvm, "active VM");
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
    PR_LoadProgs(p.build({ crc: CRC, entityfields: ENTITYFIELDS }));
    PR_ExecuteProgram(main.number);
    assertEqual(qcvm.pr_globals_float[sum], 6, "sum");
    assertEqual(qcvm.pr_globals_float[OFS_RETURN], 6, "returned");
  });
});

Deno.test("a program that fails leaves nothing on the VM's stacks", () => {
  withTwoVMs(({ server }) => {
    qcvm.pr_global_struct.self = 1;
    const stacks = () =>
      `${qcvm.pr_depth}/${qcvm.localstack_used}/${qcvm.pr_xfunction}`;

    const fail = () => {
      throw new Error("a bug in a builtin");
    };
    const nest = () => {
      setBuiltins(fail);
      PR_ExecuteProgram(server.main.number);
    };
    for (
      const [name, hook, message] of [
        ["run error", PF_Fixme, /Program error/],
        ["exception", fail, /a bug in a builtin/],
        ["exception in a nested program", nest, /a bug in a builtin/],
      ]
    ) {
      setBuiltins(hook);
      assertThrows(() => PR_ExecuteProgram(server.main.number), message, name);
      assertEqual(stacks(), "0/0/null", name);
    }

    setBuiltins(() => {});
    PR_ExecuteProgram(server.main.number);
    assertEqual(qcvm.pr_globals_float[server.out.result], 11, "runs again");
  });
});

Deno.test("PR_SwitchQCVM switches only from the server's VM", () => {
  assertEqual(qcvm, sv_qcvm, "default");
  PR_SwitchQCVM(cl_qcvm);
  try {
    assertThrows(
      () => PR_SwitchQCVM(cl_qcvm),
      /already active/,
      "switch from the client's",
    );
  } finally {
    PR_SwitchQCVM(null);
  }
  assertEqual(qcvm, sv_qcvm, "back");
  assertThrows(
    () => PR_LoadClientProgs(null, "csprogs.dat"),
    /server's qcvm/,
    "client load over the server",
  );
});

/** A progs file that PR_LoadClientProgs must refuse, with what it prints */
function badProgs() {
  const good = () => testProgs("bad", 1).data;
  const set = (offset, value) => {
    const data = good();
    new DataView(data).setInt32(offset, value, true);
    return data;
  };

  const saveglobal = new ProgsWriter();
  saveglobal.field("mark", ev_float | 0x8000, MARK_FIELD);
  // the engine reads and writes the parms and globalvars_t unchecked
  const fewGlobals = new ProgsWriter();
  fewGlobals.numglobals = 91;
  // nor the entvars_t fields of an edict
  const fewFields = new ProgsWriter();

  return [
    ["version", set(0, 7), "ABI set not supported"],
    ["CRC", set(4, 22390), "full csqc is not supported"],
    ["other CRC", set(4, 1), "system vars are not supported"],
    ["no header", good().slice(0, 40), "is not a progs file"],
    ["truncated", good().slice(0, 100), "truncated or malformed"],
    ["negative count", set(12, -1), "truncated or malformed"],
    ["string offset", set(40, 1 << 30), "truncated or malformed"],
    ["entity fields", set(56, 1 << 24), "truncated or malformed"],
    ["field def", saveglobal.build({ crc: CRC }), "DEF_SAVEGLOBAL"],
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
    const fields = { ...sv_qcvm };

    for (const [name, data, message] of badProgs()) {
      printed.length = 0;
      inClientVM(() => {
        assertEqual(PR_LoadClientProgs(data, "csprogs.dat"), false, name);
        assertEqual(qcvm.progs, null, `${name}: unloaded`);
        assertEqual(qcvm.edict_table.num_edicts, 0, `${name}: no edicts`);
      });
      assertEqual(printed.join("").includes(message), true, name);
    }
    inClientVM(() => {
      assertEqual(PR_LoadClientProgs(null, "csprogs.dat"), false, "missing");
      assertEqual(
        PR_LoadClientProgs(client.data, "csprogs.dat"),
        true,
        "a good one afterwards",
      );
    });

    assertEqual(errors.length, 0, "no Host_Error");
    for (const key of Object.keys(fields)) {
      assertEqual(sv_qcvm[key] === fields[key], true, key);
    }
  });
});

Deno.test("a bad server progs is a Host_Error and leaves the last one loaded", () => {
  withTwoVMs(({ errors }) => {
    const fields = { ...sv_qcvm };

    const crc = "progs.dat system vars have been modified, " +
      "progdefs.h is out of date";
    const malformed = "progs.dat is truncated or malformed";
    for (const [name, data, message] of badProgs()) {
      const expected = {
        version: "progs.dat has wrong version number (7 should be 6)",
        CRC: crc,
        "other CRC": crc,
        "no header": "progs.dat is not a progs file",
        truncated: malformed,
        "negative count": malformed,
        "string offset": malformed,
        "entity fields": malformed,
        "field def": "PR_LoadProgs: pr_fielddefs[i].type & DEF_SAVEGLOBAL",
        "few globals":
          "progs.dat has 91 globals, fewer than the 92 system globals",
        "few fields":
          "progs.dat has 104 entity fields, fewer than the 105 system fields",
      }[name];
      errors.length = 0;
      assertThrows(
        () => PR_LoadProgs(data),
        new RegExp(RegExp.escape(expected)),
        `${name} ${message}`,
      );
      assertEqual(errors.join(), expected, name);
      for (const key of Object.keys(fields)) {
        assertEqual(sv_qcvm[key] === fields[key], true, `${name}: ${key}`);
      }
    }
  });
});

Deno.test("the server finds its extension fields once, when a progs loads", () => {
  withTwoVMs(({ server }) => {
    const found = () =>
      `${pr_extfields.alpha}/${pr_extfields.scale}/` +
      `${pr_extfields.gravity}/${pr_extfields.items2}`;
    const p = new ProgsWriter();
    p.field("alpha", ev_float, 104);
    p.field("scale", ev_float, 105);
    p.field("gravity", ev_float, 106);
    p.field("items2", ev_float, 107);
    PR_LoadProgs(p.build({ crc: CRC, entityfields: ENTITYFIELDS }));
    assertEqual(found(), "104/105/106/107", "declared");

    const [, bad] = badProgs()[0];
    assertThrows(() => PR_LoadProgs(bad), /wrong version/);
    assertEqual(found(), "104/105/106/107", "kept after a bad load");

    PR_SwitchQCVM(cl_qcvm);
    try {
      PR_LoadClientProgs(server.data, "csprogs.dat");
    } finally {
      PR_SwitchQCVM(null);
    }
    assertEqual(found(), "104/105/106/107", "kept after a client load");

    PR_LoadProgs(server.data);
    assertEqual(found(), "-1/-1/-1/-1", "none declared");
  });
});

Deno.test("state read before it is set throws an error that names it", () => {
  const saved = {
    globals: qcvm.pr_global_struct,
    sv: server_context.sv,
    svs: server_context.svs,
  };
  try {
    qcvm.pr_global_struct = null;
    assertThrows(() => PR_GlobalStruct(), /no progs loaded/);
    server_context.sv = { edicts: null };
    assertThrows(() => PR_Edicts(), /no map loaded/);
    server_context.sv = null;
    server_context.svs = null;
    assertThrows(() => SV_Server(), /SV_Server: /);
    assertThrows(() => SV_ServerStatic(), /SV_ServerStatic: /);
  } finally {
    qcvm.pr_global_struct = saved.globals;
    server_context.sv = saved.sv;
    server_context.svs = saved.svs;
  }
});

Deno.test("loading a server progs frees the last one's zoned strings", () => {
  withTwoVMs(({ server }) => {
    const first = PR_ZoneString("zoned");
    PR_UnzoneString(first);
    PR_LoadProgs(server.data);
    const size = qcvm.pr_strings_size;
    assertEqual(PR_ZoneString("new"), size, "not a block of the old table");
  });
});
