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
    common.COM_AdvanceLineWrapped("hello world", 0, 8),
    6,
    "wraps before world",
  );
  assertEqual(
    common.COM_AdvanceLineWrapped("hello\nworld", 0, 20),
    5,
    "stops at newline",
  );
  assertEqual(
    common.COM_AdvanceLineWrapped("superlongword", 0, 5),
    5,
    "splits overlong word",
  );
  assertEqual(
    common.COM_WordWrap("alpha beta gamma\ndelta epsilon", 64, 10),
    "alpha beta\ngamma\ndelta \nepsilon",
    "multi-line wrap",
  );
  assertEqual(
    common.COM_WordWrap("abcdef", 4, 0),
    "abc",
    "maxcols <= 0 truncates to dstsize - 1",
  );
  assertEqual(
    common.COM_WordWrap("abcdef", 0, 10),
    "",
    "dstsize <= 0 returns empty",
  );
});

Deno.test("state factories create fresh isolated state objects", () => {
  const p1 = common.createParseState();
  const p2 = common.createParseState();
  p1.com_token = "first";
  assertEqual(p2.com_token, "", "parse states isolated");

  const a1 = common.createComArgsState();
  const a2 = common.createComArgsState();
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
  const m1 = common.createMsgState(customBuf);
  const m2 = common.createMsgState();
  assertEqual(m1.net_message, customBuf, "createMsgState binds custom buffer");
  assertEqual(m1.msg_readcount, 0, "msg_readcount default");
  assertEqual(m1.msg_badread, false, "msg_badread default");
  assertEqual(m1.msg_coordmode, common.MSG_COORD_INT32_8, "default coordmode");
  assertEqual(m1.msg_anglemode, common.MSG_ANGLE_8, "default anglemode");
  assertEqual(
    m2.net_message === customBuf,
    false,
    "default msg state uses default net_message",
  );
});

Deno.test("COM_SkipPath handles no slash, single slash, multiple slashes, trailing slash, and empty string", () => {
  assertEqual(common.COM_SkipPath("start.bsp"), "start.bsp", "no slash");
  assertEqual(
    common.COM_SkipPath("maps/start.bsp"),
    "start.bsp",
    "single slash",
  );
  assertEqual(
    common.COM_SkipPath("a/b/c/d.lmp"),
    "d.lmp",
    "multiple slashes",
  );
  assertEqual(common.COM_SkipPath("maps/"), "", "trailing slash");
  assertEqual(common.COM_SkipPath("/"), "", "root slash");
  assertEqual(common.COM_SkipPath(""), "", "empty string");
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
    const scan = common.scanComToken(input, pos);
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
  const state = common.createParseState();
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
  const emptyQuote = common.scanComToken('""', 0);
  assertEqual(emptyQuote.token, "", "empty quotes token");
  assertEqual(emptyQuote.nextPos, 2, "empty quotes nextPos");
  assertEqual(common.scanComToken('""', 2).nextPos, -1, "EOF after quotes");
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
