// cmd.ts: the command buffer (Cbuf_InsertText, Cbuf_Execute and its size).
import { assertEqual } from "./support/assert.js";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
await import("../src/core/pak.ts");
const cmd = await import("../src/core/console/cmd.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
await import("../src/core/server/sv_phys.ts");
const demo = await import("../src/core/client/cl_demo.ts");
const { TC_InitClMain } = await import("./support/client_bind.js");
await TC_InitClMain();
const { TC_BindClientHost } = await import("./support/client_host_bind.js");
const cl_main = await import("../src/core/client/cl_main.ts");
TC_BindClientHost({
  CL_Disconnect: cl_main.CL_Disconnect,
  CL_EstablishConnection: cl_main.CL_EstablishConnection,
  CL_NextDemo: cl_main.CL_NextDemo,
  CL_StopPlayback: demo.CL_StopPlayback,
});
const consolejs = await import("../src/core/console/console.ts");

const printed = [];

common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args),
    ),
  () => {},
);

function output(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

zone.Memory_Init();

cmd.Cbuf_Init();

cmd.Cmd_Init();

host_cmd.Host_InitCommands(quakeGame);

// a command that records its arguments
const ran = [];

cmd.Cmd_AddCommand(
  "zz_record",
  () => ran.push(cmd.Cmd_Args() === null ? "" : cmd.Cmd_Args()),
);

function execute(text) {
  ran.length = 0;
  cmd.Cbuf_AddText(text);
  cmd.Cbuf_Execute();
  return ran.slice();
}

Deno.test("Cbuf_InsertText adds a newline, so a file without one ends its last command (QuakeSpasm)", () => {
  ran.length = 0;
  cmd.Cbuf_AddText("zz_record b\n");
  cmd.Cbuf_InsertText("zz_record a");
  cmd.Cbuf_Execute();
  assertEqual(ran.join("|"), "a|b", "two commands");
});

Deno.test("Cbuf_Execute: a ; after a // comment does not split (Ironwail)", () => {
  assertEqual(
    execute("zz_record a // note; zz_record b\n").join("|"),
    "a // note; zz_record b",
    "commented ;",
  );
  assertEqual(
    execute("zz_record a; zz_record b\n").join("|"),
    "a|b",
    "plain ;",
  );
  assertEqual(
    execute('zz_record "x//y"; zz_record b\n').join("|"),
    '"x//y"|b',
    "// inside quotes",
  );
  assertEqual(
    execute("zz_record wts://h:1/x;zz_record b\n").join("|"),
    "wts://h:1/x|b",
    "// inside a word",
  );
});

Deno.test("the command buffer holds 1<<18 bytes (QuakeSpasm/Ironwail)", () => {
  const long = "zz_record " + "a".repeat(100000) + "\n";
  const out = output(() => execute(long));
  assertEqual(out.includes("overflow"), false, "no overflow");
  assertEqual(ran.length, 1, "ran");
  assertEqual(ran[0].length, 100000, "whole argument");
});

Deno.test("Cmd_FindCommand picks the newest registration ignoring case, and Cmd_RemoveCommand restores the older twin", () => {
  const hits = [];
  cmd.Cmd_AddCommand("zz_CaseCmd", () => hits.push("older"));
  cmd.Cmd_AddCommand("zz_casecmd", () => hits.push("newer"));
  try {
    assertEqual(
      cmd.Cmd_FindCommand("ZZ_CASECMD")?.name,
      "zz_casecmd",
      "newest wins",
    );
    cmd.Cmd_ExecuteString("ZZ_CASECMD", cmd.src_command);
    assertEqual(hits.join(","), "newer", "runs newest");

    cmd.Cmd_RemoveCommand("zz_casecmd");
    assertEqual(
      cmd.Cmd_FindCommand("ZZ_CASECMD")?.name,
      "zz_CaseCmd",
      "older twin restored",
    );
    cmd.Cmd_ExecuteString("zz_casecmd", cmd.src_command);
    assertEqual(hits.join(","), "newer,older", "runs restored twin");

    cmd.Cmd_RemoveCommand("zz_CaseCmd");
    assertEqual(cmd.Cmd_FindCommand("zz_casecmd"), null, "removed completely");
  } finally {
    cmd.Cmd_RemoveCommand("zz_casecmd");
    cmd.Cmd_RemoveCommand("zz_CaseCmd");
  }
});
