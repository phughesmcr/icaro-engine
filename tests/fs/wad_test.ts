// WAD2 archive loader (WadFile, W_* facade) and SwapPic subarray handling.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertJson, assertThrows } from "../support/assert.ts";
import {
  CMP_NONE,
  defaultWad,
  swapPic,
  TYP_QPIC,
  WadFile,
  wCleanupName,
  wFindLumpinfo,
  wGetLumpinfo,
  wGetLumpName,
  wGetLumpNum,
  wLoadWadFile,
} from "../../src/fs/wad.ts";

/** Builds a minimal valid WAD2 buffer from `{ name, type?, payload }` entries. */
function buildWad(entries) {
  let payloadSize = 0;
  for (const e of entries) payloadSize += e.payload.length;
  const infotableofs = 12 + payloadSize;
  const totalSize = infotableofs + entries.length * 32;
  const bytes = new Uint8Array(totalSize);
  const view = new DataView(bytes.buffer);

  // Header: 'WAD2', numlumps, infotableofs
  bytes.set([0x57, 0x41, 0x44, 0x32], 0);
  view.setInt32(4, entries.length, true);
  view.setInt32(8, infotableofs, true);

  let dataPos = 12;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    bytes.set(e.payload, dataPos);

    const dirPos = infotableofs + i * 32;
    view.setInt32(dirPos, dataPos, true);
    view.setInt32(dirPos + 4, e.payload.length, true);
    view.setInt32(dirPos + 8, e.payload.length, true);
    bytes[dirPos + 12] = e.type ?? TYP_QPIC;
    bytes[dirPos + 13] = CMP_NONE;
    for (let j = 0; j < Math.min(16, e.name.length); j++) {
      bytes[dirPos + 16 + j] = e.name.charCodeAt(j);
    }

    dataPos += e.payload.length;
  }

  return bytes.buffer;
}

Deno.test("WadFile performs isolated O(1) lookup with first-entry-wins on duplicate names", () => {
  const wadA = new WadFile();
  const wadB = new WadFile();

  wadA.load(
    buildWad([
      { name: "CONCHARS", payload: new Uint8Array([1, 2, 3, 4]) },
      { name: "dup", payload: new Uint8Array([10, 20]) },
      { name: "DUP", payload: new Uint8Array([99, 88, 77]) },
    ]),
  );

  wadB.load(
    buildWad([
      { name: "OTHER", payload: new Uint8Array([7]) },
    ]),
  );

  assertEqual(wadA.numLumps, 3, "wadA lump count");
  assertEqual(wadB.numLumps, 1, "wadB lump count");
  assertEqual(wadA.findLumpInfo("other"), null, "wadA isolated from wadB");
  assertEqual(wadB.findLumpInfo("conchars"), null, "wadB isolated from wadA");

  // Case-insensitive lookup via wCleanupName
  assertEqual(wCleanupName("ConChars\0ignored"), "conchars", "cleanup name");
  const cc = wadA.getLumpName("ConChars");
  assertEqual(cc.size, 4, "conchars size");
  assertEqual(cc.data[cc.offset], 1, "conchars first byte");

  // First-entry-wins on duplicate names; indexed lookup sees both entries
  const firstDup = wadA.getLumpInfo("dup");
  assertEqual(firstDup.size, 2, "first duplicate wins by name");
  const firstView = wadA.getLumpNum(1);
  const secondView = wadA.getLumpNum(2);
  assertEqual(firstView.data[firstView.offset], 10, "lump 1 payload");
  assertEqual(secondView.data[secondView.offset], 99, "lump 2 payload");
  assertEqual(secondView.size, 3, "lump 2 size");

  assertThrows(
    () => wadA.getLumpInfo("missing"),
    /W_GetLumpinfo: missing not found/,
    "missing lump throws Sys_Error",
  );
  assertThrows(
    () => wadA.getLumpNum(-1),
    /W_GetLumpNum: bad number: -1/,
    "negative lump index",
  );
  assertThrows(
    () => wadA.getLumpNum(3),
    /W_GetLumpNum: bad number: 3/,
    "out-of-range lump index",
  );
});

