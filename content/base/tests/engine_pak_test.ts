// Icaro's engine pak:
// what content/base/gen/engine_pak.ts builds and how src/fs/game_files.ts COM_AddEnginePak
// mounts it. The search path is module state with no reset, so the tests of
// this file share one and run in order.

import {
  assertEqual,
  assertExists,
  assertThrows,
} from "../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import { comArgsState } from "../../../src/console/args_state.ts";
import { comInit } from "../../../src/host/content_check.ts";
import { comSetContent } from "../../../src/console/args.ts";
import { quakeContent } from "../../../src/games/quake/content.ts";
import {
  COM_ENGINE_PAK_URL,
  comAddEnginePak,
  comAddPack,
  comAddVirtualFile,
  comFindFile,
  comLoadPackFile,
  comModDirs,
  comSearchPathLines,
} from "../../../src/fs/game_files.ts";
import { M_CONTINUE_PIC } from "../../../src/games/quake/menu.ts";
import { Base_Build, BASE_MODULE_FILE } from "../gen/build.ts";
import {
  ENGINE_PAK_BUDGET,
  EnginePak_Build,
  Picture_Parse,
} from "../gen/engine_pak.ts";
import { Pak_Write } from "../../../tools/formats/pak.ts";
import { Source_Get } from "../gen/lump.ts";
import { Base_ReadSources } from "../gen/sources.ts";

comSetContent(quakeContent);

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));
const URL_ = "https://icaro.test/" + COM_ENGINE_PAK_URL;

const sources = Base_ReadSources(BASE_DIR);
const built = EnginePak_Build(sources);

// The names in a pak's directory
function directory(pak: Uint8Array): string[] {
  const view = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  const ofs = view.getInt32(4, true);
  const len = view.getInt32(8, true);
  const names: string[] = [];
  for (let i = 0; i < len / 64; i++) {
    const field = pak.subarray(ofs + i * 64, ofs + i * 64 + 56);
    names.push(new TextDecoder().decode(field.subarray(0, field.indexOf(0))));
  }
  return names;
}

// Mounts what answer() gives for URL_, as the browser would fetch it
async function mount(answer: () => Response): Promise<boolean> {
  const fetch = globalThis.fetch;
  globalThis.fetch = () => Promise.resolve().then(answer);
  try {
    return await comAddEnginePak(URL_);
  } finally {
    globalThis.fetch = fetch;
  }
}

const serve = (bytes: Uint8Array<ArrayBuffer>) => () => new Response(bytes);

const text = (name: string): string | null => {
  const file = comFindFile(name);
  return file === null ? null : new TextDecoder().decode(file.data);
};

Deno.test("engine pak: every name is under icaro/, with no marker, in budget", () => {
  const names = directory(built);
  assertEqual(names.includes(M_CONTINUE_PIC), true, "the Continue row");
  for (const name of names) {
    // any pak outranks every loose file, so gfx/... would hide a mod's own
    assertEqual(name.startsWith("icaro/"), true, name);
  }
  assertEqual(names.includes(BASE_MODULE_FILE), false, "chooses no module");
  assertEqual(ENGINE_PAK_BUDGET, 256 * 1024, "the budget");
  assertEqual(built.byteLength <= ENGINE_PAK_BUDGET, true, "size");
  assertEqual(EnginePak_Build(sources).join(), built.join(), "same bytes");
});

Deno.test("engine pak: the builder refuses strays, and the base pak leaves its sources out", () => {
  const stray = new Map(sources).set("engine/stray.txt", new Uint8Array(1));
  assertThrows(
    () => EnginePak_Build(stray),
    /engine\/stray\.txt/,
    "a stray source",
  );
  const names = directory(Base_Build(sources));
  assertEqual(
    names.filter((n) => n.startsWith("engine") || n.startsWith("icaro/"))
      .join(),
    "",
    "nothing of the engine pak's in the base",
  );
});

Deno.test("engine pak: the Continue picture is a PNG of its source's pixels", async () => {
  const { width, height, rgba } = Picture_Parse(
    new TextDecoder().decode(Source_Get(sources, "engine/menu/continue.txt")),
  );
  assertEqual(width + "x" + height, "240x21", "size");

  const pack = comLoadPackFile("engine.pak", built.slice().buffer);
  comArgsState.comModified = false;
  const entry = pack.files.find((f) => f.name === M_CONTINUE_PIC);
  assertExists(pack.data, "the pak's bytes");
  assertExists(entry, M_CONTINUE_PIC);
  const png = new Uint8Array(pack.data, entry.filepos, entry.filelen);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assertEqual(view.getUint32(16) + "x" + view.getUint32(20), "240x21", "IHDR");
  assertEqual(png[25], 6, "RGBA");
  // the one IDAT chunk, after the signature and IHDR
  const idat = png.slice(41, 41 + view.getUint32(33));
  const raw = new Uint8Array(
    await new Response(
      new Blob([idat]).stream().pipeThrough(new DecompressionStream("deflate")),
    ).arrayBuffer(),
  );
  assertEqual(raw.length, (width * 4 + 1) * height, "scanlines");
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(
      y * (width * 4 + 1) + 1,
      (y + 1) * (width * 4 + 1),
    );
    assertEqual(
      row.join(),
      rgba.subarray(y * width * 4, (y + 1) * width * 4).join(),
      "row " + y,
    );
  }
});

