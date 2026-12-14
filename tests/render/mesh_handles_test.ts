// The backend's mesh handles (src/render/mesh_handles.ts) and the alias
// readers that look them up. Each test file runs in its own isolate, so the
// first handle minted here is 0: the readers must take it as a mesh.

import { assertEquals, assertNotEquals } from "@std/assert";

const { rAliasMeshNew, rMesh, rMeshCount, rMeshDispose } = await import(
  "../../src/render/mesh_handles.ts"
);

function floatBits(f: number): number {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f, true);
  return v.getInt32(0, true);
}

/** One pose of a 4-vertex strip (mesh_test.ts buildHeader), with its mesh. */
// deno-lint-ignore no-explicit-any
function header(): any {
  const pose = Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i, i, i, i & 1]));
  const commands = [4];
  for (let i = 0; i < 4; i++) commands.push(floatBits(i / 4), floatBits(0));
  commands.push(0);
  const hdr = {
    commands,
    posedata: [pose],
    numframes: 1,
    numposes: 1,
    numskins: 0,
    scale: [1, 1, 1],
    scaleOrigin: [0, 0, 0],
    mesh: -1,
  };
  // deno-lint-ignore no-explicit-any
  rAliasMeshNew(hdr as any); // as glMakeAliasModelDisplayLists does
  return hdr;
}

// Minted before anything else can mint one
const hdr0 = header();

// The renderer's module cycle, in its safe order (mesh_test.ts)
await import("../../src/render/world_surfaces.ts");
const gl_mesh = await import("../../src/render/mesh.ts");
const { aliasTable, drawAlias, setupFrame } = await import(
  "../support/alias_row.ts"
);
const { LerpData, newInstanceTable } = await import(
  "../../src/render/frontend/instances.ts"
);
const { threeResources } = await import("../../src/render/model_upload.ts");
await import("../support/model_bind.ts");

function entity() {
  return {
    frame: 0,
    lerpflags: 0,
    colormap: null,
    model: { name: "progs/test.mdl", type: 2, flags: 0 },
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    currentorigin: new Float32Array(3),
    currentangles: new Float32Array(3),
    previousorigin: new Float32Array(3),
    previousangles: new Float32Array(3),
  };
}

Deno.test("mesh handle 0 is drawn, with its pose templates and cull sphere", () => {
  assertEquals(hdr0.mesh, 0, "the first handle");
  const mesh = rMesh(0)!;
  mesh.cullCenter.set([1, 2, 3]);
  mesh.cullRadius = 50;

  const template = gl_mesh.glDrawAliasFrame(hdr0, 0);
  assertNotEquals(template, null, "pose 0 built");
  assertEquals(mesh.poses.get(0), template, "cached on handle 0's mesh");
  assertEquals(mesh.indexAttr, template!.indexAttr, "the shared index");

  const e = entity();
  // deno-lint-ignore no-explicit-any
  const drawn: any = drawAlias(
    // deno-lint-ignore no-explicit-any
    e as any,
    hdr0,
    [0.5, 1],
    new Float64Array([0.5, 0.5, 0.5]),
  );
  assertNotEquals(drawn, null, "drawn");
  // deno-lint-ignore no-explicit-any
  const sphere = (e as any)._aliasGeo.boundingSphere;
  assertEquals(sphere.radius, 50, "handle 0's cull radius");
  assertEquals(sphere.center.toArray(), [1, 2, 3], "handle 0's cull center");
});

Deno.test("rMesh is null for -1, past the end and freed handles, which aren't reused", () => {
  assertEquals(rMesh(-1), null, "none");
  assertEquals(rMesh(rMeshCount()), null, "past the end");

  const hdr = header();
  const handle = hdr.mesh;
  assertNotEquals(gl_mesh.glDrawAliasFrame(hdr, 0), null, "drawn while live");

  threeResources.disposeMesh(handle);
  assertEquals(rMesh(handle), null, "freed");
  assertEquals(gl_mesh.glDrawAliasFrame(hdr, 0), null, "not drawn once freed");
  rMeshDispose(handle); // a second call does nothing
  rMeshDispose(-1);

  const next = header();
  assertNotEquals(next.mesh, handle, "a new handle");
  assertEquals(rMesh(handle), null, "the freed one stays freed");
});

Deno.test("a header without a mesh is not drawn", () => {
  const hdr = header();
  hdr.mesh = -1; // as with no renderer at load
  assertEquals(gl_mesh.glDrawAliasFrame(hdr, 0), null, "no pose template");
  assertEquals(
    drawAlias(
      // deno-lint-ignore no-explicit-any
      entity() as any,
      hdr,
      [0.5, 1],
      new Float64Array([0.5, 0.5, 0.5]),
    ),
    null,
    "no mesh drawn",
  );
});
