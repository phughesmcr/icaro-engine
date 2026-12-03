// External entity and visibility files (QuakeSpasm gl_model.c
// Mod_LoadEntities and Mod_LoadVisibilityExternal). Every file here is
// synthetic.

import * as bspfile from "../src/core/bspfile.ts";
import { Mod_ForName, Mod_Init } from "../src/core/model.ts";
import { Mod_SetLoadClientAssets } from "../src/core/mod_shared.ts";
import {
  COM_AddPack,
  COM_EnsureFile,
  COM_EntFileCRCName,
  COM_FindFile,
  COM_SetLooseFileBasePaths,
  COM_SetUserFiles,
} from "../src/core/pak.ts";
import { Cvar_FindVar, Cvar_Set } from "../src/core/cvar.ts";
import { server_context } from "../src/core/server_context.ts";
import { smallMap, writeMap } from "../tools/base/synthetic_bsp.js";

Mod_SetLoadClientAssets(false);
Mod_Init();

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const bytes = (text) => new TextEncoder().encode(text);

const EMBEDDED = '{\n"classname" "worldspawn"\n}\n';
const EXTERNAL = '{\n"classname" "worldspawn"\n"message" "external"\n}\n';
const OTHER = '{\n"classname" "worldspawn"\n"message" "other"\n}\n';

// Search paths only grow, so every test names its own map
let serial = 0;
const newName = () => "__ext" + (serial++);

// A game directory's path_id: larger for the ones searched first
const BASE_DIR = 1000;
const MOD_DIR = 1001;

function addFile(name, data, path_id = BASE_DIR) {
  COM_AddPack(
    {
      files: [{ name: name, filepos: 0, filelen: data.length, data: null }],
      data: new Uint8Array(data).buffer,
    },
    path_id,
  );
}

function makeBsp(bsp2 = false) {
  const map = smallMap();
  map.entities = EMBEDDED;
  return writeMap(bsp2, map);
}

function addMap(name, path_id = BASE_DIR, bsp2 = false) {
  addFile("maps/" + name + ".bsp", makeBsp(bsp2), path_id);
}

const load = (name) => Mod_ForName("maps/" + name + ".bsp", true);

// The CRC-named file of makeBsp's entity lump
const crcName = (name) =>
  COM_EntFileCRCName("maps/" + name, bytes(EMBEDDED + "\0"));

function withCvar(name, value, fn) {
  const old = Cvar_FindVar(name).string;
  Cvar_Set(name, value);
  try {
    fn();
  } finally {
    Cvar_Set(name, old);
  }
}

function withServerMap(name, fn) {
  const old = server_context.sv;
  server_context.sv = { name: name, modelname: "maps/" + name + ".bsp" };
  try {
    return fn();
  } finally {
    server_context.sv = old;
  }
}

Deno.test("external_ents and external_vis default to 1 and are archived", () => {
  for (const name of ["external_ents", "external_vis"]) {
    assertEqual(Cvar_FindVar(name).string, "1", name);
    assertEqual(Cvar_FindVar(name).archive, true, name + " archive");
  }
});

Deno.test("COM_EntFileCRCName is the entity lump's CRC without its last byte", () => {
  // CRC-16/CCITT-FALSE's check value, as crc.c computes it
  assertEqual(
    COM_EntFileCRCName("maps/a", bytes("123456789\0")),
    "maps/a@29b1.ent",
    "crc name",
  );
  assertEqual(
    COM_EntFileCRCName("maps/a", new Uint8Array(0)),
    "maps/a@0000.ent",
    "empty lump",
  );
});

Deno.test("Mod_LoadEntities takes maps/<name>.ent over the BSP's entities", () => {
  const name = newName();
  addMap(name);
  addFile("maps/" + name + ".ent", bytes(EXTERNAL + "\0junk"));
  assertEqual(load(name).entities, EXTERNAL, "entities");
});

Deno.test("Mod_LoadEntities tries maps/<name>@<crc>.ent first", () => {
  const name = newName();
  addMap(name);
  addFile("maps/" + name + ".ent", bytes(OTHER));
  addFile(crcName(name), bytes(EXTERNAL));
  assertEqual(load(name).entities, EXTERNAL, "entities");
});

