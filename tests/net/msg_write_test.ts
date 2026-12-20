// Wire-format message writing (msg_write.ts)
import { assertEquals } from "@std/assert";
import { msgWriteAngle, msgWriteString } from "../../src/net/msg_write.ts";
import { szClear } from "../../src/net/sizebuf.ts";

function buf(size = 64) {
  return {
    allowoverflow: false,
    overflowed: false,
    data: new Uint8Array(size),
    maxsize: size,
    cursize: 0,
  };
}

Deno.test("msgWriteString writes ? for code units above 0xFF, never a wrapped byte", () => {
  const sb = buf();
  msgWriteString(sb, "a\u0100b\u20ACc\uFFFF\u00FFd");
  assertEquals([...sb.data.subarray(0, sb.cursize)], [
    0x61,
    0x3f,
    0x62,
    0x3f,
    0x63,
    0x3f,
    0xff,
    0x64,
    0,
  ]);
  szClear(sb);
});

Deno.test("msgWriteString writes Latin-1 bytes and a lone NUL for an empty string", () => {
  const sb = buf();
  msgWriteString(sb, "\u00E9");
  msgWriteString(sb, null);
  assertEquals([...sb.data.subarray(0, sb.cursize)], [0xe9, 0, 0]);
});

Deno.test("msgWriteAngle rounds (QuakeSpasm Q_rint), not truncates", () => {
  const sb = buf();
  msgWriteAngle(sb, 1.9 * 360 / 256);
  msgWriteAngle(sb, -1.9 * 360 / 256);
  assertEquals([...sb.data.subarray(0, sb.cursize)], [2, 254]);
});
