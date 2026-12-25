// External entity and visibility files (QuakeSpasm gl_model.c
// Mod_LoadEntities and Mod_LoadVisibilityExternal). Every file here is
// synthetic.

import { handPack } from "../../support/hand_pack.ts";
import { assertBrush } from "../../support/model_parts.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import * as bspfile from "../../../src/sim/model/bspfile.ts";
import { modForName, modInit } from "../../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../../src/sim/model/known.ts";
import {
  comAddPack,
  comEnsureFile,
  comFindFile,
  comSetLooseFileBasePaths,
  comSetUserFiles,
} from "../../../src/fs/game_files.ts";
import { comEntFileCRCName } from "../../../src/fs/pak_format.ts";
import { cvarFindVar, cvarSet } from "../../../src/console/cvar.ts";
import { newServer, serverState } from "../../support/server_state.ts";
import { smallMap, writeMap } from "../../../tools/formats/synthetic_bsp.js";

await import("../../support/server_calls.ts");
await import("../../support/model_bind.ts");

modSetLoadClientAssets(false);
modInit();

const bytes = (text: string) => new TextEncoder().encode(text);

const EMBEDDED = '{\n"classname" "worldspawn"\n}\n';
const EXTERNAL = '{\n"classname" "worldspawn"\n"message" "external"\n}\n';
const OTHER = '{\n"classname" "worldspawn"\n"message" "other"\n}\n';

// Search paths only grow, so every test names its own map
let serial = 0;
const newName = () => "__ext" + (serial++);

// A game directory's path_id: larger for the ones searched first
const BASE_DIR = 1000;
const MOD_DIR = 1001;

function addFile(
  name: string,
  data: Uint8Array,
  pathId = BASE_DIR,
): void {
  comAddPack(
    handPack({
      files: [{ name: name, filepos: 0, filelen: data.length, data: null }],
      data: new Uint8Array(data).buffer,
    }),
    pathId,
  );
}

function makeBsp(bsp2 = false): Uint8Array<ArrayBuffer> {
  return writeMap(bsp2, { ...smallMap(), entities: EMBEDDED });
}

function addMap(name: string, pathId = BASE_DIR, bsp2 = false) {
  addFile("maps/" + name + ".bsp", makeBsp(bsp2), pathId);
}

const load = (name: string) => modForName("maps/" + name + ".bsp", true);

// The CRC-named file of makeBsp's entity lump
const crcName = (name: string) =>
  comEntFileCRCName("maps/" + name, bytes(EMBEDDED + "\0"));

function withCvar(name: string, value: string, fn: () => void): void {
  const cvar = cvarFindVar(name);
  assertExists(cvar, name);
  const old = cvar.string;
  cvarSet(name, value);
  try {
    fn();
  } finally {
    cvarSet(name, old);
  }
}

function withServerMap<T>(name: string, fn: () => T): T {
  const old = serverState.sv;
  serverState.sv = newServer({
    name,
    modelname: "maps/" + name + ".bsp",
  });
  try {
    return fn();
  } finally {
    serverState.sv = old;
  }
}

Deno.test("COM_EntFileCRCName is the entity lump's CRC without its last byte", () => {
  // CRC-16/CCITT-FALSE's check value, as crc.c computes it
  assertEqual(
    comEntFileCRCName("maps/a", bytes("123456789\0")),
    "maps/a@29b1.ent",
    "crc name",
  );
  assertEqual(
    comEntFileCRCName("maps/a", new Uint8Array(0)),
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
function visEntry(
  name: string,
  opts: { vis?: Uint8Array; leafs?: Uint8Array; filelen?: number } = {},
): Uint8Array<ArrayBuffer> {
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

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let ofs = 0;
  for (const part of parts) {
    out.set(part, ofs);
    ofs += part.length;
  }
  return out;
}

function assertPatched(mod: Model, message: string): void {
  assertBrush(mod);
  assertEqual(mod.visdata?.length, VIS.length, message + ": visdata");
  assertEqual(mod.visdata?.[0], VIS[0], message + ": vis byte");
  assertEqual(mod.leafs.length, 3, message + ": leafs");
  const { contents, ambientSoundLevel, visofs } = mod.leafs;
  assertEqual(contents[2], bspfile.CONTENTS_LAVA, message + ": contents");
  assertEqual(ambientSoundLevel[2 * 4], 42, message + ": ambient");
  assertEqual(visofs[2], 1, message + ": visofs");
  assertEqual(mod.nodes.children[2], ~2, message + ": node child");
}

function assertEmbedded(mod: Model, message: string): void {
  assertBrush(mod);
  assertEqual(mod.visdata, null, message + ": visdata");
  assertEqual(mod.leafs.contents[2], bspfile.CONTENTS_WATER, message);
  assertEqual(mod.leafs.ambientSoundLevel[2 * 4], 9, message + ": ambient");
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
  const cases: Record<string, (name: string) => Uint8Array> = {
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
  let filepos = 0;
  const files = Object.entries(entries).map(([entry, value]) => {
    const file = {
      name: entry,
      filepos: filepos,
      filelen: value.length,
      data: null,
      bytes: value,
    };
    filepos += value.length;
    return file;
  });
  // as in a browser: no synchronous reads
  comAddPack(
    handPack({
      files: files,
      data: null,
      filename: "lazy.pak",
      reader: {
        read: (pos) => {
          const file = files.find((f) => f.filepos === pos);
          assertExists(file);
          return Promise.resolve(file.bytes);
        },
        readSync: null,
      },
    }),
    BASE_DIR,
  );

  assertEqual(comFindFile(crcName(name)), null, "not fetched yet");
  assertEqual(await comEnsureFile("maps/" + name + ".bsp"), true, "map");
  assertEqual(load(name).entities, EXTERNAL, "entities");
});

Deno.test("COM_EnsureFile fetches a loose map's loose .ent and .vis", async () => {
  const name = newName();
  const crc = newName();
  const file = (data: Uint8Array<ArrayBuffer>) => new Blob([data]);
  comSetUserFiles(
    new Map([
      ["mem/maps/" + name + ".bsp", file(makeBsp())],
      ["mem/maps/" + name + ".ent", file(bytes(EXTERNAL))],
      ["mem/maps/" + name + ".vis", file(visEntry(name))],
      ["mem/maps/" + crc + ".bsp", file(makeBsp())],
      ["mem/" + crcName(crc), file(bytes(OTHER))],
    ]),
  );
  comSetLooseFileBasePaths(["mod/", "mem/"]);
  try {
    await comEnsureFile("maps/" + name + ".bsp");
    await comEnsureFile("maps/" + crc + ".bsp");
    const mod = withServerMap(name, () => load(name));
    assertEqual(mod.entities, EXTERNAL, "loose .ent");
    assertPatched(mod, "loose .vis");
    assertEqual(load(crc).entities, OTHER, "loose @crc.ent");
  } finally {
    comSetUserFiles(new Map());
    comSetLooseFileBasePaths(["static/"]);
  }
});