Deno.test("engine pak: a missing or bad one is a warning, not a Sys_Error", async () => {
  const header = (dirofs: number, dirlen: number, length = 12) => {
    const bytes = new Uint8Array(length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 0x5041434b); // "PACK"
    view.setInt32(4, dirofs, true);
    view.setInt32(8, dirlen, true);
    return bytes;
  };
  const outside = header(12, 64, 76);
  new DataView(outside.buffer).setInt32(12 + 60, 1000, true); // filelen
  const cases = {
    "404": () => new Response("no", { status: 404 }),
    blocked: () => {
      throw new TypeError("Failed to fetch");
    },
    "not a pak": serve(new TextEncoder().encode("<!DOCTYPE html><html>")),
    empty: serve(new Uint8Array(0)),
    truncated: serve(built.slice(0, built.length - 1)),
    "odd directory": serve(header(12, 63, 76)),
    "too many files": serve(header(12, 2049 * 64, 12 + 2049 * 64)),
    "a file outside": serve(outside),
  };
  const before = comSearchPathLines().join();
  for (const [what, answer] of Object.entries(cases)) {
    assertEqual(await mount(answer), false, what);
  }
  assertEqual(
    await comAddEnginePak("no/such/engine.pak"),
    false,
    "no such file",
  );
  assertEqual(comSearchPathLines().join(), before, "nothing mounted");
  assertEqual(comArgsState.comModified, false, "com_modified");
  assertEqual(comFindFile(M_CONTINUE_PIC), null, "no picture");
});

// A pak of one file, mounted as a game's would be (its own path_id)
function gamePak(name: string, contents: string): void {
  const pak = Pak_Write([
    { name, data: new TextEncoder().encode(contents) },
  ]);
  const modified = comArgsState.comModified;
  const pack = comLoadPackFile("game.pak", pak.slice().buffer);
  comArgsState.comModified = modified;
  comAddPack(pack);
}

Deno.test("engine pak: mounted below everything, leaving com_modified and path_ids alone", async () => {
  // mounted before it, and still above it
  gamePak(M_CONTINUE_PIC, "an earlier pak's");

  comArgsState.comModified = false;
  assertEqual(await mount(serve(built)), true, "mounted");
  assertEqual(comArgsState.comModified, false, "unchanged");
  // shareware (no gfx/pop.lmp anywhere): id1 modified would be a Sys_Error
  comInit();
  assertExists(comArgsState.registered, "the registered cvar");
  assertEqual(comArgsState.registered.value, 0, "shareware");

  assertEqual(text(M_CONTINUE_PIC), "an earlier pak's", "below an earlier pak");
  gamePak(M_CONTINUE_PIC, "a later pak's");
  assertEqual(text(M_CONTINUE_PIC), "a later pak's", "below a later pak");
  // a mod's loose file is not hidden: the engine pak has no gfx/ names
  comAddVirtualFile("gfx/mainmenu.lmp", new TextEncoder().encode("loose"));
  assertEqual(text("gfx/mainmenu.lmp"), "loose", "loose file");

  // the first pak added above was the first path_id: id1's stays 1
  const paths = comSearchPathLines();
  const packs = paths.filter((line) => line.endsWith("files)"));
  const last = packs.at(-1);
  assertExists(last, "a mounted pak");
  assertEqual(last.includes("engine.pak"), true, "last: " + paths);
  assertEqual(comModDirs().join().includes("icaro"), false, "no game dir");
});

Deno.test("engine pak: it takes no path_id", () => {
  // the two game paks of the test above, and nothing for the engine's
  const pak = Pak_Write([{ name: "third", data: new Uint8Array(1) }]);
  const modified = comArgsState.comModified;
  comAddPack(comLoadPackFile("third.pak", pak.slice().buffer));
  comArgsState.comModified = modified;
  const third = comFindFile("third");
  assertExists(third, "third");
  assertEqual(third.pathId, 3, "third game pak");
});

Deno.test("engine pak: a true com_modified stays true; the same pak mounted as a game's sets it", async () => {
  comArgsState.comModified = true;
  try {
    assertEqual(await mount(serve(built)), true, "mounted");
    assertEqual(comArgsState.comModified, true, "stays true");
    // the exemption is COM_AddEnginePak's, not the pak's
    comArgsState.comModified = false;
    comLoadPackFile("engine.pak", built.slice().buffer);
    assertEqual(comArgsState.comModified, true, "unmarked pak");
  } finally {
    comArgsState.comModified = false;
  }
});
