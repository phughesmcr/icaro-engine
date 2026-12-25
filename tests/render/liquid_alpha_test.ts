// QuakeSpasm's per-liquid alpha: r_lavaalpha, r_slimealpha, r_telealpha
// (0 falls back to r_wateralpha) and the worldspawn _wateralpha keys.

import { assertEqual } from "../support/assert.ts";
import { handPack } from "../support/hand_pack.ts";
import { makeModel } from "../support/render_fakes.ts";
import type { CvarDesc } from "../../src/platform/cvar_desc.ts";
import type { Model } from "../../src/sim/model/types.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");
const { liquidAlpha, liquidAlphaLoad, liquidAlphaUpdate } = await import(
  "../../src/render/frontend/liquid_alpha.ts"
);
const types_mod = await import("../../src/sim/model/types_brush.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const { modLiquidFlagFromName } = await import(
  "../../src/sim/model/bsp_geometry.ts"
);
const { cl } = await import("../../src/client/session.ts");
const {
  r_lavaalpha,
  r_novis,
  r_slimealpha,
  r_telealpha,
  r_wateralpha,
} = await import(
  "../../src/render/frontend/refdef.ts"
);
const bspfile = await import("../../src/sim/model/bspfile.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const { conSetPrintFunctions } = await import("../../src/console/print.ts");
const { TR_BindClient } = await import("../support/render_bind.ts");
await import("../support/model_bind.ts");
TR_BindClient();

const water = { flags: types_mod.SURF_DRAWTURB | types_mod.SURF_DRAWWATER };
const lava = { flags: types_mod.SURF_DRAWTURB | types_mod.SURF_DRAWLAVA };
const slime = { flags: types_mod.SURF_DRAWTURB | types_mod.SURF_DRAWSLIME };
const tele = { flags: types_mod.SURF_DRAWTURB | types_mod.SURF_DRAWTELE };

const ALL_LIQUIDS = types_mod.SURF_DRAWWATER | types_mod.SURF_DRAWLAVA |
  types_mod.SURF_DRAWSLIME | types_mod.SURF_DRAWTELE;

function setCvar(cvar: CvarDesc, value: number): void {
  cvar.value = value;
  cvar.string = String(value);
}

/** The alpha a view gives a surface's liquid. */
function alphaOf(surf: { flags: number }): number {
  liquidAlphaUpdate();
  return liquidAlpha(surf.flags);
}

// Runs fn with a fresh world (entities string) and the cvars restored after.
function withWorld(
  entities: string | null,
  fn: (world: Model) => void,
): void {
  const cvars = [
    r_wateralpha,
    r_lavaalpha,
    r_slimealpha,
    r_telealpha,
  ];
  const saved = cvars.map((c) => c.value);
  const oldWorld = cl.worldmodel;
  try {
    const world = makeModel({ entities, contentstransparent: ALL_LIQUIDS });
    cl.worldmodel = world;
    liquidAlphaLoad(world);
    fn(world);
  } finally {
    cl.worldmodel = oldWorld;
    cvars.forEach((c, i) => setCvar(c, saved[i]));
  }
}

Deno.test("liquid textures get their SURF_DRAW* flag by name", () => {
  assertEqual(
    modLiquidFlagFromName("*lava1"),
    types_mod.SURF_DRAWLAVA,
    "lava",
  );
  assertEqual(
    modLiquidFlagFromName("*slime0"),
    types_mod.SURF_DRAWSLIME,
    "slime",
  );
  assertEqual(
    modLiquidFlagFromName("*teleport"),
    types_mod.SURF_DRAWTELE,
    "tele",
  );
  assertEqual(
    modLiquidFlagFromName("*water1"),
    types_mod.SURF_DRAWWATER,
    "water",
  );
  assertEqual(
    modLiquidFlagFromName("*04water"),
    types_mod.SURF_DRAWWATER,
    "other",
  );
  for (const c of [r_lavaalpha, r_slimealpha, r_telealpha]) {
    assertEqual(c.string, "0", c.name + " defaults to 0");
  }
});

Deno.test("by default every liquid uses r_wateralpha, as in GLQuake", () => {
  withWorld('{\n"classname" "worldspawn"\n}', () => {
    setCvar(r_wateralpha, 1);
    for (const s of [water, lava, slime, tele]) {
      assertEqual(alphaOf(s), 1, "opaque");
    }

    setCvar(r_wateralpha, 0.5);
    for (const s of [water, lava, slime, tele]) {
      assertEqual(alphaOf(s), 0.5, "r_wateralpha");
    }
  });
});

Deno.test("per-liquid cvars override r_wateralpha", () => {
  withWorld('{\n"classname" "worldspawn"\n}', () => {
    setCvar(r_wateralpha, 0.5);
    setCvar(r_lavaalpha, 1);
    setCvar(r_telealpha, 0.25);
    assertEqual(alphaOf(water), 0.5, "water");
    assertEqual(alphaOf(lava), 1, "lava");
    assertEqual(alphaOf(tele), 0.25, "tele");
    assertEqual(
      alphaOf(slime),
      0.5,
      "slime falls back",
    );
  });
});

Deno.test("worldspawn keys set the map alpha until a cvar changes", () => {
  setCvar(r_wateralpha, 1);
  withWorld(
    '{\n"classname" "worldspawn"\n"_wateralpha" "0.4"\n"lavaalpha" "0.8"\n}\n{\n"wateralpha" "0.1"\n}',
    () => {
      assertEqual(alphaOf(water), 0.4, "_wateralpha");
      assertEqual(alphaOf(lava), 0.8, "lavaalpha");
      assertEqual(
        alphaOf(slime),
        1,
        "slime falls back to r_wateralpha",
      );

      // setting the cvar overrides the map (QS's cvar callback)
      setCvar(r_wateralpha, 0.6);
      assertEqual(alphaOf(water), 0.6, "cvar wins");
      assertEqual(
        alphaOf(lava),
        0.8,
        "lava keeps the map value",
      );
      assertEqual(
        alphaOf(slime),
        0.6,
        "fallback follows the cvar",
      );
    },
  );

  // a new map reparses its own worldspawn
  withWorld('{\n"classname" "worldspawn"\n}', () => {
    setCvar(r_wateralpha, 1);
    assertEqual(alphaOf(water), 1, "next map");
  });
});

// Ironwail gl_rmisc.c R_ParseWorldspawn: the keys apply whatever the vis.
Deno.test("worldspawn keys apply to liquids the vis can't see through", () => {
  setCvar(r_wateralpha, 1);
  withWorld('{\n"_wateralpha" "0.4"\n"_lavaalpha" "0.3"\n}', (world) => {
    world.contentstransparent = types_mod.SURF_DRAWLAVA; // water isn't vised
    assertEqual(
      alphaOf(water),
      0.4,
      "unvised water takes the key",
    );
    assertEqual(alphaOf(lava), 0.3, "vised lava");
  });
});

// Ironwail gl_rmisc.c R_ParseWorldspawn: at map load the cvars apply only to
// liquids the vis sees through; a cvar set during the map applies to all.
Deno.test("liquid cvars at map load apply only to liquids the vis sees through", () => {
  withWorld('{\n"classname" "worldspawn"\n}', (world) => {
    // set before the first lookup, so the map's parse sees them
    world.contentstransparent = types_mod.SURF_DRAWLAVA; // only lava is vised
    setCvar(r_wateralpha, 0.5);
    setCvar(r_lavaalpha, 0.25);
    setCvar(r_telealpha, 0.75);
    assertEqual(
      alphaOf(water),
      1,
      "unvised water stays opaque",
    );
    assertEqual(
      alphaOf(tele),
      1,
      "unvised tele stays opaque",
    );
    assertEqual(
      alphaOf(slime),
      1,
      "unvised slime stays opaque",
    );
    assertEqual(
      alphaOf(lava),
      0.25,
      "vised lava takes r_lavaalpha",
    );

    // R_SetWateralpha_f and its siblings only warn about the vis
    setCvar(r_wateralpha, 0.6);
    setCvar(r_telealpha, 0.4);
    assertEqual(
      alphaOf(water),
      0.6,
      "cvar change applies to water",
    );
    assertEqual(
      alphaOf(tele),
      0.4,
      "cvar change applies to tele",
    );
    assertEqual(
      alphaOf(slime),
      1,
      "slime keeps its map value",
    );
  });

  // the next unvised map is gated again
  withWorld('{\n"classname" "worldspawn"\n}', (world) => {
    world.contentstransparent = 0;
    setCvar(r_wateralpha, 0.5);
    assertEqual(alphaOf(water), 1, "next unvised map");
  });
});

Deno.test("a map without entities drops the last map's worldspawn alpha", () => {
  setCvar(r_wateralpha, 1);
  withWorld('{\n"_wateralpha" "0.4"\n}', () => {
    assertEqual(alphaOf(water), 0.4, "first map");
  });
  withWorld(null, () => {
    assertEqual(
      alphaOf(water),
      1,
      "next map has no entities",
    );
  });
});

// modCheckWaterVis on a tiny BSP: leaf 1 is slime and sees leaf 2 (empty),
// leaves 3 and 4 are lava and see only lava, and there is no water.
// extraLeafs appends leafs past visleafs (as submodels' leafs are), and vis
// replaces the vis lump.

function buildBsp(lumps: Uint8Array[]): Uint8Array {
  const header = 4 + bspfile.HEADER_LUMPS * 8;
  let size = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    size += (lumps[i] !== undefined) ? (lumps[i].length + 3) & ~3 : 0;
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, bspfile.BSPVERSION, true);

  let ofs = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    const lump = lumps[i];
    const len = lump !== undefined ? lump.length : 0;
    view.setInt32(4 + i * 8, len > 0 ? ofs : 0, true);
    view.setInt32(4 + i * 8 + 4, len, true);
    if (len > 0) {
      bytes.set(lump, ofs);
      ofs += (len + 3) & ~3;
    }
  }

  return bytes;
}