Deno.test("Mod_LoadEntities ignores an .ent from an earlier game directory", () => {
  const earlier = newName();
  addFile("maps/" + earlier + ".ent", bytes(EXTERNAL), BASE_DIR);
  addMap(earlier, MOD_DIR);
  assertEqual(load(earlier).entities, EMBEDDED, "earlier directory");

  const later = newName();
  addMap(later, BASE_DIR);
  addFile("maps/" + later + ".ent", bytes(EXTERNAL), MOD_DIR);
  assertEqual(load(later).entities, EXTERNAL, "later directory");
});

Deno.test("external_ents 0 keeps the BSP's entities", () => {
  const name = newName();
  addMap(name);
  addFile("maps/" + name + ".ent", bytes(EXTERNAL));
  withCvar("external_ents", "0", () => {
    assertEqual(load(name).entities, EMBEDDED, "entities");
  });
});

// Two compressed vis bytes and leafs unlike smallMap's: the contents of leaf 2
// are lava instead of water
const VIS = new Uint8Array([0x03, 0x01]);

function extLeafs(count = 3, firstmark = 0, extra = 0) {
  const out = new Uint8Array(count * 28 + extra);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) {
    const o = i * 28;
    const contents = [
      bspfile.CONTENTS_SOLID,
      bspfile.CONTENTS_EMPTY,
      bspfile.CONTENTS_LAVA,
    ][i % 3];
    view.setInt32(o, contents, true);
    view.setInt32(o + 4, i === 0 ? -1 : i - 1, true); // visofs
    view.setUint16(o + 20, i === 0 ? 0 : firstmark, true);
    view.setUint16(o + 22, i === 0 ? 0 : 1, true);
    out[o + 24] = 40 + i; // ambient_level[0]
  }
  return out;
}

// One vispatch_t entry for maps/<name>.bsp
function visEntry(name, opts = {}) {
  const vis = opts.vis !== undefined ? opts.vis : VIS;
  const leafs = opts.leafs !== undefined ? opts.leafs : extLeafs();
  const len = 8 + vis.length + leafs.length;
  const out = new Uint8Array(36 + len);
  const view = new DataView(out.buffer);
  out.set(bytes(name + ".bsp"), 0);
  view.setInt32(32, opts.filelen !== undefined ? opts.filelen : len, true);
  view.setInt32(36, vis.length, true);
  out.set(vis, 40);
  view.setInt32(40 + vis.length, leafs.length, true);
  out.set(leafs, 44 + vis.length);
  return out;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let ofs = 0;
  for (const part of parts) {
    out.set(part, ofs);
    ofs += part.length;
  }
  return out;
}

function assertPatched(mod, message) {
  assertEqual(mod.visdata.length, VIS.length, message + ": visdata");
  assertEqual(mod.visdata[0], VIS[0], message + ": vis byte");
  assertEqual(mod.leafs.length, 3, message + ": leafs");
  const leaf = mod.leafs[2];
  assertEqual(leaf.contents, bspfile.CONTENTS_LAVA, message + ": contents");
  assertEqual(leaf.ambient_sound_level[0], 42, message + ": ambient");
  assertEqual(leaf.compressed_vis, mod.visdata, message + ": compressed_vis");
  assertEqual(leaf.compressed_vis_offset, 1, message + ": visofs");
  assertEqual(mod.nodes[1].children[0], leaf, message + ": node child");
}

function assertEmbedded(mod, message) {
  assertEqual(mod.visdata, null, message + ": visdata");
  assertEqual(mod.leafs[2].contents, bspfile.CONTENTS_WATER, message);
  assertEqual(mod.leafs[2].ambient_sound_level[0], 9, message + ": ambient");
}

Deno.test("a .vis replaces the server map's visibility and leafs", () => {
  const name = newName();
  addMap(name);
  addFile("maps/" + name + ".vis", visEntry(name));
  assertPatched(withServerMap(name, () => load(name)), "maps/<name>.vis");
});

Deno.test("<gamedir>.vis is searched for the map's entry", () => {
  const name = newName();
  addMap(name);
  // the entry's name matches without regard to case
  addFile(
    "id1.vis",
    concat(
      visEntry("other", { vis: new Uint8Array(5) }),
      visEntry(name.toUpperCase()),
    ),
  );
  assertPatched(withServerMap(name, () => load(name)), "id1.vis");
});

