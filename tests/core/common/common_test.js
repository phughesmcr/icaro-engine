// common.ts: comParse, qAtof and qAtoi, szGetSpace overflow, and
// msgWriteCoord.
import { assert, assertEqual, assertThrows } from "../../support/assert.js";
import { FZ_BoundReads } from "../../support/fuzz.js";
import { net_message } from "../../../src/platform/net/net_framing.ts";
import {
  createParseState,
  parseState,
} from "../../../src/core/common/parse_state.ts";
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
  msgState,
} from "../../../src/core/common/msg_state.ts";
import {
  comArgsState,
  createComArgsState,
} from "../../../src/core/common/com_args_state.ts";
import { scanComToken } from "../../../src/core/common/parse.ts";
import {
  comFileBase,
  comSkipPath,
  comStripExtension,
} from "../../../src/core/common/path.ts";
import {
  comAdvanceLineWrapped,
  comWordWrap,
} from "../../../src/core/common/wordwrap.ts";
import { SizeBuf } from "../../../src/core/common/sizebuf.ts";
import { CommandArgs } from "../../../src/core/common/com_args_host.ts";
import {
  crcBlock,
  crcInit,
  crcProcessByte,
  crcValue,
} from "../../../src/core/common/crc.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const common = await import("../../../src/core/common/common.ts");
const { defaultComArgs } = await import("../../../src/core/common/com_args.ts");
await import("../../../src/core/pak/pak.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const zone = await import("../../../src/core/common/zone.ts");
const host_cmd = await import("../../../src/core/host/host_cmd.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
await import("../../../src/core/server/sv_phys.ts");
const client = await import("../../../src/core/client/client.ts");
const demo = await import("../../../src/core/client/cl_demo.ts");
const { TC_InitClMain } = await import("../../support/client_bind.js");
await TC_InitClMain();
const { TC_BindClientHost } = await import("../../support/client_host_bind.js");
const cl_main = await import("../../../src/core/client/cl_main.ts");
TC_BindClientHost({
  CL_Disconnect: cl_main.CL_Disconnect,
  CL_EstablishConnection: cl_main.CL_EstablishConnection,
  CL_NextDemo: cl_main.CL_NextDemo,
  CL_StopPlayback: demo.CL_StopPlayback,
});
const consolejs = await import("../../../src/core/console/console.ts");

const printed = [];

common.conSetPrintFunctions(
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

zone.memoryInit();

cmd.cbufInit();

cmd.cmdInit();

host_cmd.Host_InitCommands(quakeGame);

Deno.test("COM_Parse: a colon splits only at the start of a token, and /* */ is a comment (QuakeSpasm)", () => {
  const tokens = [];
  let data =
    'connect wts://host:4433/x : a:b /* skip\nthis */ c // rest\n"d e"';
  while (true) {
    data = common.comParse(data);
    if (data === null) break;
    tokens.push(parseState.comToken);
  }

  assertEqual(
    tokens.join("|"),
    "connect|wts://host:4433/x|:|a:b|c|d e",
    "tokens",
  );

  cmd.cmdTokenizeString("connect wts://host:4433/room");
  assertEqual(cmd.cmdArgc(), 2, "argc");
  assertEqual(
    cmd.cmdArgv(1),
    "wts://host:4433/room",
    "unquoted URL is one argument",
  );
});

Deno.test("Q_atof and Q_atoi skip leading whitespace (QuakeSpasm/Ironwail)", () => {
  assertEqual(common.qAtof(" \t1.5"), 1.5, "Q_atof");
  assertEqual(common.qAtof("  -2"), -2, "Q_atof sign");
  assertEqual(common.qAtoi(" 0x10"), 16, "Q_atoi");
});

Deno.test("Q_atof and Q_atoi read a lone quote as the NUL after it, 0", () => {
  for (const text of ["'", " '", "-'"]) {
    assert(Object.is(common.qAtof(text), 0), `Q_atof(${text}) is +0`);
    assert(Object.is(common.qAtoi(text), 0), `Q_atoi(${text}) is +0`);
  }
  assertEqual(common.qAtof("'A"), 65, "Q_atof character literal");
  assertEqual(common.qAtoi("-'A"), -65, "Q_atoi character literal");
});

Deno.test("SZ_GetSpace overflow without allowoverflow is a Host_Error and Host_Error clears cl.intermission (Ironwail)", () => {
  const buf = new common.SizeBuf();
  common.szAlloc(buf, 256);
  buf.cursize = 255;
  client.cl.intermission = 1;
  output(() =>
    assertThrows(
      () => common.szGetSpace(buf, 2),
      /^Host_Error: SZ_GetSpace: overflow/,
      "Host_Error",
    )
  );
  assertEqual(client.cl.intermission, 0, "cl.intermission");

  // with allowoverflow the message ends in a newline
  buf.allowoverflow = true;
  buf.cursize = 255;
  assertEqual(
    output(() => common.szGetSpace(buf, 2)),
    "SZ_GetSpace: overflow\n",
    "message",
  );
  assertEqual(buf.overflowed, true, "overflowed");
});

// MSG_WriteCoord rounds to the nearest 1/8 unit (Ironwail's
// msgWriteCoord16 Q_rint) instead of truncating toward zero.
function writeCoord(f) {
  const sb = new common.SizeBuf();
  common.szAlloc(sb, 256);
  common.msgWriteCoord16(sb, f); // the NetQuake short form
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
  parseState.comToken = "sentinel";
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
    parseState.comToken,
    "sentinel",
    "ambient parse_state untouched",
  );

  const empty = new common.ComParser("  // only comment\n/* block */  ");
  assertEqual(empty.next(), false, "empty/comments returns false");
  assertEqual(empty.token, "", "empty token");
});

Deno.test("COM_Parse with explicit state leaves ambient parse_state untouched", () => {
  parseState.comToken = "untouched";
  const custom = { comToken: "" };
  let rest = common.comParse("alpha beta", custom);
  assertEqual(custom.comToken, "alpha", "first token");
  rest = common.comParse(rest, custom);
  assertEqual(custom.comToken, "beta", "second token");
  rest = common.comParse(rest, custom);
  assertEqual(rest, null, "eof");
  assertEqual(custom.comToken, "", "eof clears custom token");
  assertEqual(
    parseState.comToken,
    "untouched",
    "ambient parse_state preserved",
  );

  // cmdTokenizeString also leaves ambient parseState untouched
  cmd.cmdTokenizeString("echo hello world");
  assertEqual(cmd.cmdArgc(), 3, "Cmd_Argc");
  assertEqual(cmd.cmdArgv(1), "hello", "Cmd_Argv(1)");
  assertEqual(
    parseState.comToken,
    "untouched",
    "Cmd_TokenizeString leaves parse_state untouched",
  );
});

Deno.test("SZ_GetSpace rejects negative length and enforces backing byteLength cap", () => {
  const buf = new common.SizeBuf();
  common.szAlloc(buf, 256);
  const origError = console.error;
  console.error = () => {};
  try {
    assertThrows(
      () => common.szGetSpace(buf, -1),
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
      () => common.szGetSpace(backingCap, 8),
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
        () => common.szGetSpace(plainNoAllow, 2),
        /^Host_Error: SZ_GetSpace: overflow/,
        "plain object omitting allowoverflow throws on SZ_GetSpace overflow",
      )
    );
    plainNoAllow.cursize = 3;
    output(() =>
      assertThrows(
        () => common.msgWriteShort(plainNoAllow, 0x1234),
        /^Host_Error: SZ_GetSpace: overflow/,
        "plain object omitting allowoverflow throws on MSG_WriteShort overflow",
      )
    );
  } finally {
    console.error = origError;
  }
});

