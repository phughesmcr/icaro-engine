// A game directory's loose progs.dat and csprogs.dat take common.c's place in
// the search path: its paks, then the loose file, then the directory below.
// The directories are built in a temp directory: no pak may be tracked.

import {
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_AddVirtualFile,
  COM_FileExists,
  COM_LoadFileAsString,
  COM_SetUserFiles,
} from "../src/core/pak.ts";
import { com_args_state } from "../src/core/com_args_state.ts";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

// A pack of files, a map of name to text
function makePak(files) {
  const enc = new TextEncoder();
  const entries = Object.entries(files).map((
    [name, text],
  ) => [name, enc.encode(text)]);
  const dirofs = entries.reduce((size, [, data]) => size + data.length, 12);
  const out = new Uint8Array(dirofs + entries.length * 64);
  const view = new DataView(out.buffer);
  out.set(enc.encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, entries.length * 64, true);
  let pos = 12;
  entries.forEach(([name, data], i) => {
    const entry = dirofs + i * 64;
    out.set(data, pos);
    out.set(enc.encode(name), entry);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, data.length, true);
    pos += data.length;
  });
  return out;
}

const tmp = await Deno.makeTempDir({ prefix: "pak_gamedir_loose_" });

/** Writes <tmp>/<name>/pak0.pak holding packed, and the loose files beside it */
async function gameDir(name, packed, loose = {}) {
  const dir = tmp + "/" + name;
  await Deno.mkdir(dir);
  await Deno.writeFile(dir + "/pak0.pak", makePak(packed));
  for (const [file, text] of Object.entries(loose)) {
    await Deno.writeTextFile(dir + "/" + file, text);
  }
  return dir;
}

/** The search path's progs.dat and csprogs.dat, as text */
function progs() {
  return [
    COM_LoadFileAsString("progs.dat"),
    COM_LoadFileAsString("csprogs.dat"),
  ].join(", ");
}

// Test paks are not the original pak0
const wasModified = com_args_state.com_modified;

// The search path only grows, so the tests run in order

Deno.test("loose progs: a directory's paks beat its own loose file", async () => {
  const id1 = await gameDir("id1", { "progs.dat": "id1 pak" }, {
    "progs.dat": "id1 loose",
    "other.dat": "id1 other",
  });
  await COM_AddPakSequence(id1 + "/pak0.pak");
  assertEqual(progs(), "id1 pak, ", "id1");
});

Deno.test("loose progs: a mod's loose files beat the paks below", async () => {
  const mod = await gameDir("mod", { "a.txt": "mod" }, {
    "progs.dat": "mod loose",
    "csprogs.dat": "mod hud",
  });
  await COM_AddGameDirectory(mod);
  assertEqual(progs(), "mod loose, mod hud", "mod");
  assertEqual(
    COM_FileExists("progs.dat"),
    COM_FileExists("a.txt"),
    "the loose file has its directory's path_id",
  );
  // a loose file of any other name still comes after every pak
  COM_AddVirtualFile("a.txt", new TextEncoder().encode("loose"));
  assertEqual(COM_LoadFileAsString("a.txt"), "mod", "other names unchanged");
});

Deno.test("loose progs: a higher directory's pak beats a lower loose file", async () => {
  const upper = await gameDir("upper", { "progs.dat": "upper pak" }, {
    "progs.dat": "upper loose",
  });
  await COM_AddGameDirectory(upper);
  assertEqual(progs(), "upper pak, mod hud", "upper");
});

Deno.test("loose progs: a web server's page for a missing file is no file", async () => {
  const soft = await gameDir("soft", { "b.txt": "soft" }, {
    "progs.dat": "<!doctype html>",
    "csprogs.dat": "<!doctype html>",
  });
  await COM_AddGameDirectory(soft);
  assertEqual(progs(), "upper pak, mod hud", "soft 404");
});

Deno.test("loose progs: the player's stored file is read first", async () => {
  const stored = await gameDir("stored", { "c.txt": "stored" });
  COM_SetUserFiles(
    new Map([[
      (stored + "/csprogs.dat").toLowerCase(),
      new Blob(["stored hud"]),
    ]]),
  );
  try {
    await COM_AddGameDirectory(stored);
    assertEqual(progs(), "upper pak, stored hud", "stored");
  } finally {
    COM_SetUserFiles(new Map());
  }
});

Deno.test("loose progs: remove the directories", async () => {
  com_args_state.com_modified = wasModified;
  await Deno.remove(tmp, { recursive: true });
});
