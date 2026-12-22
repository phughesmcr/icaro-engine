// Wire-format message writing (msg_write.ts)
import { assertEquals } from "@std/assert";
import {
  msgWriteAngle,
  msgWriteCoord,
  msgWriteString,
} from "../../src/net/msg_write.ts";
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

Deno.test("msgWriteAngle writes 16 bits: 65536 steps to a turn", () => {
  const sb = buf();
  msgWriteAngle(sb, 90);
  msgWriteAngle(sb, -90);
  assertEquals([...sb.data.subarray(0, sb.cursize)], [0, 64, 0, 192]);
});

Deno.test("msgWriteCoord writes the float, so no coordinate is rounded", () => {
  const sb = buf();
  msgWriteCoord(sb, 1 / 3);
  msgWriteCoord(sb, -4097.0625);
  const view = new DataView(sb.data.buffer, sb.data.byteOffset, 8);
  assertEquals(view.getFloat32(0, true), Math.fround(1 / 3));
  assertEquals(view.getFloat32(4, true), -4097.0625);
});