function lump(size: number, fill: (view: DataView) => void): Uint8Array {
  const out = new Uint8Array(size);
  fill(new DataView(out.buffer));
  return out;
}

function waterVisBsp(extraLeafs = 0, vis = [0x02, 0x04]): Uint8Array {
  const lumps: Uint8Array[] = [];
  lumps[bspfile.LUMP_PLANES] = lump(20, (v) => v.setFloat32(0, 1, true));
  // [ contents, visofs ]
  // leaf 4 is lava too and sees only leaf 3 (lava)
  const leafs = [
    [bspfile.CONTENTS_SOLID, -1],
    [bspfile.CONTENTS_SLIME, 0],
    [bspfile.CONTENTS_EMPTY, -1],
    [bspfile.CONTENTS_LAVA, 1],
    [bspfile.CONTENTS_LAVA, 1],
  ];
  const visleafs = leafs.length - 1;
  for (let i = 0; i < extraLeafs; i++) {
    leafs.push([bspfile.CONTENTS_EMPTY, -1]);
  }
  lumps[bspfile.LUMP_LEAFS] = lump(
    leafs.length * 28,
    (v) =>
      leafs.forEach((l, i) => {
        v.setInt32(i * 28, l[0], true);
        v.setInt32(i * 28 + 4, l[1], true);
      }),
  );
  // leaf 1 sees leaf 2 (bit 1); leaves 3 and 4 see leaf 3 (bit 2)
  lumps[bspfile.LUMP_VISIBILITY] = new Uint8Array(vis);
  lumps[bspfile.LUMP_NODES] = lump(24, (v) => {
    v.setUint16(4, 0xffff, true);
    v.setUint16(6, 0xfffe, true);
  });
  lumps[bspfile.LUMP_CLIPNODES] = lump(8, (v) => {
    v.setUint16(4, 0xffff, true);
    v.setUint16(6, 0xfffe, true);
  });
  lumps[bspfile.LUMP_MODELS] = lump(64, (v) => {
    for (let j = 0; j < 3; j++) {
      v.setFloat32(j * 4, -64, true);
      v.setFloat32(12 + j * 4, 64, true);
    }

    v.setInt32(52, visleafs, true);
  });
  return buildBsp(lumps);
}