Deno.test("MSG_ReadCoord and MSG_ReadAngle handle all protocol modes, and MSG_WriteString handles null/undefined/empty", () => {
  const savedNet = msgState.net_message;
  const savedCoord = msgState.msgCoordMode;
  const savedAngle = msgState.msgAngleMode;
  try {
    const sb = new common.SizeBuf();
    common.szAlloc(sb, 256);
    msgState.net_message = sb;

    // Coords: 16, INT32_8, 24, FLOAT, INT32_16
    common.msgWriteCoord16(sb, 12.5);
    common.msgWriteCoord(sb, -100.25);
    common.msgWriteShort(sb, 7);
    common.msgWriteByte(sb, 51); // 7 + 51/255 = 7.2
    common.msgWriteFloat(sb, 3.5);
    common.msgWriteLong(sb, -32); // -32 / 16 = -2

    // Angles: 8, 16, FLOAT
    common.msgWriteAngle(sb, 90);
    common.msgWriteAngle16(sb, 45);
    common.msgWriteFloat(sb, 123.5);

    // Strings: null, undefined, "", "hi"
    common.msgWriteString(sb, null);
    common.msgWriteString(sb, undefined);
    common.msgWriteString(sb, "");
    common.msgWriteString(sb, "hi");

    common.msgBeginReading();
    msgState.msgCoordMode = MSG_COORD_16;
    assertEqual(common.msgReadCoord(), 12.5, "MSG_COORD_16");
    msgState.msgCoordMode = MSG_COORD_INT32_8;
    assertEqual(common.msgReadCoord(), -100.25, "MSG_COORD_INT32_8");
    msgState.msgCoordMode = MSG_COORD_24;
    assertEqual(
      Math.abs(common.msgReadCoord() - 7.2) < 1e-6,
      true,
      "MSG_COORD_24",
    );
    msgState.msgCoordMode = MSG_COORD_FLOAT;
    assertEqual(common.msgReadCoord(), 3.5, "MSG_COORD_FLOAT");
    msgState.msgCoordMode = MSG_COORD_INT32_16;
    assertEqual(common.msgReadCoord(), -2, "MSG_COORD_INT32_16");

    msgState.msgAngleMode = MSG_ANGLE_8;
    assertEqual(common.msgReadAngle(), 90, "MSG_ANGLE_8");
    msgState.msgAngleMode = MSG_ANGLE_16;
    assertEqual(common.msgReadAngle(), 45, "MSG_ANGLE_16");
    msgState.msgAngleMode = MSG_ANGLE_FLOAT;
    assertEqual(common.msgReadAngle(), 123.5, "MSG_ANGLE_FLOAT");

    assertEqual(common.msgReadString(), "", "null string");
    assertEqual(common.msgReadString(), "", "undefined string");
    assertEqual(common.msgReadString(), "", "empty string");
    assertEqual(common.msgReadString(), "hi", "non-empty string");
    assertEqual(msgState.msgBadRead, false, "no badread");
  } finally {
    msgState.net_message = savedNet;
    msgState.msgCoordMode = savedCoord;
    msgState.msgAngleMode = savedAngle;
  }
});

