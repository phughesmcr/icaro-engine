// common.ts: COM_Parse, Q_atof and Q_atoi, SZ_GetSpace overflow, and
// MSG_WriteCoord.
import { assertEqual, assertThrows } from "./support/assert.js";
import { FZ_BoundReads } from "./support/fuzz.js";
import { net_message } from "../src/platform/net_framing.ts";
import {
  createParseState,
  parse_state,
} from "../src/core/common/parse_state.ts";
import {
  createMsgState,
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  msg_state,
} from "../src/core/common/msg_state.ts";
import {
  com_args_state,
  createComArgsState,
} from "../src/core/common/com_args_state.ts";
import { scanComToken } from "../src/core/common/parse.ts";
import { COM_SkipPath } from "../src/core/common/path.ts";
import {
  COM_AdvanceLineWrapped,
  COM_WordWrap,
} from "../src/core/common/wordwrap.ts";
import { SizeBuf } from "../src/core/common/sizebuf.ts";
import { MsgReader, MsgWriter } from "../src/core/common/msg_io.ts";
import { CommandArgs } from "../src/core/common/com_args_host.ts";
import {
  CRC_Block,
  CRC_Init,
  CRC_ProcessByte,
  CRC_Value,
} from "../src/core/crc.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common/common.ts");
const { defaultMsgReader } = await import("../src/core/common/msg.ts");
const { defaultComArgs } = await import("../src/core/common/com_args.ts");
await import("../src/core/pak/pak.ts");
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
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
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

    // Plain JS SizeBufLike omitting allowoverflow must throw on overflow (origin/dev parity)
    const plainNoAllow = {
      overflowed: false,
      data: new Uint8Array(4),
      maxsize: 4,
      cursize: 3,
    };
    output(() =>
      assertThrows(
        () => common.SZ_GetSpace(plainNoAllow, 2),
        /^Host_Error: SZ_GetSpace: overflow/,
        "plain object omitting allowoverflow throws on SZ_GetSpace overflow",
      )
    );
    plainNoAllow.cursize = 3;
    output(() =>
      assertThrows(
        () => common.MSG_WriteShort(plainNoAllow, 0x1234),
        /^Host_Error: SZ_GetSpace: overflow/,
        "plain object omitting allowoverflow throws on MSG_WriteShort overflow",
      )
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
    msg_state.msg_coordmode = MSG_COORD_16;
    assertEqual(common.MSG_ReadCoord(), 12.5, "MSG_COORD_16");
    msg_state.msg_coordmode = MSG_COORD_INT32_8;
    assertEqual(common.MSG_ReadCoord(), -100.25, "MSG_COORD_INT32_8");
    msg_state.msg_coordmode = MSG_COORD_24;
    assertEqual(
      Math.abs(common.MSG_ReadCoord() - 7.2) < 1e-6,
      true,
      "MSG_COORD_24",
    );
    msg_state.msg_coordmode = MSG_COORD_FLOAT;
    assertEqual(common.MSG_ReadCoord(), 3.5, "MSG_COORD_FLOAT");
    msg_state.msg_coordmode = MSG_COORD_INT32_16;
    assertEqual(common.MSG_ReadCoord(), -2, "MSG_COORD_INT32_16");

    msg_state.msg_anglemode = MSG_ANGLE_8;
    assertEqual(common.MSG_ReadAngle(), 90, "MSG_ANGLE_8");
    msg_state.msg_anglemode = MSG_ANGLE_16;
    assertEqual(common.MSG_ReadAngle(), 45, "MSG_ANGLE_16");
    msg_state.msg_anglemode = MSG_ANGLE_FLOAT;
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

Deno.test("MSG_WriteString and MSG_ReadString preserve high-bit bytes, 0xFF termination, EOF, and 2047-byte cap", () => {
  const savedNet = msg_state.net_message;
  try {
    // ASCII + empty round-trip
    const sb = new common.sizebuf_t();
    common.SZ_Alloc(sb, 4096);
    msg_state.net_message = sb;

    common.MSG_WriteString(sb, "");
    common.MSG_WriteString(sb, "hello quake");
    common.MSG_BeginReading();
    assertEqual(common.MSG_ReadString(), "", "empty");
    assertEqual(common.MSG_ReadString(), "hello quake", "ascii");
    assertEqual(msg_state.msg_badread, false, "no badread");

    // High-bit bytes 0x80..0xFE sign-extend to -128..-2 -> ToUint16 0xFF80..0xFFFE
    common.SZ_Clear(sb);
    common.MSG_WriteByte(sb, 0x41); // 'A'
    common.MSG_WriteByte(sb, 0x80);
    common.MSG_WriteByte(sb, 0xFE);
    common.MSG_WriteByte(sb, 0x00);
    common.MSG_BeginReading();
    const highBit = common.MSG_ReadString();
    assertEqual(highBit.length, 3, "high-bit length");
    assertEqual(highBit.charCodeAt(0), 0x41, "ascii char");
    assertEqual(highBit.charCodeAt(1), 0xFF80, "0x80 -> 0xFF80");
    assertEqual(highBit.charCodeAt(2), 0xFFFE, "0xFE -> 0xFFFE");
    assertEqual(msg_state.msg_badread, false, "no badread on NUL");

    // 0xFF terminates without setting msg_badread (WinQuake signed char -1)
    common.SZ_Clear(sb);
    common.MSG_WriteByte(sb, 0x61); // 'a'
    common.MSG_WriteByte(sb, 0x62); // 'b'
    common.MSG_WriteByte(sb, 0xFF);
    common.MSG_WriteByte(sb, 0x63); // 'c'
    common.MSG_BeginReading();
    assertEqual(common.MSG_ReadString(), "ab", "0xFF stops string");
    assertEqual(msg_state.msg_badread, false, "0xFF does not set badread");
    assertEqual(msg_state.msg_readcount, 3, "0xFF consumed");
    assertEqual(common.MSG_ReadByte(), 0x63, "next byte intact");

    // EOF terminates and sets msg_badread
    common.SZ_Clear(sb);
    common.MSG_WriteByte(sb, 0x78); // 'x'
    common.MSG_WriteByte(sb, 0x79); // 'y'
    common.MSG_BeginReading();
    assertEqual(common.MSG_ReadString(), "xy", "EOF returns prefix");
    assertEqual(msg_state.msg_badread, true, "EOF sets badread");

    // 2047-byte cap (also exercises multi-chunk decoding > 512)
    common.SZ_Clear(sb);
    for (let i = 0; i < 2050; i++) {
      common.MSG_WriteByte(sb, 0x41 + (i % 26));
    }
    common.MSG_WriteByte(sb, 0);
    common.MSG_BeginReading();
    const capped = common.MSG_ReadString();
    assertEqual(capped.length, 2047, "capped at 2047");
    assertEqual(capped.charCodeAt(0), 0x41, "first char");
    assertEqual(capped.charCodeAt(2046), 0x41 + (2046 % 26), "last char");
    assertEqual(msg_state.msg_readcount, 2047, "stopped at 2047");
    assertEqual(msg_state.msg_badread, false, "cap does not set badread");

    // Float write/read round-trip using Uint8Array view scratch buffers
    common.SZ_Clear(sb);
    common.MSG_WriteFloat(sb, 0);
    common.MSG_WriteFloat(sb, -42.5);
    common.MSG_WriteFloat(sb, 1234.25);
    common.MSG_BeginReading();
    assertEqual(common.MSG_ReadFloat(), 0, "float 0");
    assertEqual(common.MSG_ReadFloat(), -42.5, "float -42.5");
    assertEqual(common.MSG_ReadFloat(), 1234.25, "float 1234.25");
    assertEqual(common.MSG_ReadFloat(), -1, "float EOF");
    assertEqual(msg_state.msg_badread, true, "float EOF sets badread");
  } finally {
    msg_state.net_message = savedNet;
  }
});

Deno.test("Q_atoi and Q_atof handle negative, hex, char literals, whitespace, and invalid input", () => {
  assertEqual(common.Q_atoi(""), 0, "atoi empty");
  assertEqual(common.Q_atoi("   \t\n"), 0, "atoi whitespace only");
  assertEqual(common.Q_atoi("abc"), 0, "atoi non-numeric");
  assertEqual(common.Q_atoi("-"), 0, "atoi bare minus");
  assertEqual(common.Q_atoi("42"), 42, "atoi decimal");
  assertEqual(common.Q_atoi(" \t-123xyz"), -123, "atoi negative trailing junk");
  assertEqual(common.Q_atoi("0x1aF"), 0x1af, "atoi lowercase 0x");
  assertEqual(common.Q_atoi("-0X10"), -16, "atoi negative 0X");
  assertEqual(common.Q_atoi("0x"), 0, "atoi bare 0x");
  assertEqual(common.Q_atoi("0x1g"), 1, "atoi hex stops on invalid char");
  assertEqual(common.Q_atoi("'A'"), 65, "atoi char literal");
  assertEqual(common.Q_atoi("-'a'"), -97, "atoi negative char literal");
  assertEqual(Number.isNaN(common.Q_atoi("'")), true, "atoi lone quote");

  assertEqual(common.Q_atof(""), 0, "atof empty");
  assertEqual(common.Q_atof("   "), 0, "atof whitespace only");
  assertEqual(common.Q_atof("xyz"), 0, "atof non-numeric");
  assertEqual(common.Q_atof("0.25"), 0.25, "atof decimal");
  assertEqual(common.Q_atof("  -3.5abc"), -3.5, "atof negative trailing junk");
  assertEqual(common.Q_atof(".5"), 0.5, "atof leading dot");
  assertEqual(common.Q_atof("12."), 12, "atof trailing dot");
  assertEqual(common.Q_atof("0x20"), 32, "atof hex");
  assertEqual(common.Q_atof("-0X1F"), -31, "atof negative 0X");
  assertEqual(common.Q_atof("'Z'"), 90, "atof char literal");
  assertEqual(common.Q_atof("-'0'"), -48, "atof negative char literal");
});

Deno.test("SZ_Write handles Uint8Array full and partial, number arrays, strings, and overflow", () => {
  const buf = new common.sizebuf_t();
  common.SZ_Alloc(buf, 256);

  const full = new Uint8Array([10, 20, 30, 40]);
  common.SZ_Write(buf, full, full.byteLength);
  assertEqual(buf.cursize, 4, "full Uint8Array cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 4)).join(","),
    "10,20,30,40",
    "full bytes",
  );

  const partial = new Uint8Array([50, 60, 70, 80]);
  common.SZ_Write(buf, partial, 2);
  assertEqual(buf.cursize, 6, "partial Uint8Array cursize");
  assertEqual(
    Array.from(buf.data.subarray(4, 6)).join(","),
    "50,60",
    "partial bytes",
  );

  common.SZ_Write(buf, [90, 100], 2);
  assertEqual(buf.cursize, 8, "number[] cursize");
  assertEqual(
    Array.from(buf.data.subarray(6, 8)).join(","),
    "90,100",
    "number[] bytes",
  );

  common.SZ_Write(buf, "AB", 2);
  assertEqual(buf.cursize, 10, "string cursize");
  assertEqual(
    Array.from(buf.data.subarray(8, 10)).join(","),
    "65,66",
    "string bytes",
  );

  // Overflow with allowoverflow clears and writes the new payload
  const small = {
    allowoverflow: true,
    overflowed: false,
    data: new Uint8Array(4),
    maxsize: 4,
    cursize: 3,
  };
  output(() => common.SZ_Write(small, new Uint8Array([1, 2]), 2));
  assertEqual(small.overflowed, true, "overflowed");
  assertEqual(small.cursize, 2, "reset + wrote 2");
  assertEqual(
    Array.from(small.data.subarray(0, 2)).join(","),
    "1,2",
    "bytes after overflow",
  );
});

Deno.test("COM_AdvanceLineWrapped and COM_WordWrap wrap lines without scratch aliasing", () => {
  assertEqual(
    COM_AdvanceLineWrapped("hello world", 0, 8),
    6,
    "wraps before world",
  );
  assertEqual(
    COM_AdvanceLineWrapped("hello\nworld", 0, 20),
    5,
    "stops at newline",
  );
  assertEqual(
    COM_AdvanceLineWrapped("superlongword", 0, 5),
    5,
    "splits overlong word",
  );
  assertEqual(
    COM_WordWrap("alpha beta gamma\ndelta epsilon", 64, 10),
    "alpha beta\ngamma\ndelta \nepsilon",
    "multi-line wrap",
  );
  assertEqual(
    COM_WordWrap("abcdef", 4, 0),
    "abc",
    "maxcols <= 0 truncates to dstsize - 1",
  );
  assertEqual(
    COM_WordWrap("abcdef", 0, 10),
    "",
    "dstsize <= 0 returns empty",
  );
});

Deno.test("state factories create fresh isolated state objects", () => {
  const p1 = createParseState();
  const p2 = createParseState();
  p1.com_token = "first";
  assertEqual(p2.com_token, "", "parse states isolated");

  const a1 = createComArgsState();
  const a2 = createComArgsState();
  a1.com_argc = 3;
  a1.mission_pack = true;
  assertEqual(a2.com_argc, 0, "com_args_state com_argc default");
  assertEqual(a2.mission_pack, false, "com_args_state mission_pack default");
  assertEqual(
    a2.static_registered,
    1,
    "com_args_state static_registered default",
  );

  const customBuf = new common.sizebuf_t();
  common.SZ_Alloc(customBuf, 256);
  const m1 = createMsgState(customBuf);
  const m2 = createMsgState();
  assertEqual(m1.net_message, customBuf, "createMsgState binds custom buffer");
  assertEqual(m1.msg_readcount, 0, "msg_readcount default");
  assertEqual(m1.msg_badread, false, "msg_badread default");
  assertEqual(m1.msg_coordmode, MSG_COORD_INT32_8, "default coordmode");
  assertEqual(m1.msg_anglemode, MSG_ANGLE_8, "default anglemode");
  assertEqual(
    m2.net_message === customBuf,
    false,
    "default msg state does not reuse customBuf",
  );
  assertEqual(
    m2.net_message !== net_message,
    true,
    "createMsgState() does not alias global net_message",
  );
  assertEqual(
    new MsgReader().state.net_message !== net_message,
    true,
    "new MsgReader() does not alias global net_message",
  );
});

Deno.test("COM_SkipPath handles no slash, single slash, multiple slashes, trailing slash, and empty string", () => {
  assertEqual(COM_SkipPath("start.bsp"), "start.bsp", "no slash");
  assertEqual(
    COM_SkipPath("maps/start.bsp"),
    "start.bsp",
    "single slash",
  );
  assertEqual(
    COM_SkipPath("a/b/c/d.lmp"),
    "d.lmp",
    "multiple slashes",
  );
  assertEqual(COM_SkipPath("maps/"), "", "trailing slash");
  assertEqual(COM_SkipPath("/"), "", "root slash");
  assertEqual(COM_SkipPath(""), "", "empty string");
});

Deno.test("SZ_Print handles empty buffer, NUL-terminated buffer, and non-NUL-terminated buffer", () => {
  const buf = new common.sizebuf_t();
  common.SZ_Alloc(buf, 256);

  // Empty buffer: writes string + trailing NUL
  common.SZ_Print(buf, "hello");
  assertEqual(buf.cursize, 6, "empty buffer cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 6)).join(","),
    "104,101,108,108,111,0",
    "empty buffer bytes",
  );

  // Appending to NUL-terminated buffer overwrites the trailing NUL
  common.SZ_Print(buf, " world");
  assertEqual(buf.cursize, 12, "appended to NUL-terminated cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 12)).join(","),
    "104,101,108,108,111,32,119,111,114,108,100,0",
    "appended to NUL-terminated bytes",
  );

  // Appending to non-NUL-terminated buffer preserves existing last byte
  common.SZ_Clear(buf);
  common.SZ_Write(buf, "AB", 2);
  common.SZ_Print(buf, "CD");
  assertEqual(buf.cursize, 5, "appended to non-NUL-terminated cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 5)).join(","),
    "65,66,67,68,0",
    "appended to non-NUL-terminated bytes",
  );
});

Deno.test("scanComToken, ComParser, and COM_Parse handle whitespace, comments, quotes, empty quotes, special chars, and EOF", () => {
  const input =
    ' \t\r\n "" // skip line\n"quoted text" {a}(b)\'c\' :d e:f /* blk */  ';

  // scanComToken cursor loop
  const scanned = [];
  let pos = 0;
  while (true) {
    const scan = scanComToken(input, pos);
    if (scan.nextPos === -1) {
      assertEqual(scan.token, "", "scanComToken clears token at EOF");
      break;
    }
    scanned.push(scan.token);
    pos = scan.nextPos;
  }

  // ComParser
  const parser = new common.ComParser(input);
  const parsed = [];
  while (parser.next()) {
    parsed.push(parser.token);
  }
  assertEqual(parser.token, "", "ComParser clears token at EOF");

  // COM_Parse
  const state = createParseState();
  const comParsed = [];
  let rest = input;
  while (true) {
    rest = common.COM_Parse(rest, state);
    if (rest === null) {
      assertEqual(state.com_token, "", "COM_Parse clears token at EOF");
      break;
    }
    comParsed.push(state.com_token);
  }

  const expected = [
    "",
    "quoted text",
    "{",
    "a",
    "}",
    "(",
    "b",
    ")",
    "'",
    "c",
    "'",
    ":",
    "d",
    "e:f",
  ];
  assertEqual(scanned.join("|"), expected.join("|"), "scanComToken tokens");
  assertEqual(parsed.join("|"), expected.join("|"), "ComParser tokens");
  assertEqual(comParsed.join("|"), expected.join("|"), "COM_Parse tokens");

  // Empty quotes followed by EOF
  const emptyQuote = scanComToken('""', 0);
  assertEqual(emptyQuote.token, "", "empty quotes token");
  assertEqual(emptyQuote.nextPos, 2, "empty quotes nextPos");
  assertEqual(scanComToken('""', 2).nextPos, -1, "EOF after quotes");
});

Deno.test("scanComToken writes into caller-owned scratch and interleaved ComParser instances stay isolated", () => {
  const defaultScan = scanComToken("global_tok", 0);
  const customA = { token: "", nextPos: -1 };
  const customB = { token: "", nextPos: -1 };

  const resA = scanComToken('alpha "beta gamma"', 0, customA);
  const resB = scanComToken("one two", 0, customB);
  assertEqual(resA === customA, true, "returns caller scratch A");
  assertEqual(resB === customB, true, "returns caller scratch B");
  assertEqual(customA.token, "alpha", "customA token");
  assertEqual(customB.token, "one", "customB token");
  assertEqual(
    defaultScan.token,
    "global_tok",
    "module scratch untouched when caller provides out",
  );

  // Advance customA without disturbing customB
  scanComToken('alpha "beta gamma"', customA.nextPos, customA);
  assertEqual(customA.token, "beta gamma", "customA second token");
  assertEqual(customB.token, "one", "customB still intact");

  // Interleaved ComParser stepping does not clobber either parser
  const p1 = new common.ComParser('a {b} "c d"');
  const p2 = new common.ComParser("x y z");
  const out1 = [];
  const out2 = [];
  while (true) {
    const ok1 = p1.next();
    const ok2 = p2.next();
    if (ok1) out1.push(p1.token);
    if (ok2) out2.push(p2.token);
    if (!ok1 && !ok2) break;
  }
  assertEqual(out1.join("|"), "a|{|b|}|c d", "interleaved p1 tokens");
  assertEqual(out2.join("|"), "x|y|z", "interleaved p2 tokens");
});

Deno.test("MSG_ReadString handles 512-byte chunk boundaries and high-bit bytes across chunks", () => {
  const savedNet = msg_state.net_message;
  try {
    const sb = new common.sizebuf_t();
    common.SZ_Alloc(sb, 4096);
    msg_state.net_message = sb;

    for (const length of [511, 512, 513, 1024, 1025]) {
      common.SZ_Clear(sb);
      for (let i = 0; i < length; i++) {
        // Mix ASCII and high-bit bytes (0x80..0xFE) across chunk boundaries
        const b = i % 3 === 0 ? 0x80 + (i % 127) : 0x41 + (i % 26);
        common.MSG_WriteByte(sb, b);
      }
      common.MSG_WriteByte(sb, 0);
      common.MSG_BeginReading();
      const s = common.MSG_ReadString();
      assertEqual(s.length, length, `length ${length}`);
      assertEqual(msg_state.msg_badread, false, `badread false for ${length}`);
      for (let i = 0; i < length; i++) {
        const b = i % 3 === 0 ? 0x80 + (i % 127) : 0x41 + (i % 26);
        const expected = b > 127 ? b + 0xff00 : b;
        if (s.charCodeAt(i) !== expected) {
          throw new Error(
            `length ${length} index ${i}: expected ${expected}, got ${
              s.charCodeAt(i)
            }`,
          );
        }
      }
    }
  } finally {
    msg_state.net_message = savedNet;
  }
});

Deno.test("SizeBuf instances operate independently with isolated onHostError without mutating szHooks", () => {
  const customErrors = [];
  const bufA = new SizeBuf({
    size: 256,
    onHostError(msg) {
      customErrors.push(msg);
      throw new Error("isolated: " + msg);
    },
  });
  const bufB = new SizeBuf({ size: 256, allowoverflow: true });

  // sizebuf_t remains an alias for SizeBuf with identical zero-arg defaults
  const legacy = new common.sizebuf_t();
  assertEqual(legacy instanceof SizeBuf, true, "sizebuf_t is SizeBuf");
  assertEqual(legacy.allowoverflow, false, "default allowoverflow");
  assertEqual(legacy.overflowed, false, "default overflowed");
  assertEqual(legacy.maxsize, 0, "default maxsize");
  assertEqual(legacy.cursize, 0, "default cursize");
  assertEqual(legacy.data.byteLength, 0, "default data length");

  bufA.write(new Uint8Array([1, 2, 3]));
  bufA.write([4, 5], 2);
  bufA.write("AB");
  bufA.print("ok");
  assertEqual(bufA.cursize, 10, "bufA cursize");

  bufB.print("hello");
  bufB.clear();
  bufB.write("XY");
  assertEqual(bufB.cursize, 2, "bufB cursize independent");
  assertEqual(bufA.cursize, 10, "bufA cursize untouched by bufB");

  // Overflowing bufA invokes its isolated onHostError without calling global Host_Error
  bufA.cursize = 255;
  client.cl.intermission = 1;
  assertThrows(
    () => bufA.getSpace(2),
    /^isolated: SZ_GetSpace: overflow/,
    "bufA.getSpace uses custom onHostError",
  );
  assertThrows(
    () => common.SZ_GetSpace(bufA, 2),
    /^isolated: SZ_GetSpace: overflow/,
    "SZ_GetSpace(bufA) also uses custom onHostError",
  );
  assertEqual(customErrors.length, 2, "custom handler invoked twice");
  assertEqual(
    client.cl.intermission,
    1,
    "global Host_Error was not triggered",
  );
  client.cl.intermission = 0;

  // Overflowing bufB clears and marks overflowed without affecting bufA
  bufB.cursize = 255;
  assertEqual(
    output(() => bufB.getSpace(2)),
    "SZ_GetSpace: overflow\n",
    "bufB overflow message",
  );
  assertEqual(bufB.overflowed, true, "bufB overflowed");
  assertEqual(bufA.overflowed, false, "bufA overflowed untouched");
});

Deno.test("MsgReader and MsgWriter instances operate concurrently with independent modes without touching global msg_state", () => {
  const savedNet = msg_state.net_message;
  const savedReadCount = msg_state.msg_readcount;
  const savedBadRead = msg_state.msg_badread;
  const savedCoord = msg_state.msg_coordmode;
  const savedAngle = msg_state.msg_anglemode;

  try {
    msg_state.msg_readcount = 77;
    msg_state.msg_badread = true;
    msg_state.msg_coordmode = MSG_COORD_INT32_8;
    msg_state.msg_anglemode = MSG_ANGLE_8;

    assertEqual(
      defaultMsgReader.state === msg_state,
      true,
      "defaultMsgReader binds exact msg_state identity",
    );

    const sb1 = new SizeBuf({ size: 256 });
    const sb2 = new SizeBuf({ size: 256 });
    const w1 = new MsgWriter(sb1, {
      coordMode: MSG_COORD_16,
      angleMode: MSG_ANGLE_8,
    });
    const w2 = new MsgWriter(sb2, {
      coordMode: MSG_COORD_FLOAT,
      angleMode: MSG_ANGLE_16,
    });
    const r1 = new MsgReader(sb1, {
      coordMode: MSG_COORD_16,
      angleMode: MSG_ANGLE_8,
    });
    const r2 = new MsgReader(sb2, {
      coordMode: MSG_COORD_FLOAT,
      angleMode: MSG_ANGLE_16,
    });

    // Interleaved writes across both buffers
    w1.writeChar(-5);
    w2.writeChar(12);
    w1.writeByte(200);
    w2.writeByte(42);
    w1.writeShort(-1024);
    w2.writeShort(4096);
    w1.writeLong(0x123456);
    w2.writeLong(-987654);
    w1.writeFloat(1.5);
    w2.writeFloat(-3.25);
    w1.writeString("stream1");
    w2.writeString("stream2");
    w1.writeCoord(12.5);
    w2.writeCoord(1234.75);
    w1.writeCoord16(-8.25);
    w2.writeCoord32f(-42.5);
    w1.writeAngle(90);
    w2.writeAngle(45);
    w1.writeAngle16(180);
    w2.writeAngle16(270);

    // Interleaved reads across both readers
    r1.beginReading();
    r2.beginReading();
    assertEqual(r1.readChar(), -5, "r1 char");
    assertEqual(r2.readChar(), 12, "r2 char");
    assertEqual(r1.readByte(), 200, "r1 byte");
    assertEqual(r2.readByte(), 42, "r2 byte");
    assertEqual(r1.readShort(), -1024, "r1 short");
    assertEqual(r2.readShort(), 4096, "r2 short");
    assertEqual(r1.readLong(), 0x123456, "r1 long");
    assertEqual(r2.readLong(), -987654, "r2 long");
    assertEqual(r1.readFloat(), 1.5, "r1 float");
    assertEqual(r2.readFloat(), -3.25, "r2 float");
    assertEqual(r1.readString(), "stream1", "r1 string");
    assertEqual(r2.readString(), "stream2", "r2 string");
    assertEqual(r1.readCoord(), 12.5, "r1 coord16");
    assertEqual(r2.readCoord(), 1234.75, "r2 coord float");
    assertEqual(r1.readCoord16(), -8.25, "r1 explicit coord16");
    assertEqual(r2.readCoord32f(), -42.5, "r2 explicit coord32f");
    assertEqual(r1.readAngle(), 90, "r1 angle8");
    assertEqual(r2.readAngle(), 45, "r2 angle16");
    assertEqual(r1.readAngle16(), -180, "r1 explicit angle16 signed");
    assertEqual(r2.readAngle16(), -90, "r2 explicit angle16 signed");
    assertEqual(r1.state.msg_badread, false, "r1 no badread");
    assertEqual(r2.state.msg_badread, false, "r2 no badread");

    // Exercise remaining coord/angle modes (24, INT32_16, ANGLE_FLOAT) + reset(buf)
    const sb3 = new SizeBuf({ size: 256 });
    const w3 = new MsgWriter(sb3, {
      coordMode: MSG_COORD_24,
      angleMode: MSG_ANGLE_FLOAT,
    });
    w3.writeCoord(7.2);
    w3.coordMode = MSG_COORD_INT32_16;
    w3.writeCoord(-2.5);
    w3.writeAngle(135.5);

    r1.reset(sb3);
    r1.state.msg_coordmode = MSG_COORD_24;
    r1.state.msg_anglemode = MSG_ANGLE_FLOAT;
    assertEqual(Math.abs(r1.readCoord() - 7.2) < 1e-6, true, "coord24");
    r1.state.msg_coordmode = MSG_COORD_INT32_16;
    assertEqual(r1.readCoord(), -2.5, "coord int32_16");
    assertEqual(r1.readAngle(), 135.5, "angle float");

    // Global msg_state remained completely untouched
    assertEqual(msg_state.net_message, savedNet, "global net_message");
    assertEqual(msg_state.msg_readcount, 77, "global msg_readcount");
    assertEqual(msg_state.msg_badread, true, "global msg_badread");
    assertEqual(
      msg_state.msg_coordmode,
      MSG_COORD_INT32_8,
      "global msg_coordmode",
    );
    assertEqual(
      msg_state.msg_anglemode,
      MSG_ANGLE_8,
      "global msg_anglemode",
    );
  } finally {
    msg_state.net_message = savedNet;
    msg_state.msg_readcount = savedReadCount;
    msg_state.msg_badread = savedBadRead;
    msg_state.msg_coordmode = savedCoord;
    msg_state.msg_anglemode = savedAngle;
  }
});

Deno.test("FZ_BoundReads property traps on msg_state observe MSG_Read* and defaultMsgReader", () => {
  const savedNet = msg_state.net_message;
  const guard = FZ_BoundReads(msg_state, 4);
  try {
    const sb = new SizeBuf({ size: 256 });
    common.MSG_WriteByte(sb, 10);
    common.MSG_WriteByte(sb, 20);
    common.MSG_WriteByte(sb, 30);
    msg_state.net_message = sb;

    guard.reset();
    // beginReading does 2 writes (msg_readcount + msg_badread);
    // 2 reads do 2 more writes (total 4 == limit); 3rd read hits 5 > 4 and throws.
    common.MSG_BeginReading();
    assertEqual(common.MSG_ReadByte(), 10, "first byte");
    assertEqual(common.MSG_ReadByte(), 20, "second byte");
    assertThrows(
      () => common.MSG_ReadByte(),
      /hang: over 4 reads/,
      "FZ_BoundReads observes msg_readcount writes",
    );

    // EOF write to msg_badread is also observed by the property trap
    guard.reset();
    msg_state.msg_readcount = sb.cursize;
    msg_state.msg_badread = false;
    assertEqual(common.MSG_ReadByte(), -1, "EOF returns -1");
    assertEqual(msg_state.msg_badread, true, "msg_badread set via trap");
  } finally {
    guard.restore();
    msg_state.net_message = savedNet;
  }
});

Deno.test("CommandArgs instances parse independent argv arrays without touching global com_args_state", () => {
  const savedArgc = com_args_state.com_argc;
  const savedArgv = com_args_state.com_argv;
  const savedCmdline = com_args_state.com_cmdline;
  const savedMissionPack = com_args_state.mission_pack;
  const savedContent = com_args_state.content;

  assertEqual(
    defaultComArgs.state === com_args_state,
    true,
    "defaultComArgs binds exact com_args_state identity",
  );

  const recordedDirs = [];
  const fakeContent = {
    missionPacks: [{ dir: "pack1", label: "Pack 1" }],
    registeredPic: null,
    setGameDirs(dirs) {
      recordedDirs.push(dirs.slice());
    },
  };

  const args1 = new CommandArgs();
  args1.setContent(fakeContent);
  args1.initArgv([
    "quake",
    "-pack1",
    "-map",
    "e1m1",
    "-dedicated",
    "4",
    "-game",
    "modA",
  ]);

  const args2 = new CommandArgs();
  args2.initArgv(["quake", "-game", "modB", "-flag", "-trailing"]);

  assertEqual(args1.has("-pack1"), true, "args1 has -pack1");
  assertEqual(args1.has("-flag"), false, "args1 lacks -flag");
  assertEqual(args1.checkParm("-map"), 2, "args1 checkParm -map");
  assertEqual(args1.value("-map"), "e1m1", "args1 value -map");
  assertEqual(args1.value("-dedicated"), "4", "args1 value -dedicated");
  assertEqual(args1.value("-missing"), null, "args1 missing value");
  assertEqual(
    args1.gameDirArgs().join(","),
    "pack1,modA",
    "args1 gameDirArgs",
  );
  assertEqual(args1.state.mission_pack, true, "args1 mission_pack");
  assertEqual(
    recordedDirs[0].join(","),
    "pack1,moda",
    "args1 setGameDirs called",
  );

  assertEqual(args2.has("-flag"), true, "args2 has -flag");
  assertEqual(args2.has("-pack1"), false, "args2 lacks -pack1");
  assertEqual(args2.checkParm("-game"), 1, "args2 checkParm -game");
  assertEqual(args2.value("-game"), "modB", "args2 value -game");
  assertEqual(
    args2.value("-trailing"),
    null,
    "args2 trailing flag has null value",
  );
  assertEqual(args2.gameDirArgs().join(","), "modB", "args2 gameDirArgs");
  assertEqual(args2.state.mission_pack, false, "args2 mission_pack");

  // Ambient com_args_state untouched
  assertEqual(com_args_state.com_argc, savedArgc, "global com_argc untouched");
  assertEqual(com_args_state.com_argv, savedArgv, "global com_argv untouched");
  assertEqual(
    com_args_state.com_cmdline,
    savedCmdline,
    "global com_cmdline untouched",
  );
  assertEqual(
    com_args_state.mission_pack,
    savedMissionPack,
    "global mission_pack untouched",
  );
  assertEqual(
    com_args_state.content,
    savedContent,
    "global content untouched",
  );
});

Deno.test("CRC_Block matches CRC_Init + CRC_ProcessByte + CRC_Value across full and sliced ranges", () => {
  function byteByByte(data, start, end) {
    let crc = CRC_Init();
    for (let i = start; i < end; i++) {
      crc = CRC_ProcessByte(crc, data[i]);
    }
    return CRC_Value(crc);
  }

  const empty = new Uint8Array(0);
  assertEqual(
    CRC_Block(empty),
    byteByByte(empty, 0, 0),
    "empty buffer matches CRC_Value(CRC_Init())",
  );

  const single = new Uint8Array([0x5a]);
  assertEqual(
    CRC_Block(single),
    byteByByte(single, 0, 1),
    "single byte",
  );

  const payload = new Uint8Array(256);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + 13) & 0xff;
  assertEqual(
    CRC_Block(payload),
    byteByByte(payload, 0, payload.length),
    "full 256-byte buffer",
  );

  assertEqual(
    CRC_Block(payload, 17, 113),
    byteByByte(payload, 17, 113),
    "subrange [17, 113)",
  );

  assertEqual(
    CRC_Block(payload, 50, 50),
    byteByByte(payload, 50, 50),
    "empty subrange [50, 50)",
  );

  assertEqual(
    CRC_Block(payload, -5, 999),
    byteByByte(payload, 0, payload.length),
    "out-of-bounds start/end clamped to buffer bounds",
  );
});
