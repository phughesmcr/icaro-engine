// pr_edict.ts: edicts, their lookup and indices, and ED_ParseGlobals.
import { assertEqual } from "./assert.js";
import {
  ED_Alloc,
  ED_FindField,
  ED_FindFunction,
  ED_FindGlobal,
  ED_ParseEdict,
  ED_ParseEpair,
  ED_ParseGlobals,
  GetEdictFieldValue,
  PR_AllocEdicts,
  PR_GlobalString,
  PR_GlobalStringNoContents,
  PR_LoadProgs,
} from "../src/core/pr_edict.ts";
import { PR_SetStringsData } from "../src/core/progs.ts";
import * as pr from "../src/core/progs.ts";
import { server_context } from "../src/core/server_context.ts";
import {
  ddef_t,
  dfunction_t,
  dprograms_t,
  ev_field,
  ev_float,
  ev_function,
  ev_vector,
} from "../src/core/pr_comp.ts";
import { qcvm } from "../src/core/progs_state.ts";
import * as common from "../src/core/common.ts";

Deno.test("ED_Alloc never reuses reserved client edicts", () => {
  const oldSV = server_context.sv;
  const oldSVS = server_context.svs;
  const server = {
    max_edicts: 10,
    num_edicts: 6,
    time: 10,
    edicts: PR_AllocEdicts(10, 105),
  };
  const serverStatic = { maxclients: 4 };

  server.edicts[2].free = true;
  server.edicts[2].freetime = 0;
  server.edicts[5].free = true;
  server.edicts[5].freetime = 0;

  try {
    server_context.sv = server;
    server_context.svs = serverStatic;

    const allocated = ED_Alloc();
    if (allocated.index !== 5) {
      throw new Error(`expected edict 5, got ${allocated.index}`);
    }
    if (server.edicts[2].free !== true) {
      throw new Error("reserved client edict 2 was reused");
    }
    if (server.edicts[5].free !== false) {
      throw new Error("allocated edict 5 was not activated");
    }
    if (server.num_edicts !== 6) {
      throw new Error(`expected 6 edicts, got ${server.num_edicts}`);
    }
  } finally {
    server_context.sv = oldSV;
    server_context.svs = oldSVS;
  }
});

// String table: "\0alpha\0beta\0alpha\0"
const strings = new TextEncoder().encode("\0alpha\0beta\0alpha\0");

const ALPHA = 1, BETA = 7, ALPHA2 = 12;

function def(s_name, ofs) {
  const d = new ddef_t();
  d.s_name = s_name;
  d.ofs = ofs;
  return d;
}

function func(s_name) {
  const f = new dfunction_t();
  f.s_name = s_name;
  return f;
}

Deno.test("ED_Find* give the first def of a name and follow a reloaded progs", () => {
  const old = {
    progs: qcvm.progs,
    fields: qcvm.pr_fielddefs,
    globals: qcvm.pr_globaldefs,
    functions: qcvm.pr_functions,
    strings: qcvm.pr_strings_data,
  };

  try {
    const header = new dprograms_t();
    header.numfielddefs = 3;
    header.numglobaldefs = 3;
    header.numfunctions = 3;
    qcvm.progs = header;
    pr.PR_SetStringsData(strings);
    qcvm.pr_fielddefs = [def(BETA, 10), def(ALPHA, 20), def(ALPHA2, 30)];
    qcvm.pr_globaldefs = [def(BETA, 10), def(ALPHA, 20), def(ALPHA2, 30)];
    const functions = [func(BETA), func(ALPHA), func(ALPHA2)];
    qcvm.pr_functions = functions;

    if (ED_FindField("alpha").ofs !== 20) {
      throw new Error("field: first duplicate must win");
    }
    if (ED_FindField("beta").ofs !== 10) throw new Error("field beta");
    if (ED_FindField("gamma") !== null) {
      throw new Error("field: a missing name gives null");
    }
    if (ED_FindGlobal("alpha").ofs !== 20) {
      throw new Error("global: first duplicate must win");
    }
    if (ED_FindGlobal("gamma") !== null) {
      throw new Error("global: a missing name gives null");
    }
    if (ED_FindFunction("alpha") !== functions[1]) {
      throw new Error("function: first duplicate must win");
    }
    if (ED_FindFunction("gamma") !== null) {
      throw new Error("function: a missing name gives null");
    }

    // a new progs replaces the tables
    header.numfielddefs = 1;
    qcvm.pr_fielddefs = [def(ALPHA, 99)];
    if (ED_FindField("alpha").ofs !== 99) {
      throw new Error("field index went stale after a reload");
    }
    if (ED_FindField("beta") !== null) {
      throw new Error("stale field index still finds beta");
    }
  } finally {
    qcvm.progs = old.progs;
    pr.PR_SetStringsData(old.strings);
    qcvm.pr_fielddefs = old.fields;
    qcvm.pr_globaldefs = old.globals;
    qcvm.pr_functions = old.functions;
  }
});