Deno.test("MSG_WriteString and MSG_ReadString preserve high-bit bytes including 0xFF, EOF, and 2047-byte cap", () => {
  const savedNet = msgState.net_message;
  try {
    // ASCII + empty round-trip
    const sb = new common.SizeBuf();
    common.szAlloc(sb, 4096);
    msgState.net_message = sb;

    common.msgWriteString(sb, "");
    common.msgWriteString(sb, "hello quake");
    common.msgBeginReading();
    assertEqual(common.msgReadString(), "", "empty");
    assertEqual(common.msgReadString(), "hello quake", "ascii");
    assertEqual(msgState.msgBadRead, false, "no badread");

    // High-bit bytes 0x80..0xFE sign-extend to -128..-2 -> ToUint16 0xFF80..0xFFFE
    common.szClear(sb);
    common.msgWriteByte(sb, 0x41); // 'A'
    common.msgWriteByte(sb, 0x80);
    common.msgWriteByte(sb, 0xFE);
    common.msgWriteByte(sb, 0x00);
    common.msgBeginReading();
    const highBit = common.msgReadString();
    assertEqual(highBit.length, 3, "high-bit length");
    assertEqual(highBit.charCodeAt(0), 0x41, "ascii char");
    assertEqual(highBit.charCodeAt(1), 0xFF80, "0x80 -> 0xFF80");
    assertEqual(highBit.charCodeAt(2), 0xFFFE, "0xFE -> 0xFFFE");
    assertEqual(msgState.msgBadRead, false, "no badread on NUL");

    // 0xFF is a character (QuakeSpasm's MSG_ReadString), not a terminator
    common.szClear(sb);
    common.msgWriteByte(sb, 0x61); // 'a'
    common.msgWriteByte(sb, 0xFF);
    common.msgWriteByte(sb, 0x62); // 'b'
    common.msgWriteByte(sb, 0x00);
    common.msgWriteByte(sb, 0x63); // 'c'
    common.msgBeginReading();
    assertEqual(common.msgReadString(), "a\uFFFFb", "0xFF is kept");
    assertEqual(msgState.msgReadCount, 4, "read up to the NUL");
    assertEqual(common.msgReadByte(), 0x63, "next byte intact");

    // EOF terminates and sets msgBadRead
    common.szClear(sb);
    common.msgWriteByte(sb, 0x78); // 'x'
    common.msgWriteByte(sb, 0x79); // 'y'
    common.msgBeginReading();
    assertEqual(common.msgReadString(), "xy", "EOF returns prefix");
    assertEqual(msgState.msgBadRead, true, "EOF sets badread");

    // 2047-byte cap (also exercises multi-chunk decoding > 512)
    common.szClear(sb);
    for (let i = 0; i < 2050; i++) {
      common.msgWriteByte(sb, 0x41 + (i % 26));
    }
    common.msgWriteByte(sb, 0);
    common.msgBeginReading();
    const capped = common.msgReadString();
    assertEqual(capped.length, 2047, "capped at 2047");
    assertEqual(capped.charCodeAt(0), 0x41, "first char");
    assertEqual(capped.charCodeAt(2046), 0x41 + (2046 % 26), "last char");
    assertEqual(msgState.msgReadCount, 2047, "stopped at 2047");
    assertEqual(msgState.msgBadRead, false, "cap does not set badread");

    // Float write/read round-trip using Uint8Array view scratch buffers
    common.szClear(sb);
    common.msgWriteFloat(sb, 0);
    common.msgWriteFloat(sb, -42.5);
    common.msgWriteFloat(sb, 1234.25);
    common.msgBeginReading();
    assertEqual(common.msgReadFloat(), 0, "float 0");
    assertEqual(common.msgReadFloat(), -42.5, "float -42.5");
    assertEqual(common.msgReadFloat(), 1234.25, "float 1234.25");
    assertEqual(common.msgReadFloat(), -1, "float EOF");
    assertEqual(msgState.msgBadRead, true, "float EOF sets badread");
  } finally {
    msgState.net_message = savedNet;
  }
});