Deno.test("a .vis is only for the server's BSP29 world with external_vis on", () => {
  const client = newName();
  addMap(client);
  addFile("maps/" + client + ".vis", visEntry(client));
  assertEmbedded(withServerMap("start", () => load(client)), "another map");

  const off = newName();
  addMap(off);
  addFile("maps/" + off + ".vis", visEntry(off));
  withCvar("external_vis", "0", () => {
    assertEmbedded(withServerMap(off, () => load(off)), "external_vis 0");
  });

  const wide = newName();
  addMap(wide, BASE_DIR, true);
  addFile("maps/" + wide + ".vis", visEntry(wide));
  assertEmbedded(withServerMap(wide, () => load(wide)), "BSP2");

  const lower = newName();
  addFile("maps/" + lower + ".vis", visEntry(lower), BASE_DIR);
  addMap(lower, MOD_DIR);
  assertEmbedded(withServerMap(lower, () => load(lower)), "earlier directory");
});

Deno.test("a bad .vis falls back to the BSP's visibility and leafs", () => {
  const cases = {
    "bad entry length": (name) => visEntry(name, { filelen: 0 }),
    "no entry for the map": () => visEntry("other"),
    "short header": () => new Uint8Array(20),
    truncated: (name) => visEntry(name).subarray(0, 60),
    "no vis data": (name) => visEntry(name, { vis: new Uint8Array(0) }),
    "no leafs": (name) => visEntry(name, { leafs: new Uint8Array(0) }),
    "funny leaf size": (name) => visEntry(name, { leafs: extLeafs(3, 0, 1) }),
    "too few leafs": (name) => visEntry(name, { leafs: extLeafs(2) }),
    "bad marksurfaces": (name) => visEntry(name, { leafs: extLeafs(3, 3) }),
  };
  for (const [what, make] of Object.entries(cases)) {
    const name = newName();
    addMap(name);
    addFile("maps/" + name + ".vis", make(name));
    assertEmbedded(withServerMap(name, () => load(name)), what);
  }
});

Deno.test("COM_EnsureFile fetches a lazy pak's .ent files with the map", async () => {
  const name = newName();
  const entries = {
    ["maps/" + name + ".bsp"]: makeBsp(),
    ["maps/" + name + ".ent"]: bytes(OTHER),
    [crcName(name)]: bytes(EXTERNAL),
  };
  const data = Object.values(entries);
  let filepos = 0;
  const files = Object.entries(entries).map(([entry, value], i) => {
    const file = {
      name: entry,
      filepos: filepos,
      filelen: value.length,
      data: null,
      index: i,
    };
    filepos += value.length;
    return file;
  });
  // as in a browser: no synchronous reads
  COM_AddPack(
    {
      files: files,
      data: null,
      filename: "lazy.pak",
      reader: {
        read: (pos) =>
          Promise.resolve(data[files.find((f) => f.filepos === pos).index]),
        readSync: null,
      },
    },
    BASE_DIR,
  );

  assertEqual(COM_FindFile(crcName(name)), null, "not fetched yet");
  assertEqual(await COM_EnsureFile("maps/" + name + ".bsp"), true, "map");
  assertEqual(load(name).entities, EXTERNAL, "entities");
});

Deno.test("COM_EnsureFile fetches a loose map's loose .ent and .vis", async () => {
  const name = newName();
  const crc = newName();
  const file = (data) => new Blob([data]);
  COM_SetUserFiles(
    new Map([
      ["mem/maps/" + name + ".bsp", file(makeBsp())],
      // a web host's index.html in place of a missing file
      ["mod/maps/" + name + ".ent", file(bytes("<!doctype html>"))],
      ["mem/maps/" + name + ".ent", file(bytes(EXTERNAL))],
      ["mem/maps/" + name + ".vis", file(visEntry(name))],
      ["mem/maps/" + crc + ".bsp", file(makeBsp())],
      ["mem/" + crcName(crc), file(bytes(OTHER))],
    ]),
  );
  COM_SetLooseFileBasePaths(["mod/", "mem/"]);
  try {
    await COM_EnsureFile("maps/" + name + ".bsp");
    await COM_EnsureFile("maps/" + crc + ".bsp");
    const mod = withServerMap(name, () => load(name));
    assertEqual(mod.entities, EXTERNAL, "loose .ent");
    assertPatched(mod, "loose .vis");
    assertEqual(load(crc).entities, OTHER, "loose @crc.ent");
  } finally {
    COM_SetUserFiles(new Map());
    COM_SetLooseFileBasePaths(["static/"]);
  }
});
