// Loading refuses BSP trees that a walk never ends in or leaves. Every map here
// is synthetic, and no looping one is walked: a hull walk of one never returns.

import { assertEquals, assertThrows } from "@std/assert";
import { handPack } from "../../support/hand_pack.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { TR_BindClient } = await import("../../support/render_bind.ts");
TR_BindClient();

const { modForName } = await import("../../../src/sim/model/load.ts");
const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../../src/sim/model/bspfile.ts"
);
const { smallMap, writeMap } = await import(
  "../../../tools/formats/synthetic_bsp.js"
);
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { svHullPointContents } = await import(
  "../../../src/sim/world_hull.ts"
);
await import("../../support/model_bind.ts");

type SyntheticMap = ReturnType<typeof smallMap>;

const FORMATS = [false, "2psb", true] as const;

let pakSerial = 0;

function loadBsp(format: boolean | "2psb", map: object) {
  const bytes: Uint8Array = writeMap(format, map);
  const name = "maps/__bsp_tree_" + (pakSerial++) + ".bsp";
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer as ArrayBuffer,
  }));
  return modForName(name, true);
}

function withClipnodes(clipnodes: number[][]): SyntheticMap {
  return { ...smallMap(), clipnodes };
}

function submodel(headnode: number[]) {
  return {
    mins: [-64, -64, -64],
    maxs: [64, 64, 64],
    origin: [0, 0, 0],
    headnode,
    visleafs: 2,
    firstface: 0,
    numfaces: 2,
  };
}

Deno.test("a loop of clipnodes is refused", () => {
  const loops = {
    itself: [[0, 0, 0]],
    "through three": [
      [0, 1, CONTENTS_EMPTY],
      [1, CONTENTS_SOLID, 2],
      [2, 0, CONTENTS_EMPTY],
    ],
    "below the root": [[0, 1, CONTENTS_EMPTY], [1, 1, CONTENTS_SOLID]],
  };
  for (const format of FORMATS) {
    for (const [what, clipnodes] of Object.entries(loops)) {
      assertThrows(
        () => loadBsp(format, withClipnodes(clipnodes)),
        Error,
        "Mod_LoadClipnodes: looping tree",
        `${format} ${what}`,
      );
    }
  }
});

Deno.test("a 32-bit clipnode child past the clipnodes is refused", () => {
  for (const format of [true, "2psb"] as const) {
    for (const child of [1, 5000]) {
      assertThrows(
        () => loadBsp(format, withClipnodes([[0, CONTENTS_EMPTY, child]])),
        Error,
        "Mod_LoadClipnodes: bad child " + child,
      );
    }
  }
});

Deno.test("a loop of nodes is refused", () => {
  for (const format of FORMATS) {
    const map = smallMap();
    map.nodes[1].children = [0, 1];
    assertThrows(
      () => loadBsp(format, map),
      Error,
      "Mod_LoadNodes: looping tree",
    );
  }
});

Deno.test("a loop that only a submodel reaches is refused", () => {
  const clip = {
    ...withClipnodes([[0, CONTENTS_EMPTY, CONTENTS_SOLID], [1, 1, 1]]),
    models: [submodel([0, 0, 0, 0]), submodel([0, 0, 1, 0])],
  };
  assertThrows(
    () => loadBsp(false, clip),
    Error,
    "Mod_LoadClipnodes: looping tree",
  );

  const map = smallMap();
  map.nodes.push({ ...map.nodes[0], children: [2, -1] });
  assertThrows(
    () =>
      loadBsp(false, {
        ...map,
        models: [submodel([0, 0, 0, 0]), submodel([2, 0, 0, 0])],
      }),
    Error,
    "Mod_LoadNodes: looping tree",
  );
});

Deno.test("two clipnodes and two nodes may share a child", () => {
  const map = withClipnodes([[0, 1, 2], [1, 2, CONTENTS_SOLID], [
    2,
    CONTENTS_EMPTY,
    CONTENTS_SOLID,
  ]]);
  map.nodes[0].children = [1, 1];
  for (const format of FORMATS) {
    const { hulls } = loadBsp(format, map);
    assertEquals(
      svHullPointContents(hulls[1], 0, new Float32Array([64, 64, 64])),
      CONTENTS_EMPTY,
    );
  }
});

Deno.test("loops and bad children that no root reaches still load", () => {
  const map = withClipnodes([
    [0, CONTENTS_EMPTY, CONTENTS_SOLID],
    [1, 1, 5000], // nothing leads here
  ]);
  map.nodes.push({ ...map.nodes[0], children: [2, 2] });
  for (const format of FORMATS) {
    loadBsp(format, map);
  }
});

Deno.test("submodel headnodes outside the trees, and hull 3's, still load", () => {
  const map = {
    ...withClipnodes([[0, CONTENTS_EMPTY, CONTENTS_SOLID], [1, 1, 1]]),
    models: [
      submodel([0, 0, 0, 1]), // hull 3 is never walked
      submodel([-1, -2, 5000, 5000]),
      submodel([5000, 5000, -1, -1]),
    ],
  };
  for (const format of FORMATS) {
    loadBsp(format, map);
  }
});