Deno.test("Q_atoi and Q_atof handle negative, hex, char literals, whitespace, and invalid input", () => {
  assertEqual(common.qAtoi(""), 0, "atoi empty");
  assertEqual(common.qAtoi("   \t\n"), 0, "atoi whitespace only");
  assertEqual(common.qAtoi("abc"), 0, "atoi non-numeric");
  assertEqual(common.qAtoi("-"), 0, "atoi bare minus");
  assertEqual(common.qAtoi("42"), 42, "atoi decimal");
  assertEqual(common.qAtoi(" \t-123xyz"), -123, "atoi negative trailing junk");
  assertEqual(common.qAtoi("0x1aF"), 0x1af, "atoi lowercase 0x");
  assertEqual(common.qAtoi("-0X10"), -16, "atoi negative 0X");
  assertEqual(common.qAtoi("0x"), 0, "atoi bare 0x");
  assertEqual(common.qAtoi("0x1g"), 1, "atoi hex stops on invalid char");
  assertEqual(common.qAtoi("'A'"), 65, "atoi char literal");
  assertEqual(common.qAtoi("-'a'"), -97, "atoi negative char literal");

  assertEqual(common.qAtof(""), 0, "atof empty");
  assertEqual(common.qAtof("   "), 0, "atof whitespace only");
  assertEqual(common.qAtof("xyz"), 0, "atof non-numeric");
  assertEqual(common.qAtof("0.25"), 0.25, "atof decimal");
  assertEqual(common.qAtof("  -3.5abc"), -3.5, "atof negative trailing junk");
  assertEqual(common.qAtof(".5"), 0.5, "atof leading dot");
  assertEqual(common.qAtof("12."), 12, "atof trailing dot");
  assertEqual(common.qAtof("0x20"), 32, "atof hex");
  assertEqual(common.qAtof("-0X1F"), -31, "atof negative 0X");
  assertEqual(common.qAtof("'Z'"), 90, "atof char literal");
  assertEqual(common.qAtof("-'0'"), -48, "atof negative char literal");
});