Deno.test("W_* facade delegates to defaultWad", () => {
  wLoadWadFile(
    buildWad([
      { name: "FACADE", payload: new Uint8Array([42, 43]) },
    ]),
  );

  assertEqual(defaultWad.numLumps, 1, "defaultWad updated");
  assertEqual(wFindLumpinfo("facade")?.size, 2, "W_FindLumpinfo");
  assertEqual(wGetLumpinfo("FACADE").size, 2, "W_GetLumpinfo");
  const byName = wGetLumpName("facade");
  const byNum = wGetLumpNum(0);
  assertEqual(byName.data[byName.offset], 42, "W_GetLumpName");
  assertEqual(byNum.data[byNum.offset + 1], 43, "W_GetLumpNum");
});

Deno.test("SwapPic honours non-zero Uint8Array byteOffset and offset", () => {
  const backing = new Uint8Array(64);
  // Put decoy values at offset 0 so reading backing[0] would fail immediately
  const rootView = new DataView(backing.buffer);
  rootView.setInt32(0, 999, true);
  rootView.setInt32(4, 888, true);

  // Subarray starts at byteOffset 16; pic starts 4 bytes into the subarray (byte 20)
  const slice = backing.subarray(16, 40);
  rootView.setInt32(20, 3, true); // width = 3
  rootView.setInt32(24, 2, true); // height = 2
  backing.set([11, 22, 33, 44, 55, 66], 28);

  const pic = swapPic(slice, 4);
  assertEqual(pic.width, 3, "qpic width");
  assertEqual(pic.height, 2, "qpic height");
  assertJson(
    Array.from(pic.data.subarray(0, 6)),
    [11, 22, 33, 44, 55, 66],
    "qpic pixel slice",
  );

  assertThrows(
    () => swapPic(slice, slice.byteLength - 4),
    /SwapPic: offset out of bounds/,
    "truncated qpic header rejected",
  );
});

Deno.test("WadFile rejects truncated and malformed WAD2 headers and tables", () => {
  const wad = new WadFile();

  // Header shorter than 12 bytes
  assertThrows(
    () => wad.load(new ArrayBuffer(8)),
    /WAD2 header truncated/,
    "header < 12 bytes",
  );

  // Wrong magic bytes
  const badMagic = new Uint8Array(12);
  badMagic.set([0x57, 0x41, 0x44, 0x33], 0); // 'WAD3'
  assertThrows(
    () => wad.load(badMagic.buffer),
    /not a WAD2 file/,
    "wrong magic",
  );

  // Negative lump count
  const negLumps = new Uint8Array(12);
  negLumps.set([0x57, 0x41, 0x44, 0x32], 0);
  new DataView(negLumps.buffer).setInt32(4, -1, true);
  new DataView(negLumps.buffer).setInt32(8, 12, true);
  assertThrows(
    () => wad.load(negLumps.buffer),
    /negative lump count/,
    "negative numlumps",
  );

  // Negative infotableofs
  const negOfs = new Uint8Array(12);
  negOfs.set([0x57, 0x41, 0x44, 0x32], 0);
  new DataView(negOfs.buffer).setInt32(4, 0, true);
  new DataView(negOfs.buffer).setInt32(8, -4, true);
  assertThrows(
    () => wad.load(negOfs.buffer),
    /lump table exceeds file size/,
    "negative infotableofs",
  );

  // Table overruns file end (1 lump needs 32 bytes, only 16 remain)
  const overrun = new Uint8Array(28);
  overrun.set([0x57, 0x41, 0x44, 0x32], 0);
  new DataView(overrun.buffer).setInt32(4, 1, true);
  new DataView(overrun.buffer).setInt32(8, 12, true);
  assertThrows(
    () => wad.load(overrun.buffer),
    /lump table exceeds file size/,
    "truncated lump table",
  );
});
