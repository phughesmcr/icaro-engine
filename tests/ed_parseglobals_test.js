// ED_ParseGlobals returns the text after the globals block (Ironwail), so
// Host_Loadgame_f can go on to parse the edicts from there.

import * as common from "../src/core/common.js";
import { server_context } from "../src/core/server_context.ts";
import { ED_ParseGlobals } from "../src/core/pr_edict.js";
import "../src/core/progs.js";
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
