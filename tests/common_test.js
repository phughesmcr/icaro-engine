// common.ts: COM_Parse, Q_atof and Q_atoi, SZ_GetSpace overflow, and
// MSG_WriteCoord.
import { assertEqual, assertThrows } from "./support/assert.js";
import { parse_state } from "../src/core/parse_state.ts";
import { msg_state } from "../src/core/msg_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
await import("../src/core/pak.ts");
const cmd = await import("../src/core/console/cmd.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
await import("../src/core/server/sv_phys.ts");
const client = await import("../src/core/client/client.ts");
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
      /^Host_Error: SZ_GetSpace: overflow/,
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

Deno.test("ComParser tokenizes quotes, comments, colons, and empty input without mutating parse_state", () => {
  parse_state.com_token = "sentinel";
  const parser = new common.ComParser(
    'connect wts://host:4433/x : a:b /* skip\nthis */ c // rest\n"d e" {foo}\'bar\' "unclosed',
  );
  const tokens = [];
  while (parser.next()) {
    tokens.push(parser.token);
  }
  assertEqual(
    tokens.join("|"),
    "connect|wts://host:4433/x|:|a:b|c|d e|{|foo|}|'|bar|'|unclosed",
    "tokens",
  );
  assertEqual(parser.token, "", "token cleared at EOF");
  assertEqual(
    parse_state.com_token,
    "sentinel",
    "ambient parse_state untouched",
  );

  const empty = new common.ComParser("  // only comment\n/* block */  ");
  assertEqual(empty.next(), false, "empty/comments returns false");
  assertEqual(empty.token, "", "empty token");
});

Deno.test("COM_Parse with explicit state leaves ambient parse_state untouched", () => {
  parse_state.com_token = "untouched";
  const custom = { com_token: "" };
  let rest = common.COM_Parse("alpha beta", custom);
  assertEqual(custom.com_token, "alpha", "first token");
  rest = common.COM_Parse(rest, custom);
  assertEqual(custom.com_token, "beta", "second token");
  rest = common.COM_Parse(rest, custom);
  assertEqual(rest, null, "eof");
  assertEqual(custom.com_token, "", "eof clears custom token");
  assertEqual(
    parse_state.com_token,
    "untouched",
    "ambient parse_state preserved",
  );

  // Cmd_TokenizeString also leaves ambient parse_state untouched
  cmd.Cmd_TokenizeString("echo hello world");
  assertEqual(cmd.Cmd_Argc(), 3, "Cmd_Argc");
  assertEqual(cmd.Cmd_Argv(1), "hello", "Cmd_Argv(1)");
  assertEqual(
    parse_state.com_token,
    "untouched",
    "Cmd_TokenizeString leaves parse_state untouched",
  );
});

Deno.test("SZ_GetSpace rejects negative length and enforces backing byteLength cap", () => {
  const buf = new common.sizebuf_t();
  common.SZ_Alloc(buf, 256);
  const origError = console.error;
  console.error = () => {};
  try {
    assertThrows(
      () => common.SZ_GetSpace(buf, -1),
      /SZ_GetSpace: negative length -1/,
      "negative length throws Sys_Error",
    );

    const backingCap = {
      allowoverflow: true,
      overflowed: false,
      data: new Uint8Array(4),
      maxsize: 64,
      cursize: 0,
    };
    assertThrows(
      () => common.SZ_GetSpace(backingCap, 8),
      /SZ_GetSpace: 8 is > full buffer size/,
      "enforces backing byteLength",
    );
  } finally {
    console.error = origError;
  }
});

Deno.test("MSG_ReadCoord and MSG_ReadAngle handle all protocol modes, and MSG_WriteString handles null/undefined/empty", () => {
  const savedNet = msg_state.net_message;
  const savedCoord = msg_state.msg_coordmode;
  const savedAngle = msg_state.msg_anglemode;
  try {
    const sb = new common.sizebuf_t();
    common.SZ_Alloc(sb, 256);
    msg_state.net_message = sb;

    // Coords: 16, INT32_8, 24, FLOAT, INT32_16
    common.MSG_WriteCoord16(sb, 12.5);
    common.MSG_WriteCoord(sb, -100.25);
    common.MSG_WriteShort(sb, 7);
    common.MSG_WriteByte(sb, 51); // 7 + 51/255 = 7.2
    common.MSG_WriteFloat(sb, 3.5);
    common.MSG_WriteLong(sb, -32); // -32 / 16 = -2

    // Angles: 8, 16, FLOAT
    common.MSG_WriteAngle(sb, 90);
    common.MSG_WriteAngle16(sb, 45);
    common.MSG_WriteFloat(sb, 123.5);

    // Strings: null, undefined, "", "hi"
    common.MSG_WriteString(sb, null);
    common.MSG_WriteString(sb, undefined);
    common.MSG_WriteString(sb, "");
    common.MSG_WriteString(sb, "hi");

    common.MSG_BeginReading();
    msg_state.msg_coordmode = common.MSG_COORD_16;
    assertEqual(common.MSG_ReadCoord(), 12.5, "MSG_COORD_16");
    msg_state.msg_coordmode = common.MSG_COORD_INT32_8;
    assertEqual(common.MSG_ReadCoord(), -100.25, "MSG_COORD_INT32_8");
    msg_state.msg_coordmode = common.MSG_COORD_24;
    assertEqual(
      Math.abs(common.MSG_ReadCoord() - 7.2) < 1e-6,
      true,
      "MSG_COORD_24",
    );
    msg_state.msg_coordmode = common.MSG_COORD_FLOAT;
    assertEqual(common.MSG_ReadCoord(), 3.5, "MSG_COORD_FLOAT");
    msg_state.msg_coordmode = common.MSG_COORD_INT32_16;
    assertEqual(common.MSG_ReadCoord(), -2, "MSG_COORD_INT32_16");

    msg_state.msg_anglemode = common.MSG_ANGLE_8;
    assertEqual(common.MSG_ReadAngle(), 90, "MSG_ANGLE_8");
    msg_state.msg_anglemode = common.MSG_ANGLE_16;
    assertEqual(common.MSG_ReadAngle(), 45, "MSG_ANGLE_16");
    msg_state.msg_anglemode = common.MSG_ANGLE_FLOAT;
    assertEqual(common.MSG_ReadAngle(), 123.5, "MSG_ANGLE_FLOAT");

    assertEqual(common.MSG_ReadString(), "", "null string");
    assertEqual(common.MSG_ReadString(), "", "undefined string");
    assertEqual(common.MSG_ReadString(), "", "empty string");
    assertEqual(common.MSG_ReadString(), "hi", "non-empty string");
    assertEqual(msg_state.msg_badread, false, "no badread");
  } finally {
    msg_state.net_message = savedNet;
    msg_state.msg_coordmode = savedCoord;
    msg_state.msg_anglemode = savedAngle;
  }
});