Deno.test("SZ_Write handles Uint8Array full and partial, number arrays, strings, and overflow", () => {
  const buf = new common.SizeBuf();
  common.szAlloc(buf, 256);

  const full = new Uint8Array([10, 20, 30, 40]);
  common.szWrite(buf, full, full.byteLength);
  assertEqual(buf.cursize, 4, "full Uint8Array cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 4)).join(","),
    "10,20,30,40",
    "full bytes",
  );

  const partial = new Uint8Array([50, 60, 70, 80]);
  common.szWrite(buf, partial, 2);
  assertEqual(buf.cursize, 6, "partial Uint8Array cursize");
  assertEqual(
    Array.from(buf.data.subarray(4, 6)).join(","),
    "50,60",
    "partial bytes",
  );

  common.szWrite(buf, [90, 100], 2);
  assertEqual(buf.cursize, 8, "number[] cursize");
  assertEqual(
    Array.from(buf.data.subarray(6, 8)).join(","),
    "90,100",
    "number[] bytes",
  );

  common.szWrite(buf, "AB", 2);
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
  output(() => common.szWrite(small, new Uint8Array([1, 2]), 2));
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
    comAdvanceLineWrapped("hello world", 0, 8),
    6,
    "wraps before world",
  );
  assertEqual(
    comAdvanceLineWrapped("hello\nworld", 0, 20),
    5,
    "stops at newline",
  );
  assertEqual(
    comAdvanceLineWrapped("superlongword", 0, 5),
    5,
    "splits overlong word",
  );
  assertEqual(
    comWordWrap("alpha beta gamma\ndelta epsilon", 64, 10),
    "alpha beta\ngamma\ndelta \nepsilon",
    "multi-line wrap",
  );
  assertEqual(
    comWordWrap("abcdef", 4, 0),
    "abc",
    "maxcols <= 0 truncates to dstsize - 1",
  );
  assertEqual(
    comWordWrap("abcdef", 0, 10),
    "",
    "dstsize <= 0 returns empty",
  );
});

Deno.test("state factories create fresh isolated state objects", () => {
  const p1 = createParseState();
  const p2 = createParseState();
  p1.comToken = "first";
  assertEqual(p2.comToken, "", "parse states isolated");

  const a1 = createComArgsState();
  const a2 = createComArgsState();
  a1.comArgc = 3;
  a1.missionPack = true;
  assertEqual(a2.comArgc, 0, "com_args_state com_argc default");
  assertEqual(a2.missionPack, false, "com_args_state mission_pack default");
  assertEqual(
    a2.staticRegistered,
    1,
    "com_args_state static_registered default",
  );

  const customBuf = new common.SizeBuf();
  common.szAlloc(customBuf, 256);
  const m1 = createMsgState(customBuf);
  const m2 = createMsgState();
  assertEqual(m1.net_message, customBuf, "createMsgState binds custom buffer");
  assertEqual(m1.msgReadCount, 0, "msg_readcount default");
  assertEqual(m1.msgBadRead, false, "msg_badread default");
  assertEqual(m1.msgCoordMode, MSG_COORD_INT32_8, "default coordmode");
  assertEqual(m1.msgAngleMode, MSG_ANGLE_8, "default anglemode");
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
});

