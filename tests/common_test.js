// common.ts: COM_Parse, Q_atof and Q_atoi, SZ_GetSpace overflow, and
// MSG_WriteCoord.
import { assertEqual } from "./assert.js";
import { parse_state } from "../src/core/parse_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
await import("../src/core/pak.ts");
const cmd = await import("../src/core/cmd.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
await import("../src/core/server/sv_phys.ts");
const client = await import("../src/core/client/client.ts");
const demo = await import("../src/core/client/cl_demo.ts");
const { TC_InitClMain } = await import("./client_bind.js");
await TC_InitClMain();
const { TC_BindClientHost } = await import("./client_host_bind.js");
const cl_main = await import("../src/core/client/cl_main.ts");
TC_BindClientHost({
  CL_Disconnect: cl_main.CL_Disconnect,
  CL_EstablishConnection: cl_main.CL_EstablishConnection,
  CL_NextDemo: cl_main.CL_NextDemo,
  CL_StopPlayback: demo.CL_StopPlayback,
});
const consolejs = await import("../src/core/console.ts");

function assertThrows(fn, prefix, message) {
  try {
    fn();
  } catch (e) {
    if (String(e.message).startsWith(prefix) !== true) {
      throw new Error(
        `${message}: expected an error starting ${
          JSON.stringify(prefix)
        }, got ${JSON.stringify(e.message)}`,
      );
    }
    return;
  }

  throw new Error(`${message}: nothing thrown`);
}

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

Deno.test("COM_Parse: a colon splits only at the start of a token, and /* */ is a comment (QuakeSpasm)", () => {
  const tokens = [];
  let data =
    'connect wts://host:4433/x : a:b /* skip\nthis */ c // rest\n"d e"';
  while (true) {
    data = common.COM_Parse(data);
    if (data === null) break;
    tokens.push(parse_state.com_token);
  }

  assertEqual(
    tokens.join("|"),
    "connect|wts://host:4433/x|:|a:b|c|d e",
    "tokens",
  );

  cmd.Cmd_TokenizeString("connect wts://host:4433/room");
  assertEqual(cmd.Cmd_Argc(), 2, "argc");
  assertEqual(
    cmd.Cmd_Argv(1),
    "wts://host:4433/room",
    "unquoted URL is one argument",
  );
});

Deno.test("Q_atof and Q_atoi skip leading whitespace (QuakeSpasm/Ironwail)", () => {
  assertEqual(common.Q_atof(" \t1.5"), 1.5, "Q_atof");
  assertEqual(common.Q_atof("  -2"), -2, "Q_atof sign");
  assertEqual(common.Q_atoi(" 0x10"), 16, "Q_atoi");
});

Deno.test("SZ_GetSpace overflow without allowoverflow is a Host_Error and Host_Error clears cl.intermission (Ironwail)", () => {
  const buf = new common.sizebuf_t();
  common.SZ_Alloc(buf, 256);
  buf.cursize = 255;
  client.cl.intermission = 1;
  output(() =>
    assertThrows(
      () => common.SZ_GetSpace(buf, 2),
      "Host_Error: SZ_GetSpace: overflow",
      "Host_Error",
    )
  );
  assertEqual(client.cl.intermission, 0, "cl.intermission");

  // with allowoverflow the message ends in a newline
  buf.allowoverflow = true;
  buf.cursize = 255;
  assertEqual(
    output(() => common.SZ_GetSpace(buf, 2)),
    "SZ_GetSpace: overflow\n",
    "message",
  );
  assertEqual(buf.overflowed, true, "overflowed");
});

// MSG_WriteCoord rounds to the nearest 1/8 unit (Ironwail's
// MSG_WriteCoord16 Q_rint) instead of truncating toward zero.
function writeCoord(f) {
  const sb = new common.sizebuf_t();
  common.SZ_Alloc(sb, 256);
  common.MSG_WriteCoord16(sb, f); // the NetQuake short form
  const v = sb.data[0] | (sb.data[1] << 8);
  return (v > 32767 ? v - 65536 : v) / 8;
}

Deno.test("MSG_WriteCoord rounds to the nearest 1/8 (Q_rint)", () => {
  const cases = [
    [10.1, 10.125], // id's C sends 10
    [-10.1, -10.125], // id's C sends -10
    [10.05, 10],
    [0.0624, 0],
    [0.0626, 0.125],
    [-0.0626, -0.125],
    [4095.9, 4095.875],
    [-4096, -4096],
  ];

  for (const [input, expected] of cases) {
    const got = writeCoord(input);
    if (got !== expected) {
      throw new Error(
        `MSG_WriteCoord( ${input} ): expected ${expected}, got ${got}`,
      );
    }
  }
});
