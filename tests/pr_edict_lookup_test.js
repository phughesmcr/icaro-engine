// Assertions on pr_edict.c's null results and the locals around them: names
// the lookups and parsers find or miss, the "angle" key hack, when ED_Alloc
// reuses a freed edict, and a missing progs.dat.

import * as common from "../src/core/common.ts";
import { server_context } from "../src/core/server_context.ts";
import {
  ev_field,
  ev_float,
  ev_function,
  ev_vector,
} from "../src/core/pr_comp.js";
import {
  ED_Alloc,
  ED_ParseEdict,
  ED_ParseEpair,
  ED_ParseGlobals,
  GetEdictFieldValue,
  PR_AllocEdicts,
  PR_GlobalString,
  PR_GlobalStringNoContents,
  PR_LoadProgs,
} from "../src/core/pr_edict.js";
import { PR_SetStringsData } from "../src/core/progs.js";
import { qcvm } from "../src/core/progs_state.ts";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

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