// Assertions on pr_edict.c's null results and the locals around them: names
// the lookups and parsers find or miss, the "angle" key hack, when ED_Alloc
// reuses a freed edict, and a missing progs.dat.
// string table offsets
const STRINGS = "\0angles\0origin\0g\0fn\0";

const S_ANGLES = 1;

const S_ORIGIN = 8;

const S_G = 15;

const S_FN = 17;

// Runs fn on a progs with two vector fields, one float global and one
// function, then restores the VM. fn gets what was printed.
function withVM(fn) {
  const saved = {
    progs: qcvm.progs,
    pr_fielddefs: qcvm.pr_fielddefs,
    pr_functions: qcvm.pr_functions,
    pr_globaldefs: qcvm.pr_globaldefs,
    pr_globals: qcvm.pr_globals,
    pr_globals_int: qcvm.pr_globals_int,
    pr_strings_data: qcvm.pr_strings_data,
    sv: server_context.sv,
  };
  const printed = [];
  common.Con_SetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  try {
    PR_SetStringsData(new TextEncoder().encode(STRINGS));
    qcvm.progs = { numfielddefs: 3, numglobaldefs: 1, numfunctions: 2 };
    qcvm.pr_fielddefs = [
      { type: 0, ofs: 0, s_name: 0 },
      { type: ev_vector, ofs: 1, s_name: S_ANGLES },
      { type: ev_vector, ofs: 4, s_name: S_ORIGIN },
    ];
    qcvm.pr_globaldefs = [{ type: ev_float, ofs: 28, s_name: S_G }];
    qcvm.pr_functions = [{ s_name: 0 }, { s_name: S_FN }];
    qcvm.pr_globals = { getFloat: () => 2 };
    fn(printed);
  } finally {
    PR_SetStringsData(saved.pr_strings_data);
    qcvm.progs = saved.progs;
    qcvm.pr_fielddefs = saved.pr_fielddefs;
    qcvm.pr_functions = saved.pr_functions;
    qcvm.pr_globaldefs = saved.pr_globaldefs;
    qcvm.pr_globals = saved.pr_globals;
    qcvm.pr_globals_int = saved.pr_globals_int;
    server_context.sv = saved.sv;
    common.Con_SetPrintFunctions(null, null);
  }
}

Deno.test("GetEdictFieldValue returns null for a missing field, cached or not", () => {
  withVM(() => {
    const ed = PR_AllocEdicts(1, 8)[0];
    for (const pass of ["looked up", "cached"]) {
      assertEqual(GetEdictFieldValue(ed, "nope_field"), null, pass);
      assertEqual(GetEdictFieldValue(ed, "origin").ofs, 4, pass);
    }
  });
});

Deno.test("PR_GlobalString and PR_GlobalStringNoContents mark an unknown offset", () => {
  withVM(() => {
    assertEqual(PR_GlobalString(5), "5(???)".padEnd(20) + " ", "unknown");
    assertEqual(
      PR_GlobalStringNoContents(5),
      "5(???)".padEnd(20) + " ",
      "unknown, no contents",
    );
    assertEqual(
      PR_GlobalString(28),
      "28(g)  2.0".padEnd(20) + " ",
      "known",
    );
    assertEqual(
      PR_GlobalStringNoContents(28),
      "28(g)".padEnd(20) + " ",
      "known, no contents",
    );
  });
});

Deno.test("ED_ParseEpair finds field and function names or returns false", () => {
  withVM((printed) => {
    const ed = PR_AllocEdicts(1, 8)[0];
    assertEqual(
      ED_ParseEpair(ed._fieldAccessor, { type: ev_field, ofs: 0 }, "nope"),
      false,
      "field",
    );
    assertEqual(
      ED_ParseEpair(ed._fieldAccessor, { type: ev_function, ofs: 0 }, "nope"),
      false,
      "function",
    );
    assertEqual(
      ED_ParseEpair(ed._fieldAccessor, { type: ev_function, ofs: 0 }, "fn"),
      true,
      "known function",
    );
    assertEqual(ed._fieldAccessor.getInt32(0), 1, "function number");
    // a field value is the global that holds the field's offset
    qcvm.pr_globals_int = new Int32Array([0, 0, 0, 0, 123]);
    assertEqual(
      ED_ParseEpair(ed._fieldAccessor, { type: ev_field, ofs: 1 }, "origin"),
      true,
      "known field",
    );
    assertEqual(ed._fieldAccessor.getInt32(1), 123, "field value");
    assertEqual(
      printed.join("|"),
      "Can't find field %s\n nope|Can't find function %s\n nope",
      "messages",
    );
  });
});

