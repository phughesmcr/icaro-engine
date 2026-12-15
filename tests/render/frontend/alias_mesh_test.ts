// The front-end's .mdl meshing (src/render/frontend/alias_mesh.ts): the
// command list's triangles and uvs, and the streams it gives createAliasMesh,
// through a SceneResources that records them.

import { assertEquals, assertStrictEquals, assertThrows } from "@std/assert";
import type {
  AliasMeshDesc,
  SceneResources,
} from "../../../src/platform/ports/scene_port.ts";
import {
  aliasMakeDisplayLists,
  commandTriangles,
  commandUVs,
} from "../../../src/render/frontend/alias_mesh.ts";
import {
  AliasHdr,
  Model,
  MTriangle,
  POSEVERT_MISSING,
  STVert,
} from "../../../src/sim/model/types.ts";

function floatBits(f: number): number {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f, true);
  return v.getInt32(0, true);
}

/** A command list: each run is [count, ...s/t pairs]; count < 0 is a fan. */
function commandList(runs: [number, number[]][]): number[] {
  const out: number[] = [];
  for (const [count, st] of runs) {
    out.push(count);
    for (const f of st) out.push(floatBits(f));
  }
  out.push(0);
  return out;
}

function recording(): { resources: SceneResources; made: AliasMeshDesc[] } {
  const made: AliasMeshDesc[] = [];
  const resources = {
    createAliasMesh: (
      desc: AliasMeshDesc,
    ) => (made.push(desc), 40 + made.length),
  } as unknown as SceneResources;
  return { resources, made };
}

/** A quad of two front-facing triangles over a 4 x 4 skin, in `numposes` poses. */
function quadHeader(numposes: number): AliasHdr {
  const hdr = new AliasHdr();
  hdr.numverts = 4;
  hdr.numtris = 2;
  hdr.numposes = numposes;
  hdr.skinwidth = 4;
  hdr.skinheight = 4;
  hdr.scale.set([2, 2, 2]);
  hdr.scaleOrigin.set([-1, 0, 1]);
  const tri = (a: number, b: number, c: number) => {
    const t = new MTriangle();
    t.facesfront = 1;
    t.vertindex.set([a, b, c]);
    return t;
  };
  hdr.triangles = [tri(0, 1, 2), tri(0, 2, 3)];
  hdr.stverts = [[0, 0], [3, 0], [3, 3], [0, 3]].map(([s, t]) => {
    const v = new STVert();
    v.s = s;
    v.t = t;
    return v;
  });
  // pose p moves vertex i to (i + p, i, 0), normal index i
  hdr.poseverts = Array.from(
    { length: numposes },
    (_, p) => Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i + p, i, 0, i])),
  );
  return hdr;
}

Deno.test("a command list's strips and fans become one triangle list", () => {
  const cmds = commandList([
    [4, [0, 0, 1, 0, 0, 1, 1, 1]], // strip of 4: two triangles
    [-4, [0, 0, 1, 0, 1, 1, 0, 1]], // fan of 4: two triangles
  ]);
  assertEquals(
    Array.from(commandTriangles(cmds, 8)),
    [0, 2, 1, 2, 3, 1, 4, 6, 5, 4, 7, 6],
    "strips alternate, fans pivot on their first vertex, both wound for three.js",
  );
  assertEquals(
    Array.from(commandUVs(cmds, 8)),
    [0, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1],
  );
  assertThrows(() => commandTriangles(cmds, 7), RangeError);
});

Deno.test("meshing gives createAliasMesh the triangles, uvs, packed poses and cull sphere", () => {
  const { resources, made } = recording();
  const hdr = quadHeader(2);
  const mod = new Model();
  mod.name = "progs/quad.mdl";
  const handle = aliasMakeDisplayLists(resources, mod, hdr);

  assertEquals(made.length, 1);
  const desc = made[0];
  assertEquals(handle, 41);
  assertEquals(hdr.mesh, handle, "the header names its mesh");
  assertEquals(desc.kind, "mdl");
  assertEquals(desc.numPoses, 2);
  for (let p = 0; p < desc.numPoses; p++) {
    assertStrictEquals(
      desc.poses[p],
      hdr.posedata![p],
      "the header's packed poses, not a copy",
    );
  }
  assertEquals(desc.poses[0].length, desc.numVerts * 4);
  assertEquals(desc.indices.length, 6, "two triangles");
  assertEquals(
    Array.from(desc.indices),
    Array.from(commandTriangles(hdr.commands!, desc.numVerts)),
  );
  assertEquals(
    Array.from(desc.uv),
    Array.from(commandUVs(hdr.commands!, desc.numVerts)),
  );
  // every uv is a texel centre of the 4 x 4 skin
  for (const f of desc.uv) {
    assertEquals([0.125, 0.875].includes(f), true, "uv " + f);
  }
  assertEquals(Array.from(desc.scale), [2, 2, 2]);
  assertEquals(Array.from(desc.scaleOrigin), [-1, 0, 1]);

  // the sphere holds every vertex of both poses: x from -1 (pose 0) to 7
  // (pose 1), y from 0 to 6, z 1
  assertEquals(Array.from(desc.cullCenter), [3, 3, 1]);
  assertEquals(desc.cullRadius, 5);
});

Deno.test("a vertex a pose lacks is marked missing, and the sphere puts it at the origin", () => {
  const { resources, made } = recording();
  const hdr = quadHeader(1);
  // the pose's last vertex is cut off: its bytes past the end
  hdr.poseverts = [(hdr.poseverts as Uint8Array[])[0].subarray(0, 12)];
  aliasMakeDisplayLists(resources, new Model(), hdr);
  const pose = made[0].poses[0];
  const missing = [];
  for (let j = 3; j < pose.length; j += 4) {
    if (pose[j] === POSEVERT_MISSING) missing.push(j >> 2);
  }
  assertEquals(missing.length, 1, "one vertex missing");
  // vertexes at x 0..4 (doubled, less 1: -1..3) and the origin's 0
  assertEquals(made[0].cullCenter[0], 1);
});