Deno.test("COM_SkipPath handles no slash, single slash, multiple slashes, trailing slash, and empty string", () => {
  assertEqual(comSkipPath("start.bsp"), "start.bsp", "no slash");
  assertEqual(
    comSkipPath("maps/start.bsp"),
    "start.bsp",
    "single slash",
  );
  assertEqual(
    comSkipPath("a/b/c/d.lmp"),
    "d.lmp",
    "multiple slashes",
  );
  assertEqual(comSkipPath("maps/"), "", "trailing slash");
  assertEqual(comSkipPath("/"), "", "root slash");
  assertEqual(comSkipPath(""), "", "empty string");
});

Deno.test("SZ_Print handles empty buffer, NUL-terminated buffer, and non-NUL-terminated buffer", () => {
  const buf = new common.SizeBuf();
  common.szAlloc(buf, 256);

  // Empty buffer: writes string + trailing NUL
  common.szPrint(buf, "hello");
  assertEqual(buf.cursize, 6, "empty buffer cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 6)).join(","),
    "104,101,108,108,111,0",
    "empty buffer bytes",
  );

  // Appending to NUL-terminated buffer overwrites the trailing NUL
  common.szPrint(buf, " world");
  assertEqual(buf.cursize, 12, "appended to NUL-terminated cursize");
  assertEqual(
    Array.from(buf.data.subarray(0, 12)).join(","),
    "104,101,108,108,111,32,119,111,114,108,100,0",
    "appended to NUL-terminated bytes",
  );

  // Appending to non-NUL-terminated buffer preserves existing last byte
  common.szClear(buf);
  common.szWrite(buf, "AB", 2);
  common.szPrint(buf, "CD");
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

  // comParse
  const state = createParseState();
  const comParsed = [];
  let rest = input;
  while (true) {
    rest = common.comParse(rest, state);
    if (rest === null) {
      assertEqual(state.comToken, "", "COM_Parse clears token at EOF");
      break;
    }
    comParsed.push(state.comToken);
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
  const savedNet = msgState.net_message;
  try {
    const sb = new common.SizeBuf();
    common.szAlloc(sb, 4096);
    msgState.net_message = sb;

    for (const length of [511, 512, 513, 1024, 1025]) {
      common.szClear(sb);
      for (let i = 0; i < length; i++) {
        // Mix ASCII and high-bit bytes (0x80..0xFE) across chunk boundaries
        const b = i % 3 === 0 ? 0x80 + (i % 127) : 0x41 + (i % 26);
        common.msgWriteByte(sb, b);
      }
      common.msgWriteByte(sb, 0);
      common.msgBeginReading();
      const s = common.msgReadString();
      assertEqual(s.length, length, `length ${length}`);
      assertEqual(msgState.msgBadRead, false, `badread false for ${length}`);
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
    msgState.net_message = savedNet;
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

  // common re-exports SizeBuf, with identical zero-arg defaults
  const legacy = new common.SizeBuf();
  assertEqual(legacy instanceof SizeBuf, true, "common.SizeBuf is SizeBuf");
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
    () => common.szGetSpace(bufA, 2),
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

Deno.test("FZ_BoundReads property traps on msg_state observe MSG_Read*", () => {
  const savedNet = msgState.net_message;
  const guard = FZ_BoundReads(msgState, 4);
  try {
    const sb = new SizeBuf({ size: 256 });
    common.msgWriteByte(sb, 10);
    common.msgWriteByte(sb, 20);
    common.msgWriteByte(sb, 30);
    msgState.net_message = sb;

    guard.reset();
    // beginReading does 2 writes (msgReadCount + msgBadRead);
    // 2 reads do 2 more writes (total 4 == limit); 3rd read hits 5 > 4 and throws.
    common.msgBeginReading();
    assertEqual(common.msgReadByte(), 10, "first byte");
    assertEqual(common.msgReadByte(), 20, "second byte");
    assertThrows(
      () => common.msgReadByte(),
      /hang: over 4 reads/,
      "FZ_BoundReads observes msgReadCount writes",
    );

    // EOF write to msgBadRead is also observed by the property trap
    guard.reset();
    msgState.msgReadCount = sb.cursize;
    msgState.msgBadRead = false;
    assertEqual(common.msgReadByte(), -1, "EOF returns -1");
    assertEqual(msgState.msgBadRead, true, "msg_badread set via trap");
  } finally {
    guard.restore();
    msgState.net_message = savedNet;
  }
});

Deno.test("CommandArgs instances parse independent argv arrays without touching global com_args_state", () => {
  const savedArgc = comArgsState.comArgc;
  const savedArgv = comArgsState.comArgv;
  const savedCmdline = comArgsState.comCmdLine;
  const savedMissionPack = comArgsState.missionPack;
  const savedContent = comArgsState.content;

  assertEqual(
    defaultComArgs.state === comArgsState,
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
  assertEqual(args1.state.missionPack, true, "args1 mission_pack");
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
  assertEqual(args2.state.missionPack, false, "args2 mission_pack");

  // Ambient comArgsState untouched
  assertEqual(comArgsState.comArgc, savedArgc, "global com_argc untouched");
  assertEqual(comArgsState.comArgv, savedArgv, "global com_argv untouched");
  assertEqual(
    comArgsState.comCmdLine,
    savedCmdline,
    "global com_cmdline untouched",
  );
  assertEqual(
    comArgsState.missionPack,
    savedMissionPack,
    "global mission_pack untouched",
  );
  assertEqual(
    comArgsState.content,
    savedContent,
    "global content untouched",
  );
});

Deno.test("CRC_Block matches CRC_Init + CRC_ProcessByte + CRC_Value across full and sliced ranges", () => {
  function byteByByte(data, start, end) {
    let crc = crcInit();
    for (let i = start; i < end; i++) {
      crc = crcProcessByte(crc, data[i]);
    }
    return crcValue(crc);
  }

  const empty = new Uint8Array(0);
  assertEqual(
    crcBlock(empty),
    byteByByte(empty, 0, 0),
    "empty buffer matches CRC_Value(CRC_Init())",
  );

  const single = new Uint8Array([0x5a]);
  assertEqual(
    crcBlock(single),
    byteByByte(single, 0, 1),
    "single byte",
  );

  const payload = new Uint8Array(256);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + 13) & 0xff;
  assertEqual(
    crcBlock(payload),
    byteByByte(payload, 0, payload.length),
    "full 256-byte buffer",
  );

  assertEqual(
    crcBlock(payload, 17, 113),
    byteByByte(payload, 17, 113),
    "subrange [17, 113)",
  );

  assertEqual(
    crcBlock(payload, 50, 50),
    byteByByte(payload, 50, 50),
    "empty subrange [50, 50)",
  );

  assertEqual(
    crcBlock(payload, -5, 999),
    byteByByte(payload, 0, payload.length),
    "out-of-bounds start/end clamped to buffer bounds",
  );
});

Deno.test("-game alone marks the game modified (common.c COM_InitFilesystem)", () => {
  const plain = new CommandArgs();
  plain.initArgv(["quake", "-rogue", "-dedicated", "-game"]);
  assertEqual(plain.state.comModified, false, "no -game directory");

  const mod = new CommandArgs();
  mod.initArgv(["quake", "-game", "mymod"]);
  assertEqual(mod.state.comModified, true, "-game");
});

Deno.test("COM_StripExtension strips only a filename's extension (QuakeSpasm)", () => {
  assertEqual(comStripExtension("maps/e1m1.bsp"), "maps/e1m1", "extension");
  assertEqual(comStripExtension("a.b.lit"), "a.b", "the last one");
  assertEqual(comStripExtension("a.b/c"), "a.b/c", "a directory's dot");
  assertEqual(comStripExtension(".cfg"), ".cfg", "a leading dot");
  assertEqual(comStripExtension(""), "", "empty");
});

Deno.test("COM_FileBase gives ?model? for a name under two characters (QuakeSpasm)", () => {
  assertEqual(comFileBase("progs/player.mdl"), "player", "base name");
  assertEqual(comFileBase("maps/start"), "start", "no extension");
  assertEqual(comFileBase("progs/a.mdl"), "?model?", "one letter");
});