function loadWaterVisBsp(name: string, extraLeafs = 0, vis?: number[]): Model {
  const bytes = waterVisBsp(extraLeafs, vis);
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  return model_mod.modForName(name, true);
}

Deno.test("Mod_CheckWaterVis finds the liquids the vis sees through", () => {
  const mod = loadWaterVisBsp("maps/__watervis.bsp");
  assertEqual(
    mod.contentstransparent & types_mod.SURF_DRAWSLIME,
    types_mod.SURF_DRAWSLIME,
    "slime sees out",
  );
  assertEqual(
    mod.contentstransparent & types_mod.SURF_DRAWLAVA,
    0,
    "lava sees only lava",
  );
  assertEqual(
    mod.contentstransparent &
      (types_mod.SURF_DRAWWATER | types_mod.SURF_DRAWTELE),
    types_mod.SURF_DRAWWATER | types_mod.SURF_DRAWTELE,
    "liquids the map lacks count as see-through",
  );
});

// Every map has more leafs than visleafs (submodels' leafs have no vis), so
// a PVS row sized from all the leafs runs on into the next leaf's data. Here
// 17 leafs make a 3-byte row and 4 visleafs a 1-byte one; decoding leaf 1 on
// past its byte reaches leaf 3's data and then a zero run of 9 bytes.
Deno.test("Mod_CheckWaterVis sizes PVS rows from visleafs, not all the leafs", () => {
  const printed: string[] = [];
  conSetPrintFunctions((msg) => printed.push(msg), () => {});
  try {
    const mod = loadWaterVisBsp("maps/__watervis_rows.bsp", 12, [
      0x02,
      0x04,
      0x00,
      0x09,
    ]);
    assertEqual(mod.numleafs, 4, "world numleafs is visleafs");
    assertEqual(
      printed.filter((m) => m.includes("Mod_DecompressVis")).length,
      0,
      "vis warnings",
    );
    assertEqual(mod.viswarn, false, "viswarn");
    assertEqual(
      mod.contentstransparent & types_mod.SURF_DRAWSLIME,
      types_mod.SURF_DRAWSLIME,
      "slime sees out",
    );
    assertEqual(
      mod.contentstransparent & types_mod.SURF_DRAWLAVA,
      0,
      "lava sees only lava",
    );
  } finally {
    conSetPrintFunctions(null, null);
  }
});

Deno.test("Mod_CheckWaterVis with r_novis set counts every liquid as see-through", () => {
  const old = r_novis.value;
  try {
    r_novis.value = 1;
    const mod = loadWaterVisBsp("maps/__watervis_novis.bsp");
    assertEqual(mod.contentstransparent, ALL_LIQUIDS, "all liquids");
  } finally {
    r_novis.value = old;
  }
});

Deno.test("water opacity, shadows and r_novis are saved, as in QuakeSpasm", async () => {
  const { r_shadows } = await import("../../src/render/frontend/refdef.ts");
  for (const cvar of [r_wateralpha, r_shadows, r_novis]) {
    assertEqual(cvar.archive, true, cvar.name);
  }
});
