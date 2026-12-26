// Loading refuses BSP trees that a walk never ends in or leaves. Every map here
// is synthetic, and no looping one is walked: a hull walk of one never returns.

import { assertEquals, assertThrows } from "@std/assert";
import { handPack } from "../../support/hand_pack.ts";
import type {
  SyntheticFormat,
  SyntheticMap,
  SyntheticModel,
} from "../../../tools/formats/synthetic_bsp.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { TR_BindClient } = await import("../../support/render_bind.ts");
TR_BindClient();

const { modForName } = await import("../../../src/sim/model/load.ts");
const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../../src/sim/model/bspfile.ts"
);
const { smallMap, writeMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { svHullPointContents } = await import(
  "../../../src/sim/world_hull.ts"
);
const { svClearWorld } = await import("../../../src/sim/world.ts");
const { World } = await import("../../../src/sim/world_state.ts");
const { MAX_SUBMODELS } = await import("../../../src/sim/model/cache.ts");
await import("../../support/model_bind.ts");

const FORMATS = [false, "2psb", true] as const;

let pakSerial = 0;

function loadBsp(format: SyntheticFormat, map: SyntheticMap) {
  const bytes = writeMap(format, map);
  const name = "maps/__bsp_tree_" + (pakSerial++) + ".bsp";
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  return modForName(name, true);
}

function withClipnodes(clipnodes: SyntheticMap["clipnodes"]): SyntheticMap {
  return { ...smallMap(), clipnodes };
}

function submodel(headnode: SyntheticModel["headnode"]): SyntheticModel {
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
  const loops: Record<string, SyntheticMap["clipnodes"]> = {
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

Deno.test("two clipnodes may share a child", () => {
  const map = withClipnodes([[0, 1, 2], [1, 2, CONTENTS_SOLID], [
    2,
    CONTENTS_EMPTY,
    CONTENTS_SOLID,
  ]]);
  for (const format of FORMATS) {
    const { hulls } = loadBsp(format, map);
    assertEquals(
      svHullPointContents(hulls[1], 0, new Float32Array([64, 64, 64])),
      CONTENTS_EMPTY,
    );
  }
});

// A walk that takes both sides visits 2 to the power of the depth paths. Keep
// the depth small: a load that walks them all must fail here, not hang.
Deno.test("nodes that share a child are refused", () => {
  const depth = 24;
  const map = smallMap();
  map.nodes = Array.from({ length: depth }, (_, i) => ({
    ...map.nodes[0],
    children: i < depth - 1 ? [i + 1, i + 1] : [-1 - 1, -1 - 2],
  }));
  for (const format of FORMATS) {
    assertThrows(
      () => loadBsp(format, map),
      Error,
      "Mod_LoadNodes: node " + (depth - 1) + " has two parents",
    );
  }
});

Deno.test("a node under two submodels' nodes is refused", () => {
  const map = smallMap();
  map.nodes.push({ ...map.nodes[0], children: [1, -1] });
  assertThrows(
    () =>
      loadBsp(false, {
        ...map,
        models: [submodel([0, 0, 0, 0]), submodel([2, 0, 0, 0])],
      }),
    Error,
    "Mod_LoadNodes: node 1 has two parents",
  );
});

Deno.test("parents are linked front first, and a shared leaf takes the last", () => {
  const map = smallMap();
  map.nodes[0].children = [1, -1];
  map.nodes[1].children = [-1 - 2, -1];
  const { nodes, leafs } = loadBsp(false, map);
  assertEquals(Array.from(nodes!.parent), [-1, 0]);
  assertEquals(Array.from(leafs!.parent.subarray(0, 3)), [0, -1, 1]);
});

Deno.test("a chain of nodes too deep to recurse into loads", () => {
  const depth = 60000;
  const map = smallMap();
  map.nodes = Array.from({ length: depth }, (_, i) => ({
    ...map.nodes[0],
    children: [i < depth - 1 ? i + 1 : -1 - 1, -1 - 2],
  }));
  const { nodes, leafs } = loadBsp(true, map);
  assertEquals(nodes!.parent[depth - 1], depth - 2);
  assertEquals(leafs!.parent[1], depth - 1);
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
    const { hulls } = loadBsp(format, map);
    // walking one is a Host_Error, which a room survives
    let error: unknown = null;
    try {
      svHullPointContents(hulls[1], 5000, new Float32Array(3));
    } catch (e) {
      error = e;
    }
    assertEquals(
      error instanceof Error && error.constructor.name === "HostError",
      true,
      "Host_Error: " + error,
    );
  }
});

Deno.test("a map with more submodels than the table can spare is a Host_Error", () => {
  const models = (n: number) =>
    Array.from({ length: n }, () => submodel([0, 0, 0, 0]));
  loadBsp(false, { ...smallMap(), models: models(MAX_SUBMODELS) });
  const error = assertThrows(
    () => loadBsp(false, { ...smallMap(), models: models(MAX_SUBMODELS + 1) }),
    Error,
    "submodels in maps/__bsp_tree_",
  );
  assertEquals(error.constructor.name, "HostError");
});

Deno.test("a bad node names the .bsp whose hull is walked", () => {
  const world = loadBsp(
    false,
    withClipnodes([[0, CONTENTS_EMPTY, CONTENTS_SOLID]]),
  );
  const brush = loadBsp(
    false,
    withClipnodes([[0, CONTENTS_EMPTY, CONTENTS_SOLID]]),
  );
  svClearWorld(new World({ worldmodel: world } as never));
  for (const [model, other] of [[brush, world], [world, brush]]) {
    const error = assertThrows(
      () => svHullPointContents(model.hulls[1], 5000, new Float32Array(3)),
      Error,
      "bad node number in " + model.name,
    );
    assertEquals(error.constructor.name, "HostError");
    assertEquals(error.message.includes(other.name), false);
  }
});