Deno.test("ED_ParseGlobals raises a Host_Error when a known global fails to parse", () => {
  withVM(() => {
    qcvm.pr_globaldefs = [{ type: ev_function, ofs: 0, s_name: S_G }];
    const errors = [];
    const oldHostError = server_context.Host_Error;
    server_context.Host_Error = (message) => {
      errors.push(message);
      throw new Error("host error");
    };
    try {
      try {
        ED_ParseGlobals('"g" "nope" }');
      } catch (e) {
        if (e.message !== "host error") throw e;
      }
      assertEqual(errors.join("|"), "ED_ParseGlobals: parse error", "error");
    } finally {
      server_context.Host_Error = oldHostError;
    }
  });
});

Deno.test('ED_ParseEdict turns "angle" into a yaw and leaves the next key alone', () => {
  withVM(() => {
    const edicts = PR_AllocEdicts(2, 8);
    server_context.sv = { edicts };
    const ent = edicts[1];
    ED_ParseEdict('"angle" "90" "origin" "1 2 3" }', ent);
    const f = (ofs) => ent._fieldAccessor.getFloat(ofs);
    assertEqual([f(1), f(2), f(3)].join(" "), "0 90 0", "angles");
    assertEqual([f(4), f(5), f(6)].join(" "), "1 2 3", "origin");
    assertEqual(ent.free, false, "in use");

    ED_ParseEdict("}", ent);
    assertEqual(ent.free, true, "an empty dictionary frees the edict");
  });
});

Deno.test("ED_Alloc reuses a freed edict only after half a second", () => {
  withVM(() => {
    const edicts = PR_AllocEdicts(8, 8);
    const fake = { edicts, num_edicts: 4, max_edicts: 8, time: 10 };
    server_context.sv = fake;
    const oldSvs = server_context.svs;
    server_context.svs = { maxclients: 1 };
    try {
      edicts[2].free = true;
      edicts[2].freetime = 9.8; // too recent
      edicts[3].free = true;
      edicts[3].freetime = 9;
      assertEqual(ED_Alloc(), edicts[3], "reused");
      assertEqual(edicts[3].free, false, "cleared");
      assertEqual(fake.num_edicts, 4, "no growth");
      assertEqual(ED_Alloc(), edicts[4], "appended");
      assertEqual(fake.num_edicts, 5, "grown");
    } finally {
      server_context.svs = oldSvs;
    }
  });
});

Deno.test("PR_LoadProgs raises a Sys_Error when progs.dat is missing", () => {
  const consoleError = console.error;
  console.error = () => {};
  try {
    let message = null;
    try {
      PR_LoadProgs(null);
    } catch (e) {
      message = e.message;
    }
    assertEqual(message, "PR_LoadProgs: couldn't load progs.dat", "error");
  } finally {
    console.error = consoleError;
  }
});

// ED_ParseGlobals returns the text after the globals block (Ironwail), so
// Host_Loadgame_f can go on to parse the edicts from there.
Deno.test("ED_ParseGlobals returns the text after the closing brace", () => {
  const printed = [];
  const oldProgs = qcvm.progs;
  common.Con_SetPrintFunctions(
    (fmt, ...args) => printed.push(fmt.replace("%s", String(args[0]))),
    () => {},
  );
  try {
    // no global defs: every key is reported and skipped
    qcvm.progs = { numglobaldefs: 0 };
    const rest = ED_ParseGlobals('"a" "1"\n"b" "x } y"\n}\n{ "c" "d" }');
    assertEqual(rest.trim(), '{ "c" "d" }', "rest");
    assertEqual(
      printed.join(""),
      "'a' is not a global\n'b' is not a global\n",
      "unknown keys",
    );
  } finally {
    qcvm.progs = oldProgs;
    common.Con_SetPrintFunctions(null, null);
  }
});

Deno.test("ED_ParseGlobals raises a Host_Error on EOF or a } in the value position", () => {
  const oldProgs = qcvm.progs;
  const errors = [];
  const oldHostError = server_context.Host_Error;
  server_context.Host_Error = (message) => {
    errors.push(message);
    throw new Error("host error");
  };
  common.Con_SetPrintFunctions(() => {}, () => {});
  try {
    qcvm.progs = { numglobaldefs: 0 };
    for (const text of ['"a" "1"\n', '"a"\n', '"a" }\n']) {
      let threw = false;
      try {
        ED_ParseGlobals(text);
      } catch (_e) {
        threw = true;
      }

      assertEqual(threw, true, `threw for ${JSON.stringify(text)}`);
    }

    assertEqual(
      errors.join("|"),
      "ED_ParseEntity: EOF without closing brace|ED_ParseEntity: EOF without closing brace|ED_ParseEntity: closing brace without data",
      "errors",
    );
  } finally {
    server_context.Host_Error = oldHostError;
    qcvm.progs = oldProgs;
    common.Con_SetPrintFunctions(null, null);
  }
});
